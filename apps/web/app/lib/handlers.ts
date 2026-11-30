// Shared request handlers for the JSON API and the MCP endpoint.
// Used by the Remix resource routes (app/routes/api.* / mcp.tsx) AND by
// worker.ts (Cloudflare Workers entry), so the HTTP contract is identical
// in both runtimes. Shapes match the JS SDK remote-mode contract in
// packages/js/src/index.ts exactly.
import type { Memory, MemoryEngine } from "@muse-memory/core";
import { SecretDetectedError } from "@muse-memory/core";

// Memory defense errors are client errors (400), not server errors (500):
// the message names only the secret KIND, never the secret itself.
function isDefenseError(e: unknown): e is SecretDetectedError {
  return e instanceof SecretDetectedError;
}

// Minimal JSON responder (plain Web Response — works in Node and in Workers).
function json(data: unknown, init?: { status?: number }) {
  return new Response(JSON.stringify(data), {
    status: init?.status ?? 200,
    headers: { "Content-Type": "application/json" },
  });
}

function err(message: string, status = 400) {
  return json({ error: message }, { status });
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const asString = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const asNumber = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

// --- Memories ---------------------------------------------------------------

export async function handleListMemories(engine: MemoryEngine, request: Request) {
  const url = new URL(request.url);
  const containerTag = url.searchParams.get("containerTag") || undefined;
  const kind = url.searchParams.get("kind") || undefined;
  const activeOnly = url.searchParams.get("activeOnly") === "true";
  const memories = await engine.list(containerTag, {
    kind: kind as Memory["kind"] | undefined,
    activeOnly,
  });
  return json({ memories });
}

export async function handleAddMemory(engine: MemoryEngine, request: Request) {
  const body = await readJson(request);
  if (!body) return err("Invalid JSON body.");
  const content = asString(body.content);
  if (!content) return err("Field 'content' is required.");
  try {
    const memories = await engine.add({
      content,
      containerTag: asString(body.containerTag),
      source: asString(body.source),
      kind: body.kind as Memory["kind"] | undefined,
      key: asString(body.key),
      expiresAt: (body.expiresAt as string | null) ?? undefined,
      confidence: asNumber(body.confidence),
      entity: asString(body.entity),
    });
    return json({ memories }, { status: 201 });
  } catch (e) {
    if (isDefenseError(e)) return err(e.message, 400);
    throw e;
  }
}

export async function handleDeleteMemory(engine: MemoryEngine, id: string) {
  const ok = await engine.forget(id);
  return json({ ok });
}

// --- Profile / search / expire / documents / history ------------------------

export async function handleProfile(engine: MemoryEngine, request: Request) {
  const url = new URL(request.url);
  const containerTag = url.searchParams.get("containerTag") || "default";
  // SDK contract: the Profile object itself is the response body.
  return json(await engine.profile(containerTag));
}

export async function handleSearch(engine: MemoryEngine, request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  if (!q.trim()) return err("Query parameter 'q' is required.");
  const limit = Number(url.searchParams.get("limit") ?? "10");
  const hits = await engine.search(q, {
    containerTag: url.searchParams.get("containerTag") || undefined,
    limit: Number.isFinite(limit) && limit > 0 ? limit : 10,
  });
  return json({ hits });
}

export async function handleExpire(engine: MemoryEngine) {
  const expired = await engine.expire();
  return json({ expired });
}

export async function handleAddDocument(engine: MemoryEngine, request: Request) {
  const body = await readJson(request);
  if (!body) return err("Invalid JSON body.");
  const title = asString(body.title);
  const content = asString(body.content);
  if (!title) return err("Field 'title' is required.");
  if (!content) return err("Field 'content' is required.");
  try {
    const doc = await engine.addDocument({
      title,
      content,
      containerTag: asString(body.containerTag),
      source: asString(body.source),
    });
    return json({ id: doc.id, title: doc.title }, { status: 201 });
  } catch (e) {
    if (isDefenseError(e)) return err(e.message, 400);
    throw e;
  }
}

export async function handleHistory(engine: MemoryEngine, id: string) {
  const chain = await engine.history(id);
  return json({ chain });
}

// --- Reflect / pages ---------------------------------------------------------

export async function handleReflect(engine: MemoryEngine, request: Request) {
  const url = new URL(request.url);
  const question = url.searchParams.get("question") ?? "";
  if (!question.trim()) return err("Query parameter 'question' is required.");
  const containerTag = url.searchParams.get("containerTag") || "default";
  // SDK contract: the Reflection object itself is the response body.
  return json(await engine.reflect(question, containerTag));
}

export async function handlePages(engine: MemoryEngine, request: Request) {
  const url = new URL(request.url);
  const containerTag = url.searchParams.get("containerTag") || "default";
  const files = await engine.pages(containerTag);
  return json({ files });
}

/** Route an /api/* or /mcp request to the right handler. Returns null when
 *  the path is not an API path (the caller decides what to do then). */
export async function routeApi(
  engine: MemoryEngine,
  request: Request,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (pathname === "/api/memories" && method === "GET") return handleListMemories(engine, request);
  if (pathname === "/api/memories" && method === "POST") return handleAddMemory(engine, request);
  if (pathname.startsWith("/api/memories/") && method === "DELETE") {
    return handleDeleteMemory(engine, decodeURIComponent(pathname.slice("/api/memories/".length)));
  }
  if (pathname === "/api/profile" && method === "GET") return handleProfile(engine, request);
  if (pathname === "/api/search" && method === "GET") return handleSearch(engine, request);
  if (pathname === "/api/expire" && method === "POST") return handleExpire(engine);
  if (pathname === "/api/documents" && method === "POST") return handleAddDocument(engine, request);
  if (pathname.startsWith("/api/history/") && method === "GET") {
    return handleHistory(engine, decodeURIComponent(pathname.slice("/api/history/".length)));
  }
  if (pathname === "/api/reflect" && method === "GET") return handleReflect(engine, request);
  if (pathname === "/api/pages" && method === "GET") return handlePages(engine, request);
  if (pathname === "/mcp" && method === "POST") return handleMcp(engine, request);
  return null;
}

// --- MCP (JSON-RPC 2.0, no auth in the local demo) --------------------------

export const MCP_TOOLS = [
  {
    name: "retain",
    description: "Primary verb — retain information: extract facts, preferences and decisions from text and store them as memories.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "Text to learn from." },
        containerTag: { type: "string", description: "Scope tag, e.g. 'default', 'work', 'personal'." },
        kind: { type: "string", description: "Optional: store verbatim under this kind (fact, preference, decision, person, group)." },
      },
      required: ["content"],
    },
  },
  {
    name: "recall",
    description: "Primary verb — recall stored information: search memories and documents for a query, ranked by relevance.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." },
        containerTag: { type: "string" },
        limit: { type: "number", description: "Max hits (default 10)." },
      },
      required: ["query"],
    },
  },
  {
    name: "reflect",
    description: "Primary verb — reflect on a question: connections between memories, risks (overdue decisions, facts expiring soon, changed minds) and open commitments.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Question to reflect on." },
        containerTag: { type: "string", description: "Scope tag (default 'default')." },
      },
      required: ["question"],
    },
  },
  {
    name: "context",
    description: "Primary verb — get the context profile for a scope: static facts + dynamic recent context.",
    inputSchema: {
      type: "object",
      properties: {
        containerTag: { type: "string", description: "Scope tag (default 'default')." },
      },
    },
  },
  {
    name: "forget",
    description: "Primary verb — hard-delete a memory by id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Memory id, e.g. mem_..." },
      },
      required: ["id"],
    },
  },
  // Backwards-compatible aliases for the earlier memory_* tool names.
  {
    name: "memory_add",
    description: "Alias of retain: store information from text as memories.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        containerTag: { type: "string" },
      },
      required: ["content"],
    },
  },
  {
    name: "memory_recall",
    description: "Alias of recall: search memories and documents.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        containerTag: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_context",
    description: "Alias of context: get the profile for a scope.",
    inputSchema: {
      type: "object",
      properties: {
        containerTag: { type: "string" },
      },
    },
  },
  {
    name: "memory_forget",
    description: "Alias of forget: hard-delete a memory by id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
];

// Earlier memory_* names map onto the primary verbs.
const TOOL_ALIASES: Record<string, string> = {
  memory_add: "retain",
  memory_recall: "recall",
  memory_context: "context",
  memory_forget: "forget",
};

function mcpResult(id: unknown, result: unknown) {
  return json({ jsonrpc: "2.0", result, id: id ?? null });
}

function mcpError(id: unknown, code: number, message: string) {
  return json({ jsonrpc: "2.0", error: { code, message }, id: id ?? null });
}

function mcpText(text: string) {
  return { content: [{ type: "text", text }] };
}

export async function handleMcp(engine: MemoryEngine, request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return mcpError(null, -32700, "Parse error: body is not valid JSON.");
  }
  const id = body.id ?? null;
  if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return mcpError(id, -32600, "Invalid Request: expected JSON-RPC 2.0 with a method.");
  }
  const method = body.method;
  const params = (body.params ?? {}) as Record<string, unknown>;
  const args = (params.arguments ?? params) as Record<string, unknown>;

  try {
    switch (method) {
      case "initialize":
        return mcpResult(id, {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "muse-memory", version: "0.1.0" },
        });
      case "tools/list":
        return mcpResult(id, { tools: MCP_TOOLS });
      case "tools/call": {
        const rawName = params.name as string | undefined;
        if (typeof rawName !== "string") {
          return mcpError(id, -32602, "Invalid params: tools/call requires a tool 'name'.");
        }
        const name = TOOL_ALIASES[rawName] ?? rawName;
        switch (name) {
          case "retain": {
            const content = asString(args.content);
            if (!content) return mcpError(id, -32602, "Invalid params: retain requires 'content'.");
            const memories = await engine.add({
              content,
              containerTag: asString(args.containerTag),
              kind: args.kind as Memory["kind"] | undefined,
              source: "mcp",
            });
            return mcpResult(id, mcpText(JSON.stringify(memories, null, 2)));
          }
          case "recall": {
            const query = asString(args.query);
            if (!query) return mcpError(id, -32602, "Invalid params: recall requires 'query'.");
            const limit = asNumber(args.limit);
            const hits = await engine.search(query, {
              containerTag: asString(args.containerTag),
              limit: limit ?? 10,
            });
            return mcpResult(id, mcpText(JSON.stringify(hits, null, 2)));
          }
          case "reflect": {
            const question = asString(args.question);
            if (!question) return mcpError(id, -32602, "Invalid params: reflect requires 'question'.");
            const reflection = await engine.reflect(question, asString(args.containerTag) ?? "default");
            return mcpResult(id, mcpText(JSON.stringify(reflection, null, 2)));
          }
          case "context": {
            const profile = await engine.profile(asString(args.containerTag) ?? "default");
            return mcpResult(id, mcpText(JSON.stringify(profile, null, 2)));
          }
          case "forget": {
            const memId = asString(args.id);
            if (!memId) return mcpError(id, -32602, "Invalid params: forget requires 'id'.");
            const ok = await engine.forget(memId);
            return mcpResult(id, mcpText(JSON.stringify({ ok }, null, 2)));
          }
          default:
            return mcpError(id, -32602, `Unknown tool: ${rawName}`);
        }
      }
      default:
        return mcpError(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (isDefenseError(e)) {
      return mcpError(id, -32602, `Invalid params: ${e.message}`);
    }
    return mcpError(id, -32603, `Internal error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
