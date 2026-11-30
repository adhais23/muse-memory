import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { redirect } from "@remix-run/node";
import { destroySession } from "~/lib/auth.server";

export async function loader({ request }: LoaderFunctionArgs) {
  void request;
  return redirect("/");
}

export async function action({ request }: ActionFunctionArgs) {
  const cookie = await destroySession(request);
  return redirect("/", { headers: { "Set-Cookie": cookie } });
}
