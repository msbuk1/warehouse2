"""Password hashing, session tokens and TOTP primitives.

Everything here is pure standard-library code so that authentication does not
add a runtime dependency. Values are encoded into self-describing strings where
they are persisted. Session tokens are random and only their keyed hash is
stored (X-17).
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import secrets
import struct
from datetime import UTC, datetime
from urllib.parse import quote, urlencode

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 64
_SALT_BYTES = 16
_TOTP_STEP_SECONDS = 30
_TOTP_DIGITS = 6

PASSWORD_SCHEME = "scrypt"


class PasswordHashError(ValueError):
    """A stored password hash is malformed."""


def _b64encode(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def _b64decode(value: str) -> bytes:
    try:
        return base64.b64decode(value.encode("ascii"), validate=True)
    except Exception as exc:  # pragma: no cover - defensive
        raise PasswordHashError("The stored password hash is not valid base64.") from exc


def hash_password(password: str) -> str:
    """Return a self-describing scrypt hash for ``password``."""

    if not password:
        raise ValueError("A password is required.")
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return (
        f"{PASSWORD_SCHEME}${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}$"
        f"{_b64encode(salt)}${_b64encode(digest)}"
    )


def verify_password(password: str, encoded: str) -> bool:
    """Check ``password`` against a hash produced by :func:`hash_password`."""

    try:
        scheme, n, r, p, salt_b64, digest_b64 = encoded.split("$", 5)
        if scheme != PASSWORD_SCHEME:
            return False
        salt = _b64decode(salt_b64)
        expected = _b64decode(digest_b64)
        candidate = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(expected),
        )
    except (ValueError, PasswordHashError):
        return False
    return hmac.compare_digest(candidate, expected)


def generate_session_token() -> str:
    """Return a fresh opaque session token for the HttpOnly cookie."""

    return secrets.token_urlsafe(32)


def session_token_hash(token: str, secret_key: str) -> str:
    """Return the keyed hash stored in ``user_session.token_hash``."""

    return hmac.new(
        secret_key.encode("utf-8"),
        token.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def generate_totp_secret() -> str:
    """Return a base32 TOTP secret (no padding) suitable for otpauth URIs."""

    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _totp_counter(at: datetime) -> int:
    moment = at if at.tzinfo is not None else at.replace(tzinfo=UTC)
    return int(moment.timestamp()) // _TOTP_STEP_SECONDS


def totp_code(secret: str, at: datetime | None = None) -> str:
    """Return the six-digit TOTP code for ``secret`` at ``at``."""

    padded = secret + "=" * (-len(secret) % 8)
    key = base64.b32decode(padded, casefold=True)
    counter = _totp_counter(at or datetime.now(UTC))
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % (10**_TOTP_DIGITS)).zfill(_TOTP_DIGITS)


def verify_totp(secret: str, code: str, at: datetime | None = None, window: int = 1) -> bool:
    """Verify a TOTP code allowing one step of clock skew either side."""

    candidate = code.strip()
    if len(candidate) != _TOTP_DIGITS or not candidate.isdigit():
        return False
    moment = at or datetime.now(UTC)
    for offset in range(-window, window + 1):
        shifted = moment.timestamp() + offset * _TOTP_STEP_SECONDS
        check_at = datetime.fromtimestamp(shifted, tz=UTC)
        try:
            expected = totp_code(secret, check_at)
        except (ValueError, binascii.Error):
            return False
        if hmac.compare_digest(candidate, expected):
            return True
    return False


def otpauth_uri(issuer: str, login: str, secret: str) -> str:
    """Build the provisioning URI an authenticator app can scan."""

    label = quote(f"{issuer}:{login}")
    query = urlencode(
        {
            "secret": secret,
            "issuer": issuer,
            "algorithm": "SHA1",
            "digits": _TOTP_DIGITS,
            "period": _TOTP_STEP_SECONDS,
        }
    )
    return f"otpauth://totp/{label}?{query}"


def new_uuid7_like() -> str:
    """A short, unique identifier used for challenge references."""

    return secrets.token_hex(16)
