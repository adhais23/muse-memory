import type { ActionFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, Link, useActionData } from "@remix-run/react";
import { btnCls, cardCls, inputCls, labelCls } from "~/components/ui";
import { createUser, createUserSession } from "~/lib/auth.server";

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const name = String(form.get("name") ?? "");
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const { user, error } = await createUser(name, email, password);
  if (error || !user) return json({ error: error ?? "Could not create account." }, { status: 400 });
  const cookie = await createUserSession(user.id);
  return redirect("/dashboard", { headers: { "Set-Cookie": cookie } });
}

export default function Signup() {
  const data = useActionData<typeof action>();
  return (
    <div className={cardCls + " mx-auto max-w-md"}>
      <h1 className="text-xl font-bold">Create a demo account</h1>
      <p className="mt-1 rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">
        Demo — no real accounts. Stored locally in a JSON file with a salted
        SHA-256 password hash. Never use a real password here.
      </p>
      {data?.error ? (
        <p className="mt-3 rounded bg-red-50 px-3 py-2 text-sm text-red-700">{data.error}</p>
      ) : null}
      <Form method="post" className="mt-4 space-y-4">
        <div>
          <label className={labelCls} htmlFor="name">Name</label>
          <input id="name" name="name" className={inputCls} autoComplete="name" />
        </div>
        <div>
          <label className={labelCls} htmlFor="email">Email</label>
          <input id="email" name="email" type="email" required className={inputCls} autoComplete="email" />
        </div>
        <div>
          <label className={labelCls} htmlFor="password">Password (min 8 characters)</label>
          <input id="password" name="password" type="password" required minLength={8} className={inputCls} autoComplete="new-password" />
        </div>
        <button className={btnCls} type="submit">Sign up</button>
      </Form>
      <p className="mt-4 text-sm text-slate-600">
        Already have a demo account? <Link to="/login" className="text-indigo-600 underline">Log in</Link>
      </p>
    </div>
  );
}
