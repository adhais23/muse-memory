// Cloudflare Workers entry point — CODE ONLY.
// NOT deployed from this VM (no Cloudflare credentials here). The deploy
// target is configured in the repo-root wrangler.toml:
//   main = "apps/web/worker.ts", kv binding MUSE_MEMORY_KV.
//
// The engine is built with CloudflareKvAdapter over env.MUSE_MEMORY_KV, so
// the same JSON API + MCP contract as the local Remix app runs on Workers.
// Deploy steps (when credentials exist): `wrangler kv namespace create
// MUSE_MEMORY_KV`, put the id in wrangler.toml, `npx wrangler deploy`.
import {
  CloudflareKvAdapter,
  MemoryEngine,
  type KvNamespaceLike,
} from "@muse-memory/core";
import { routeApi } from "./app/lib/handlers";

export interface Env {
  MUSE_MEMORY_KV: KvNamespaceLike;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const engine = new MemoryEngine(new CloudflareKvAdapter(env.MUSE_MEMORY_KV));
    const api = await routeApi(engine, request);
    if (api) return api;

    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(
        `<!doctype html><html><head><title>muse-memory</title></head><body>` +
          `<h1>muse-memory</h1>` +
          `<p>Memory &amp; context engine — API + MCP on Cloudflare Workers.</p>` +
          `<ul><li>POST /api/memories</li><li>GET /api/profile</li>` +
          `<li>GET /api/search?q=…</li><li>POST /mcp</li></ul>` +
          `</body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    }
    return new Response(JSON.stringify({ error: "Not found." }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  },
};
