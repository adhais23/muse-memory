import type { LinksFunction, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import {
  Form,
  Link,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLoaderData,
} from "@remix-run/react";
import stylesheet from "./tailwind.css?url";
import { getUser } from "./lib/auth.server";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: stylesheet },
];

export async function loader({ request }: LoaderFunctionArgs) {
  const user = await getUser(request);
  return json({ user: user ? { name: user.name, email: user.email } : null });
}

export default function App() {
  const { user } = useLoaderData<typeof loader>();
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body className="min-h-screen bg-slate-50 text-slate-900">
        <header className="border-b border-slate-200 bg-white">
          <nav className="mx-auto flex max-w-4xl flex-wrap items-center gap-4 px-4 py-3">
            <Link to="/" className="text-lg font-bold text-indigo-700">
              muse-memory
            </Link>
            <Link to="/dashboard" className="text-sm text-slate-600 hover:text-slate-900">
              Dashboard
            </Link>
            <Link to="/connectors" className="text-sm text-slate-600 hover:text-slate-900">
              Connectors
            </Link>
            <span className="ml-auto flex items-center gap-3 text-sm">
              {user ? (
                <>
                  <span className="text-slate-600">{user.name}</span>
                  <Form method="post" action="/logout">
                    <button className="rounded border border-slate-300 px-2 py-1 text-slate-700 hover:bg-slate-100">
                      Log out
                    </button>
                  </Form>
                </>
              ) : (
                <>
                  <Link to="/login" className="text-slate-600 hover:text-slate-900">
                    Log in
                  </Link>
                  <Link
                    to="/signup"
                    className="rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-700"
                  >
                    Sign up
                  </Link>
                </>
              )}
            </span>
          </nav>
        </header>
        <main className="mx-auto max-w-4xl px-4 py-8">
          <Outlet />
        </main>
        <footer className="mx-auto max-w-4xl px-4 pb-8 text-xs text-slate-500">
          muse-memory — local-first memory &amp; context engine. Demo build: no
          real accounts, no real tokens.
        </footer>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}
