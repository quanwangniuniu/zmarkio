"""TOTP MFA for org admins: login, enrollment, the middleware gate and stored secrets."""

import hashlib
from datetime import datetime, timedelta, timezone as dt_timezone

import pyotp
import pytest
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.utils import timezone
from freezegun import freeze_time
from rest_framework.test import APIClient

from access_control.models import UserRole
from authentication import services
from authentication.login_security import LoginSecurityService
from authentication.models import MfaDevice, RecoveryCode
from core.admin_utils import assign_org_admin, is_org_admin
from core.models import CustomUser, Organization, OrganizationMembership, Role
from core.services.auth_tokens import build_user_refresh_token
from core.services.tenant import slug_to_schema_name
from core.tenant_context import tenant_schema_context


pytestmark = pytest.mark.django_db

PASSWORD = "CurrentPassword123!"
START_URL = "/auth/mfa/enroll/start/"
CONFIRM_URL = "/auth/mfa/enroll/confirm/"
VERIFY_URL = "/auth/mfa/verify/"
# An org-admin-only API, outside the MFA exempt list.
ADMIN_API = "/api/core/admin/organizations/"

# 15 seconds into a 30-second TOTP step, so the neighbouring steps are exactly 30 s away.
NOW = datetime(2026, 1, 1, 0, 0, 15, tzinfo=dt_timezone.utc)
NOW_TS = int(NOW.timestamp())


@pytest.fixture(autouse=True)
def clear_login_counters():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def organization():
    return Organization.objects.create(name="MFA Org", email_domain="mfa-org.com")


def make_user(organization, email, **extra):
    return CustomUser.objects.create_user(
        username=email.split("@")[0], email=email, password=PASSWORD,
        organization=organization, is_verified=True, **extra,
    )


@pytest.fixture
def member(organization):
    return make_user(organization, "member@mfa-org.com")


@pytest.fixture
def org_admin(organization):
    user = make_user(organization, "admin@mfa-org.com")
    assign_org_admin(user, organization)
    return user


def enroll(user):
    secret = services.generate_secret()
    device = MfaDevice(user=user, confirmed_at=timezone.now())
    device.set_secret(secret)
    device.save()
    return secret


@pytest.fixture
def enrolled_admin(org_admin):
    """An org admin who has finished MFA setup. Returns (user, secret, recovery_codes)."""
    return org_admin, enroll(org_admin), services.generate_recovery_codes(org_admin)


def bearer(token):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return client


def pre_mfa_token(user):
    """A token issued without MFA, e.g. a session that started before MFA was required."""
    return str(build_user_refresh_token(user).access_token)


def post(url, payload):
    return APIClient().post(url, payload, format="json")


def login(user, password=PASSWORD):
    return post("/auth/login/", {"email": user.email, "password": password})


def wrong_code(secret):
    return "000000" if pyotp.TOTP(secret).now() != "000000" else "111111"


# --- business flows ----------------------------------------------------------

def test_member_login_is_unchanged(member):
    response = login(member)

    assert response.status_code == 200
    assert {"token", "refresh", "user"} <= set(response.data)
    assert "mfa_required" not in response.data


def test_admin_first_login_sets_up_mfa_and_signs_in(org_admin):
    challenge = login(org_admin).data
    mfa_token = challenge["mfa_token"]
    assert challenge["mfa_required"] is True and challenge["mfa_enrollment_required"] is True
    assert "token" not in challenge and "refresh" not in challenge

    secret = post(START_URL, {"mfa_token": mfa_token}).data["secret"]
    assert post(START_URL, {"mfa_token": mfa_token}).data["secret"] == secret
    wrong = post(CONFIRM_URL, {"mfa_token": mfa_token, "code": wrong_code(secret)})
    assert (wrong.status_code, wrong.data["errorCode"]) == (400, "MFA_INVALID_CODE")
    assert not RecoveryCode.objects.filter(user=org_admin).exists()

    confirmed = post(CONFIRM_URL, {"mfa_token": mfa_token, "code": pyotp.TOTP(secret).now()})
    assert confirmed.status_code == 200
    assert len(confirmed.data["recovery_codes"]) == services.RECOVERY_CODE_COUNT
    session = bearer(confirmed.data["token"])
    assert session.get(ADMIN_API).status_code == 200
    assert session.post(START_URL, format="json").status_code == 409
    assert session.post(CONFIRM_URL, {"code": pyotp.TOTP(secret).now()}, format="json").status_code == 409
    assert login(org_admin).data["mfa_enrollment_required"] is False


def test_admin_signs_in_with_a_code_and_a_password_change_ends_every_session(enrolled_admin):
    user, secret, _ = enrolled_admin
    wrong_password = login(user, password="WrongPassword123!")
    assert wrong_password.status_code == 401 and "mfa_token" not in wrong_password.data

    challenge = login(user).data
    assert challenge["mfa_enrollment_required"] is False and "token" not in challenge
    pending_mfa_token = login(user).data["mfa_token"]
    wrong = post(VERIFY_URL, {"mfa_token": challenge["mfa_token"], "code": wrong_code(secret)})
    signed_in = post(VERIFY_URL, {"mfa_token": challenge["mfa_token"], "code": pyotp.TOTP(secret).now()})
    replayed = post(VERIFY_URL, {"mfa_token": challenge["mfa_token"], "code": pyotp.TOTP(secret).now()})
    assert (wrong.status_code, signed_in.status_code, replayed.status_code) == (400, 200, 401)
    session = bearer(signed_in.data["token"])
    assert session.get(ADMIN_API).status_code == 200
    # The MFA mark survives a token refresh, and the organization token sent alongside does not affect it.
    refreshed = post("/auth/token/refresh/", {"refresh": signed_in.data["refresh"]}).data["access"]
    assert bearer(refreshed).get(ADMIN_API).status_code == 200
    with_org_token = APIClient()
    with_org_token.credentials(
        HTTP_AUTHORIZATION=f"Bearer {signed_in.data['token']}",
        HTTP_X_ORGANIZATION_TOKEN=signed_in.data["organization_access_token"],
    )
    assert with_org_token.get(ADMIN_API).status_code == 200

    changed = session.post(
        "/auth/change-password/",
        {"current_password": PASSWORD, "new_password": "NewPassword456!"},
        format="json",
    )
    assert changed.status_code == 200
    assert session.get(ADMIN_API).status_code == 401
    assert session.post(START_URL, format="json").status_code == 401
    assert post(VERIFY_URL, {"mfa_token": pending_mfa_token, "code": pyotp.TOTP(secret).now()}).status_code == 401


def test_admin_signs_in_with_a_recovery_code_once(enrolled_admin):
    user, _, recovery_codes = enrolled_admin
    mfa_token = login(user).data["mfa_token"]

    signed_in = post(VERIFY_URL, {"mfa_token": mfa_token, "recovery_code": recovery_codes[0].upper()})
    replayed = post(VERIFY_URL, {"mfa_token": mfa_token, "recovery_code": recovery_codes[1]})
    reused = post(VERIFY_URL, {"mfa_token": login(user).data["mfa_token"], "recovery_code": recovery_codes[0]})

    assert (signed_in.status_code, replayed.status_code, reused.status_code) == (200, 401, 400)
    assert bearer(signed_in.data["token"]).get(ADMIN_API).status_code == 200
    # The replayed request did not use up the second code.
    unused = RecoveryCode.objects.filter(user=user, used_at__isnull=True).count()
    assert unused == services.RECOVERY_CODE_COUNT - 1


def test_signed_in_admin_without_mfa_sets_it_up_from_the_profile_page(org_admin):
    session = bearer(pre_mfa_token(org_admin))
    blocked = session.get(ADMIN_API)
    assert blocked.status_code == 403
    assert blocked.json()["errorCode"] == "MFA_REQUIRED"
    assert blocked.json()["mfa_enrollment_required"] is True
    assert session.get("/auth/me/").data["mfa_enabled"] is False

    secret = session.post(START_URL, format="json").data["secret"]
    new_token = session.post(CONFIRM_URL, {"code": pyotp.TOTP(secret).now()}, format="json").data["token"]
    assert bearer(new_token).get(ADMIN_API).status_code == 200
    assert session.get("/auth/me/").data["mfa_enabled"] is True

    # Other sessions started before MFA are still blocked, but are not asked to enroll again.
    older = bearer(pre_mfa_token(org_admin)).get(ADMIN_API)
    assert older.status_code == 403 and older.json()["mfa_enrollment_required"] is False


# --- security boundaries -----------------------------------------------------
#
# Admin status lives in two places: an 'admin' OrganizationMembership (public
# schema) and a level-2 UserRole in the org's own schema.

def give_membership_admin(user, organization):
    OrganizationMembership.objects.create(user=user, organization=organization, role="admin", is_active=True)


def give_level2_role(user, organization, in_org_schema):
    def create():
        role, _ = Role.objects.get_or_create(
            organization=organization, name="Organization Admin", defaults={"level": 2}
        )
        UserRole.objects.create(user=user, role=role)

    if in_org_schema:
        with tenant_schema_context(slug_to_schema_name(organization.slug)):
            create()
    else:
        create()


def make_superuser(user):
    user.is_superuser = True
    user.save(update_fields=["is_superuser"])


def other_org():
    return Organization.objects.create(name="MFA Other Org", email_domain="mfa-other.com")


ADMIN_RECORD_CASES = {
    "membership_admin": (lambda u, o: give_membership_admin(u, o), True),
    "level2_role_in_org_schema": (lambda u, o: give_level2_role(u, o, in_org_schema=True), True),
    # The MFA check runs before the superuser bypass.
    "superuser_and_membership_admin": (lambda u, o: (make_superuser(u), give_membership_admin(u, o)), True),
    "member": (lambda u, o: None, False),
    "superuser_only": (lambda u, o: make_superuser(u), False),
    "admin_of_another_org": (lambda u, o: give_membership_admin(u, other_org()), False),
    "level2_role_in_public_only": (lambda u, o: give_level2_role(u, o, in_org_schema=False), False),
}


@pytest.mark.parametrize("set_up, needs_mfa", list(ADMIN_RECORD_CASES.values()), ids=list(ADMIN_RECORD_CASES))
def test_admins_of_the_current_org_need_mfa(organization, set_up, needs_mfa):
    user = make_user(organization, "case@mfa-org.com")
    set_up(user, organization)

    response = bearer(pre_mfa_token(user)).get(ADMIN_API)

    # Login, enrollment and the middleware all use is_org_admin().
    assert is_org_admin(user) is needs_mfa
    assert (response.json().get("errorCode") == "MFA_REQUIRED") is needs_mfa


def test_mfa_tokens_only_work_for_their_own_step(org_admin, member):
    # An unenrolled admin's token is for enrollment only and cannot sign in.
    enroll_token = login(org_admin).data["mfa_token"]
    assert post(VERIFY_URL, {"mfa_token": enroll_token, "code": "123456"}).status_code == 401

    # Once enrolled, someone with only the password cannot register another phone.
    secret = enroll(org_admin)
    verify_token = login(org_admin).data["mfa_token"]
    assert post(START_URL, {"mfa_token": verify_token}).status_code == 401
    assert MfaDevice.objects.get(user=org_admin).get_secret() == secret

    assert bearer(pre_mfa_token(member)).post(START_URL, format="json").status_code == 403
    assert APIClient().post(START_URL, format="json").status_code == 401


@pytest.mark.parametrize("case", ["expired", "tampered"])
def test_expired_or_tampered_mfa_token_is_rejected(enrolled_admin, case):
    user, secret, _ = enrolled_admin
    mfa_token = login(user).data["mfa_token"]
    later = timezone.now()
    if case == "expired":
        later += timedelta(seconds=services.MFA_TOKEN_MAX_AGE_SECONDS + 1)
    else:
        mfa_token = mfa_token[:-2] + "xx"

    with freeze_time(later):
        response = post(VERIFY_URL, {"mfa_token": mfa_token, "code": pyotp.TOTP(secret).now()})

    assert (response.status_code, response.data["errorCode"]) == (401, "MFA_TOKEN_INVALID")


def test_wrong_codes_count_toward_login_backoff_across_new_logins(enrolled_admin):
    """Signing in again with the password must not give an attacker fresh guesses."""
    user, secret, _ = enrolled_admin

    for _ in range(LoginSecurityService.BACKOFF_THRESHOLD - 1):
        assert post(VERIFY_URL, {"mfa_token": login(user).data["mfa_token"], "code": wrong_code(secret)}).status_code == 400
    mfa_token = login(user).data["mfa_token"]
    blocked = post(VERIFY_URL, {"mfa_token": mfa_token, "code": wrong_code(secret)})
    after = post(VERIFY_URL, {"mfa_token": mfa_token, "code": pyotp.TOTP(secret).now()})

    assert blocked.status_code == 429
    assert blocked.data["errorCode"] == LoginSecurityService.TOO_MANY_ATTEMPTS_CODE
    assert after.status_code == 429


@freeze_time(NOW)
def test_only_well_formed_codes_are_accepted(org_admin, member):
    secret = services.generate_secret()
    totp = pyotp.TOTP(secret)
    valid = totp.at(NOW_TS)
    assert all(services.verify_totp(secret, totp.at(NOW_TS + offset)) for offset in (-30, 0, 30))
    rejected = [
        totp.at(NOW_TS - 60),
        totp.at(NOW_TS + 60),
        pyotp.TOTP(services.generate_secret()).at(NOW_TS),
        valid[:3] + " " + valid[3:],
        valid.translate(str.maketrans("0123456789", "０１２３４５６７８９")),
    ]
    assert not any(services.verify_totp(secret, code) for code in rejected)

    code = services.generate_recovery_codes(org_admin)[0]
    for wrong in (code.replace("-", ""), code.replace("-", " - "), "00000-00000"):
        assert services.consume_recovery_code(org_admin, wrong) is False
    assert services.consume_recovery_code(member, code) is False


def test_secret_and_recovery_codes_are_not_stored_in_plain_form(enrolled_admin):
    user, secret, recovery_codes = enrolled_admin

    assert secret not in MfaDevice.objects.get(user=user).encrypted_secret
    stored = set(RecoveryCode.objects.filter(user=user).values_list("code_hash", flat=True))
    assert len(stored) == services.RECOVERY_CODE_COUNT
    for code in recovery_codes:
        # Keyed hash: neither the code nor a plain SHA-256 of it is stored.
        assert code not in stored
        assert hashlib.sha256(code.replace("-", "").encode()).hexdigest() not in stored
    with pytest.raises(IntegrityError), transaction.atomic():
        RecoveryCode.objects.create(user=user, code_hash=next(iter(stored)))
