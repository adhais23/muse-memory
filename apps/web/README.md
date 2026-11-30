# muse-memory — web app

Remix v2 + Tailwind CSS demo app for the `@muse-memory/core` engine.
Local-first: the memory store is a JSON file in `./data` (or
`MUSE_MEMORY_DIR`). No secrets, no API keys, no Docker.

## Run

```bash
# from the repo root (workspace install — see note below)
npm install
cd apps/web
npm run dev      # http://localhost:5173
# or: npm run build && npm start   # remix-serve on the production build
```

Env vars:

- `MUSE_MEMORY_DIR` — store directory (default `./data` next to this README).
- `SESSION_SECRET` — cookie signing secret for demo auth. If unset, an
  ephemeral random secret is generated per process (sessions won't survive
  a restart). Nothing is hardcoded.

## Pages

- `/` — landing: what muse-memory is, API quick reference.
- `/signup`, `/login` — **Demo — no real accounts.** Users are stored in
  `./data/users.json`; passwords are SHA-256(salt + ":" + password) with a
  per-user salt, never plaintext. Session via signed cookie.
- `/dashboard` (login required) — list memories with kind filter + search,
  add-memory form, forget buttons, expire sweep, profile view (static vs
  dynamic, people & groups).
- `/connectors` — connector registry + local-file ingestion.

## JSON API (matches the JS SDK remote-mode contract, `packages/js`)

| Route | Result |
| --- | --- |
| `POST /api/memories` | `{ memories }` |
| `GET /api/memories?containerTag=&kind=&activeOnly=` | `{ memories }` |
| `GET /api/profile?containerTag=` | `Profile` (unwrapped) |
| `GET /api/search?q=&containerTag=&limit=` | `{ hits }` |
| `GET /api/reflect?question=&containerTag=` | `Reflection` (unwrapped) |
| `GET /api/pages?containerTag=` | `{ files: { "MEMORY.md": "...", "people/<Name>.md": "..." } }` |
| `DELETE /api/memories/:id` | `{ ok }` |
| `POST /api/expire` | `{ expired }` |
| `POST /api/documents` | `{ id, title }` |
| `GET /api/history/:id` | `{ chain }` |

## MCP — `POST /mcp` (JSON-RPC 2.0, no auth in the local demo)

Methods: `initialize`, `tools/list`, `tools/call`. Primary tools: `retain`
(content, containerTag?, kind?), `recall` (query, containerTag?, limit?),
`reflect` (question, containerTag?), `context` (containerTag?), `forget`
(id). Aliases kept working: `memory_add`, `memory_recall`,
`memory_context`, `memory_forget`.

## Connectors

- **Local files (.txt / .md)** — working. Upload or paste on
  `/connectors`; ingested as a document (`source: connector:local-file`),
  searchable via `/api/search`.
- **Google Drive / Notion** — OAuth-ready stubs, labelled "Needs
  credentials — not connected". The Connect button explains which
  credential is required. No live connection is faked, no tokens stored.

## Cloudflare Workers — `worker.ts` (code only, NOT deployed)

Builds the engine with `CloudflareKvAdapter(env.MUSE_MEMORY_KV)` and serves
the same API + MCP routes via the shared handlers in
`app/lib/handlers.ts`. Deploy (when Cloudflare credentials exist):
create the KV namespace, put its id in the repo-root `wrangler.toml`,
`npx wrangler deploy`. Not attempted on this VM.

## Known quirks (not bugs in this app)

1. **npm on this VM rejects the `workspace:` protocol** (verified with a
   minimal repro: `EUNSUPPORTEDPROTOCOL`). This app therefore declares
   `"@muse-memory/core": "*"` — the same form `packages/js` uses — and
   npm links it to the workspace package. Install must run from the repo
   root so npm sees the workspaces.
2. **Rebuild the core after its source changes.** The web app imports the
   compiled `@muse-memory/core` (`dist/index.js`, per the package's
   exports). After pulling new core source, run
   `npm run build -w @muse-memory/core` (and `npm test -w
   @muse-memory/core`) before building the web app. Note: an older core
   build emitted `dist/src/*`; a stale `dist/src/` directory may still
   exist next to the current `dist/*.js` output — the current entry is
   `dist/index.js`.
