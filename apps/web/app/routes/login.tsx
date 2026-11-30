import type { ActionFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, Link, useActionData } from "@remix-run/react";
import { btnCls, cardCls, inputCls, labelCls } from "~/components/ui";
import { createUserSession, verifyUser } from "~/lib/auth.server";

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const user = await verifyUser(email, password);
  if (!user) {
    return json({ error: "No demo account matches that email/password." }, { status: 401 });
  }
  const cookie = await createUserSession(user.id);
  return redirect("/dashboard", { headers: { "Set-Cookie": cookie } });
}

export default function Login() {
  const data = useActionData<typeof action>();
  return (
    <div className={cardCls + " mx-auto max-w-md"}>
      <h1 className="text-xl font-bold">Log in</h1>
      <p className="mt-1 rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">
        Demo — no real accounts. Demo credentials only.
      </p>
      {data?.error ? (
        <p className="mt-3 rounded bg-red-50 px-3 py-2 text-sm text-red-700">{data.error}</p>
      ) : null}
      <Form method="post" className="mt-4 space-y-4">
        <div>
          <label className={labelCls} htmlFor="email">Email</label>
          <input id="email" name="email" type="email" required className={inputCls} autoComplete="email" />
        </div>
        <div>
          <label className={labelCls} htmlFor="password">Password</label>
          <input id="password" name="password" type="password" required className={inputCls} autoComplete="current-password" />
        </div>
        <button className={btnCls} type="submit">Log in</button>
      </Form>
      <p className="mt-4 text-sm text-slate-600">
        No demo account yet? <Link to="/signup" className="text-indigo-600 underline">Sign up</Link>
      </p>
    </div>
  );
}
