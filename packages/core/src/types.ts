// muse-memory core — types
// The memory model mirrors how Muse remembers: durable kinds (facts,
// preferences, decisions) plus people/group profiles. Every memory carries
// provenance (source, date learned, confidence) and an optional expiry.
// Corrections SUPERSEDE older claims — history is kept, never left active.

export type MemoryKind =
  | "fact"
  | "preference"
  | "decision"
  | "person"
  | "group"
  | "observation";

/** A bank is an isolated memory store (one user / agent / project). The
 *  containerTag IS the bank id: banks never leak into each other. */
export type Bank = string;

export interface Memory {
  /** Stable id, e.g. "mem_01k..." (ULID-ish, generated locally). */
  id: string;
  /** The claim itself, one sentence, plain text. */
  text: string;
  kind: MemoryKind;
  /** Scope tag: "default", a project name, "work", "personal", ... */
  containerTag: string;
  /** ISO-8601 date the claim was learned. */
  dateLearned: string;
  /** Where it came from: "chat", "user", "connector:drive", "import", ... */
  source: string;
  /** 0..1. Rule-based extraction scores by pattern specificity. */
  confidence: number;
  /** ISO-8601; null = never expires. Time-boxed facts expire automatically. */
  expiresAt: string | null;
  /** Id of the memory this one replaced (correction chain). */
  supersedes: string | null;
  /** Id of the memory that replaced this one. */
  supersededBy: string | null;
  /** False once superseded or expired. */
  active: boolean;
  /**
   * Deterministic dedup/contradiction key, e.g. "name", "location",
   * "preference:mode". A new active memory with the same containerTag +
   * key supersedes the old one.
   */
  key: string;
  /** Person/group name for kind "person"/"group". */
  entity?: string;
  /**
   * Observations only: consolidated, evidence-backed beliefs. New evidence
   * REFINES (strengthens/extends) instead of replacing: proofCount grows
   * and the exact quote is kept in evidence.
   */
  proofCount?: number;
  /** Exact quotes backing an observation, oldest first. */
  evidence?: string[];
}

export interface ExtractedClaim {
  text: string;
  kind: MemoryKind;
  /** Deterministic contradiction key (see Memory.key). */
  key: string;
  confidence: number;
  /** ISO-8601 expiry, when the sentence carries a time box. */
  expiresAt?: string | null;
  entity?: string;
}

export interface Document {
  id: string;
  title: string;
  content: string;
  containerTag: string;
  source: string;
  dateAdded: string;
}

export interface DocumentChunk {
  docId: string;
  title: string;
  text: string;
  index: number;
}

export interface StoreData {
  version: 1;
  memories: Memory[];
  documents: Document[];
}

export interface AddOptions {
  content: string;
  containerTag?: string;
  source?: string;
  /** Bypass extraction: store the content verbatim under this kind. */
  kind?: MemoryKind;
  /** Explicit contradiction key (default: derived from extraction). */
  key?: string;
  /** ISO-8601 expiry. */
  expiresAt?: string | null;
  /** 0..1 (default: extraction confidence, or 0.9 for explicit adds). */
  confidence?: number;
  entity?: string;
  /** Per-call defense override (default: the engine's policy). */
  defense?: import("./defense.js").DefenseMode;
  /** Exact quote backing an observation (stored in evidence). */
  quote?: string;
}

export interface Reflection {
  question: string;
  containerTag: string;
  /** Plain-language synthesis of what the store knows about the question. */
  summary: string;
  /** Links found between memories (shared entity / shared topic). */
  connections: { from: string; to: string; relation: string }[];
  /** Things to watch: overdue decisions, facts expiring soon, changed minds. */
  risks: string[];
  /** Open commitments (decisions with a future deadline, or none). */
  openItems: Memory[];
  /** Memories the reflection is based on. */
  basedOn: Memory[];
  generatedAt: string;
}

export interface SearchOptions {
  containerTag?: string;
  limit?: number;
  /** Include inactive (superseded/expired) memories. Default false. */
  includeInactive?: boolean;
}

export interface SearchHit {
  /** "memory" = extracted fact; "document" = RAG chunk. */
  source: "memory" | "document";
  text: string;
  score: number;
  memory?: Memory;
  document?: { id: string; title: string; chunkIndex: number };
}

export interface Profile {
  containerTag: string;
  /** Stable long-term context: active facts, preferences, people/groups. */
  static: Memory[];
  /** Recent activity: decisions/commitments + memories learned recently. */
  dynamic: Memory[];
  /** Per-person / per-group summaries. */
  people: Record<string, Memory[]>;
  generatedAt: string;
}

export interface StorageAdapter {
  load(): Promise<StoreData>;
  save(data: StoreData): Promise<void>;
}
