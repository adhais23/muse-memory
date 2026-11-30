// muse-memory JS SDK — one client for local and hosted use.
//
//   import { MuseMemory } from "muse-memory";
//
//   const mem = new MuseMemory();                    // local, ~/.muse-memory
//   const mem = new MuseMemory({ dir: "./.memory" });// local, custom dir
//   const mem = new MuseMemory({ baseUrl: "https://muse-memory.example.workers.dev" });
//
// No vector-DB config, no chunking config: add/profile/search hide all of it.

import {
  LocalFileAdapter,
  MemoryEngine,
} from "@muse-memory/core";
import type {
  AddOptions,
  Memory,
  Profile,
  Reflection,
  SearchHit,
  SearchOptions,
  StorageAdapter,
} from "@muse-memory/core";

export type {
  AddOptions,
  Memory,
  MemoryKind,
  Profile,
  Reflection,
  SearchHit,
  SearchOptions,
  StorageAdapter,
} from "@muse-memory/core";

export { withMemory } from "./llm.js";
export type { ChatCompletionsClient, WithMemoryOptions } from "./llm.js";

export interface MuseMemoryOptions {
  /** Local store directory (default ~/.muse-memory). Ignored in remote mode. */
  dir?: string;
  /** Custom storage adapter (default LocalFileAdapter). Ignored in remote mode. */
  adapter?: StorageAdapter;
  /** Hosted server base URL — when set, all calls go over HTTP. */
  baseUrl?: string;
  /** Extra fetch headers for remote mode (e.g. Authorization). */
  headers?: Record<string, string>;
}

export class MuseMemory {
  private engine?: MemoryEngine;
  private baseUrl?: string;
  private headers: Record<string, string>;

  constructor(opts: MuseMemoryOptions = {}) {
    this.headers = opts.headers ?? {};
    if (opts.baseUrl) {
      this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    } else {
      const adapter = opts.adapter ?? new LocalFileAdapter(opts.dir);
      this.engine = new MemoryEngine(adapter);
    }
  }

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...this.headers, ...(init?.headers ?? {}) },
    });
    if (!res.ok) {
      throw new Error(`muse-memory server ${res.status} on ${path}`);
    }
    return (await res.json()) as T;
  }

  /** Learn from text: extract facts/preferences/decisions, store them. */
  async add(input: AddOptions): Promise<Memory[]> {
    if (this.engine) return this.engine.add(input);
    const r = await this.call<{ memories: Memory[] }>("/api/memories", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return r.memories;
  }

  /** Primary verb — retain information (alias of add). */
  async retain(input: AddOptions): Promise<Memory[]> {
    return this.add(input);
  }

  /** Primary verb — recall stored information (alias of search). */
  async recall(query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
    return this.search(query, opts);
  }

  /** Reflect: connections, risks and open items for a question. */
  async reflect(question: string, containerTag = "default"): Promise<Reflection> {
    if (this.engine) return this.engine.reflect(question, containerTag);
    return this.call<Reflection>(
      `/api/reflect?question=${encodeURIComponent(question)}&containerTag=${encodeURIComponent(containerTag)}`,
    );
  }

  /** Static facts + dynamic recent context, one call. */
  async profile(containerTag = "default"): Promise<Profile> {
    if (this.engine) return this.engine.profile(containerTag);
    return this.call<Profile>(
      `/api/profile?containerTag=${encodeURIComponent(containerTag)}`,
    );
  }

  /** Hybrid search: memory facts + document chunks, ranked in one list. */
  async search(query: string, opts: SearchOptions = {}): Promise<SearchHit[]> {
    if (this.engine) return this.engine.search(query, opts);
    const q = new URLSearchParams({ q: query });
    if (opts.containerTag) q.set("containerTag", opts.containerTag);
    if (opts.limit) q.set("limit", String(opts.limit));
    const r = await this.call<{ hits: SearchHit[] }>(`/api/search?${q}`);
    return r.hits;
  }

  /** List memories, optionally filtered. */
  async list(
    containerTag?: string,
    opts: { kind?: Memory["kind"]; activeOnly?: boolean } = {},
  ): Promise<Memory[]> {
    if (this.engine) return this.engine.list(containerTag, opts);
    const q = new URLSearchParams();
    if (containerTag) q.set("containerTag", containerTag);
    if (opts.kind) q.set("kind", opts.kind);
    if (opts.activeOnly) q.set("activeOnly", "true");
    const r = await this.call<{ memories: Memory[] }>(`/api/memories?${q}`);
    return r.memories;
  }

  /** Hard-delete a memory by id. */
  async forget(id: string): Promise<boolean> {
    if (this.engine) return this.engine.forget(id);
    const r = await this.call<{ ok: boolean }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return r.ok;
  }

  /** Expire time-boxed facts now. Returns the count expired. */
  async expire(): Promise<number> {
    if (this.engine) return this.engine.expire();
    const r = await this.call<{ expired: number }>("/api/expire", { method: "POST" });
    return r.expired;
  }

  /** What replaced what: the supersede chain for a memory id. */
  async history(id: string): Promise<Memory[]> {
    if (this.engine) return this.engine.history(id);
    const r = await this.call<{ chain: Memory[] }>(
      `/api/history/${encodeURIComponent(id)}`,
    );
    return r.chain;
  }

  /** Add a document for RAG. */
  async addDocument(input: {
    title: string;
    content: string;
    containerTag?: string;
    source?: string;
  }): Promise<{ id: string; title: string }> {
    if (this.engine) {
      const d = await this.engine.addDocument(input);
      return { id: d.id, title: d.title };
    }
    return this.call<{ id: string; title: string }>("/api/documents", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
}
