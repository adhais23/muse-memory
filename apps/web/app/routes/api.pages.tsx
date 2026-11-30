import type { LoaderFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handlePages } from "~/lib/handlers";

export async function loader({ request }: LoaderFunctionArgs) {
  return handlePages(getEngine(), request);
}
