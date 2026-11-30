// Rule-based claim extraction — no paid model, no network.
// Splits input into sentences and matches ordered patterns. Each match yields
// an ExtractedClaim with a deterministic contradiction `key`: a new claim with
// the same containerTag + key supersedes the older one (newest verified wins).
//
// An optional LLM hook exists for hosts that want model-based extraction:
// pass `llmExtract` to `extractClaims` and its claims are merged in (they win
// ties on confidence). The core never calls a model by itself.

import type { ExtractedClaim } from "./types.js";

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "of", "to", "in", "on", "for", "with",
  "my", "me", "i", "is", "are", "was", "were", "it", "its", "this", "that",
  "please", "just", "very", "really", "also", "than", "then", "so", "as", "at",
  "by", "from", "into", "about", "over", "after", "before", "when", "while",
]);

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter((s) => s.length > 1);
}

/** Head noun of a phrase: last content word, lowercased, singular-ish. */
export function headNoun(phrase: string): string {
  const words = phrase
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w));
  if (words.length === 0) return "thing";
  let head = words[words.length - 1];
  if (head.length > 3 && head.endsWith("s")) head = head.slice(0, -1);
  return head;
}

function contentWords(phrase: string, n = 3): string {
  return phrase
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w))
    .slice(0, n)
    .join(" ");
}

/** Parse a small set of date expressions to ISO. Returns null if unparseable. */
export function parseDateExpr(expr: string, now = new Date()): string | null {
  const s = expr.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s.slice(0, 10) + "T00:00:00.000Z");
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (s === "today") return now.toISOString();
  if (s === "tomorrow") return new Date(now.getTime() + 86400000).toISOString();
  const inDays = s.match(/^in (\d+) days?$/);
  if (inDays) return new Date(now.getTime() + Number(inDays[1]) * 86400000).toISOString();
  const nextWeek = s.match(/^next week$/);
  if (nextWeek) return new Date(now.getTime() + 7 * 86400000).toISOString();
  const months: Record<string, number> = {
    january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6,
    august: 7, september: 8, october: 9, november: 10, december: 11,
    jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8,
    oct: 9, nov: 10, dec: 11,
  };
  const md = s.match(/^(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?/);
  if (md && months[md[2]] !== undefined) {
    const year = md[3] ? Number(md[3]) : now.getUTCFullYear();
    const d = new Date(Date.UTC(year, months[md[2]], Number(md[1])));
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  const md2 = s.match(/^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?/);
  if (md2 && months[md2[1]] !== undefined) {
    const year = md2[3] ? Number(md2[3]) : now.getUTCFullYear();
    const d = new Date(Date.UTC(year, months[md2[1]], Number(md2[2])));
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

/** Find a time box ("until X", "valid until X", "by X") inside a sentence. */
export function findExpiry(sentence: string, now = new Date()): string | null {
  const m = sentence.match(/(?:valid\s+)?until\s+(.+?)(?:[.,;]|$)/i)
    || sentence.match(/\bby\s+(\d{1,2}\s+[a-z]+\s+\d{4}|\d{4}-\d{2}-\d{2}|tomorrow|next week|in \d+ days?)\b/i);
  if (!m) return null;
  return parseDateExpr(m[1], now);
}

interface Pattern {
  re: RegExp;
  build: (m: RegExpMatchArray, sentence: string) => ExtractedClaim | null;
}

const PATTERNS: Pattern[] = [
  {
    // "My name is Alesha" / "My name's Alesha"
    re: /\bmy name is\s+([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,3})/,
    build: (m) => ({
      text: `Name is ${m[1].trim().replace(/[.,;]+$/, "")}`,
      kind: "fact",
      key: "name",
      confidence: 0.95,
    }),
  },
  {
    // "Alice works at Google" — employment fact (learning-loop staple).
    re: /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+works at\s+([^.,;]+)/,
    build: (m) => ({
      text: `${m[1].trim()} works at ${m[2].trim()}`,
      kind: "fact",
      key: `employment:${m[1].trim().toLowerCase()}`,
      confidence: 0.9,
      entity: m[1].trim(),
    }),
  },
  {
    // "I live in Jakarta" / "I'm based in Berlin"
    re: /\b(?:i live in|i'm based in|i am based in)\s+([^.,;]+)/i,
    build: (m) => ({
      text: `Lives in ${m[1].trim()}`,
      kind: "fact",
      key: "location",
      confidence: 0.9,
    }),
  },
  {
    // "My timezone is Asia/Jakarta"
    re: /\bmy timezone is\s+([A-Za-z/_+-]+)/i,
    build: (m) => ({
      text: `Timezone is ${m[1].trim()}`,
      kind: "fact",
      key: "timezone",
      confidence: 0.95,
    }),
  },
  {
    // "X is my mentor / sister / co-founder" — person profile
    re: /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+is my\s+([a-z][\w-]*(?:\s+[a-z][\w-]*){0,2})/,
    build: (m) => ({
      text: `${m[1].trim()} is the user's ${m[2].trim()}`,
      kind: "person",
      key: `person:${m[1].trim().toLowerCase()}`,
      confidence: 0.9,
      entity: m[1].trim(),
    }),
  },
  {
    // "I prefer dark mode" / "I love strong coffee"
    re: /\bi\s+(?:prefer|love|like|enjoy)\s+([^.,;]+)/i,
    build: (m) => {
      const obj = m[1].trim();
      return {
        text: `Prefers ${obj}`,
        kind: "preference",
        key: `preference:${headNoun(obj)}`,
        confidence: 0.85,
      };
    },
  },
  {
    // "I don't like meetings" / "I hate slow replies"
    re: /\bi\s+(?:don't|do not|dont|hate|dislike)\s+(?:like\s+|love\s+)?([^.,;]+)/i,
    build: (m) => {
      const obj = m[1].trim();
      return {
        text: `Dislikes ${obj}`,
        kind: "preference",
        key: `preference:${headNoun(obj)}`,
        confidence: 0.85,
      };
    },
  },
  {
    // "I noticed the deploy fails every Friday" — an observation: evidence
    // for a consolidated belief, refined (not replaced) by new evidence.
    re: /\bi\s+(?:noticed|observed)(?:\s+that)?\s+([^.,;]+)/i,
    build: (m) => ({
      text: m[1].trim().replace(/^[a-z]/, (c) => c.toUpperCase()),
      kind: "observation",
      key: `observation:${contentWords(m[1])}`,
      confidence: 0.8,
    }),
  },
  {
    // Indonesian: "Nama saya Alesha" — facts stay in their original language.
    re: /\bnama saya (?:adalah\s+)?([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,3})/i,
    build: (m) => ({
      text: `Nama adalah ${m[1].trim().replace(/[.,;]+$/, "")}`,
      kind: "fact",
      key: "name",
      confidence: 0.95,
    }),
  },
  {
    // Indonesian: "Saya tinggal di Jakarta"
    re: /\bsaya tinggal di\s+([^.,;]+)/i,
    build: (m) => ({
      text: `Tinggal di ${m[1].trim()}`,
      kind: "fact",
      key: "location",
      confidence: 0.9,
    }),
  },
  {
    // Indonesian: "Saya suka kopi tubruk" / "Aku suka begadang"
    re: /\b(?:saya|aku)\s+(?:suka|senang|gemar)\s+([^.,;]+)/i,
    build: (m) => {
      const obj = m[1].trim();
      return {
        text: `Menyukai ${obj}`,
        kind: "preference",
        key: `preference:${headNoun(obj)}`,
        confidence: 0.85,
      };
    },
  },
  {
    // Indonesian: "Saya perhatikan deploy selalu gagal hari Jumat"
    re: /\bsaya perhatikan (?:bahwa\s+)?([^.,;]+)/i,
    build: (m) => ({
      text: m[1].trim().replace(/^[a-z]/, (c) => c.toUpperCase()),
      kind: "observation",
      key: `observation:${contentWords(m[1])}`,
      confidence: 0.8,
    }),
  },
  {
    // "I will launch the site by 1 Dec 2026" — decision with deadline
    re: /\bi will\s+([^.,;]+?)\s+by\s+(.+)$/i,
    build: (m, sentence) => ({
      text: `Will ${m[1].trim()} by ${m[2].trim()}`,
      kind: "decision",
      key: `decision:${contentWords(m[1])}`,
      confidence: 0.85,
      expiresAt: findExpiry(sentence) ?? parseDateExpr(m[2].trim()),
    }),
  },
  {
    // "We decided to skip paid events" / "Agreed to pause minting"
    re: /\b(?:we\s+)?(?:decided|agreed)(?:\s+to|\s+that)?\s+([^.,;]+)/i,
    build: (m) => ({
      text: `Decided: ${m[1].trim()}`,
      kind: "decision",
      key: `decision:${contentWords(m[1])}`,
      confidence: 0.85,
    }),
  },
  {
    // "I use OpenCode on my phone" — tooling fact
    re: /\bi use\s+([^.,;]+?)(?:\s+for\s+([^.,;]+))?$/i,
    build: (m) => ({
      text: m[2] ? `Uses ${m[1].trim()} for ${m[2].trim()}` : `Uses ${m[1].trim()}`,
      kind: "fact",
      key: `tool:${headNoun(m[1])}`,
      confidence: 0.8,
    }),
  },
  {
    // "Remember that the API key expires in 5 days"
    re: /\bremember (?:that\s+)?([^.,;]+)/i,
    build: (m, sentence) => ({
      text: m[1].trim().replace(/^[a-z]/, (c) => c.toUpperCase()),
      kind: "fact",
      key: `fact:${contentWords(m[1])}`,
      confidence: 0.8,
      expiresAt: findExpiry(sentence),
    }),
  },
  {
    // "My wallet is 0x..." / "My email is ..."
    re: /\bmy\s+([a-z][\w-]*)\s+is\s+([^.,;]+)/i,
    build: (m) => ({
      text: `${m[1][0].toUpperCase() + m[1].slice(1)} is ${m[2].trim()}`,
      kind: "fact",
      key: m[1].toLowerCase(),
      confidence: 0.9,
    }),
  },
];

export type LlmExtractFn = (text: string) => Promise<ExtractedClaim[]>;

/**
 * Extract claims from free text. Rule-based; deterministic. If `llmExtract`
 * is supplied, its claims are merged in and win ties (higher confidence).
 */
export async function extractClaims(
  text: string,
  opts: { now?: Date; llmExtract?: LlmExtractFn } = {},
): Promise<ExtractedClaim[]> {
  const now = opts.now ?? new Date();
  const claims: ExtractedClaim[] = [];
  for (const sentence of splitSentences(text)) {
    for (const p of PATTERNS) {
      const m = sentence.match(p.re);
      if (!m) continue;
      const claim = p.build(m, sentence);
      if (claim) {
        // Attach a time box found anywhere in the sentence, if the pattern
        // did not already set one.
        if (claim.expiresAt === undefined) {
          claim.expiresAt = findExpiry(sentence, now);
        }
        claims.push(claim);
      }
      break; // first matching pattern wins per sentence
    }
  }
  if (opts.llmExtract) {
    try {
      const extra = await opts.llmExtract(text);
      for (const c of extra) {
        const dup = claims.find((k) => k.key === c.key);
        if (!dup || (c.confidence ?? 0) > dup.confidence) {
          if (dup) claims.splice(claims.indexOf(dup), 1);
          claims.push(c);
        }
      }
    } catch {
      // LLM hook is best-effort; rule-based claims still stand.
    }
  }
  return claims;
}
