"""Retrieval strategies for hybrid recall.

Mirrors packages/core/src/retrieval.ts: same BM25 (k1=1.5, b=0.75),
same tokenizer, same plug-in point.

Implemented (local, zero config):
  - BM25 keyword search over memories + document chunks (default)
  - temporal filtering + recency weighting (part of the engine's blend)

Pluggable: a strategy is an object with ``name``, an optional
``prepare(query)`` called once per search, and
``score(query_tokens, doc_tokens, ctx)`` returning a float. The engine
sums the scores of all configured strategies. Subclass
:class:`RetrievalStrategy` to plug in a vector or graph leg — bring your
own embedding function (see :class:`VectorStrategy`). No vector or graph
implementation is bundled: local recall stays BM25 + temporal, and the
engine never pretends to do semantic search it cannot do.

``ctx`` is a dict with:
  corpus_size   — number of documents in the scored corpus (for IDF)
  doc_freq      — dict mapping each query term to how many corpus
                  documents contain it
  avg_doc_length — average document length in tokens
  age_days      — recency in days since the document was learned
                  (memories only)
  confidence    — extraction confidence 0..1 (memories only)
"""

from __future__ import annotations

import math
import re
from typing import Callable, Optional


def tokenize(text: str) -> list[str]:
    """Lowercase word tokens longer than 2 chars (same as TS tokenize)."""
    return [
        w for w in re.sub(r"[^a-z0-9\s-]", " ", text.lower()).split()
        if len(w) > 2
    ]


class RetrievalStrategy:
    """Plug-in point for a recall leg. Subclass and override ``score``.

    ``prepare`` is called once per search with the raw query (e.g. to
    embed it); ``score`` is called once per candidate. The engine sums
    the scores of all configured strategies.
    """

    name = "base"

    def prepare(self, query: str) -> None:
        """Called once per search with the raw query. Default: no-op."""

    def score(self, query_tokens: list[str], doc_tokens: list[str],
              ctx: dict) -> float:
        raise NotImplementedError


class Bm25Strategy(RetrievalStrategy):
    """BM25 (k1=1.5, b=0.75) — the keyword leg of recall."""

    name = "bm25"

    def __init__(self, k1: float = 1.5, b: float = 0.75):
        self.k1 = k1
        self.b = b

    def score(self, query_tokens: list[str], doc_tokens: list[str],
              ctx: dict) -> float:
        if not query_tokens or not doc_tokens:
            return 0.0
        tf: dict[str, int] = {}
        for t in doc_tokens:
            tf[t] = tf.get(t, 0) + 1
        doc_len = len(doc_tokens)
        avg = ctx.get("avg_doc_length") or doc_len
        doc_freq = ctx.get("doc_freq") or {}
        corpus_size = ctx.get("corpus_size") or 0
        score = 0.0
        for term in set(query_tokens):
            f = tf.get(term, 0)
            if f == 0:
                continue
            df = doc_freq.get(term, 0)
            idf = math.log(1 + (corpus_size - df + 0.5) / (df + 0.5))
            score += idf * ((f * (self.k1 + 1))
                            / (f + self.k1 * (1 - self.b
                                             + (self.b * doc_len) / avg)))
        return score


def cosine_similarity(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a)
    nb = sum(y * y for y in b)
    if na == 0 or nb == 0:
        return 0.0
    return dot / (math.sqrt(na) * math.sqrt(nb))


class VectorStrategy(RetrievalStrategy):
    """Vector-strategy plug-in point. Bring your own embedding function.

    The strategy embeds the query once per search (``prepare``) and each
    candidate document (cached per search), scoring by cosine
    similarity. No embedding provider is bundled — pass a sync callable
    ``embed(text) -> list[float]``.
    """

    name = "vector"

    def __init__(self, embed: Callable[[str], list[float]]):
        self._embed = embed
        self._query_vec: Optional[list[float]] = None
        self._doc_cache: dict[str, list[float]] = {}

    def prepare(self, query: str) -> None:
        self._query_vec = self._embed(query)
        self._doc_cache.clear()

    def score(self, query_tokens: list[str], doc_tokens: list[str],
              ctx: dict) -> float:
        if not self._query_vec:
            return 0.0
        text = " ".join(doc_tokens)
        vec = self._doc_cache.get(text)
        if vec is None:
            vec = self._embed(text)
            self._doc_cache[text] = vec
        return cosine_similarity(self._query_vec, vec)
