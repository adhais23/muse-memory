import { Link } from "@remix-run/react";
import { cardCls } from "~/components/ui";

export default function Index() {
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h1 className="text-3xl font-bold">Memory &amp; context for AI agents.</h1>
        <p className="max-w-2xl text-slate-600">
          muse-memory remembers like Muse does: durable facts, preferences and
          decisions, people and groups — with provenance, confidence, expiry,
          and a supersede chain so corrections replace old claims instead of
          piling up beside them. Local-first: your memories live in one JSON
          file, and the same engine runs on Cloudflare Workers.
        </p>
        <div className="flex gap-3">
          <Link
            to="/dashboard"
            className="rounded bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Open dashboard
          </Link>
          <Link
            to="/connectors"
            className="rounded border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-white"
          >
            Connectors
          </Link>
        </div>
        <p className="text-xs text-slate-500">
          Demo build — no real accounts. Sign-up stores a salted SHA-256 hash
          in a local JSON file, nothing leaves this machine.
        </p>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className={cardCls}>
          <h2 className="font-semibold">How it remembers</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
            <li>Kinds: fact, preference, decision, person, group.</li>
            <li>Corrections supersede — history is kept, never left active.</li>
            <li>Time-boxed facts expire automatically.</li>
            <li>Profile = static facts + dynamic recent context, one call.</li>
            <li>Hybrid search: memory facts + document chunks, ranked together.</li>
          </ul>
        </div>
        <div className={cardCls}>
          <h2 className="font-semibold">Use it from anywhere</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
            <li>
              JS SDK: <code className="rounded bg-slate-100 px-1">new MuseMemory({"{"} baseUrl {"}"})</code> — local or remote, same API.
            </li>
            <li>JSON API under /api/* (see below).</li>
            <li>MCP endpoint at /mcp — primary verbs retain, recall, reflect, context, forget (memory_* names kept as aliases).</li>
            <li>Reflect: connections, risks and open items for a question — on the dashboard and at /api/reflect.</li>
            <li>Connectors: local files work now; Drive &amp; Notion are OAuth-ready stubs.</li>
          </ul>
        </div>
      </section>

      <section className={cardCls}>
        <h2 className="font-semibold">API quick reference</h2>
        <pre className="mt-3 overflow-x-auto rounded bg-slate-900 p-4 text-xs text-slate-100">{`POST   /api/memories      { content, containerTag?, kind?, ... } -> { memories }
GET    /api/memories?containerTag=&kind=&activeOnly=   -> { memories }
GET    /api/profile?containerTag=                      -> Profile
GET    /api/search?q=&containerTag=&limit=             -> { hits }
GET    /api/reflect?question=&containerTag=             -> Reflection
GET    /api/pages?containerTag=                         -> { files: { "MEMORY.md": "...", "people/<Name>.md": "..." } }
DELETE /api/memories/:id                               -> { ok }
POST   /api/expire                                     -> { expired }
POST   /api/documents     { title, content, ... }      -> { id, title }
GET    /api/history/:id                                -> { chain }
POST   /mcp               JSON-RPC 2.0: initialize, tools/list, tools/call`}</pre>
      </section>
    </div>
  );
}
