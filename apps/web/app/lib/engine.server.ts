// Server-side engine singleton (local demo).
// Storage: LocalFileAdapter in ./data (apps/web/data) or MUSE_MEMORY_DIR.
import { LocalFileAdapter, MemoryEngine } from "@muse-memory/core";
import { resolve } from "node:path";

export function dataDir(): string {
  return process.env.MUSE_MEMORY_DIR ?? resolve(process.cwd(), "data");
}

let engine: MemoryEngine | null = null;

export function getEngine(): MemoryEngine {
  if (!engine) {
    engine = new MemoryEngine(new LocalFileAdapter(dataDir()));
  }
  return engine;
}
