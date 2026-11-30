import type { ActionFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleAddDocument } from "~/lib/handlers";

export async function action({ request }: ActionFunctionArgs) {
  return handleAddDocument(getEngine(), request);
}
