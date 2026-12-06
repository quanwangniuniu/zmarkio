from __future__ import annotations

import hmac
import re
import secrets

import pyotp
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core import signing
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.db.models import Q
from django.utils import timezone
from django.utils.crypto import salted_hmac

from authentication.middleware import PasswordRotationMiddleware
from authentication.models import MfaDevice, RecoveryCode
from stripe_meta.permissions import generate_organization_access_token


def refresh_organization_access_token(user):
    """
    Generate a fresh organization access token for the authenticated user.
    """
    if not user.organization:
        raise ValidationError("User does not belong to an organization.")

    token = generate_organization_access_token(user)
    if not token:
        raise ValidationError("Unable to generate organization token.")

    return token


# TOTP MFA for org admins

# Accept one 30-second step either side for clock drift.
TOTP_VALID_WINDOW = 1
RECOVERY_CODE_COUNT = 10
# Codes must match exactly; recovery codes are case-insensitive.
TOTP_CODE_RE = re.compile(r"[0-9]{6}")
# New codes have 20 hex characters (80 bits); older 10-character codes still work.
RECOVERY_CODE_RE = re.compile(r"[0-9a-f]{5}-[0-9a-f]{5}(-[0-9a-f]{5}-[0-9a-f]{5})?")
MFA_TOKEN_SALT = "authentication.mfa.login"
MFA_TOKEN_MAX_AGE_SECONDS = 5 * 60
MFA_TOKEN_COOKIE = "mfa_token"
MFA_TOKEN_COOKIE_PATH = "/auth/mfa/"
# Still reachable before MFA: the password-rotation exempt paths and the MFA endpoints,
# but not changing the password or deleting the account.
MFA_EXEMPT_PREFIXES = PasswordRotationMiddleware.EXEMPT_PREFIXES + ("/auth/mfa/",)
MFA_REQUIRED_ACCOUNT_PATHS = ("/auth/change-password/", "/auth/me/delete/")


def get_confirmed_device(user) -> MfaDevice | None:
    return MfaDevice.objects.filter(user=user, confirmed_at__isnull=False).first()


def generate_secret() -> str:
    return pyotp.random_base32()


def matching_totp_step(secret: str, code) -> int | None:
    """The 30-second step the code belongs to, within the drift window, or None."""
    code = str(code)
    if not TOTP_CODE_RE.fullmatch(code):
        return None
    totp = pyotp.TOTP(secret)
    now_step = totp.timecode(timezone.now())
    for step in range(now_step - TOTP_VALID_WINDOW, now_step + TOTP_VALID_WINDOW + 1):
        if hmac.compare_digest(totp.generate_otp(step), code):
            return step
    return None


def use_totp(device, code) -> bool:
    """Accept each step's code once per device, in one conditional UPDATE so concurrent requests cannot both pass."""
    step = matching_totp_step(device.get_secret(), code)
    if step is None:
        return False
    unused = Q(last_used_totp_step__isnull=True) | Q(last_used_totp_step__lt=step)
    return MfaDevice.objects.filter(unused, pk=device.pk).update(last_used_totp_step=step) == 1


def _normalize_recovery_code(code) -> str:
    return str(code).lower().replace("-", "")


def hash_recovery_code(code) -> str:
    # Keyed with SECRET_KEY, so a leaked database alone is not enough to brute-force the codes.
    return salted_hmac(
        "authentication.mfa.recovery_code", _normalize_recovery_code(code), algorithm="sha256"
    ).hexdigest()


def generate_recovery_codes(user) -> list[str]:
    """Replace the user's recovery codes; the plain codes are returned once and never stored."""
    codes = []
    for _ in range(RECOVERY_CODE_COUNT):
        raw = secrets.token_hex(10)
        codes.append("-".join(raw[i:i + 5] for i in range(0, 20, 5)))

    RecoveryCode.objects.filter(user=user).delete()
    RecoveryCode.objects.bulk_create(
        [RecoveryCode(user=user, code_hash=hash_recovery_code(code)) for code in codes]
    )
    return codes


def consume_recovery_code(user, code) -> bool:
    """Mark a matching unused recovery code as used. Each code works once."""
    if not RECOVERY_CODE_RE.fullmatch(str(code).lower()):
        return False
    # One conditional UPDATE, so concurrent requests cannot both use the same code.
    updated = RecoveryCode.objects.filter(
        user=user,
        code_hash=hash_recovery_code(code),
        used_at__isnull=True,
    ).update(used_at=timezone.now())
    return updated == 1


def create_mfa_token(user, purpose) -> str:
    """Issued after the password check; carries no API access. purpose is "enroll" or "verify"."""
    payload = {
        "uid": user.pk,
        "v": getattr(user, "auth_token_version", 0),
        "p": purpose,
        "n": secrets.token_urlsafe(8),
    }
    return signing.dumps(payload, salt=MFA_TOKEN_SALT)


def _load_mfa_token(token):
    try:
        payload = signing.loads(token, salt=MFA_TOKEN_SALT, max_age=MFA_TOKEN_MAX_AGE_SECONDS)
    except signing.BadSignature:  # also covers SignatureExpired
        return None
    fields = {"uid": int, "v": int, "p": str, "n": str}
    if not isinstance(payload, dict) or not all(isinstance(payload.get(k), t) for k, t in fields.items()):
        return None
    return payload


def read_mfa_token(token, purpose):
    payload = _load_mfa_token(token)
    if payload is None or payload["p"] != purpose:
        return None
    user = get_user_model().objects.filter(pk=payload["uid"], is_active=True).first()
    # A password change bumps auth_token_version and invalidates outstanding passes.
    if user is None or getattr(user, "auth_token_version", 0) != payload["v"]:
        return None
    return user


def spend_mfa_token(token) -> bool:
    """Each mfa_token completes one sign-in; returns False if it was already used."""
    payload = _load_mfa_token(token)
    return payload is not None and cache.add(f"mfa_token_spent:{payload['n']}", True, MFA_TOKEN_MAX_AGE_SECONDS)


def mfa_token_from_request(request) -> str:
    """The mfa_token from the request body, or from the cookie set after Google sign-in."""
    return str(request.data.get("mfa_token") or request.COOKIES.get(MFA_TOKEN_COOKIE) or "")


def set_mfa_cookie(response, token: str, max_age: int = MFA_TOKEN_MAX_AGE_SECONDS) -> None:
    response.set_cookie(
        MFA_TOKEN_COOKIE,
        token,
        max_age=max_age,
        path=MFA_TOKEN_COOKIE_PATH,
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite="Lax",
    )


def clear_mfa_cookie(response) -> None:
    set_mfa_cookie(response, "", max_age=0)


def request_has_mfa(request) -> bool:
    token = getattr(request, "auth", None)
    return bool(token is not None and token.get("mfa_verified"))


def is_mfa_exempt_path(path: str) -> bool:
    return path.startswith(MFA_EXEMPT_PREFIXES) and not path.startswith(MFA_REQUIRED_ACCOUNT_PATHS)


