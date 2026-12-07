"""TOTP MFA for org admins: login, enrollment, the middleware gate and stored secrets."""

import hashlib
from datetime import datetime, timedelta, timezone as dt_timezone

import pyotp
import pytest
from django.core import signing
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.test import override_settings
from django.utils import timezone
from freezegun import freeze_time
from rest_framework.test import APIClient

from access_control.models import UserRole
from authentication import services
from authentication.login_security import LoginSecurityService
from authentication.models import MfaDevice, RecoveryCode
from authentication.password_rotation import PASSWORD_ROTATION_REQUIRED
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

# 15 s into a 30 s TOTP step.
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

    setup_code = pyotp.TOTP(secret).now()
    confirmed = post(CONFIRM_URL, {"mfa_token": mfa_token, "code": setup_code})
    assert confirmed.status_code == 200
    assert len(confirmed.data["recovery_codes"]) == services.RECOVERY_CODE_COUNT
    assert post(START_URL, {"mfa_token": mfa_token}).status_code == 409
    assert post(CONFIRM_URL, {"mfa_token": mfa_token, "code": setup_code}).status_code == 409
    # Setup used up that code's step, so it cannot also sign in.
    assert post(VERIFY_URL, {"mfa_token": login(org_admin).data["mfa_token"], "code": setup_code}).status_code == 400


def test_admin_signs_in_with_a_code_and_a_password_change_ends_every_session(enrolled_admin):
    user, secret, _ = enrolled_admin
    wrong_password = login(user, password="WrongPassword123!")
    assert wrong_password.status_code == 401 and "mfa_token" not in wrong_password.data

    challenge = login(user).data
    assert challenge["mfa_enrollment_required"] is False and "token" not in challenge
    pending_mfa_token = login(user).data["mfa_token"]
    wrong = post(VERIFY_URL, {"mfa_token": challenge["mfa_token"], "code": wrong_code(secret)})
    totp = pyotp.TOTP(secret)
    now = timezone.now()
    signed_in = post(VERIFY_URL, {"mfa_token": challenge["mfa_token"], "code": totp.at(now)})
    device = MfaDevice.objects.get(user=user)
    used_step = device.last_used_totp_step
    next_step_code = totp.at(now + timedelta(seconds=30))
    replayed = post(VERIFY_URL, {"mfa_token": challenge["mfa_token"], "code": next_step_code})
    assert (wrong.status_code, signed_in.status_code, replayed.status_code) == (400, 200, 401)
    device.refresh_from_db()
    assert device.last_used_totp_step == used_step
    session = bearer(signed_in.data["token"])
    assert session.get(ADMIN_API).status_code == 200
    # MFA survives a token refresh and is not affected by the organization token.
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
    assert signed_in.data["token"] and signed_in.data["refresh"]
    # The replayed request did not use up the second code.
    unused = RecoveryCode.objects.filter(user=user, used_at__isnull=True).count()
    assert unused == services.RECOVERY_CODE_COUNT - 1


def test_signed_in_admin_must_sign_in_again_to_enroll(org_admin):
    session = bearer(pre_mfa_token(org_admin))
    assert session.get("/auth/me/").data["mfa_enabled"] is False
    assert session.post(START_URL, format="json").status_code == 403

    mfa_token = login(org_admin).data["mfa_token"]
    secret = post(START_URL, {"mfa_token": mfa_token}).data["secret"]
    code = pyotp.TOTP(secret).now()
    assert session.post(CONFIRM_URL, {"code": code}, format="json").status_code == 403

    confirmed = post(CONFIRM_URL, {"mfa_token": mfa_token, "code": code})
    session = bearer(confirmed.data["token"])
    assert session.get("/auth/me/").data["mfa_enabled"] is True
    # After MFA the admin can delete the account.
    deleted = session.delete("/auth/me/delete/", {"confirm": "DELETE MY ACCOUNT"}, format="json")
    assert deleted.status_code == 200


@override_settings(PASSWORD_ROTATION_ENABLED=True, PASSWORD_ROTATION_MAX_AGE_DAYS=90)
def test_admin_with_an_expired_password_passes_mfa_before_changing_it_or_deleting_the_account(enrolled_admin):
    user, secret, _ = enrolled_admin
    CustomUser.objects.filter(pk=user.pk).update(password_last_changed_at=timezone.now() - timedelta(days=91))
    change = {"current_password": PASSWORD, "new_password": "NewPassword456!"}

    without_mfa = bearer(pre_mfa_token(user))
    assert without_mfa.get("/auth/me/").status_code == 200
    blocked = [
        without_mfa.post("/auth/change-password/", change, format="json"),
        without_mfa.delete("/auth/me/delete/", {"confirm": "DELETE MY ACCOUNT"}, format="json"),
    ]
    assert [r.json()["errorCode"] for r in blocked] == ["MFA_REQUIRED", "MFA_REQUIRED"]

    signed_in = post(VERIFY_URL, {"mfa_token": login(user).data["mfa_token"], "code": pyotp.TOTP(secret).now()})
    session = bearer(signed_in.data["token"])
    assert session.get(ADMIN_API).json()["errorCode"] == PASSWORD_ROTATION_REQUIRED
    assert session.post("/auth/change-password/", change, format="json").status_code == 200


# --- security boundaries -----------------------------------------------------
# Admin status lives in an 'admin' membership (public) or a level-2 UserRole (org schema).

def give_membership_admin(user, organization):
    OrganizationMembership.objects.create(user=user, organization=organization, role="admin", is_active=True)


def give_level2_role(user, organization, in_org_schema):
    schema = slug_to_schema_name(organization.slug) if in_org_schema else "public"
    with tenant_schema_context(schema):
        role, _ = Role.objects.get_or_create(organization=organization, name="Organization Admin", defaults={"level": 2})
        UserRole.objects.create(user=user, role=role)


def make_superuser(user):
    user.is_superuser = True
    user.save(update_fields=["is_superuser"])


ADMIN_RECORD_CASES = {
    "membership_admin": (lambda u, o: give_membership_admin(u, o), True),
    "level2_role_in_org_schema": (lambda u, o: give_level2_role(u, o, in_org_schema=True), True),
    # The MFA check runs before the superuser bypass.
    "superuser_and_membership_admin": (lambda u, o: (make_superuser(u), give_membership_admin(u, o)), True),
    "member": (lambda u, o: None, False),
    "level2_role_in_public_only": (lambda u, o: give_level2_role(u, o, in_org_schema=False), False),
}


@pytest.mark.parametrize("set_up, needs_mfa", list(ADMIN_RECORD_CASES.values()), ids=list(ADMIN_RECORD_CASES))
def test_admins_of_the_current_org_need_mfa(organization, set_up, needs_mfa):
    user = make_user(organization, "case@mfa-org.com")
    set_up(user, organization)

    response = bearer(pre_mfa_token(user)).get(ADMIN_API)

    assert is_org_admin(user) is needs_mfa
    assert (response.json().get("errorCode") == "MFA_REQUIRED") is needs_mfa


def test_mfa_tokens_only_work_for_their_own_step(org_admin):
    # An unenrolled admin's token is for enrollment only and cannot sign in.
    enroll_token = login(org_admin).data["mfa_token"]
    assert post(VERIFY_URL, {"mfa_token": enroll_token, "code": "123456"}).status_code == 401

    # Once enrolled, someone with only the password cannot register another phone.
    secret = enroll(org_admin)
    verify_token = login(org_admin).data["mfa_token"]
    assert post(START_URL, {"mfa_token": verify_token}).status_code == 401
    assert MfaDevice.objects.get(user=org_admin).get_secret() == secret

    # A validly signed token with the wrong payload shape is refused, not an error.
    for payload in (["not", "a", "dict"], {"uid": str(org_admin.pk), "v": 0, "p": "verify", "n": "x"}):
        assert services.read_mfa_token(signing.dumps(payload, salt=services.MFA_TOKEN_SALT), "verify") is None

    # A token expires after 5 minutes.
    with freeze_time(timezone.now() + timedelta(seconds=services.MFA_TOKEN_MAX_AGE_SECONDS + 1)):
        assert post(VERIFY_URL, {"mfa_token": verify_token, "code": pyotp.TOTP(secret).now()}).status_code == 401


def test_guessed_recovery_codes_count_toward_login_backoff_across_new_logins(enrolled_admin):
    user, secret, _ = enrolled_admin
    guess = {"recovery_code": "00000-00000-00000-00000"}  # well-formed, never issued to this account

    for _ in range(LoginSecurityService.BACKOFF_THRESHOLD - 1):
        assert post(VERIFY_URL, {"mfa_token": login(user).data["mfa_token"], **guess}).status_code == 400
    mfa_token = login(user).data["mfa_token"]
    blocked = post(VERIFY_URL, {"mfa_token": mfa_token, **guess})
    after = post(VERIFY_URL, {"mfa_token": mfa_token, "code": pyotp.TOTP(secret).now()})

    assert blocked.status_code == 429
    assert blocked.data["errorCode"] == LoginSecurityService.TOO_MANY_ATTEMPTS_CODE
    assert after.status_code == 429


@freeze_time(NOW)
def test_only_well_formed_codes_are_accepted(org_admin, member):
    secret = services.generate_secret()
    totp = pyotp.TOTP(secret)
    valid = totp.at(NOW_TS)
    assert all(services.matching_totp_step(secret, totp.at(NOW_TS + offset)) for offset in (-30, 0, 30))
    rejected = [
        totp.at(NOW_TS - 60),
        totp.at(NOW_TS + 60),
        valid[:3] + " " + valid[3:],
        valid.translate(str.maketrans("0123456789", "０１２３４５６７８９")),
    ]
    assert not any(services.matching_totp_step(secret, code) for code in rejected)

    code = services.generate_recovery_codes(org_admin)[0]
    assert len(code.replace("-", "")) == 20
    for wrong in (code.replace("-", ""), code.replace("-", " - ")):
        assert services.consume_recovery_code(org_admin, wrong) is False
    assert services.consume_recovery_code(member, code) is False
    # Codes issued in the older 10-character format still work once.
    RecoveryCode.objects.create(user=org_admin, code_hash=services.hash_recovery_code("abcde-12345"))
    assert services.consume_recovery_code(org_admin, "ABCDE-12345") is True


@freeze_time(NOW)
def test_each_totp_step_signs_in_once(enrolled_admin):
    user, secret, _ = enrolled_admin
    totp = pyotp.TOTP(secret)

    def sign_in(code):
        return post(VERIFY_URL, {"mfa_token": login(user).data["mfa_token"], "code": code}).status_code

    # Two sign-in challenges, same step: only the first succeeds; the next step's code still works.
    assert [sign_in(totp.at(NOW_TS)), sign_in(totp.at(NOW_TS)), sign_in(totp.at(NOW_TS + 30))] == [200, 400, 200]


def test_secret_and_recovery_codes_are_not_stored_in_plain_form(enrolled_admin):
    user, secret, recovery_codes = enrolled_admin

    assert secret not in MfaDevice.objects.get(user=user).encrypted_secret
    stored = set(RecoveryCode.objects.filter(user=user).values_list("code_hash", flat=True))
    assert len(stored) == services.RECOVERY_CODE_COUNT
    for code in recovery_codes:
        assert code not in stored
        assert hashlib.sha256(code.replace("-", "").encode()).hexdigest() not in stored
    with pytest.raises(IntegrityError), transaction.atomic():
        RecoveryCode.objects.create(user=user, code_hash=next(iter(stored)))
