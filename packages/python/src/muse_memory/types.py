"""muse-memory — types.

Mirrors packages/core/src/types.ts exactly: same field names (camelCase,
matching the store.json format), same kinds, same semantics. Corrections
SUPERSEDE older claims — history is kept, never left active.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Optional

MemoryKind = Literal["fact", "preference", "decision", "person", "group", "observation"]


@dataclass
class Memory:
    """One claim. Field names match the TS interface (and store.json)."""

    id: str
    text: str
    kind: str  # MemoryKind
    containerTag: str
    dateLearned: str  # ISO-8601
    source: str
    confidence: float  # 0..1
    expiresAt: Optional[str]  # ISO-8601; None = never expires
    supersedes: Optional[str]
    supersededBy: Optional[str]
    active: bool
    key: str  # deterministic dedup/contradiction key
    entity: Optional[str] = None  # person/group name for kind person/group
    # Observations only: consolidated, evidence-backed beliefs. New
    # evidence REFINES instead of replacing: proof_count grows and the
    # exact quote is kept in evidence. Absent (None) for other kinds and
    # for memories written before observations existed — always tolerate
    # that when loading a store (see from_dict).
    proof_count: Optional[int] = None
    evidence: Optional[list] = None  # exact quotes, oldest first

    def to_dict(self) -> dict:
        # TS omits `entity` entirely when unset (spread of a falsy value),
        # and proofCount/evidence only exist on observations.
        d = {
            "id": self.id,
            "text": self.text,
            "kind": self.kind,
            "containerTag": self.containerTag,
            "dateLearned": self.dateLearned,
            "source": self.source,
            "confidence": self.confidence,
            "expiresAt": self.expiresAt,
            "supersedes": self.supersedes,
            "supersededBy": self.supersededBy,
            "active": self.active,
            "key": self.key,
        }
        if self.entity:
            d["entity"] = self.entity
        if self.proof_count is not None:
            d["proofCount"] = self.proof_count
        if self.evidence is not None:
            d["evidence"] = list(self.evidence)
        return d

    @classmethod
    def from_dict(cls, d: dict) -> "Memory":
        return cls(
            id=d["id"],
            text=d["text"],
            kind=d["kind"],
            containerTag=d.get("containerTag", "default"),
            dateLearned=d["dateLearned"],
            source=d.get("source", "chat"),
            confidence=d.get("confidence", 0.9),
            expiresAt=d.get("expiresAt"),
            supersedes=d.get("supersedes"),
            supersededBy=d.get("supersededBy"),
            active=d.get("active", True),
            key=d.get("key", ""),
            entity=d.get("entity"),
            # New optional fields: tolerated when absent (older stores and
            # non-observation memories simply have no proof/evidence).
            proof_count=d.get("proofCount", d.get("proof_count")),
            evidence=d.get("evidence"),
        )


@dataclass
class ExtractedClaim:
    text: str
    kind: str  # MemoryKind
    key: str
    confidence: float
    expiresAt: Optional[str] = None
    entity: Optional[str] = None


@dataclass
class Document:
    id: str
    title: str
    content: str
    containerTag: str
    source: str
    dateAdded: str  # ISO-8601

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "title": self.title,
            "content": self.content,
            "containerTag": self.containerTag,
            "source": self.source,
            "dateAdded": self.dateAdded,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Document":
        return cls(
            id=d["id"],
            title=d["title"],
            content=d["content"],
            containerTag=d.get("containerTag", "default"),
            source=d.get("source", "upload"),
            dateAdded=d["dateAdded"],
        )


@dataclass
class DocumentChunk:
    docId: str
    title: str
    text: str
    index: int


@dataclass
class StoreData:
    version: int = 1
    memories: list = field(default_factory=list)  # list[Memory]
    documents: list = field(default_factory=list)  # list[Document]

    def to_dict(self) -> dict:
        return {
            "version": 1,
            "memories": [m.to_dict() for m in self.memories],
            "documents": [d.to_dict() for d in self.documents],
        }

    @classmethod
    def from_dict(cls, d: dict) -> "StoreData":
        return cls(
            version=1,
            memories=[Memory.from_dict(m) for m in d.get("memories", [])],
            documents=[Document.from_dict(x) for x in d.get("documents", [])],
        )


@dataclass
class SearchHit:
    source: str  # "memory" | "document"
    text: str
    score: float
    memory: Optional[Memory] = None
    document: Optional[dict] = None  # {"id", "title", "chunkIndex"}


@dataclass
class Profile:
    containerTag: str
    static: list = field(default_factory=list)  # list[Memory]
    dynamic: list = field(default_factory=list)  # list[Memory]
    people: dict = field(default_factory=dict)  # dict[str, list[Memory]]
    generatedAt: str = ""


@dataclass
class Reflection:
    """Deeper analysis than lookup: connections, risks, open items.

    Mirrors the TS Reflection interface. MemoryEngine.reflect() returns
    this as a plain dict (snake_case keys); this dataclass is the typed
    form — see Reflection.from_dict().
    """

    question: str
    containerTag: str
    summary: str
    connections: list = field(default_factory=list)  # [{from, to, relation}]
    risks: list = field(default_factory=list)  # list[str]
    open_items: list = field(default_factory=list)  # list[Memory]
    based_on: list = field(default_factory=list)  # list[Memory]
    generated_at: str = ""

    def to_dict(self) -> dict:
        return {
            "question": self.question,
            "container_tag": self.containerTag,
            "summary": self.summary,
            "connections": [dict(c) for c in self.connections],
            "risks": list(self.risks),
            "open_items": [m.to_dict() for m in self.open_items],
            "based_on": [m.to_dict() for m in self.based_on],
            "generated_at": self.generated_at,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Reflection":
        def _mems(items):
            return [m if isinstance(m, Memory) else Memory.from_dict(m)
                    for m in items]
        return cls(
            question=d["question"],
            containerTag=d.get("containerTag", d.get("container_tag", "default")),
            summary=d["summary"],
            connections=list(d.get("connections", [])),
            risks=list(d.get("risks", [])),
            open_items=_mems(d.get("openItems", d.get("open_items", []))),
            based_on=_mems(d.get("basedOn", d.get("based_on", []))),
            generated_at=d.get("generatedAt", d.get("generated_at", "")),
        )
