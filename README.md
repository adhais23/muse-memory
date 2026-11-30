# muse-memory

**Memory & context engine for AI — so your agent stops forgetting you between conversations.**

Muse-memory learns from conversations, extracts facts, builds user profiles, and delivers the right context at the right time. It is built from scratch in the same category as [Supermemory](https://github.com/supermemoryai/supermemory) and [Hindsight](https://github.com/vectorize-io/hindsight) — but adapted to **Muse's memory model** (see [How it maps to Muse](#how-it-maps-to-muse)), local-first, and zero-config: no vector database to run, no chunking strategy to tune, no Docker required.

```
npm install muse-memory        # or: pip install muse-memory
```

```ts
import { MuseMemory, withMemory } from "muse-memory";

const mem = new MuseMemory(); // local store in ~/.muse-memory

// Retain — learn from a turn (facts, preferences, decisions extracted)
await mem.retain({ content: "My name is Alesha. I prefer dark mode." });

// Recall — hybrid memory + document search, one ranked list
const hits = await mem.recall("what are my preferences?");

// Reflect — deeper analysis: connections, risks, open commitments
const r = await mem.reflect("what risks should I watch on this project?");

// Profile — static facts + dynamic recent context, one call
const profile = await mem.profile();
```

```python
from muse_memory import MuseMemory

mem = MuseMemory()  # local store in ~/.muse-memory
mem.retain("Alice works at Google.")
mem.recall("Where does Alice work?")  # → Alice works at Google
```

```ts
// 2-line LLM wrapper (OpenAI-compatible client): auto-recall before the
// call, auto-retain after it — the agent gets smarter every turn.
const client = withMemory(openai, mem);
await client.chat.completions.create({ model: "gpt-4o", messages });
```

## How it maps to Muse

Muse's memory (`MEMORY.md` + daily notes + people/group pages) is the design:

| Muse | muse-memory |
| --- | --- |
| Facts / Preferences / Commitments | `kind: fact \| preference \| decision` (+ `person`, `group`, `observation`) |
| People & group pages | `kind: person/group` + per-person pages |
| Corrections supersede | Newer claim with same bank + key deactivates the old one; `history()` shows what replaced what |
| Time-boxed facts expire | `expiresAt`; auto-swept on every read (decisions exempt — a passed deadline makes them *overdue*, not erased) |
| Static profile + recent activity | `profile()` returns both in one call |
| Memory is not RAG | Hybrid recall: memory facts + document chunks in one ranked list |
| Never log secrets | **Memory defense ON by default** — secrets are blocked before storage |
| MEMORY.md as living doc | `pages()` exports the store as markdown; `exportPages()` writes `.md` files |

### The learning loop

Memory is not just storage — it is how the agent improves. A correction is a
learning: retain `"Alice works at Google"`, later retain `"Alice works at
Meta"` — recall returns **Meta**, and the supersede chain keeps Google as
evidence of the correction. Observations work the same way, but by
*refinement* instead of replacement: repeated evidence strengthens the belief
(`proofCount` grows, exact quotes kept in `evidence`) instead of silently
overwriting it.

### Banks (strict isolation)

A **bank** is one isolated store — a user, an agent, a project. The bank id is
the `containerTag` (`"default"`, `"work"`, `"personal"`, ...). Banks never leak
into each other: the same key in two banks lives independently, and search /
profile / reflect are always scoped to one bank. Tested.

### Memory defense (default ON)

Every retain passes through a secret scan *before* anything reaches storage.
Blocked by default: API keys (`sk-…`, `ghp_…`, `AKIA…`, …), auth tokens,
password assignments, private-key blocks, 12/24-word seed phrases. Policy per
engine: `"block"` (default — refuse the item, nothing stored, nothing logged),
`"redact"` (replace with `[REDACTED]`), `"off"` (opt-out). Ordinary PII you
may legitimately want remembered — your own email, phone, wallet address — is
**not** blocked.

### Recall

Implemented locally, zero config: **BM25 keyword** search + temporal filtering
+ recency blending over memories and document chunks. A `RetrievalStrategy`
interface lets you plug in a vector leg (`VectorStrategy` + your own embedding
function) or a graph leg later — the engine never pretends to do semantic
search it cannot do. Documented in `packages/core/src/retrieval.ts`.

### Pages (mental models as markdown)

A page is a standing answer over the store — reading one is a plain read, no
retrieval or LLM call. `pages()` returns `MEMORY.md` (Facts / Preferences /
Commitments / Observations / People / Corrections) plus one page per person,
and `exportPages(dir)` writes them as ordinary `.md` files, wiki-style.

### Multilingual by default

Facts stay in their original language — Indonesian input stays Indonesian
(`"Saya suka kopi tubruk"` → `Menyukai kopi tubruk`), entities keep native
script. Tested.

## Packages

| Package | What it is |
| --- | --- |
| `packages/core` | `@muse-memory/core` — engine, extraction, storage, defense, retrieval |
| `packages/js` | `muse-memory` — JS/TS SDK (local + remote modes) + `withMemory` LLM wrapper |
| `packages/python` | `muse-memory` — Python SDK, same semantics, same store format |
| `apps/web` | Remix + Tailwind web app: demo sign-up, dashboard, connectors, MCP endpoint |

All three SDKs cover the same verbs with the same semantics:
`retain` / `recall` / `reflect` / `profile` (+ `add`/`search` as aliases),
`list`, `forget`, `expire`, `history`, `addDocument`. The TS and Python
stores are byte-compatible: a `store.json` written by one loads in the other
(verified both directions).

## Quickstart (local)

```bash
git clone https://github.com/adhais23/muse-memory.git
cd muse-memory
npm install
npm test          # core + JS SDK tests
```

```bash
# Python SDK
cd packages/python
python3 -m unittest discover -s tests -v
pip install -e .  # in a venv
```

### Web app

```bash
cd apps/web
npm install
npm run dev       # Remix dev server
```

Smoke test (against the running app):

```bash
curl -X POST localhost:3000/api/memories \
  -H 'Content-Type: application/json' \
  -d '{"content": "My name is Alesha. I prefer dark mode."}'
curl "localhost:3000/api/profile"
curl "localhost:3000/api/search?q=dark%20mode"
curl -X POST localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Architecture

```
apps/web            Remix + Tailwind — dashboard, connectors, MCP endpoint
packages/js         muse-memory SDK — local engine or HTTP client + LLM wrapper
packages/python     muse-memory SDK — same engine, same store.json format
packages/core
  src/engine.ts     MemoryEngine: retain/recall/reflect/profile/pages/...
  src/extraction.ts rule-based claim extraction (EN + ID), no paid model
  src/defense.ts    secret scanning (block/redact/off)
  src/retrieval.ts  BM25 + RetrievalStrategy plug-in point
  src/storage.ts    LocalFileAdapter (JSON, one dir) + CloudflareKvAdapter
```

Storage is one JSON file (`~/.muse-memory/store.json` by default, or
`MUSE_MEMORY_DIR`): easy to back up, move, or inspect. The engine talks only
to the `StorageAdapter` interface, so the same code runs locally and on
Cloudflare KV.

## Deploy to Cloudflare Workers

The deploy target is Workers + KV (see `wrangler.toml`). Code is complete;
deployment itself is **not verified live** (no Cloudflare credentials on the
build VM):

```bash
npx wrangler kv:namespace create MUSE_MEMORY_KV
# put the id in wrangler.toml, then:
npx wrangler deploy
```

The web app's `worker.ts` builds the engine with `CloudflareKvAdapter` from
the `MUSE_MEMORY_KV` binding. Locally it uses `LocalFileAdapter` instead.

## Deployment alternative: Python server + Docker (documented, not verified)

If you prefer a Python server: wrap the Python SDK in a small HTTP server
(FastAPI/Flask exposing `retain`/`recall`/`reflect`/`profile`) and ship it
with Docker Compose (server + a volume for `~/.muse-memory`). This shape is
documented here as an alternative only — **Docker is not available on the
build VM, so no image was built or tested here**. The verified path stays the
local file adapter + tests + the curl smoke test above.

## MCP

One endpoint per bank/store: `POST /mcp` (JSON-RPC 2.0). Tools: `retain`,
`recall`, `reflect`, `context` (profile), `forget` — with `memory_add`,
`memory_recall`, `memory_context`, `memory_forget` kept as aliases. Point
Claude Desktop / VS Code at the endpoint and the assistant gets persistent
memory.

## Connectors

Framework + a **working local-file connector** (upload a `.txt`/`.md` file →
ingested as a document for RAG). Google Drive and Notion are OAuth-ready
**stubs**, clearly labeled "needs credentials" — they do not fake a live
connection.

## What's stubbed / what's next

- **Vector / graph recall legs** — interface exists (`RetrievalStrategy`,
  `VectorStrategy`); no embedding provider is bundled. Local recall is
  BM25 + temporal.
- **Google Drive / Notion connectors** — stubs awaiting OAuth credentials.
- **Hosted platform / auth** — the web app's sign-up is a **demo** (hashed
  passwords, local JSON user store, clearly labeled). No real accounts.
- **Cloudflare deploy** — code complete, not run live here.
- **Python LLM wrapper** — implemented and tested in `packages/python`
  (`muse_memory.with_memory`, same 2-line shape as the JS wrapper).
- **Coding-agents use case (designed)** — a per-repo memory built from git
  history and past sessions, injected when the agent starts, with curated
  pages for architecture / conventions / in-flight work. Not implemented in
  this MVP; the pieces it needs (banks per repo, pages export, reflect) are
  all in place.

## License

MIT — see [LICENSE](LICENSE).
