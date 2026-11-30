"""muse-memory — Memory & context engine for AI agents.

Public API mirrors @muse-memory/core and the JS SDK (local mode):

    from muse_memory import MuseMemory, MemoryEngine, LocalFileAdapter
    from muse_memory import extract_claims, parse_date_expr
    from muse_memory import with_memory  # wrap an OpenAI-compatible client
"""

from .client import MuseMemory
from .defense import SecretDetectedError, SecretFinding, apply_defense, scan_for_secrets
from .engine import MemoryEngine, chunk_document, overlap_score, tokenize
from .extraction import (
    extract_claims,
    find_expiry,
    head_noun,
    parse_date_expr,
    split_sentences,
)
from .llm import with_memory
from .retrieval import (
    Bm25Strategy,
    RetrievalStrategy,
    VectorStrategy,
    cosine_similarity,
)
from .storage import LocalFileAdapter, empty_store
from .types import (
    Document,
    DocumentChunk,
    ExtractedClaim,
    Memory,
    Profile,
    Reflection,
    SearchHit,
    StoreData,
)

__all__ = [
    "MuseMemory",
    "MemoryEngine",
    "LocalFileAdapter",
    "empty_store",
    "chunk_document",
    "overlap_score",
    "tokenize",
    "extract_claims",
    "find_expiry",
    "head_noun",
    "parse_date_expr",
    "split_sentences",
    "Document",
    "DocumentChunk",
    "ExtractedClaim",
    "Memory",
    "Profile",
    "Reflection",
    "SearchHit",
    "StoreData",
    # Defense (default policy "block"; secrets are never stored/logged).
    "SecretDetectedError",
    "SecretFinding",
    "apply_defense",
    "scan_for_secrets",
    # Retrieval: BM25 is the bundled leg; subclass RetrievalStrategy
    # (e.g. VectorStrategy + your own embed fn) to plug in more.
    "Bm25Strategy",
    "RetrievalStrategy",
    "VectorStrategy",
    "cosine_similarity",
    # LLM wrapper (OpenAI-compatible clients).
    "with_memory",
]

__version__ = "0.2.0"
