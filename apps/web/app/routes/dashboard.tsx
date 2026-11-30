import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import { Form, useLoaderData, useSearchParams } from "@remix-run/react";
import { btnCls, cardCls, inputCls, labelCls } from "~/components/ui";
import type { MemoryKind } from "@muse-memory/core";
import { requireUser } from "~/lib/auth.server";
import { getEngine } from "~/lib/engine.server";

const KINDS = ["", "fact", "preference", "decision", "person", "group"] as const;

export async function loader({ request }: LoaderFunctionArgs) {
  const user = await requireUser(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const kind = url.searchParams.get("kind") ?? "";
  const reflectQ = url.searchParams.get("reflect") ?? "";
  const containerTag = url.searchParams.get("containerTag") ?? "default";
  const engine = getEngine();

  const profile = await engine.profile(containerTag);
  const reflection = reflectQ.trim()
    ? await engine.reflect(reflectQ, containerTag)
    : null;
  let memories: Awaited<ReturnType<typeof engine.list>> = [];
  let hits: Awaited<ReturnType<typeof engine.search>> = [];
  if (q.trim()) {
    hits = await engine.search(q, { containerTag, limit: 50 });
    memories = hits.filter((h) => h.memory).map((h) => h.memory!);
  } else {
    memories = await engine.list(containerTag, {
      kind: (kind || undefined) as MemoryKind | undefined,
      activeOnly: true,
    });
  }
  const docHits = hits.filter((h) => h.source === "document");
  return json({ user: { name: user.name, email: user.email }, profile, reflection, memories, hits: docHits, q, kind, reflectQ, containerTag });
}

export async function action({ request }: ActionFunctionArgs) {
  await requireUser(request);
  const engine = getEngine();
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "add");
  if (intent === "forget") {
    const id = String(form.get("id") ?? "");
    if (id) await engine.forget(id);
  } else if (intent === "expire") {
    await engine.expire();
  } else {
    const content = String(form.get("content") ?? "").trim();
    const kind = String(form.get("kind") ?? "") || undefined;
    const containerTag = String(form.get("containerTag") ?? "default") || "default";
    if (content) {
      await engine.add({
        content,
        containerTag,
        kind: kind as "fact" | "preference" | "decision" | "person" | "group" | undefined,
        source: "dashboard",
      });
    }
  }
  const referer = request.headers.get("referer");
  let back = "/dashboard";
  if (referer) {
    try {
      const u = new URL(referer);
      if (u.origin === new URL(request.url).origin) back = u.pathname + u.search;
    } catch {
      // fall through to /dashboard
    }
  }
  return redirect(back);
}

export default function Dashboard() {
  const { user, profile, reflection, memories, hits, q, kind, reflectQ, containerTag } = useLoaderData<typeof loader>();
  const [searchParams, setSearchParams] = useSearchParams();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-sm text-slate-600">
          Signed in as {user.name} ({user.email}) — demo account. Scope:{" "}
          <code className="rounded bg-slate-100 px-1">{containerTag}</code>
        </p>
      </div>

      <section className={cardCls}>
        <h2 className="font-semibold">Add a memory</h2>
        <Form method="post" className="mt-3 space-y-3">
          <input type="hidden" name="intent" value="add" />
          <div>
            <label className={labelCls} htmlFor="content">What should I remember?</label>
            <textarea id="content" name="content" required rows={3} className={inputCls}
              placeholder="e.g. My name is Alesha. I prefer dark mode." />
          </div>
          <div className="flex flex-wrap gap-3">
            <div>
              <label className={labelCls} htmlFor="kind">Kind (optional — auto-extracted if blank)</label>
              <select id="kind" name="kind" className={inputCls} defaultValue="">
                <option value="">Auto-extract</option>
                <option value="fact">fact</option>
                <option value="preference">preference</option>
                <option value="decision">decision</option>
                <option value="person">person</option>
                <option value="group">group</option>
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="containerTag">Scope tag</label>
              <input id="containerTag" name="containerTag" className={inputCls} defaultValue={containerTag} />
            </div>
          </div>
          <button className={btnCls} type="submit">Remember this</button>
        </Form>
      </section>

      <section className={cardCls}>
        <h2 className="font-semibold">Find memories</h2>
        <Form method="get" className="mt-3 flex flex-wrap gap-2">
          <input name="q" defaultValue={q} placeholder="Search…" className={inputCls + " flex-1 min-w-40"} />
          <select name="kind" className={inputCls + " w-40"} defaultValue={kind}
            onChange={(e) => { const p = new URLSearchParams(searchParams); if (e.target.value) p.set("kind", e.target.value); else p.delete("kind"); setSearchParams(p); }}>
            {KINDS.map((k) => (
              <option key={k} value={k}>{k === "" ? "All kinds" : k}</option>
            ))}
          </select>
          <input name="containerTag" defaultValue={containerTag} className={inputCls + " w-36"} title="Scope tag" />
          <button className={btnCls} type="submit">Search</button>
        </Form>
        {hits.length > 0 ? (
          <div className="mt-4">
            <h3 className="text-sm font-medium text-slate-700">Document matches</h3>
            <ul className="mt-1 space-y-1 text-sm text-slate-600">
              {hits.map((h, i) => (
                <li key={i} className="rounded bg-slate-50 px-3 py-2">
                  <span className="font-medium">{h.document?.title}</span> — {h.text}
                  <span className="text-slate-400"> (score {h.score.toFixed(2)})</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <ul className="mt-4 space-y-2">
          {memories.length === 0 ? (
            <li className="text-sm text-slate-500">No memories yet in this scope. Add one above.</li>
          ) : (
            memories.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3 rounded border border-slate-200 px-3 py-2">
                <div className="text-sm">
                  <span className="mr-2 rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-700">{m.kind}</span>
                  {m.text}
                  <div className="mt-1 text-xs text-slate-400">
                    {new Date(m.dateLearned).toLocaleString()} · {m.source} · confidence {m.confidence.toFixed(2)}
                    {m.supersedes ? ` · supersedes ${m.supersedes}` : ""}
                  </div>
                </div>
                <Form method="post">
                  <input type="hidden" name="intent" value="forget" />
                  <input type="hidden" name="id" value={m.id} />
                  <button className="text-xs text-red-600 underline" type="submit">Forget</button>
                </Form>
              </li>
            ))
          )}
        </ul>
        <Form method="post" className="mt-4">
          <input type="hidden" name="intent" value="expire" />
          <button className="rounded border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-100" type="submit">
            Expire time-boxed facts now
          </button>
        </Form>
      </section>

      <section className={cardCls}>
        <h2 className="font-semibold">Reflect</h2>
        <p className="text-xs text-slate-500">
          Deeper than search: connections between memories, risks (overdue
          decisions, facts expiring soon, changed minds) and open commitments.
        </p>
        <Form method="get" className="mt-3 flex flex-wrap gap-2">
          <input name="reflect" defaultValue={reflectQ} placeholder="e.g. What am I forgetting about dark mode?" className={inputCls + " flex-1 min-w-40"} />
          <input type="hidden" name="containerTag" value={containerTag} />
          <button className={btnCls} type="submit">Reflect</button>
        </Form>
        {reflection ? (
          <div className="mt-4 space-y-3 text-sm text-slate-600">
            <p><span className="font-medium text-slate-800">Summary: </span>{reflection.summary}</p>
            {reflection.connections.length > 0 ? (
              <div>
                <h3 className="font-medium text-slate-800">Connections</h3>
                <ul className="mt-1 list-disc pl-5">
                  {reflection.connections.map((c, i) => (
                    <li key={i}>“{c.from}” ↔ “{c.to}” ({c.relation})</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {reflection.risks.length > 0 ? (
              <div>
                <h3 className="font-medium text-slate-800">Risks</h3>
                <ul className="mt-1 list-disc pl-5">
                  {reflection.risks.map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            ) : null}
            {reflection.openItems.length > 0 ? (
              <div>
                <h3 className="font-medium text-slate-800">Open commitments</h3>
                <ul className="mt-1 list-disc pl-5">
                  {reflection.openItems.map((m) => <li key={m.id}>{m.text}</li>)}
                </ul>
              </div>
            ) : null}
            <p className="text-xs text-slate-400">Based on {reflection.basedOn.length} memor{reflection.basedOn.length === 1 ? "y" : "ies"} · generated {new Date(reflection.generatedAt).toLocaleString()}</p>
          </div>
        ) : null}
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className={cardCls}>
          <h2 className="font-semibold">Profile — static</h2>
          <p className="text-xs text-slate-500">Stable long-term facts &amp; preferences.</p>
          <ul className="mt-2 space-y-1 text-sm text-slate-600">
            {profile.static.length === 0 ? <li>Nothing here yet.</li> : profile.static.map((m) => <li key={m.id}>• {m.text}</li>)}
          </ul>
        </div>
        <div className={cardCls}>
          <h2 className="font-semibold">Profile — dynamic</h2>
          <p className="text-xs text-slate-500">Recent activity &amp; decisions (last 7 days).</p>
          <ul className="mt-2 space-y-1 text-sm text-slate-600">
            {profile.dynamic.length === 0 ? <li>Nothing here yet.</li> : profile.dynamic.map((m) => <li key={m.id}>• {m.text}</li>)}
          </ul>
        </div>
      </section>

      {Object.keys(profile.people).length > 0 ? (
        <section className={cardCls}>
          <h2 className="font-semibold">People &amp; groups</h2>
          {Object.entries(profile.people).map(([entity, ms]) => (
            <div key={entity} className="mt-2 text-sm">
              <span className="font-medium">{entity}:</span>{" "}
              {ms.map((m) => m.text).join(" · ")}
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
