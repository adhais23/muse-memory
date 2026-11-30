import type { LoaderFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleSearch } from "~/lib/handlers";

export async function loader({ request }: LoaderFunctionArgs) {
  return handleSearch(getEngine(), request);
}
