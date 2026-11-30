// Memory defense — secret scanning for every retain.
//
// Muse never logs secrets, so the engine enforces that by default: every
// add()/addDocument() passes through here BEFORE anything reaches storage.
// Default policy is "block": an item containing a high-confidence secret is
// refused outright (nothing is stored, nothing is logged — not even the
// secret itself). "redact" replaces matches with [REDACTED] and stores the
// rest. "off" disables the scan (per-bank opt-out; not recommended).
//
// Scope is deliberately SECRETS only (keys, tokens, passwords, seed phrases,
// private keys). Ordinary PII the user may legitimately want remembered —
// their own email, phone, wallet address — is NOT blocked.

export type DefenseMode = "block" | "redact" | "off";

export interface SecretFinding {
  /** What kind of secret, e.g. "api-key", "private-key". Never the value. */
  kind: string;
  /** Character offset of the match (for redaction). */
  index: number;
  length: number;
}

const SECRET_PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: "api-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/ },
  { kind: "api-key", re: /\bghp_[A-Za-z0-9]{20,}/ },
  { kind: "api-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "api-key", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { kind: "api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "api-key", re: /\bapi[_-]?key\s*[:=]\s*['"]?[A-Za-z0-9_\-.]{16,}['"]?/i },
  { kind: "token", re: /\b(?:auth[_-]?)?token\s*[:=]\s*['"]?[A-Za-z0-9_\-.]{16,}['"]?/i },
  { kind: "token", re: /\bBearer\s+[A-Za-z0-9_\-.]{16,}/ },
  { kind: "password", re: /\bpassw(?:or)?d\s*[:=]\s*\S{4,}/i },
  { kind: "private-key", re: /\b0x[0-9a-fA-F]{64}\b/ },
  // Seed / recovery phrase: keyword-anchored 12- or 24-word sequences.
  {
    kind: "seed-phrase",
    re: /\b(?:seed(?:\s+phrase)?|mnemonic|recovery\s+phrase)\b[^.\n]{0,80}?((?:[a-z]{3,8}\s+){11}[a-z]{3,8}|(?:[a-z]{3,8}\s+){23}[a-z]{3,8})/i,
  },
];

/** Scan text for secrets. Returns findings (kinds + positions, never values). */
export function scanForSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { kind, re } of SECRET_PATTERNS) {
    const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
    const global = new RegExp(re.source, flags);
    for (const m of text.matchAll(global)) {
      findings.push({ kind, index: m.index ?? 0, length: m[0].length });
    }
  }
  return findings;
}

export class SecretDetectedError extends Error {
  readonly kinds: string[];
  constructor(kinds: string[]) {
    super(
      `Memory defense blocked this item: it contains ${[...new Set(kinds)].join(", ")}. ` +
        `Secrets are never stored. Remove the secret and try again.`,
    );
    this.name = "SecretDetectedError";
    this.kinds = [...new Set(kinds)];
  }
}

export interface DefenseResult {
  /** "block" refused the item; "redact" cleaned it; "off"/clean passed it. */
  action: "blocked" | "redacted" | "allowed";
  text: string;
  kinds: string[];
}

/**
 * Apply the defense policy to text about to be retained.
 * Default mode is "block".
 */
export function applyDefense(
  text: string,
  mode: DefenseMode = "block",
): DefenseResult {
  if (mode === "off") return { action: "allowed", text, kinds: [] };
  const findings = scanForSecrets(text);
  if (findings.length === 0) return { action: "allowed", text, kinds: [] };
  const kinds = findings.map((f) => f.kind);
  if (mode === "block") {
    throw new SecretDetectedError(kinds);
  }
  // redact: replace matches (from the end so offsets stay valid).
  let out = text;
  for (const f of [...findings].sort((a, b) => b.index - a.index)) {
    out = out.slice(0, f.index) + "[REDACTED]" + out.slice(f.index + f.length);
  }
  return { action: "redacted", text: out, kinds };
}
