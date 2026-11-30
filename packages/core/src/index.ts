// @muse-memory/core — public API
export * from "./types.js";
export { extractClaims, parseDateExpr, splitSentences } from "./extraction.js";
export {
  CloudflareKvAdapter,
  KV_STORE_KEY,
  LocalFileAdapter,
  emptyStore,
} from "./storage.js";
export type { KvNamespaceLike } from "./storage.js";
export {
  applyDefense,
  scanForSecrets,
  SecretDetectedError,
} from "./defense.js";
export type { DefenseMode, DefenseResult, SecretFinding } from "./defense.js";
export {
  Bm25Strategy,
  VectorStrategy,
  cosineSimilarity,
  tokenize,
} from "./retrieval.js";
export type { RetrievalContext, RetrievalStrategy } from "./retrieval.js";
export { MemoryEngine, chunkDocument } from "./engine.js";
export type { EngineOptions } from "./engine.js";
