import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleAddMemory, handleListMemories } from "~/lib/handlers";

export async function loader({ request }: LoaderFunctionArgs) {
  return handleListMemories(getEngine(), request);
}

export async function action({ request }: ActionFunctionArgs) {
  return handleAddMemory(getEngine(), request);
}
