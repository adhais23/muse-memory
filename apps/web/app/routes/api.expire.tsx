import type { ActionFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleExpire } from "~/lib/handlers";

export async function action({ request }: ActionFunctionArgs) {
  if (request.method.toUpperCase() !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }
  return handleExpire(getEngine());
}
