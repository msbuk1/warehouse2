"""Deterministic conservative token estimation (feature 48, AST-11).

Provider usage is authoritative when present. When it is absent, usage is
estimated locally and marked ``estimate``: input from the complete outbound
request payload and output from the received answer and tool-call
fragments. The rule is deliberately simple, deterministic and conservative
(an over-estimate is safe; an under-estimate is not). The text used to
calculate an estimate is never persisted.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

# Conservative approximation: common tokenizers average around four
# characters per token, so dividing by three over-estimates on purpose.
CHARS_PER_TOKEN = 3

# Feature 48 v1 configures no provider output cap, so a reservation carries
# a documented conservative output allowance on top of the input estimate.
OUTPUT_TOKEN_ALLOWANCE = 4096


def estimate_text_tokens(text: str) -> int:
    """Return the conservative token estimate for one piece of text."""

    if not text:
        return 0
    return -(-len(text) // CHARS_PER_TOKEN)


def estimate_request_tokens(payload: Mapping[str, Any]) -> int:
    """Return the conservative input estimate for an outbound request.

    The complete outbound payload counts: fixed instructions, history,
    tool definitions and current tool results. Canonical JSON keeps the
    estimate deterministic across calls with identical content.
    """

    rendered = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return estimate_text_tokens(rendered)


def reservation_tokens(payload: Mapping[str, Any]) -> int:
    """Return the estimated input plus output allowance to reserve."""

    return estimate_request_tokens(payload) + OUTPUT_TOKEN_ALLOWANCE


__all__ = [
    "CHARS_PER_TOKEN",
    "OUTPUT_TOKEN_ALLOWANCE",
    "estimate_request_tokens",
    "estimate_text_tokens",
    "reservation_tokens",
]
