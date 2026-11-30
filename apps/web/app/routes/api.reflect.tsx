import type { LoaderFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleReflect } from "~/lib/handlers";

export async function loader({ request }: LoaderFunctionArgs) {
  return handleReflect(getEngine(), request);
}
