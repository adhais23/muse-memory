import type { ActionFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleMcp } from "~/lib/handlers";

// MCP endpoint — JSON-RPC 2.0 over POST, no auth in the local demo.
// Methods: initialize, tools/list, tools/call
// Primary tools: retain, recall, reflect, context, forget.
// Aliases kept working: memory_add, memory_recall, memory_context, memory_forget.
export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== "POST") {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32600, message: "Invalid Request: use POST with a JSON-RPC 2.0 body." },
        id: null,
      }),
      { status: 405, headers: { "Content-Type": "application/json" } },
    );
  }
  return handleMcp(getEngine(), request);
}
