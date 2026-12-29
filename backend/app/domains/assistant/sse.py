"""Incremental Server-Sent Events decoding for provider streams (feature 48).

Provider Chat Completions responses arrive as SSE frames over chunked HTTP
reads. Bytes may split mid-UTF-8-character, mid-line or mid-frame, so the
decoder is incremental and keeps state across :meth:`SSEDecoder.feed` calls.

Parsing is bounded and typed (AST-02): unparseable bytes and oversized
buffers raise :class:`SSEError`, never a resynchronisation guess. Frame
semantics follow the SSE specification: ``\\r\\n``, ``\\n`` and ``\\r`` all end
a line, comment lines (``: ...``) are ignored, ``data:`` values are joined
with ``\\n`` (equivalent to the spec's trailing-newline removal at dispatch),
``event:`` and ``id:`` set their fields, and unknown fields are ignored.
"""

from __future__ import annotations

import codecs
from dataclasses import dataclass

__all__ = ["SSEDecoder", "SSEError", "SSEFrame"]


@dataclass(frozen=True)
class SSEFrame:
    """One dispatched SSE frame.

    ``event`` and ``id`` are ``None`` when the corresponding field was not
    set on the frame. ``data`` is the joined value of every ``data:`` line.
    """

    event: str | None
    data: str
    id: str | None


class SSEError(Exception):
    """The byte stream could not be parsed as SSE (bounded, typed)."""


class SSEDecoder:
    """Incremental SSE frame decoder.

    Feed raw bytes with :meth:`feed` and collect dispatched frames. Call
    :meth:`flush` at end of stream: some providers omit the final blank line,
    so a pending frame is finalised tolerantly instead of being dropped.
    """

    def __init__(self, max_frame_bytes: int = 1_048_576) -> None:
        self._max_frame_bytes = max_frame_bytes
        self._decoder = codecs.getincrementaldecoder("utf-8")()
        self._line_buffer = ""
        self._data_parts: list[str] = []
        self._data_bytes = 0
        self._event: str | None = None
        self._id: str | None = None
        self._frame_pending = False

    def feed(self, data: bytes) -> list[SSEFrame]:
        """Decode ``data`` and return every frame completed by it.

        Raises :class:`SSEError` when the bytes are not valid UTF-8, when the
        unparsed line buffer or a single frame's data exceeds
        ``max_frame_bytes``.
        """

        try:
            text = self._decoder.decode(data)
        except UnicodeDecodeError as exc:
            raise SSEError("SSE stream is not valid UTF-8.") from exc
        self._line_buffer += text
        frames: list[SSEFrame] = []
        for line in self._take_lines(final=False):
            frame = self._process_line(line)
            if frame is not None:
                frames.append(frame)
        if len(self._line_buffer.encode("utf-8")) > self._max_frame_bytes:
            raise SSEError("SSE line exceeds the configured frame size bound.")
        return frames

    def flush(self) -> list[SSEFrame]:
        """Finalise the stream and return the buffered frame, if any.

        Remaining text is treated as a last line (some providers end the
        stream without a trailing line break) and a frame left pending
        without its blank line is dispatched tolerantly.
        """

        frames: list[SSEFrame] = []
        for line in self._take_lines(final=True):
            frame = self._process_line(line)
            if frame is not None:
                frames.append(frame)
        frame = self._dispatch()
        if frame is not None:
            frames.append(frame)
        return frames

    def _take_lines(self, *, final: bool) -> list[str]:
        """Split the line buffer on ``\\r\\n``, ``\\n`` or ``\\r``.

        A trailing ``\\r`` is held back while more bytes may arrive (it may
        be the first half of ``\\r\\n``); at ``final`` it ends the line.
        """

        text = self._line_buffer
        lines: list[str] = []
        start = 0
        index = 0
        length = len(text)
        while index < length:
            char = text[index]
            if char == "\n":
                lines.append(text[start:index])
                index += 1
                start = index
            elif char == "\r":
                if index + 1 < length:
                    lines.append(text[start:index])
                    index += 2 if text[index + 1] == "\n" else 1
                    start = index
                elif final:
                    lines.append(text[start:index])
                    index += 1
                    start = index
                else:
                    break
            else:
                index += 1
        if final and start < length:
            lines.append(text[start:])
            start = length
        self._line_buffer = text[start:]
        return lines

    def _process_line(self, line: str) -> SSEFrame | None:
        if line == "":
            return self._dispatch()
        if line.startswith(":"):
            return None
        if ":" in line:
            field, _, value = line.partition(":")
            if value.startswith(" "):
                value = value[1:]
        else:
            field, value = line, ""
        if field == "data":
            self._data_parts.append(value)
            self._data_bytes += len(value.encode("utf-8")) + 1
            if self._data_bytes > self._max_frame_bytes:
                raise SSEError("SSE frame data exceeds the configured frame size bound.")
            self._frame_pending = True
        elif field == "event":
            self._event = value
            self._frame_pending = True
        elif field == "id" and "\x00" not in value:
            self._id = value
            self._frame_pending = True
        return None

    def _dispatch(self) -> SSEFrame | None:
        if not self._frame_pending:
            return None
        frame = SSEFrame(
            event=self._event,
            data="\n".join(self._data_parts),
            id=self._id,
        )
        self._data_parts = []
        self._data_bytes = 0
        self._event = None
        self._id = None
        self._frame_pending = False
        return frame
