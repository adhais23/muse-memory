// MemoryEngine — the core of muse-memory.
//
// Model (mirrors Muse's MEMORY.md):
//   - kinds: fact | preference | decision | person | group | observation
//   - every memory: text, kind, containerTag (= bank id), dateLearned,
//     source, confidence, optional expiresAt, supersede chain, active flag
//   - corrections SUPERSEDE: a newer claim with the same bank + key
//     deactivates the old one; the chain is kept (history()).
//   - observations REFINE instead of replacing: new evidence strengthens
//     the belief (proofCount++, quote kept in evidence).
//   - time-boxed facts expire automatically (sweep on every read path).
//   - profile(): static facts + dynamic recent context in one call.
//   - search(): hybrid recall — BM25 keyword + temporal/recency blend over
//     memory facts + document RAG chunks, in one ranked list. Vector/graph
//     legs plug in via RetrievalStrategy (not bundled locally).
//   - reflect(): deeper analysis — connections, risks, open items.
//   - pages(): the store as living markdown (MEMORY.md shape), exportable.
//   - memory defense: every retain is scanned for secrets first (default
//     policy "block"). Secrets are never stored and never logged.

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyDefense, type DefenseMode } from "./defense.js";
import { extractClaims, type LlmExtractFn } from "./extraction.js";
import {
  Bm25Strategy,
  tokenize,
  type RetrievalStrategy,
} from "./retrieval.js";
import { emptyStore, LocalFileAdapter } from "./storage.js";
import type {
  AddOptions,
  Bank,
  Document,
  DocumentChunk,
  Memory,
  Profile,
  Reflection,
  SearchHit,
  SearchOptions,
  StorageAdapter,
  StoreData,
} from "./types.js";

const RECENT_MS = 7 * 24 * 60 * 60 * 1000; // 7 days = "dynamic" window

export function chunkDocument(doc: Document): DocumentChunk[] {
  const paras = doc.content
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const chunks = paras.length > 0 ? paras : [doc.content.trim()];
  return chunks.map((text, index) => ({ docId: doc.id, title: doc.title, text, index }));
}

export interface EngineOptions {
  now?: () => Date;
  llmExtract?: LlmExtractFn;
  /** Memory defense policy. Default "block" (secrets are refused). */
  defense?: DefenseMode;
  /** Retrieval strategies (default: BM25). Add VectorStrategy to plug in vectors. */
  strategies?: RetrievalStrategy[];
}

export class MemoryEngine {
  private defense: DefenseMode;
  private strategies: RetrievalStrategy[];

  constructor(
    private storage: StorageAdapter = new LocalFileAdapter(),
    private opts: EngineOptions = {},
  ) {
    this.defense = opts.defense ?? "block";
    this.strategies = opts.strategies ?? [new Bm25Strategy()];
  }

  private now(): Date {
    return this.opts.now ? this.opts.now() : new Date();
  }

  /**
   * Mark every memory past its expiresAt inactive. Returns the count.
   * Decisions are EXEMPT: a deadline passing makes a commitment overdue
   * (surfaced by reflect()), it does not erase the commitment.
   */
  private sweepExpired(data: StoreData): number {
    const nowIso = this.now().toISOString();
    let n = 0;
    for (const m of data.memories) {
      if (m.active && m.kind !== "decision" && m.expiresAt && m.expiresAt <= nowIso) {
        m.active = false;
        n++;
      }
    }
    return n;
  }

  /** Add content: extract claims (or store verbatim with explicit kind). */
  async add(input: AddOptions): Promise<Memory[]> {
    const mode = input.defense ?? this.defense;
    // Defense runs FIRST: secrets never reach extraction or storage.
    const safe = applyDefense(input.content, mode);
    const content = safe.text;
    const data = await this.storage.load();
    this.sweepExpired(data);
    const tag = input.containerTag ?? "default";
    const source = input.source ?? "chat";
    const dateLearned = this.now().toISOString();
    const created: Memory[] = [];

    const store = (claim: {
      text: string;
      kind: Memory["kind"];
      key: string;
      confidence: number;
      expiresAt?: string | null;
      entity?: string;
    }): Memory => {
      // Observations REFINE: same bank + key → strengthen, don't replace.
      if (claim.kind === "observation") {
        const existing = data.memories.find(
          (m) => m.active && m.containerTag === tag && m.key === claim.key,
        );
        if (existing) {
          existing.proofCount = (existing.proofCount ?? 1) + 1;
          existing.evidence = [...(existing.evidence ?? []), claim.text];
          existing.text = claim.text;
          existing.confidence = Math.min(0.99, existing.confidence + 0.05);
          created.push(existing);
          return existing;
        }
      }
      // Corrections SUPERSEDE: same bank + key → deactivate the old claim.
      const prev = data.memories.find(
        (m) => m.active && m.containerTag === tag && m.key === claim.key,
      );
      const mem: Memory = {
        id: `mem_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
        text: claim.text,
        kind: claim.kind,
        containerTag: tag,
        dateLearned,
        source,
        confidence: claim.confidence,
        expiresAt: claim.expiresAt ?? input.expiresAt ?? null,
        supersedes: prev ? prev.id : null,
        supersededBy: null,
        active: true,
        key: claim.key,
        ...(claim.entity ? { entity: claim.entity } : {}),
        ...(claim.kind === "observation"
          ? {
              proofCount: 1,
              evidence: input.quote ? [input.quote] : [claim.text],
            }
          : {}),
      };
      if (prev) {
        prev.active = false;
        prev.supersededBy = mem.id;
      }
      data.memories.push(mem);
      created.push(mem);
      return mem;
    };

    if (input.kind) {
      store({
        text: content.trim(),
        kind: input.kind,
        key: input.key ?? `explicit:${input.kind}:${tokenize(content).slice(0, 3).join("-")}`,
        confidence: input.confidence ?? 0.9,
        expiresAt: input.expiresAt ?? null,
        entity: input.entity,
      });
    } else {
      const claims = await extractClaims(content, {
        now: this.now(),
        llmExtract: this.opts.llmExtract,
      });
      for (const c of claims) {
        store({
          text: c.text,
          kind: c.kind,
          key: input.key ?? c.key,
          confidence: input.confidence ?? c.confidence,
          expiresAt: c.expiresAt ?? input.expiresAt ?? null,
          entity: c.entity ?? input.entity,
        });
      }
    }
    await this.storage.save(data);
    return created;
  }

  /**
   * Primary client verb — retain information to store it.
   * Alias of add(). The learning loop lives here: a retained correction
   * supersedes the old fact, and the supersede chain keeps the evidence.
   */
  async retain(input: AddOptions): Promise<Memory[]> {
    return this.add(input);
  }

  /** Primary client verb — recall stored information to answer questions. */
  async recall(query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
    return this.search(query, opts);
  }

  /** Add a document for RAG (chunked into paragraphs at query time). */
  async addDocument(input: {
    title: string;
    content: string;
    containerTag?: string;
    source?: string;
    defense?: DefenseMode;
  }): Promise<Document> {
    const mode = input.defense ?? this.defense;
    const safe = applyDefense(input.content, mode);
    const data = await this.storage.load();
    const doc: Document = {
      id: `doc_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      title: input.title,
      content: safe.text,
      containerTag: input.containerTag ?? "default",
      source: input.source ?? "upload",
      dateAdded: this.now().toISOString(),
    };
    data.documents.push(doc);
    await this.storage.save(data);
    return doc;
  }

  /** Static facts + dynamic recent context, one call. */
  async profile(containerTag = "default"): Promise<Profile> {
    const data = await this.storage.load();
    this.sweepExpired(data);
    await this.storage.save(data);
    const nowMs = this.now().getTime();
    const active = data.memories.filter(
      (m) => m.active && m.containerTag === containerTag,
    );
    const isRecent = (m: Memory) =>
      nowMs - new Date(m.dateLearned).getTime() < RECENT_MS;
    const stat = active.filter(
      (m) =>
        (m.kind === "fact" || m.kind === "preference" || m.kind === "observation") &&
        !isRecent(m),
    );
    const dyn = active.filter(
      (m) => m.kind === "decision" || isRecent(m),
    );
    const statIds = new Set(stat.map((m) => m.id));
    const dynamic = dyn.filter((m) => !statIds.has(m.id));
    const people: Record<string, Memory[]> = {};
    for (const m of active) {
      if ((m.kind === "person" || m.kind === "group") && m.entity) {
        (people[m.entity] ??= []).push(m);
      }
    }
    return {
      containerTag,
      static: stat,
      dynamic,
      people,
      generatedAt: this.now().toISOString(),
    };
  }

  /**
   * Hybrid recall: BM25 keyword (+ any plugged-in strategies) over memory
   * facts + document chunks, blended with confidence and recency, one list.
   * Banks are strictly isolated: a search in one bank never sees another.
   */
  async search(
    query: string,
    opts: SearchOptions = {},
  ): Promise<SearchHit[]> {
    const data = await this.storage.load();
    this.sweepExpired(data);
    const tag = opts.containerTag;
    const limit = opts.limit ?? 10;
    const qTokens = tokenize(query);
    const nowMs = this.now().getTime();

    type Cand = {
      kind: "memory" | "document";
      text: string;
      tokens: string[];
      memory?: Memory;
      document?: { id: string; title: string; chunkIndex: number };
      confidence?: number;
      ageDays?: number;
    };
    const cands: Cand[] = [];
    for (const m of data.memories) {
      if (!opts.includeInactive && !m.active) continue;
      if (tag && m.containerTag !== tag) continue;
      cands.push({
        kind: "memory",
        text: m.text,
        tokens: tokenize(m.text),
        memory: m,
        confidence: m.confidence,
        ageDays: (nowMs - new Date(m.dateLearned).getTime()) / 86400000,
      });
    }
    for (const doc of data.documents) {
      if (tag && doc.containerTag !== tag) continue;
      for (const chunk of chunkDocument(doc)) {
        cands.push({
          kind: "document",
          text: chunk.text,
          tokens: tokenize(chunk.text),
          document: { id: doc.id, title: doc.title, chunkIndex: chunk.index },
        });
      }
    }
    if (cands.length === 0 || qTokens.length === 0) return [];

    // Corpus stats for BM25 (IDF + length normalization).
    const docFreq = new Map<string, number>();
    let totalLen = 0;
    for (const c of cands) {
      totalLen += c.tokens.length;
      for (const t of new Set(c.tokens)) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
    }
    const ctx = {
      corpusSize: cands.length,
      docFreq,
      avgDocLength: totalLen / cands.length,
    };
    for (const s of this.strategies) {
      if (s.prepare) await s.prepare(query);
    }

    const hits: SearchHit[] = [];
    for (const c of cands) {
      let stratScore = 0;
      for (const s of this.strategies) {
        stratScore += await s.score(qTokens, c.tokens, {
          ...ctx,
          ageDays: c.ageDays,
          confidence: c.confidence,
        });
      }
      if (stratScore <= 0) continue;
      let score: number;
      if (c.kind === "memory") {
        const recency = Math.max(0.3, 1 - (c.ageDays ?? 0) / 365);
        score = stratScore * 0.7 + (c.confidence ?? 0.5) * 0.2 + recency * 0.1;
      } else {
        score = stratScore * 0.7 + 0.1;
      }
      hits.push({
        source: c.kind,
        text: c.text,
        score,
        ...(c.memory ? { memory: c.memory } : {}),
        ...(c.document ? { document: c.document } : {}),
      });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  /**
   * Reflect: deeper analysis than lookup. Finds connections between
   * memories (shared entity/topic), surfaces risks (overdue decisions,
   * facts expiring soon, changed minds) and open commitments.
   */
  async reflect(
    question: string,
    containerTag = "default",
  ): Promise<Reflection> {
    const data = await this.storage.load();
    this.sweepExpired(data);
    const nowMs = this.now().getTime();
    const basedOn = (await this.search(question, { containerTag, limit: 20 }))
      .map((h) => h.memory)
      .filter((m): m is Memory => !!m);
    const bank = data.memories.filter(
      (m) => m.active && m.containerTag === containerTag,
    );

    // Connections: shared entity, or 2+ shared content tokens.
    const connections: Reflection["connections"] = [];
    const seen = new Set<string>();
    for (let i = 0; i < basedOn.length; i++) {
      for (let j = i + 1; j < basedOn.length; j++) {
        const a = basedOn[i];
        const b = basedOn[j];
        const pairKey = [a.id, b.id].sort().join("|");
        if (seen.has(pairKey)) continue;
        if (a.entity && a.entity === b.entity) {
          seen.add(pairKey);
          connections.push({
            from: a.text,
            to: b.text,
            relation: `same person/group: ${a.entity}`,
          });
          continue;
        }
        const shared = [...new Set(tokenize(a.text))].filter((t) =>
          tokenize(b.text).includes(t),
        );
        if (shared.length >= 2) {
          seen.add(pairKey);
          connections.push({
            from: a.text,
            to: b.text,
            relation: `shared topic: ${shared.slice(0, 3).join(", ")}`,
          });
        }
      }
    }

    const risks: string[] = [];
    const openItems: Memory[] = [];
    for (const m of bank) {
      if (m.kind === "decision" && m.expiresAt) {
        const expMs = new Date(m.expiresAt).getTime();
        if (expMs < nowMs) {
          risks.push(`Overdue decision: "${m.text}" (was due ${m.expiresAt.slice(0, 10)})`);
        } else if (expMs - nowMs < RECENT_MS) {
          risks.push(`Decision due soon: "${m.text}" (due ${m.expiresAt.slice(0, 10)})`);
        } else {
          openItems.push(m);
        }
      } else if (m.kind === "decision") {
        openItems.push(m);
      }
      if (m.expiresAt && m.kind !== "decision") {
        const expMs = new Date(m.expiresAt).getTime();
        if (expMs - nowMs < RECENT_MS && expMs >= nowMs) {
          risks.push(`Fact expiring soon: "${m.text}" (expires ${m.expiresAt.slice(0, 10)})`);
        }
      }
    }
    const changed = data.memories.filter(
      (m) => !m.active && m.supersededBy && m.containerTag === containerTag,
    );
    for (const m of changed.slice(0, 5)) {
      const next = data.memories.find((x) => x.id === m.supersededBy);
      if (next) risks.push(`Changed position: "${m.text}" → "${next.text}"`);
    }

    const counts = (k: Memory["kind"]) => basedOn.filter((m) => m.kind === k).length;
    const summary =
      `Based on ${basedOn.length} memor${basedOn.length === 1 ? "y" : "ies"} ` +
      `(${counts("fact")} facts, ${counts("preference")} preferences, ` +
      `${counts("decision")} decisions, ${counts("observation")} observations): ` +
      (connections.length > 0
        ? `${connections.length} connection${connections.length === 1 ? "" : "s"} found. `
        : `no direct connections found. `) +
      (risks.length > 0
        ? `${risks.length} risk${risks.length === 1 ? "" : "s"} to watch.`
        : `no open risks in this bank.`);

    return {
      question,
      containerTag,
      summary,
      connections,
      risks,
      openItems,
      basedOn,
      generatedAt: this.now().toISOString(),
    };
  }

  /**
   * Pages: the store as living markdown documents (MEMORY.md shape), one
   * file per bank plus one page per person/group. A mental model is a
   * standing answer over the store — reading a page is a plain read, no
   * retrieval or LLM call.
   */
  async pages(containerTag = "default"): Promise<Record<string, string>> {
    const data = await this.storage.load();
    this.sweepExpired(data);
    const active = data.memories.filter(
      (m) => m.active && m.containerTag === containerTag,
    );
    const byKind = (k: Memory["kind"]) => active.filter((m) => m.kind === k);
    const line = (m: Memory) => {
      const extra: string[] = [];
      if (m.kind === "observation" && m.proofCount && m.proofCount > 1) {
        extra.push(`(evidence ×${m.proofCount})`);
      }
      if (m.expiresAt) extra.push(`(until ${m.expiresAt.slice(0, 10)})`);
      return `- ${m.text} ${extra.join(" ")}`.trimEnd();
    };
    const changed = data.memories.filter(
      (m) => !m.active && m.supersededBy && m.containerTag === containerTag,
    );
    const md = [
      `# Memory — ${containerTag}`,
      ``,
      `> Standing knowledge for bank \`${containerTag}\`. Generated by muse-memory on ${this.now().toISOString().slice(0, 10)}.`,
      ``,
      `## Facts`,
      ``,
      ...(byKind("fact").map(line).length ? byKind("fact").map(line) : ["_(none yet)_"]),
      ``,
      `## Preferences`,
      ``,
      ...(byKind("preference").map(line).length ? byKind("preference").map(line) : ["_(none yet)_"]),
      ``,
      `## Commitments`,
      ``,
      ...(byKind("decision").map(line).length ? byKind("decision").map(line) : ["_(none yet)_"]),
      ``,
      `## Observations`,
      ``,
      ...(byKind("observation").map(line).length ? byKind("observation").map(line) : ["_(none yet)_"]),
      ``,
      `## People`,
      ``,
      ...(byKind("person").map(line).length ? byKind("person").map(line) : ["_(none yet)_"]),
      ``,
      ...(changed.length
        ? [
            `## Corrections`,
            ``,
            ...changed.map((m) => {
              const next = data.memories.find((x) => x.id === m.supersededBy);
              return `- ~~${m.text}~~ → ${next ? next.text : "(removed)"}`;
            }),
            ``,
          ]
        : []),
    ].join("\n");

    const files: Record<string, string> = { "MEMORY.md": md };
    const people = byKind("person");
    for (const p of people) {
      const name = (p.entity ?? "unknown").replace(/[^A-Za-z0-9-]+/g, "-");
      const related = active.filter((m) => m.entity === p.entity);
      files[`people/${name}.md`] = [
        `# ${p.entity ?? name}`,
        ``,
        ...related.map(line),
        ``,
      ].join("\n");
    }
    return files;
  }

  /** Write pages() to disk as ordinary .md files. */
  async exportPages(
    dir: string,
    containerTag = "default",
  ): Promise<string[]> {
    const files = await this.pages(containerTag);
    const written: string[] = [];
    for (const [rel, content] of Object.entries(files)) {
      const path = join(dir, rel);
      const parent = path.split("/").slice(0, -1).join("/");
      await mkdir(parent || dir, { recursive: true });
      await writeFile(path, content, "utf-8");
      written.push(path);
    }
    return written;
  }

  /** List memories, optionally filtered. Expired ones are swept first. */
  async list(
    containerTag?: string,
    opts: { kind?: Memory["kind"]; activeOnly?: boolean } = {},
  ): Promise<Memory[]> {
    const data = await this.storage.load();
    this.sweepExpired(data);
    await this.storage.save(data);
    return data.memories.filter((m) => {
      if (containerTag && m.containerTag !== containerTag) return false;
      if (opts.kind && m.kind !== opts.kind) return false;
      if (opts.activeOnly && !m.active) return false;
      return true;
    });
  }

  /** Hard-delete a memory by id. Returns true if something was deleted. */
  async forget(id: string): Promise<boolean> {
    const data = await this.storage.load();
    const before = data.memories.length;
    data.memories = data.memories.filter((m) => m.id !== id);
    if (data.memories.length === before) return false;
    await this.storage.save(data);
    return true;
  }

  /** Expire time-boxed facts now. Returns the number expired. */
  async expire(): Promise<number> {
    const data = await this.storage.load();
    const n = this.sweepExpired(data);
    if (n > 0) await this.storage.save(data);
    return n;
  }

  /** What replaced what: the full supersede chain for a memory id. */
  async history(id: string): Promise<Memory[]> {
    const data = await this.storage.load();
    const byId = new Map(data.memories.map((m) => [m.id, m]));
    const chain: Memory[] = [];
    let cur = byId.get(id);
    while (cur) {
      chain.unshift(cur);
      cur = cur.supersedes ? byId.get(cur.supersedes) : undefined;
    }
    let next = byId.get(id);
    while (next?.supersededBy) {
      next = byId.get(next.supersededBy);
      if (next) chain.push(next);
    }
    return chain;
  }

  /** All banks (containerTags) present in this store. Banks are isolated. */
  async banks(): Promise<Bank[]> {
    const data = await this.storage.load();
    return [...new Set(data.memories.map((m) => m.containerTag))].sort();
  }

  /** Raw store (for backup/export). */
  async dump(): Promise<StoreData> {
    return this.storage.load();
  }
}
