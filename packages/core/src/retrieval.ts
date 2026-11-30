// Retrieval strategies for hybrid recall.
//
// Implemented (local adapter, zero config):
//   - BM25 keyword search over memories + document chunks (default)
//   - temporal filtering + recency weighting (part of the final blend)
// Pluggable: a strategy is { name, score(queryTokens, docTokens, ctx) }.
// Vector / graph strategies are NOT implemented locally — plug one in with
// VectorStrategy + your own embedding function (see below). The engine never
// pretends to do semantic search it cannot do.

export interface RetrievalContext {
  /** Number of documents in the scored corpus (for IDF). */
  corpusSize: number;
  /** How many corpus documents contain each query term. */
  docFreq: Map<string, number>;
  /** Average document length in tokens (for length normalization). */
  avgDocLength: number;
  /** Recency in days since the document was learned (memories only). */
  ageDays?: number;
  /** Extraction confidence 0..1 (memories only). */
  confidence?: number;
}

export interface RetrievalStrategy {
  name: string;
  /** Called once per search with the raw query (e.g. to embed it). */
  prepare?(query: string): Promise<void>;
  score(
    queryTokens: string[],
    docTokens: string[],
    ctx: RetrievalContext,
  ): number | Promise<number>;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

/** BM25 (k1=1.5, b=0.75) — the keyword leg of recall. */
export class Bm25Strategy implements RetrievalStrategy {
  readonly name = "bm25";
  constructor(
    private k1 = 1.5,
    private b = 0.75,
  ) {}

  score(queryTokens: string[], docTokens: string[], ctx: RetrievalContext): number {
    if (queryTokens.length === 0 || docTokens.length === 0) return 0;
    const tf = new Map<string, number>();
    for (const t of docTokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    const docLen = docTokens.length;
    const avg = ctx.avgDocLength || docLen;
    let score = 0;
    for (const term of new Set(queryTokens)) {
      const f = tf.get(term) ?? 0;
      if (f === 0) continue;
      const df = ctx.docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (ctx.corpusSize - df + 0.5) / (df + 0.5));
      score +=
        idf * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * docLen) / avg)));
    }
    return score;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Vector-strategy plug-in point. Bring your own embedding function; the
 * strategy embeds the query once per search (prepare) and each candidate
 * document (cached per search), scoring by cosine similarity.
 * No embedding provider is bundled — local recall stays BM25 + temporal.
 */
export class VectorStrategy implements RetrievalStrategy {
  readonly name = "vector";
  private queryVec: number[] | null = null;
  private docCache = new Map<string, number[]>();

  constructor(private embed: (text: string) => Promise<number[]>) {}

  async prepare(query: string): Promise<void> {
    this.queryVec = await this.embed(query);
    this.docCache.clear();
  }

  async score(
    _queryTokens: string[],
    docTokens: string[],
    _ctx: RetrievalContext,
  ): Promise<number> {
    if (!this.queryVec) return 0;
    const text = docTokens.join(" ");
    let vec = this.docCache.get(text);
    if (!vec) {
      vec = await this.embed(text);
      this.docCache.set(text, vec);
    }
    return cosineSimilarity(this.queryVec, vec);
  }
}
