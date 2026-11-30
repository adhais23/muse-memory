import type { LoaderFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleHistory } from "~/lib/handlers";

export async function loader({ params }: LoaderFunctionArgs) {
  return handleHistory(getEngine(), params.id ?? "");
}
