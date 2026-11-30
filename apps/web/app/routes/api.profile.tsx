import type { LoaderFunctionArgs } from "@remix-run/node";
import { getEngine } from "~/lib/engine.server";
import { handleProfile } from "~/lib/handlers";

export async function loader({ request }: LoaderFunctionArgs) {
  return handleProfile(getEngine(), request);
}
