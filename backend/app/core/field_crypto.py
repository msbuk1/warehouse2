"""Keyed encryption for sensitive fields at rest (X-16).

TOTP secrets are encrypted with a Fernet-compatible key before they reach the
database. The key comes from ``WAREHOUSE2_FIELD_ENCRYPTION_KEY`` outside local
and test environments; locally it is derived from ``WAREHOUSE2_SECRET_KEY`` so
development does not need a second secret.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from cryptography.fernet import Fernet, InvalidToken

if TYPE_CHECKING:  # pragma: no cover - typing only
    from app.core.config import Settings

PREFIX = "enc:v1:"


class FieldCipherError(ValueError):
    """A stored field cannot be decrypted with the configured key."""


class FieldCipher:
    """Encrypt and decrypt single sensitive string fields."""

    prefix = PREFIX

    def __init__(self, key: str | bytes) -> None:
        material = key.encode("ascii") if isinstance(key, str) else key
        try:
            self._fernet = Fernet(material)
        except (TypeError, ValueError) as exc:
            raise FieldCipherError("The field encryption key is not a valid Fernet key.") from exc

    @classmethod
    def from_settings(cls, settings: Settings) -> FieldCipher:
        return cls(settings.field_encryption_key_material)

    def is_encrypted(self, value: str) -> bool:
        return value.startswith(self.prefix)

    def encrypt(self, plaintext: str) -> str:
        token = self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")
        return f"{self.prefix}{token}"

    def decrypt(self, value: str) -> str:
        token = value[len(self.prefix) :] if self.is_encrypted(value) else value
        try:
            return self._fernet.decrypt(token.encode("ascii")).decode("utf-8")
        except (InvalidToken, TypeError, ValueError) as exc:
            raise FieldCipherError("The stored field cannot be decrypted.") from exc
