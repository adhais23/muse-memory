"""MemoryEngine — the core of muse-memory.

Mirrors packages/core/src/engine.ts:

- kinds: fact | preference | decision | person | group | observation
- every memory: text, kind, containerTag (= bank id), dateLearned,
  source, confidence, optional expiresAt, supersede chain, active flag
- corrections SUPERSEDE: a newer claim with the same containerTag + key
  deactivates the old one; the chain is kept (history()).
- observations REFINE instead of replacing: new evidence strengthens
  the belief (proof_count++, quote kept in evidence).
- time-boxed facts expire automatically (sweep on every read path).
  Decisions are EXEMPT: a deadline passing makes a commitment overdue
  (surfaced by reflect()), it does not erase the commitment.
- profile(): static facts + dynamic recent context in one call.
- search()/recall(): hybrid recall — BM25 keyword (+ any plugged-in
  strategies) over memory facts + document RAG chunks, blended with
  confidence and recency, in one ranked list. Vector/graph legs plug in
  via RetrievalStrategy (not bundled locally).
- reflect(): deeper analysis — connections, risks, open items.
- pages(): the store as living markdown (MEMORY.md shape), exportable.
- memory defense: every retain is scanned for secrets first (default
  policy "block"). Secrets are never stored and never logged.
- banks are strictly isolated: a search in one bank never sees another.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from .defense import apply_defense
from .extraction import extract_claims, parse_iso, to_iso
from .retrieval import Bm25Strategy, tokenize
from .storage import LocalFileAdapter
from .types import Document, DocumentChunk, Memory, Profile, Reflection, SearchHit, StoreData

__all__ = [
    "MemoryEngine", "chunk_document", "overlap_score", "tokenize",
    "RECENT_MS",
]

RECENT_MS = 7 * 24 * 60 * 60 * 1000  # 7 days = "dynamic" window


def _new_id(prefix: str) -> str:
    # TS: `mem_${randomUUID().replace(/-/g, "").slice(0, 20)}`
    return f"{prefix}_{uuid.uuid4().hex[:20]}"


def overlap_score(query_tokens: list[str], text_tokens: list[str]) -> float:
    """Legacy overlap scorer, kept for compatibility.

    search() no longer uses it — recall is BM25 now (see retrieval.py).
    """
    if not query_tokens:
        return 0
    unique_query = set(query_tokens)
    text_set = set(text_tokens)
    hits = sum(1 for t in unique_query if t in text_set)
    return hits / len(unique_query)


def chunk_document(doc: Document) -> list[DocumentChunk]:
    paras = [p for p in (p.strip() for p in re.split(r"\n\s*\n", doc.content)) if p]
    chunks = paras if paras else [doc.content.strip()]
    return [
        DocumentChunk(docId=doc.id, title=doc.title, text=text, index=i)
        for i, text in enumerate(chunks)
    ]


class MemoryEngine:
    """Synchronous mirror of the TS MemoryEngine.

    `now` may be a callable returning a datetime, or a fixed datetime
    (handy for tests); defaults to the current UTC time.
    `defense` is the memory-defense policy: "block" (default), "redact"
    or "off". `strategies` are the retrieval legs (default: BM25).
    """

    def __init__(self, storage=None, now=None, llm_extract=None,
                 defense: str = "block", strategies=None):
        self.storage = storage if storage is not None else LocalFileAdapter()
        self._now = now
        self._llm_extract = llm_extract
        self._defense = defense
        self._strategies = list(strategies) if strategies is not None \
            else [Bm25Strategy()]

    def _now_dt(self) -> datetime:
        if self._now is None:
            return datetime.now(timezone.utc)
        if isinstance(self._now, datetime):
            dt = self._now
        else:
            dt = self._now()
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)

    def _now_iso(self) -> str:
        return to_iso(self._now_dt())

    def _sweep_expired(self, data: StoreData) -> int:
        """Mark every memory past its expiresAt inactive. Returns the count.

        Decisions are EXEMPT: a deadline passing makes a commitment
        overdue (surfaced by reflect()), it does not erase it.
        """
        now_iso = self._now_iso()
        n = 0
        for m in data.memories:
            if m.active and m.kind != "decision" and m.expiresAt:
                expired = False
                exp_dt, now_dt = parse_iso(m.expiresAt), parse_iso(now_iso)
                if exp_dt is not None and now_dt is not None:
                    expired = exp_dt <= now_dt
                else:
                    expired = m.expiresAt <= now_iso
                if expired:
                    m.active = False
                    n += 1
        return n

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
        """Add content: extract claims (or store verbatim with explicit kind).

        Defense runs FIRST: secrets never reach extraction or storage.
        `defense` overrides the engine policy for this call; `quote` is
        the exact quote backing an observation (stored in evidence).
        """
        mode = defense if defense is not None else self._defense
        safe = apply_defense(content, mode)
        content = safe["text"]
        data = self.storage.load()
        self._sweep_expired(data)
        tag = containerTag if containerTag is not None else "default"
        source = source if source is not None else "chat"
        date_learned = self._now_iso()
        created: list[Memory] = []

        def store(claim: dict) -> Memory:
            # Observations REFINE: same bank + key → strengthen, don't replace.
            if claim["kind"] == "observation":
                existing = next(
                    (m for m in data.memories
                     if m.active and m.containerTag == tag
                     and m.key == claim["key"]),
                    None,
                )
                if existing is not None:
                    existing.proof_count = (existing.proof_count or 1) + 1
                    existing.evidence = list(existing.evidence or []) \
                        + [claim["text"]]
                    existing.text = claim["text"]
                    existing.confidence = min(0.99, existing.confidence + 0.05)
                    created.append(existing)
                    return existing
            # Corrections SUPERSEDE: same bank + key → deactivate the old claim.
            prev = next(
                (m for m in data.memories
                 if m.active and m.containerTag == tag and m.key == claim["key"]),
                None,
            )
            is_obs = claim["kind"] == "observation"
            mem = Memory(
                id=_new_id("mem"),
                text=claim["text"],
                kind=claim["kind"],
                containerTag=tag,
                dateLearned=date_learned,
                source=source,
                confidence=claim["confidence"],
                # TS: claim.expiresAt ?? input.expiresAt ?? null (the caller
                # already folded input.expiresAt into claim["expiresAt").
                expiresAt=claim.get("expiresAt"),
                supersedes=prev.id if prev else None,
                supersededBy=None,
                active=True,
                key=claim["key"],
                entity=claim.get("entity") or None,
                proof_count=1 if is_obs else None,
                evidence=([quote] if quote else [claim["text"]])
                if is_obs else None,
            )
            if prev is not None:
                prev.active = False
                prev.supersededBy = mem.id
            data.memories.append(mem)
            created.append(mem)
            return mem

        if kind is not None:
            store({
                "text": content.strip(),
                "kind": kind,
                "key": key if key is not None else
                    f"explicit:{kind}:{'-'.join(tokenize(content)[:3])}",
                "confidence": confidence if confidence is not None else 0.9,
                "expiresAt": expiresAt if expiresAt is not None else None,
                "entity": entity,
            })
        else:
            claims = extract_claims(content, now=self._now_dt(),
                                    llm_extract=self._llm_extract)
            for c in claims:
                store({
                    "text": c.text,
                    "kind": c.kind,
                    "key": key if key is not None else c.key,
                    "confidence": confidence if confidence is not None else c.confidence,
                    "expiresAt": c.expiresAt if c.expiresAt is not None else (expiresAt if expiresAt is not None else None),
                    "entity": c.entity if c.entity is not None else entity,
                })
        self.storage.save(data)
        return created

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
        """Primary client verb — retain information to store it.

        Alias of add(). The learning loop lives here: a retained
        correction supersedes the old fact, and the supersede chain
        keeps the evidence.
        """
        return self.add(
            content, containerTag=containerTag, source=source, kind=kind,
            key=key, expiresAt=expiresAt, confidence=confidence,
            entity=entity, defense=defense, quote=quote,
        )

    def recall(
        self,
        query: str,
        containerTag: Optional[str] = None,
        limit: int = 10,
        include_inactive: bool = False,
    ) -> list[SearchHit]:
        """Primary client verb — recall stored information to answer questions.

        Alias of search().
        """
        return self.search(query, containerTag=containerTag, limit=limit,
                           include_inactive=include_inactive)

    def add_document(
        self,
        title: str,
        content: str,
        containerTag: str = "default",
        source: str = "upload",
        defense: Optional[str] = None,
    ) -> Document:
        """Add a document for RAG (chunked into paragraphs at query time).

        Defense runs FIRST, same as add().
        """
        mode = defense if defense is not None else self._defense
        safe = apply_defense(content, mode)
        data = self.storage.load()
        doc = Document(
            id=_new_id("doc"),
            title=title,
            content=safe["text"],
            containerTag=containerTag if containerTag is not None else "default",
            source=source if source is not None else "upload",
            dateAdded=self._now_iso(),
        )
        data.documents.append(doc)
        self.storage.save(data)
        return doc

    def profile(self, containerTag: str = "default") -> Profile:
        """Static facts + dynamic recent context, one call."""
        data = self.storage.load()
        self._sweep_expired(data)
        self.storage.save(data)
        now_ms = self._now_dt().timestamp() * 1000
        active = [m for m in data.memories
                  if m.active and m.containerTag == containerTag]

        def is_recent(m: Memory) -> bool:
            learned = parse_iso(m.dateLearned)
            if learned is None:
                return False
            return now_ms - learned.timestamp() * 1000 < RECENT_MS

        stat = [m for m in active
                if (m.kind in ("fact", "preference", "observation"))
                and not is_recent(m)]
        dyn = [m for m in active
               if m.kind == "decision" or is_recent(m)]
        # Deduplicate: a memory is either static or dynamic, never both.
        stat_ids = {m.id for m in stat}
        dynamic = [m for m in dyn if m.id not in stat_ids]
        people: dict[str, list[Memory]] = {}
        for m in active:
            if m.kind in ("person", "group") and m.entity:
                people.setdefault(m.entity, []).append(m)
        return Profile(
            containerTag=containerTag,
            static=stat,
            dynamic=dynamic,
            people=people,
            generatedAt=self._now_iso(),
        )

    def search(
        self,
        query: str,
        containerTag: Optional[str] = None,
        limit: int = 10,
        include_inactive: bool = False,
    ) -> list[SearchHit]:
        """Hybrid recall: BM25 keyword (+ any plugged-in strategies) over
        memory facts + document chunks, blended with confidence and
        recency, one ranked list. Banks are strictly isolated: a search
        in one bank never sees another.
        """
        data = self.storage.load()
        self._sweep_expired(data)
        tag = containerTag
        limit = limit if limit is not None else 10
        q_tokens = tokenize(query)
        now_ms = self._now_dt().timestamp() * 1000

        cands: list[dict] = []
        for m in data.memories:
            if not include_inactive and not m.active:
                continue
            if tag and m.containerTag != tag:
                continue
            learned = parse_iso(m.dateLearned)
            age_days = ((now_ms - learned.timestamp() * 1000) / 86400000
                        if learned is not None else 0)
            cands.append({
                "kind": "memory",
                "text": m.text,
                "tokens": tokenize(m.text),
                "memory": m,
                "confidence": m.confidence,
                "age_days": age_days,
            })
        for doc in data.documents:
            if tag and doc.containerTag != tag:
                continue
            for chunk in chunk_document(doc):
                cands.append({
                    "kind": "document",
                    "text": chunk.text,
                    "tokens": tokenize(chunk.text),
                    "document": {"id": doc.id, "title": doc.title,
                                 "chunkIndex": chunk.index},
                })
        if not cands or not q_tokens:
            return []

        # Corpus stats for BM25 (IDF + length normalization).
        doc_freq: dict[str, int] = {}
        total_len = 0
        for c in cands:
            total_len += len(c["tokens"])
            for t in set(c["tokens"]):
                doc_freq[t] = doc_freq.get(t, 0) + 1
        ctx_base = {
            "corpus_size": len(cands),
            "doc_freq": doc_freq,
            "avg_doc_length": total_len / len(cands),
        }
        for s in self._strategies:
            prepare = getattr(s, "prepare", None)
            if callable(prepare):
                prepare(query)

        hits: list[SearchHit] = []
        for c in cands:
            strat_score = 0.0
            for s in self._strategies:
                strat_score += s.score(q_tokens, c["tokens"], {
                    **ctx_base,
                    "age_days": c.get("age_days"),
                    "confidence": c.get("confidence"),
                })
            if strat_score <= 0:
                continue
            if c["kind"] == "memory":
                recency = max(0.3, 1 - (c.get("age_days") or 0) / 365)
                score = (strat_score * 0.7
                         + (c.get("confidence") or 0.5) * 0.2
                         + recency * 0.1)
            else:
                score = strat_score * 0.7 + 0.1
            hits.append(SearchHit(
                source=c["kind"], text=c["text"], score=score,
                memory=c.get("memory"),
                document=c.get("document"),
            ))
        hits.sort(key=lambda h: h.score, reverse=True)
        return hits[:limit]

    def reflect(self, question: str, container_tag: str = "default") -> dict:
        """Reflect: deeper analysis than lookup. Finds connections between
        memories (shared entity/topic), surfaces risks (overdue decisions,
        facts expiring soon, changed minds) and open commitments.

        Returns a dict with keys: question, container_tag, summary,
        connections, risks, open_items, based_on, generated_at.
        """
        data = self.storage.load()
        self._sweep_expired(data)
        now_ms = self._now_dt().timestamp() * 1000
        based_on = [h.memory for h in
                    self.search(question, containerTag=container_tag, limit=20)
                    if h.memory is not None]
        bank = [m for m in data.memories
                if m.active and m.containerTag == container_tag]

        # Connections: shared entity, or 2+ shared content tokens.
        connections: list[dict] = []
        seen: set[str] = set()
        for i in range(len(based_on)):
            for j in range(i + 1, len(based_on)):
                a, b = based_on[i], based_on[j]
                pair_key = "|".join(sorted([a.id, b.id]))
                if pair_key in seen:
                    continue
                if a.entity and a.entity == b.entity:
                    seen.add(pair_key)
                    connections.append({
                        "from": a.text,
                        "to": b.text,
                        "relation": f"same person/group: {a.entity}",
                    })
                    continue
                a_tokens = list(dict.fromkeys(tokenize(a.text)))
                b_tokens = set(tokenize(b.text))
                shared = [t for t in a_tokens if t in b_tokens]
                if len(shared) >= 2:
                    seen.add(pair_key)
                    connections.append({
                        "from": a.text,
                        "to": b.text,
                        "relation": f"shared topic: {', '.join(shared[:3])}",
                    })

        risks: list[str] = []
        open_items: list[Memory] = []
        for m in bank:
            if m.kind == "decision" and m.expiresAt:
                exp_dt = parse_iso(m.expiresAt)
                exp_ms = exp_dt.timestamp() * 1000 if exp_dt is not None else 0
                if exp_ms < now_ms:
                    risks.append(
                        f'Overdue decision: "{m.text}" '
                        f"(was due {m.expiresAt[:10]})")
                elif exp_ms - now_ms < RECENT_MS:
                    risks.append(
                        f'Decision due soon: "{m.text}" '
                        f"(due {m.expiresAt[:10]})")
                else:
                    open_items.append(m)
            elif m.kind == "decision":
                open_items.append(m)
            if m.expiresAt and m.kind != "decision":
                exp_dt = parse_iso(m.expiresAt)
                exp_ms = exp_dt.timestamp() * 1000 if exp_dt is not None else 0
                if exp_ms - now_ms < RECENT_MS and exp_ms >= now_ms:
                    risks.append(
                        f'Fact expiring soon: "{m.text}" '
                        f"(expires {m.expiresAt[:10]})")
        changed = [m for m in data.memories
                   if not m.active and m.supersededBy
                   and m.containerTag == container_tag]
        for m in changed[:5]:
            nxt = next((x for x in data.memories if x.id == m.supersededBy),
                       None)
            if nxt is not None:
                risks.append(f'Changed position: "{m.text}" → "{nxt.text}"')

        def count(kind: str) -> int:
            return sum(1 for m in based_on if m.kind == kind)

        n = len(based_on)
        summary = (
            f"Based on {n} memor{'y' if n == 1 else 'ies'} "
            f"({count('fact')} facts, {count('preference')} preferences, "
            f"{count('decision')} decisions, "
            f"{count('observation')} observations): "
            + (f"{len(connections)} connection"
               f"{'' if len(connections) == 1 else 's'} found. "
               if connections else "no direct connections found. ")
            + (f"{len(risks)} risk{'' if len(risks) == 1 else 's'} to watch."
               if risks else "no open risks in this bank.")
        )

        reflection = Reflection(
            question=question,
            containerTag=container_tag,
            summary=summary,
            connections=connections,
            risks=risks,
            open_items=open_items,
            based_on=based_on,
            generated_at=self._now_iso(),
        )
        # Dict form (snake_case keys). open_items / based_on keep Memory
        # objects, mirroring the TS Reflection's Memory[] fields.
        return {
            "question": reflection.question,
            "container_tag": reflection.containerTag,
            "summary": reflection.summary,
            "connections": reflection.connections,
            "risks": reflection.risks,
            "open_items": reflection.open_items,
            "based_on": reflection.based_on,
            "generated_at": reflection.generated_at,
        }

    def pages(self, container_tag: str = "default") -> dict[str, str]:
        """Pages: the store as living markdown documents (MEMORY.md shape),
        one file per bank plus one page per person/group. A mental model is
        a standing answer over the store — reading a page is a plain read,
        no retrieval or LLM call.
        """
        data = self.storage.load()
        self._sweep_expired(data)
        active = [m for m in data.memories
                  if m.active and m.containerTag == container_tag]

        def by_kind(kind: str) -> list[Memory]:
            return [m for m in active if m.kind == kind]

        def line(m: Memory) -> str:
            extra: list[str] = []
            if m.kind == "observation" and m.proof_count and m.proof_count > 1:
                extra.append(f"(evidence ×{m.proof_count})")
            if m.expiresAt:
                extra.append(f"(until {m.expiresAt[:10]})")
            return f"- {m.text} {' '.join(extra)}".rstrip()

        def section(kind: str) -> list[str]:
            lines = [line(m) for m in by_kind(kind)]
            return lines if lines else ["_(none yet)_"]

        changed = [m for m in data.memories
                   if not m.active and m.supersededBy
                   and m.containerTag == container_tag]
        parts = [
            f"# Memory — {container_tag}",
            "",
            f"> Standing knowledge for bank `{container_tag}`. "
            f"Generated by muse-memory on {self._now_iso()[:10]}.",
            "",
            "## Facts",
            "",
            *section("fact"),
            "",
            "## Preferences",
            "",
            *section("preference"),
            "",
            "## Commitments",
            "",
            *section("decision"),
            "",
            "## Observations",
            "",
            *section("observation"),
            "",
            "## People",
            "",
            *section("person"),
            "",
        ]
        if changed:
            corr = []
            for m in changed:
                nxt = next((x for x in data.memories
                            if x.id == m.supersededBy), None)
                corr.append(f"- ~~{m.text}~~ → "
                            f"{nxt.text if nxt else '(removed)'}")
            parts += ["## Corrections", "", *corr, ""]
        md = "\n".join(parts)

        files: dict[str, str] = {"MEMORY.md": md}
        for p in by_kind("person"):
            name = re.sub(r"[^A-Za-z0-9-]+", "-", p.entity or "unknown")
            related = [m for m in active if m.entity == p.entity]
            files[f"people/{name}.md"] = "\n".join(
                [f"# {p.entity or name}", "",
                 *[line(m) for m in related], ""])
        return files

    def export_pages(self, dir, container_tag: str = "default") -> list[str]:
        """Write pages() to disk as ordinary .md files. Returns paths written."""
        files = self.pages(container_tag)
        base = Path(dir)
        written: list[str] = []
        for rel, content in files.items():
            path = base / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
            written.append(str(path))
        return written

    def list(
        self,
        containerTag: Optional[str] = None,
        kind: Optional[str] = None,
        active_only: bool = False,
    ) -> list[Memory]:
        """List memories, optionally filtered. Expired ones are swept first."""
        data = self.storage.load()
        self._sweep_expired(data)
        self.storage.save(data)
        out = []
        for m in data.memories:
            if containerTag and m.containerTag != containerTag:
                continue
            if kind and m.kind != kind:
                continue
            if active_only and not m.active:
                continue
            out.append(m)
        return out

    def forget(self, id: str) -> bool:
        """Hard-delete a memory by id. Returns True if something was deleted."""
        data = self.storage.load()
        before = len(data.memories)
        data.memories = [m for m in data.memories if m.id != id]
        if len(data.memories) == before:
            return False
        self.storage.save(data)
        return True

    def expire(self) -> int:
        """Expire time-boxed facts now. Returns the number expired.

        Decisions are exempt (see _sweep_expired).
        """
        data = self.storage.load()
        n = self._sweep_expired(data)
        if n > 0:
            self.storage.save(data)
        return n

    def history(self, id: str) -> list[Memory]:
        """What replaced what: the full supersede chain for a memory id."""
        data = self.storage.load()
        by_id = {m.id: m for m in data.memories}
        chain: list[Memory] = []
        cur = by_id.get(id)
        while cur is not None:
            chain.insert(0, cur)
            cur = by_id.get(cur.supersedes) if cur.supersedes else None
        nxt = by_id.get(id)
        while nxt is not None and nxt.supersededBy:
            nxt = by_id.get(nxt.supersededBy)
            if nxt is not None:
                chain.append(nxt)
        return chain

    def banks(self) -> list[str]:
        """All banks (containerTags) present in this store, sorted.

        Banks are isolated: the same key in two banks stays active in
        both — no cross-bank supersede.
        """
        data = self.storage.load()
        return sorted({m.containerTag for m in data.memories})

    def dump(self) -> StoreData:
        """Raw store (for backup/export)."""
        return self.storage.load()
