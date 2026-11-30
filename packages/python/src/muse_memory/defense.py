"""Memory defense — secret scanning for every retain.

Mirrors packages/core/src/defense.ts exactly: same patterns, same
policies, same error wording.

Muse never logs secrets, so the engine enforces that by default: every
add()/add_document() passes through here BEFORE anything reaches storage.
Default policy is "block": an item containing a high-confidence secret is
refused outright (nothing is stored, nothing is logged — not even the
secret itself). "redact" replaces matches with [REDACTED] and stores the
rest. "off" disables the scan (per-bank opt-out; not recommended).

Scope is deliberately SECRETS only (keys, tokens, passwords, seed
phrases, private keys). Ordinary PII the user may legitimately want
remembered — their own email, phone, wallet address — is NOT blocked.

Findings carry kinds + positions only, NEVER the secret value.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

DefenseMode = Literal["block", "redact", "off"]


@dataclass
class SecretFinding:
    """What kind of secret, and where — never the value itself."""

    kind: str
    index: int
    length: int


# Mirrors SECRET_PATTERNS in defense.ts, in the same order.
_SECRET_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("private-key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("api-key", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}")),
    ("api-key", re.compile(r"\bghp_[A-Za-z0-9]{20,}")),
    ("api-key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("api-key", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}")),
    ("api-key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("api-key", re.compile(
        r"\bapi[_-]?key\s*[:=]\s*['\"]?[A-Za-z0-9_\-.]{16,}['\"]?", re.I)),
    ("token", re.compile(
        r"\b(?:auth[_-]?)?token\s*[:=]\s*['\"]?[A-Za-z0-9_\-.]{16,}['\"]?", re.I)),
    ("token", re.compile(r"\bBearer\s+[A-Za-z0-9_\-.]{16,}")),
    ("password", re.compile(r"\bpassw(?:or)?d\s*[:=]\s*\S{4,}", re.I)),
    ("private-key", re.compile(r"\b0x[0-9a-fA-F]{64}\b")),
    # Seed / recovery phrase: keyword-anchored 12- or 24-word sequences.
    ("seed-phrase", re.compile(
        r"\b(?:seed(?:\s+phrase)?|mnemonic|recovery\s+phrase)\b[^.\n]{0,80}?"
        r"((?:[a-z]{3,8}\s+){11}[a-z]{3,8}|(?:[a-z]{3,8}\s+){23}[a-z]{3,8})",
        re.I)),
]


def scan_for_secrets(text: str) -> list[SecretFinding]:
    """Scan text for secrets. Returns findings (kinds + positions, never values)."""
    findings: list[SecretFinding] = []
    for kind, pattern in _SECRET_PATTERNS:
        for m in pattern.finditer(text):
            findings.append(SecretFinding(kind=kind, index=m.start(),
                                          length=len(m.group(0))))
    return findings


class SecretDetectedError(Exception):
    """Raised by apply_defense in "block" mode. `kinds` only — never values."""

    def __init__(self, kinds):
        kinds = list(dict.fromkeys(kinds))  # dedup, keep order (TS: Set)
        super().__init__(
            "Memory defense blocked this item: it contains "
            f"{', '.join(kinds)}. "
            "Secrets are never stored. Remove the secret and try again."
        )
        self.name = "SecretDetectedError"
        self.kinds = kinds


def apply_defense(text: str, mode: str = "block") -> dict:
    """Apply the defense policy to text about to be retained.

    Returns {"action": "blocked" | "redacted" | "allowed",
             "text": <possibly redacted text>,
             "kinds": [secret kinds found]}.
    In "block" mode a secret raises SecretDetectedError instead of
    returning (there is no "blocked" return — the item is refused).
    Default mode is "block".
    """
    if mode == "off":
        return {"action": "allowed", "text": text, "kinds": []}
    findings = scan_for_secrets(text)
    if not findings:
        return {"action": "allowed", "text": text, "kinds": []}
    kinds = [f.kind for f in findings]
    if mode == "block":
        raise SecretDetectedError(kinds)
    # redact: replace matches (from the end so offsets stay valid).
    out = text
    for f in sorted(findings, key=lambda x: x.index, reverse=True):
        out = out[:f.index] + "[REDACTED]" + out[f.index + f.length:]
    return {"action": "redacted", "text": out, "kinds": kinds}
