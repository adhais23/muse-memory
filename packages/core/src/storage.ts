// Storage adapters. The engine talks only to the StorageAdapter interface,
// so the same code runs on a local JSON file and on Cloudflare KV.
//
// Local adapter: everything in ONE directory (default ~/.muse-memory),
// one store.json file, atomic writes (tmp + rename), easy to back up or move.
// KV adapter: one KV key ("store:v1") in a bound namespace — code is complete
// but deployment is NOT verified on this VM (no Cloudflare credentials here);
// see wrangler.toml + README for the deploy steps.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { StorageAdapter, StoreData } from "./types.js";

export function emptyStore(): StoreData {
  return { version: 1, memories: [], documents: [] };
}

export class LocalFileAdapter implements StorageAdapter {
  readonly dir: string;
  readonly file: string;

  constructor(dir?: string) {
    this.dir = dir ?? join(homedir(), ".muse-memory");
    this.file = join(this.dir, "store.json");
  }

  async load(): Promise<StoreData> {
    try {
      const raw = await readFile(this.file, "utf-8");
      const data = JSON.parse(raw) as StoreData;
      if (!data || data.version !== 1 || !Array.isArray(data.memories)) {
        return emptyStore();
      }
      data.documents = Array.isArray(data.documents) ? data.documents : [];
      return data;
    } catch {
      return emptyStore();
    }
  }

  async save(data: StoreData): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
    await rename(tmp, this.file);
  }
}

/** Minimal shape of a Cloudflare KVNamespace binding (no SDK dependency). */
export interface KvNamespaceLike {
  get(key: string, type: "text"): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const KV_STORE_KEY = "store:v1";

export class CloudflareKvAdapter implements StorageAdapter {
  constructor(private kv: KvNamespaceLike) {}

  async load(): Promise<StoreData> {
    const raw = await this.kv.get(KV_STORE_KEY, "text");
    if (!raw) return emptyStore();
    try {
      const data = JSON.parse(raw) as StoreData;
      if (!data || data.version !== 1 || !Array.isArray(data.memories)) {
        return emptyStore();
      }
      data.documents = Array.isArray(data.documents) ? data.documents : [];
      return data;
    } catch {
      return emptyStore();
    }
  }

  async save(data: StoreData): Promise<void> {
    await this.kv.put(KV_STORE_KEY, JSON.stringify(data));
  }
}
