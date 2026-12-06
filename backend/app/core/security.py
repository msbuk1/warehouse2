"""Password hashing, session tokens and TOTP primitives.

Session tokens are random and only their keyed hash is stored. Password hashes
are self-describing, so the work factor used to create a hash can be read back
and upgraded on a successful sign-in (X-17).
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

_SCRYPT_N = 2**15
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 64
_SALT_BYTES = 16
TOTP_STEP_SECONDS = 30
_TOTP_DIGITS = 6

PASSWORD_SCHEME = "scrypt"


def _scrypt_maxmem(n: int, r: int) -> int:
    """Return an OpenSSL memory limit that fits scrypt's 128*N*r requirement."""

    return max(32 * 1024 * 1024, 128 * n * r * 2)


class PasswordHashError(ValueError):
    """A stored password hash is malformed."""


def _b64encode(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def _b64decode(value: str) -> bytes:
    try:
        return base64.b64decode(value.encode("ascii"), validate=True)
    except Exception as exc:  # pragma: no cover - defensive
        raise PasswordHashError("The stored password hash is not valid base64.") from exc


def hash_password(
    password: str,
    *,
    n: int = _SCRYPT_N,
    r: int = _SCRYPT_R,
    p: int = _SCRYPT_P,
) -> str:
    """Return a self-describing scrypt hash for ``password``."""

    if not password:
        raise ValueError("A password is required.")
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=n,
        r=r,
        p=p,
        dklen=_SCRYPT_DKLEN,
        maxmem=_scrypt_maxmem(n, r),
    )
    return f"{PASSWORD_SCHEME}${n}${r}${p}${_b64encode(salt)}${_b64encode(digest)}"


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
            maxmem=_scrypt_maxmem(int(n), int(r)),
        )
    except (ValueError, PasswordHashError):
        return False
    return hmac.compare_digest(candidate, expected)


def password_hash_parameters(encoded: str) -> tuple[int, int, int] | None:
    """Return ``(n, r, p)`` from a stored hash, or ``None`` when malformed."""

    try:
        scheme, n, r, p, _salt_b64, _digest_b64 = encoded.split("$", 5)
        if scheme != PASSWORD_SCHEME:
            return None
        return int(n), int(r), int(p)
    except (ValueError, PasswordHashError):
        return None


def password_needs_rehash(
    encoded: str,
    *,
    n: int,
    r: int,
    p: int,
) -> bool:
    """Return whether a stored hash is weaker than the configured parameters."""

    stored = password_hash_parameters(encoded)
    if stored is None:
        return True
    stored_n, stored_r, stored_p = stored
    if stored_n != n:
        return stored_n < n
    if stored_r != r:
        return stored_r < r
    return stored_p < p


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


def totp_time_step(at: datetime) -> int:
    """Return the RFC 6238 time-step counter for ``at``."""

    moment = at if at.tzinfo is not None else at.replace(tzinfo=UTC)
    return int(moment.timestamp()) // TOTP_STEP_SECONDS


def totp_code(secret: str, at: datetime | None = None) -> str:
    """Return the six-digit TOTP code for ``secret`` at ``at``."""

    padded = secret + "=" * (-len(secret) % 8)
    key = base64.b32decode(padded, casefold=True)
    counter = totp_time_step(at or datetime.now(UTC))
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % (10**_TOTP_DIGITS)).zfill(_TOTP_DIGITS)


def verify_totp_counter(
    secret: str,
    code: str,
    at: datetime | None = None,
    window: int = 1,
) -> int | None:
    """Return the accepted time-step counter, or ``None`` when it is invalid.

    Allowing one step of clock skew either side is standard for TOTP. Callers
    persist the returned counter to reject replayed codes (X-17).
    """

    candidate = code.strip()
    if len(candidate) != _TOTP_DIGITS or not candidate.isdigit():
        return None
    moment = at or datetime.now(UTC)
    for offset in range(-window, window + 1):
        shifted = moment.timestamp() + offset * TOTP_STEP_SECONDS
        check_at = datetime.fromtimestamp(shifted, tz=UTC)
        try:
            expected = totp_code(secret, check_at)
        except (ValueError, binascii.Error):
            return None
        if hmac.compare_digest(candidate, expected):
            return totp_time_step(check_at)
    return None


def verify_totp(secret: str, code: str, at: datetime | None = None, window: int = 1) -> bool:
    """Verify a TOTP code allowing one step of clock skew either side."""

    return verify_totp_counter(secret, code, at=at, window=window) is not None


def otpauth_uri(issuer: str, login: str, secret: str) -> str:
    """Build the provisioning URI an authenticator app can scan."""

    label = quote(f"{issuer}:{login}")
    query = urlencode(
        {
            "secret": secret,
            "issuer": issuer,
            "algorithm": "SHA1",
            "digits": _TOTP_DIGITS,
            "period": TOTP_STEP_SECONDS,
        }
    )
    return f"otpauth://totp/{label}?{query}"


def new_uuid7_like() -> str:
    """A short, unique identifier used for challenge references."""

    return secrets.token_hex(16)
