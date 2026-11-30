import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, useActionData, useLoaderData } from "@remix-run/react";
import { btnCls, cardCls, inputCls, labelCls } from "~/components/ui";
import { getEngine } from "~/lib/engine.server";
import {
  CONNECTORS,
  getConnector,
  stubConnectMessage,
} from "~/lib/connectors.server";

export async function loader({ request }: LoaderFunctionArgs) {
  void request;
  // Loader runs server-side, so it can read the connector registry; the
  // component below only sees the serialized list via useLoaderData.
  return json({ connectors: CONNECTORS });
}

export async function action({ request }: ActionFunctionArgs) {
  const engine = getEngine();
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    const pasted = String(form.get("pasted") ?? "").trim();
    const title = String(form.get("title") ?? "").trim();
    const containerTag = String(form.get("containerTag") ?? "default") || "default";
    let content = pasted;
    let docTitle = title;
    if (file instanceof File && file.size > 0) {
      if (!/\.(txt|md)$/i.test(file.name) && !file.name.endsWith(".markdown")) {
        return json({ error: "Only .txt and .md files are accepted." }, { status: 400 });
      }
      content = await file.text();
      docTitle = docTitle || file.name;
    }
    if (!content.trim()) {
      return json({ error: "Upload a .txt/.md file or paste some text." }, { status: 400 });
    }
    const doc = await engine.addDocument({
      title: docTitle || "Untitled document",
      content,
      containerTag,
      source: "connector:local-file",
    });
    return json({ ok: `Ingested "${doc.title}" as document ${doc.id}. It is now searchable via /api/search.` });
  }

  const form = await request.formData();
  const connectorId = String(form.get("connectorId") ?? "");
  const connector = getConnector(connectorId);
  if (!connector) return json({ error: "Unknown connector." }, { status: 400 });
  if (connector.status === "working") {
    return json({ ok: `${connector.name} is already working — use the upload form above.` });
  }
  return json({ ok: stubConnectMessage(connector) });
}

export default function Connectors() {
  const { connectors } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Connectors</h1>
        <p className="text-sm text-slate-600">
          Bring outside documents into memory. Local files work now; cloud
          connectors are OAuth-ready stubs until credentials are configured.
        </p>
      </div>

      {data && "error" in data && data.error ? (
        <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{data.error}</p>
      ) : null}
      {data && "ok" in data && data.ok ? (
        <p className="rounded bg-green-50 px-3 py-2 text-sm text-green-800">{data.ok}</p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-3">
        {connectors.map((c) => (
          <div key={c.id} className={cardCls}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">{c.name}</h2>
              {c.status === "working" ? (
                <span className="rounded bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">Connected</span>
              ) : (
                <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                  Needs credentials — not connected
                </span>
              )}
            </div>
            <p className="mt-2 text-sm text-slate-600">{c.description}</p>
            {c.credentialNeeded ? (
              <p className="mt-2 text-xs text-slate-500">{c.credentialNeeded}</p>
            ) : null}
            {c.status === "needs-credentials" ? (
              <Form method="post" className="mt-3">
                <input type="hidden" name="connectorId" value={c.id} />
                <button className="rounded border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100" type="submit">
                  Connect
                </button>
              </Form>
            ) : null}
          </div>
        ))}
      </div>

      <section className={cardCls}>
        <h2 className="font-semibold">Ingest a local file</h2>
        <p className="mt-1 text-sm text-slate-600">
          Upload a .txt or .md file, or paste text. It is stored as a document
          (source <code className="rounded bg-slate-100 px-1">connector:local-file</code>) and
          becomes searchable alongside memories.
        </p>
        <Form method="post" encType="multipart/form-data" className="mt-4 space-y-3">
          <div>
            <label className={labelCls} htmlFor="file">File (.txt / .md)</label>
            <input id="file" name="file" type="file" accept=".txt,.md,.markdown" className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="title">Title (optional — defaults to the file name)</label>
            <input id="title" name="title" className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="pasted">Or paste text instead</label>
            <textarea id="pasted" name="pasted" rows={5} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="containerTag">Scope tag</label>
            <input id="containerTag" name="containerTag" defaultValue="default" className={inputCls} />
          </div>
          <button className={btnCls} type="submit">Ingest document</button>
        </Form>
      </section>
    </div>
  );
}
