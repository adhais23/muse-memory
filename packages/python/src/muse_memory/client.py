"""muse-memory Python SDK — one client for local use.

    from muse_memory import MuseMemory

    mem = MuseMemory()                     # local, ~/.muse-memory
    mem = MuseMemory(dir="./.memory")      # local, custom dir

Mirrors packages/js/src/index.ts (local mode only — no baseUrl/remote mode
in this SDK; all calls go to the local MemoryEngine).
"""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from .engine import MemoryEngine
from .storage import LocalFileAdapter
from .types import Document, Memory, Profile, SearchHit


class MuseMemory:
    """Local-mode client: add/profile/search hide all the internals."""

    def __init__(self, dir: Optional[str | Path] = None, adapter=None,
                 defense: str = "block", now=None):
        if adapter is None:
            adapter = LocalFileAdapter(dir)
        self.engine = MemoryEngine(adapter, now=now, defense=defense)

    def add(
        self,
        content: str,
        containerTag: str = "default",
        source: str = "chat",
        kind: Optional[str] = None,
        key: Optional[str] = None,
        expiresAt: Optional[str] = None,
        confidence: Optional[float] = None,
        entity: Optional[str] = None,
        defense: Optional[str] = None,
        quote: Optional[str] = None,
    ) -> list[Memory]:
        """Learn from text: extract facts/preferences/decisions, store them."""
        return self.engine.add(
            content,
            containerTag=containerTag,
            source=source,
            kind=kind,
            key=key,
            expiresAt=expiresAt,
            confidence=confidence,
            entity=entity,
            defense=defense,
            quote=quote,
        )

    def retain(
        self,
        content: str,
        containerTag: str = "default",
        source: str = "chat",
        kind: Optional[str] = None,
        key: Optional[str] = None,
        expiresAt: Optional[str] = None,
        confidence: Optional[float] = None,
        entity: Optional[str] = None,
        defense: Optional[str] = None,
        quote: Optional[str] = None,
    ) -> list[Memory]:
        """Primary verb — retain information (alias of add)."""
        return self.add(
            content,
            containerTag=containerTag,
            source=source,
            kind=kind,
            key=key,
            expiresAt=expiresAt,
            confidence=confidence,
            entity=entity,
            defense=defense,
            quote=quote,
        )

    def recall(
        self,
        query: str,
        containerTag: Optional[str] = None,
        limit: int = 10,
        include_inactive: bool = False,
    ) -> list[SearchHit]:
        """Primary verb — recall stored information (alias of search)."""
        return self.search(
            query,
            containerTag=containerTag,
            limit=limit,
            include_inactive=include_inactive,
        )

    def reflect(self, question: str, container_tag: str = "default") -> dict:
        """Reflect: connections, risks and open items for a question."""
        return self.engine.reflect(question, container_tag)

    def pages(self, container_tag: str = "default") -> dict[str, str]:
        """The store as living markdown: MEMORY.md + one page per person."""
        return self.engine.pages(container_tag)

    def export_pages(self, dir, container_tag: str = "default") -> list[str]:
        """Write pages() to disk as ordinary .md files."""
        return self.engine.export_pages(dir, container_tag)

    def banks(self) -> list[str]:
        """All banks (containerTags) present in this store, sorted."""
        return self.engine.banks()

    def profile(self, containerTag: str = "default") -> Profile:
        """Static facts + dynamic recent context, one call."""
        return self.engine.profile(containerTag)

    def search(
        self,
        query: str,
        containerTag: Optional[str] = None,
        limit: int = 10,
        include_inactive: bool = False,
    ) -> list[SearchHit]:
        """Hybrid search: memory facts + document chunks, ranked in one list."""
        return self.engine.search(
            query,
            containerTag=containerTag,
            limit=limit,
            include_inactive=include_inactive,
        )

    def list(
        self,
        containerTag: Optional[str] = None,
        kind: Optional[str] = None,
        active_only: bool = False,
    ) -> list[Memory]:
        """List memories, optionally filtered."""
        return self.engine.list(
            containerTag=containerTag, kind=kind, active_only=active_only
        )

    def forget(self, id: str) -> bool:
        """Hard-delete a memory by id."""
        return self.engine.forget(id)

    def expire(self) -> int:
        """Expire time-boxed facts now. Returns the count expired."""
        return self.engine.expire()

    def history(self, id: str) -> list[Memory]:
        """What replaced what: the supersede chain for a memory id."""
        return self.engine.history(id)

    def add_document(
        self,
        title: str,
        content: str,
        containerTag: str = "default",
        source: str = "upload",
        defense: Optional[str] = None,
    ) -> dict:
        """Add a document for RAG. Returns {"id", "title"} like the JS SDK."""
        doc: Document = self.engine.add_document(
            title, content, containerTag=containerTag, source=source,
            defense=defense,
        )
        return {"id": doc.id, "title": doc.title}
