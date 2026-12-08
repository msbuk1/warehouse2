"""Content-addressed attachment file storage (X-31).

Files live under a configured root at ``ab/cd/<sha256>``. Uploads stream to
a temporary file inside the root while the SHA-256 is computed and the size
limit enforced; the temp file then moves into place atomically with
``os.replace``. If the content-addressed target already exists the temp file
is discarded, so the same file is stored once no matter how many records
link to it. The root may be a local volume or a mounted share (UNC).
"""

from __future__ import annotations

import hashlib
import os
import re
import tempfile
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from app.core.errors import UnprocessableError

_CHUNK_SIZE = 64 * 1024
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

# Extension -> the one declared content type it must agree with. Executables
# and archives are absent on purpose (X-31): they are rejected.
ALLOWED_MIME_BY_EXTENSION: dict[str, str] = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".csv": "text/csv",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


@dataclass(frozen=True)
class StoredFile:
    """Outcome of streaming an upload into the store."""

    sha256: str
    byte_size: int


def sanitise_filename(raw: str | None) -> str:
    """Reduce an uploaded name to a safe display and download name.

    Basename only (both separator spellings), control characters removed,
    capped at 255 characters, ``"file"`` when nothing usable remains.
    """

    name = (raw or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(char for char in name if unicodedata.category(char) != "Cc")
    name = name.strip().strip(".")
    if not name:
        return "file"
    if len(name) > 255:
        suffix = Path(name).suffix
        name = name[: 255 - len(suffix)] + suffix if suffix and len(suffix) < 255 else name[:255]
    return name or "file"


def validate_file_type(filename: str, content_type: str | None) -> str:
    """Return the stored MIME type or reject the upload with 422.

    The filename extension and the declared content type must agree with a
    single allowlisted mapping. Bytes are not sniffed beyond that.
    """

    extension = Path(filename).suffix.lower()
    declared = (content_type or "").split(";", 1)[0].strip().lower()
    expected = ALLOWED_MIME_BY_EXTENSION.get(extension)
    if expected is None:
        allowed = ", ".join(sorted(ALLOWED_MIME_BY_EXTENSION))
        raise UnprocessableError(
            f"Attachment file type {extension or '(none)'!r} is not allowed. "
            f"Allowed extensions: {allowed}."
        )
    if declared != expected:
        raise UnprocessableError(
            f"Attachment content type {declared or '(none)'!r} does not match "
            f"extension {extension!r} (expected {expected!r})."
        )
    return expected


class AttachmentStorage:
    """Hash-tree file store rooted at a configured directory."""

    def __init__(self, root: str | Path) -> None:
        self._root = Path(root)

    @property
    def root(self) -> Path:
        return self._root

    def path_for(self, sha256: str) -> Path:
        """Return the content-addressed path for a hash."""

        return self._root / sha256[:2] / sha256[2:4] / sha256

    def exists(self, sha256: str) -> bool:
        return self.path_for(sha256).is_file()

    def read(self, sha256: str) -> bytes:
        """Return the stored bytes; raises ``FileNotFoundError`` if absent."""

        return self.path_for(sha256).read_bytes()

    def verify(self, sha256: str, byte_size: int) -> bool:
        """Recompute size and hash from disk; false when missing or corrupt."""

        path = self.path_for(sha256)
        if not path.is_file():
            return False
        digest = hashlib.sha256()
        total = 0
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(_CHUNK_SIZE), b""):
                total += len(chunk)
                digest.update(chunk)
        return total == byte_size and digest.hexdigest() == sha256

    def delete_orphan(self, sha256: str) -> bool:
        """Remove one content-addressed file; true when a file was removed."""

        try:
            self.path_for(sha256).unlink()
        except FileNotFoundError:
            return False
        return True

    def iter_hashes(self) -> Iterator[str]:
        """Yield every hash-shaped file in the ``ab/cd/<hash>`` tree."""

        if not self._root.is_dir():
            return
        for path in sorted(self._root.rglob("*")):
            if not path.is_file():
                continue
            parts = path.relative_to(self._root).parts
            if len(parts) != 3:
                continue
            prefix, middle, name = parts
            if (
                len(prefix) == 2
                and len(middle) == 2
                and _SHA256_RE.match(name)
                and name[:2] == prefix
                and name[2:4] == middle
            ):
                yield name

    def store_stream(self, stream: BinaryIO, *, max_bytes: int) -> StoredFile:
        """Stream an upload to a temp file, hash it, and move it into place.

        The size limit is enforced during streaming: when it is exceeded the
        temp file is deleted and the upload is rejected with 422. An empty
        file is rejected the same way. When the target already exists the
        temp file is discarded (the same file is stored once).
        """

        tmp_dir = self._root / ".tmp"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        total = 0
        temp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb", dir=tmp_dir, prefix="upload-", delete=False
            ) as temp:
                temp_path = Path(temp.name)
                while True:
                    chunk = stream.read(_CHUNK_SIZE)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise UnprocessableError(
                            f"Attachment exceeds the maximum size of {max_bytes} bytes."
                        )
                    digest.update(chunk)
                    temp.write(chunk)
            if total == 0:
                raise UnprocessableError("Attachment file is empty.")
            sha256 = digest.hexdigest()
            target = self.path_for(sha256)
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                temp_path.unlink(missing_ok=True)
            else:
                os.replace(temp_path, target)
            return StoredFile(sha256=sha256, byte_size=total)
        except BaseException:
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)
            raise
