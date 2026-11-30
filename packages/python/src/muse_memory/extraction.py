"""Rule-based claim extraction — no paid model, no network.

Mirrors packages/core/src/extraction.ts exactly: same sentence splitter,
same STOPWORDS, same ordered patterns (first match wins per sentence),
same deterministic contradiction keys, same confidence values, same date
parser and expiry finder.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

from .types import ExtractedClaim

STOPWORDS = frozenset({
    "the", "a", "an", "and", "or", "but", "of", "to", "in", "on", "for", "with",
    "my", "me", "i", "is", "are", "was", "were", "it", "its", "this", "that",
    "please", "just", "very", "really", "also", "than", "then", "so", "as", "at",
    "by", "from", "into", "about", "over", "after", "before", "when", "while",
})

_MONTHS = {
    "january": 0, "february": 1, "march": 2, "april": 3, "may": 4, "june": 5,
    "july": 6, "august": 7, "september": 8, "october": 9, "november": 10,
    "december": 11,
    "jan": 0, "feb": 1, "mar": 2, "apr": 3, "jun": 5, "jul": 6, "aug": 7,
    "sep": 8, "sept": 8, "oct": 9, "nov": 10, "dec": 11,
}

_DAY = timedelta(days=1)


def to_iso(dt: datetime) -> str:
    """Format like JS Date.toISOString(): millis + 'Z'."""
    dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def parse_iso(s: str) -> Optional[datetime]:
    """Parse an ISO-8601 string to an aware UTC datetime, or None."""
    if not isinstance(s, str):
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def split_sentences(text: str) -> list[str]:
    # TS: text.split(/(?<=[.!?])\s+|\n+/), trim, collapse whitespace, len > 1.
    parts = re.split(r"(?<=[.!?])\s+|\n+", text)
    return [
        re.sub(r"\s+", " ", s.strip())
        for s in parts
        if len(re.sub(r"\s+", " ", s.strip())) > 1
    ]


def head_noun(phrase: str) -> str:
    """Head noun of a phrase: last content word, lowercased, singular-ish."""
    words = [
        w for w in re.sub(r"[^a-z0-9\s-]", "", phrase.lower()).split()
        if w and w not in STOPWORDS
    ]
    if not words:
        return "thing"
    head = words[-1]
    if len(head) > 3 and head.endswith("s"):
        head = head[:-1]
    return head


def content_words(phrase: str, n: int = 3) -> str:
    return " ".join(
        [
            w for w in re.sub(r"[^a-z0-9\s-]", "", phrase.lower()).split()
            if w and w not in STOPWORDS
        ][:n]
    )


def _utc_date_rolled(year: int, month0: int, day: int) -> Optional[datetime]:
    """Like JS Date.UTC: out-of-range days roll into the next month."""
    try:
        base = datetime(year, month0 + 1, 1, tzinfo=timezone.utc)
    except ValueError:
        return None
    return base + timedelta(days=day - 1)


def parse_date_expr(expr: str, now: Optional[datetime] = None) -> Optional[str]:
    """Parse a small set of date expressions to ISO. None if unparseable."""
    now = now or datetime.now(timezone.utc)
    s = expr.strip().lower()
    if re.match(r"^\d{4}-\d{2}-\d{2}", s):
        # TS: new Date(s.slice(0, 10) + "T00:00:00.000Z") — strict, no rollover.
        try:
            y, m, d = (int(x) for x in s[:10].split("-"))
            dt = datetime(y, m, d, tzinfo=timezone.utc)
        except ValueError:
            return None
        return to_iso(dt)
    if s == "today":
        return to_iso(now)
    if s == "tomorrow":
        return to_iso(now + _DAY)
    m = re.match(r"^in (\d+) days?$", s)
    if m:
        return to_iso(now + int(m.group(1)) * _DAY)
    if re.match(r"^next week$", s):
        return to_iso(now + 7 * _DAY)
    md = re.match(r"^(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?", s)
    if md and md.group(2) in _MONTHS:
        year = int(md.group(3)) if md.group(3) else now.year
        dt = _utc_date_rolled(year, _MONTHS[md.group(2)], int(md.group(1)))
        return to_iso(dt) if dt else None
    md2 = re.match(r"^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?", s)
    if md2 and md2.group(1) in _MONTHS:
        year = int(md2.group(3)) if md2.group(3) else now.year
        dt = _utc_date_rolled(year, _MONTHS[md2.group(1)], int(md2.group(2)))
        return to_iso(dt) if dt else None
    return None


def find_expiry(sentence: str, now: Optional[datetime] = None) -> Optional[str]:
    """Find a time box ("until X", "valid until X", "by X") in a sentence."""
    now = now or datetime.now(timezone.utc)
    m = re.search(r"(?:valid\s+)?until\s+(.+?)(?:[.,;]|$)", sentence, re.I) or \
        re.search(
            r"\bby\s+(\d{1,2}\s+[a-z]+\s+\d{4}|\d{4}-\d{2}-\d{2}|tomorrow|next week|in \d+ days?)\b",
            sentence, re.I,
        )
    if not m:
        return None
    return parse_date_expr(m.group(1), now)


# Sentinel: distinguishes "pattern did not set expiresAt" (undefined in TS)
# from "pattern set it to None" — mirrors `claim.expiresAt === undefined`.
_UNSET = object()


def _claim(text, kind, key, confidence, expires_at=_UNSET, entity=None):
    c = ExtractedClaim(text=text, kind=kind, key=key, confidence=confidence,
                       entity=entity)
    # Keep the sentinel on the object so extract_claims can tell.
    c._expires_unset = expires_at is _UNSET  # type: ignore[attr-defined]
    c.expiresAt = None if expires_at is _UNSET else expires_at
    return c


def _build_name(m, sentence):
    return _claim(f"Name is {m.group(1).strip().rstrip('.,;')}", "fact", "name", 0.95)


def _build_works_at(m, sentence):
    name = m.group(1).strip()
    return _claim(f"{name} works at {m.group(2).strip()}", "fact",
                  f"employment:{name.lower()}", 0.9, entity=name)


def _build_location(m, sentence):
    return _claim(f"Lives in {m.group(1).strip()}", "fact", "location", 0.9)


def _build_timezone(m, sentence):
    return _claim(f"Timezone is {m.group(1).strip()}", "fact", "timezone", 0.95)


def _build_person(m, sentence):
    name = m.group(1).strip()
    return _claim(f"{name} is the user's {m.group(2).strip()}", "person",
                  f"person:{name.lower()}", 0.9, entity=name)


def _build_prefer(m, sentence):
    obj = m.group(1).strip()
    return _claim(f"Prefers {obj}", "preference",
                  f"preference:{head_noun(obj)}", 0.85)


def _build_dislike(m, sentence):
    obj = m.group(1).strip()
    return _claim(f"Dislikes {obj}", "preference",
                  f"preference:{head_noun(obj)}", 0.85)


def _capitalize_first(raw: str) -> str:
    return raw[0].upper() + raw[1:] if raw and raw[0].islower() else raw


def _build_noticed(m, sentence):
    # "I noticed the deploy fails every Friday" — an observation: evidence
    # for a consolidated belief, refined (not replaced) by new evidence.
    return _claim(_capitalize_first(m.group(1).strip()), "observation",
                  f"observation:{content_words(m.group(1))}", 0.8)


def _build_id_name(m, sentence):
    # Indonesian: "Nama saya Alesha" — facts stay in their original language.
    return _claim(f"Nama adalah {m.group(1).strip().rstrip('.,;')}", "fact",
                  "name", 0.95)


def _build_id_tinggal(m, sentence):
    # Indonesian: "Saya tinggal di Jakarta"
    return _claim(f"Tinggal di {m.group(1).strip()}", "fact", "location", 0.9)


def _build_id_suka(m, sentence):
    # Indonesian: "Saya suka kopi tubruk" / "Aku suka begadang"
    obj = m.group(1).strip()
    return _claim(f"Menyukai {obj}", "preference",
                  f"preference:{head_noun(obj)}", 0.85)


def _build_id_perhatikan(m, sentence):
    # Indonesian: "Saya perhatikan deploy selalu gagal hari Jumat"
    return _claim(_capitalize_first(m.group(1).strip()), "observation",
                  f"observation:{content_words(m.group(1))}", 0.8)


def _build_will(m, sentence):
    return _claim(f"Will {m.group(1).strip()} by {m.group(2).strip()}",
                  "decision", f"decision:{content_words(m.group(1))}", 0.85,
                  expires_at=find_expiry(sentence) or parse_date_expr(m.group(2).strip()))


def _build_decided(m, sentence):
    return _claim(f"Decided: {m.group(1).strip()}", "decision",
                  f"decision:{content_words(m.group(1))}", 0.85)


def _build_use(m, sentence):
    if m.group(2):
        text = f"Uses {m.group(1).strip()} for {m.group(2).strip()}"
    else:
        text = f"Uses {m.group(1).strip()}"
    return _claim(text, "fact", f"tool:{head_noun(m.group(1))}", 0.8)


def _build_remember(m, sentence):
    raw = m.group(1).strip()
    text = raw[0].upper() + raw[1:] if raw and raw[0].islower() else raw
    return _claim(text, "fact", f"fact:{content_words(m.group(1))}", 0.8,
                  expires_at=find_expiry(sentence))


def _build_my_is(m, sentence):
    key = m.group(1)
    text = f"{key[0].upper() + key[1:]} is {m.group(2).strip()}"
    return _claim(text, "fact", key.lower(), 0.9)


# Ordered patterns — first match wins per sentence. Flags mirror the TS
# regexes exactly (name/works-at/person/my-is are case-sensitive, the rest /i).
_PATTERNS: list[tuple[re.Pattern, Callable]] = [
    (re.compile(r"\bmy name is\s+([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,3})"), _build_name),
    (re.compile(r"\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+works at\s+([^.,;]+)"), _build_works_at),
    (re.compile(r"\b(?:i live in|i'm based in|i am based in)\s+([^.,;]+)", re.I), _build_location),
    (re.compile(r"\bmy timezone is\s+([A-Za-z/_+-]+)", re.I), _build_timezone),
    (re.compile(r"\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+is my\s+([a-z][\w-]*(?:\s+[a-z][\w-]*){0,2})"), _build_person),
    (re.compile(r"\bi\s+(?:prefer|love|like|enjoy)\s+([^.,;]+)", re.I), _build_prefer),
    (re.compile(r"\bi\s+(?:don't|do not|dont|hate|dislike)\s+(?:like\s+|love\s+)?([^.,;]+)", re.I), _build_dislike),
    (re.compile(r"\bi\s+(?:noticed|observed)(?:\s+that)?\s+([^.,;]+)", re.I), _build_noticed),
    (re.compile(r"\bnama saya (?:adalah\s+)?([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,3})", re.I), _build_id_name),
    (re.compile(r"\bsaya tinggal di\s+([^.,;]+)", re.I), _build_id_tinggal),
    (re.compile(r"\b(?:saya|aku)\s+(?:suka|senang|gemar)\s+([^.,;]+)", re.I), _build_id_suka),
    (re.compile(r"\bsaya perhatikan (?:bahwa\s+)?([^.,;]+)", re.I), _build_id_perhatikan),
    (re.compile(r"\bi will\s+([^.,;]+?)\s+by\s+(.+)$", re.I), _build_will),
    (re.compile(r"\b(?:we\s+)?(?:decided|agreed)(?:\s+to|\s+that)?\s+([^.,;]+)", re.I), _build_decided),
    (re.compile(r"\bi use\s+([^.,;]+?)(?:\s+for\s+([^.,;]+))?$", re.I), _build_use),
    (re.compile(r"\bremember (?:that\s+)?([^.,;]+)", re.I), _build_remember),
    (re.compile(r"\bmy\s+([a-z][\w-]*)\s+is\s+([^.,;]+)", re.I), _build_my_is),
]


def extract_claims(
    text: str,
    now: Optional[datetime] = None,
    llm_extract: Optional[Callable[[str], list[ExtractedClaim]]] = None,
) -> list[ExtractedClaim]:
    """Extract claims from free text. Rule-based; deterministic.

    If `llm_extract` is supplied, its claims are merged in and win ties
    (higher confidence) — same as the TS `llmExtract` hook. Best-effort:
    a failing hook never loses the rule-based claims.
    """
    now = now or datetime.now(timezone.utc)
    claims: list[ExtractedClaim] = []
    for sentence in split_sentences(text):
        for pattern, build in _PATTERNS:
            m = pattern.search(sentence)
            if not m:
                continue
            claim = build(m, sentence)
            if claim is not None:
                # Attach a time box found anywhere in the sentence, if the
                # pattern did not already set one.
                if getattr(claim, "_expires_unset", True):
                    claim.expiresAt = find_expiry(sentence, now)
                claims.append(claim)
            break  # first matching pattern wins per sentence
    if llm_extract is not None:
        try:
            extra = llm_extract(text)
            for c in extra:
                dup = next((k for k in claims if k.key == c.key), None)
                if dup is None or (c.confidence or 0) > dup.confidence:
                    if dup is not None:
                        claims.remove(dup)
                    claims.append(c)
        except Exception:
            pass
    return claims
