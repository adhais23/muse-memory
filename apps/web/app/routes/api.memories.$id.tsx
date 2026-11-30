import type { ActionFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleDeleteMemory } from "~/lib/handlers";

export async function action({ request, params }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== "DELETE") {
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }
  return handleDeleteMemory(getEngine(), params.id ?? "");
}
