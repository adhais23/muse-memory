// @muse-memory/core — unit tests (node:test, stdlib only).
// Run: npm test (builds, then node --test dist/test/)
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MemoryEngine } from "../src/engine.js";
import { extractClaims, parseDateExpr } from "../src/extraction.js";
import { LocalFileAdapter, emptyStore } from "../src/storage.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");

async function tmpEngine() {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-test-"));
  const engine = new MemoryEngine(new LocalFileAdapter(dir), {
    now: () => new Date(NOW),
  });
  return { dir, engine };
}

test("extraction: identity, preference, decision, person", async () => {
  const claims = await extractClaims(
    "My name is Alesha. I prefer dark mode. We decided to skip paid events. Budi is my mentor.",
    { now: NOW },
  );
  const byKey = new Map(claims.map((c) => [c.key, c]));
  assert.equal(byKey.get("name")?.text, "Name is Alesha");
  assert.equal(byKey.get("name")?.kind, "fact");
  assert.equal(byKey.get("preference:mode")?.kind, "preference");
  assert.equal(byKey.get("decision:skip paid events")?.kind, "decision");
  const person = byKey.get("person:budi");
  assert.equal(person?.kind, "person");
  assert.equal(person?.entity, "Budi");
});

test("extraction: deadline parses to an expiry date", async () => {
  const claims = await extractClaims("I will launch the site by 1 Dec 2026.", { now: NOW });
  assert.equal(claims.length, 1);
  assert.equal(claims[0].kind, "decision");
  assert.equal(claims[0].expiresAt, "2026-12-01T00:00:00.000Z");
});

test("extraction: parseDateExpr handles ISO, month names, relative dates", () => {
  assert.equal(parseDateExpr("2026-12-25", NOW), "2026-12-25T00:00:00.000Z");
  assert.equal(parseDateExpr("25 Dec 2026", NOW), "2026-12-25T00:00:00.000Z");
  assert.equal(parseDateExpr("Dec 25", NOW)?.slice(0, 10), "2026-12-25");
  assert.equal(parseDateExpr("tomorrow", NOW), "2026-12-02T00:00:00.000Z");
  assert.equal(parseDateExpr("in 5 days", NOW), "2026-12-06T00:00:00.000Z");
  assert.equal(parseDateExpr("not a date", NOW), null);
});

test("add + supersede: newer correction replaces the old claim", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [first] = await engine.add({ content: "I prefer dark mode." });
  const [second] = await engine.add({ content: "I prefer light mode." });
  assert.equal(first.key, second.key);
  assert.equal(second.supersedes, first.id);
  const all = await engine.list(undefined, { activeOnly: false });
  assert.equal(all.find((m) => m.id === first.id)?.active, false);
  assert.equal(all.find((m) => m.id === first.id)?.supersededBy, second.id);
  assert.equal(all.find((m) => m.id === second.id)?.active, true);
  const chain = await engine.history(second.id);
  assert.equal(chain.length, 2);
  assert.equal(chain[0].id, first.id);
  assert.equal(chain[1].id, second.id);
  // Search only returns the live claim.
  const hits = await engine.search("prefer mode");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Prefers light mode");
});

test("profile: static facts vs dynamic recent context", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const adapter = new LocalFileAdapter(dir);
  // Seed an old fact (10 days ago) + a fresh decision via the engine.
  const store = emptyStore();
  store.memories.push({
    id: "mem_oldfact",
    text: "Name is Alesha",
    kind: "fact",
    containerTag: "default",
    dateLearned: "2026-11-21T00:00:00.000Z",
    source: "chat",
    confidence: 0.95,
    expiresAt: null,
    supersedes: null,
    supersededBy: null,
    active: true,
    key: "name",
  });
  await adapter.save(store);
  const engine = new MemoryEngine(adapter, { now: () => new Date(NOW) });
  await engine.add({ content: "We decided to ship the beta on Friday." });
  const profile = await engine.profile("default");
  assert.ok(profile.static.some((m) => m.key === "name"), "old fact is static");
  assert.ok(
    profile.dynamic.some((m) => m.kind === "decision"),
    "fresh decision is dynamic",
  );
  assert.ok(!profile.static.some((m) => m.kind === "decision"));
});

test("search: hybrid memory + document hits, scoped by containerTag", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({ content: "I prefer dark mode.", containerTag: "work" });
  await engine.add({ content: "I prefer strong coffee.", containerTag: "personal" });
  await engine.addDocument({
    title: "Deploy notes",
    content: "Deploy the worker with wrangler.\n\nThe deploy command is wrangler deploy.",
    containerTag: "work",
  });
  const workHits = await engine.search("deploy wrangler", { containerTag: "work" });
  assert.equal(workHits[0].source, "document");
  assert.equal(workHits[0].document?.title, "Deploy notes");
  const personalHits = await engine.search("coffee", { containerTag: "personal" });
  assert.equal(personalHits.length, 1);
  assert.equal(personalHits[0].source, "memory");
  const scoped = await engine.search("coffee", { containerTag: "work" });
  assert.equal(scoped.length, 0, "personal memory must not leak into work scope");
});

test("expiry: time-boxed facts disappear after expiry", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({
    content: "Promo code ULTGO is active.",
    kind: "fact",
    expiresAt: "2026-11-30T00:00:00.000Z", // yesterday relative to NOW
  });
  // expire() sweeps it immediately (add() also sweeps on its read path,
  // so check expiry before adding anything else).
  const expired = await engine.expire();
  assert.equal(expired, 1);
  await engine.add({ content: "My name is Alesha." });
  const active = await engine.list(undefined, { activeOnly: true });
  assert.equal(active.length, 1);
  assert.equal(active[0].key, "name");
  const hits = await engine.search("promo code");
  assert.equal(hits.length, 0);
});

test("forget: hard delete by id", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [mem] = await engine.add({ content: "My name is Alesha." });
  assert.equal(await engine.forget(mem.id), true);
  assert.equal(await engine.forget(mem.id), false);
  assert.equal((await engine.list()).length, 0);
});

test("explicit kind add stores verbatim with explicit key", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [mem] = await engine.add({
    content: "Ship v0.2 before Friday.",
    kind: "decision",
    key: "decision:ship-v02",
    source: "user",
  });
  assert.equal(mem.kind, "decision");
  assert.equal(mem.key, "decision:ship-v02");
  assert.equal(mem.confidence, 0.9);
});

test("local adapter: data survives reload in one directory", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({ content: "My name is Alesha." });
  const engine2 = new MemoryEngine(new LocalFileAdapter(dir), {
    now: () => new Date(NOW),
  });
  const all = await engine2.list();
  assert.equal(all.length, 1);
  assert.equal(all[0].text, "Name is Alesha");
});

test("defense: secrets are blocked by default, never stored", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(
    engine.add({ content: "My OpenAI key is sk-proj-abcdefghij1234567890." }),
    /Memory defense blocked/,
  );
  assert.equal((await engine.list()).length, 0, "blocked item stored nothing");
  await assert.rejects(
    engine.add({ content: "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBg==" }),
    /Memory defense blocked/,
  );
  // Redact mode keeps the rest, drops the secret.
  const redacted = new MemoryEngine(new LocalFileAdapter(dir), {
    now: () => new Date(NOW),
    defense: "redact",
  });
  const [mem] = await redacted.add({
    content: "My OpenAI key is sk-proj-abcdefghij1234567890 and I use it daily.",
    kind: "fact",
  });
  assert.ok(mem.text.includes("[REDACTED]"));
  assert.ok(!mem.text.includes("sk-proj-"));
  // Off mode stores verbatim (opt-out, not recommended).
  const off = new MemoryEngine(new LocalFileAdapter(dir), {
    now: () => new Date(NOW),
    defense: "off",
  });
  const [plain] = await off.add({
    content: "Token abcdefghij1234567890 stored.",
    kind: "fact",
  });
  assert.ok(plain.text.includes("abcdefghij1234567890"));
});

test("observations: new evidence refines, proof count grows", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [first] = await engine.add({
    content: "I noticed the deploy fails every Friday.",
    kind: "observation",
    key: "observation:deploy-fails-friday",
    quote: "deploy failed Fri 21 Nov, 500 on /api/health",
  });
  const [second] = await engine.add({
    content: "I noticed the deploy fails every Friday again.",
    kind: "observation",
    key: "observation:deploy-fails-friday",
    quote: "deploy failed Fri 28 Nov, same 500",
  });
  assert.equal(first.id, second.id, "same belief, refined — not replaced");
  assert.equal(second.proofCount, 2);
  assert.equal(second.evidence?.length, 2);
  assert.equal((await engine.list()).length, 1);
  assert.ok(second.confidence > first.confidence, "confidence strengthens");
});

test("reflect: connections, overdue risks, open items", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({ content: "Budi is my mentor." });
  await engine.add({
    content: "Budi reviews the deploy pipeline.",
    kind: "fact",
    entity: "Budi",
  });
  await engine.add({
    content: "I will ship the beta by 1 Nov 2026.",
  });
  const r = await engine.reflect("Budi ship beta");
  assert.ok(
    r.connections.some((c) => c.relation.includes("Budi")),
    "shared person links the memories",
  );
  assert.ok(
    r.risks.some((x) => x.includes("Overdue decision") && x.includes("ship the beta")),
    "overdue decision surfaces as a risk",
  );
  assert.ok(r.basedOn.length >= 2);
  assert.ok(r.summary.includes("Based on"));
});

test("pages: store exports as living markdown", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({ content: "My name is Alesha. I prefer dark mode." });
  await engine.add({ content: "Budi is my mentor." });
  const files = await engine.pages("default");
  assert.ok(files["MEMORY.md"].includes("## Facts"));
  assert.ok(files["MEMORY.md"].includes("Name is Alesha"));
  assert.ok(files["MEMORY.md"].includes("## Preferences"));
  assert.ok(files["MEMORY.md"].includes("Prefers dark mode"));
  assert.ok(files["people/Budi.md"].includes("Budi is the user's mentor"));
  const outDir = join(dir, "pages-out");
  const written = await engine.exportPages(outDir, "default");
  assert.equal(written.length, 2);
  const { readFile } = await import("node:fs/promises");
  const md = await readFile(join(outDir, "MEMORY.md"), "utf-8");
  assert.ok(md.includes("# Memory — default"));
});

test("banks: strict isolation, same key lives independently", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({ content: "I prefer dark mode.", containerTag: "work" });
  await engine.add({ content: "I prefer light mode.", containerTag: "personal" });
  // No cross-bank supersede: both stay active.
  const all = await engine.list(undefined, { activeOnly: true });
  assert.equal(all.length, 2);
  assert.deepEqual((await engine.banks()).sort(), ["personal", "work"]);
  assert.equal((await engine.search("prefer mode", { containerTag: "work" })).length, 1);
  assert.equal((await engine.search("prefer mode", { containerTag: "personal" })).length, 1);
});

test("recall: BM25 ranks the most relevant first", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.add({ content: "I prefer dark mode." });
  await engine.add({
    content: "The deploy uses wrangler deploy every Friday.",
    kind: "fact",
  });
  await engine.addDocument({
    title: "Wrangler guide",
    content: "Run wrangler deploy to ship the worker.\n\nWrangler needs an API token in wrangler.toml.",
  });
  const hits = await engine.search("wrangler deploy");
  assert.ok(hits.length >= 2);
  assert.ok(hits[0].text.toLowerCase().includes("wrangler"));
  // Both sources rank: the memory (deploy named twice) and the doc chunks.
  assert.ok(hits.some((h) => h.source === "document"));
  assert.ok(hits.some((h) => h.source === "memory"));
});

test("learning loop: correction supersedes, recall returns the new fact", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await engine.retain({ content: "Alice works at Google." });
  await engine.retain({ content: "Alice works at Meta." });
  const hits = await engine.recall("Where does Alice work?");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Alice works at Meta");
  // The correction is kept as evidence: history shows Google → Meta.
  const chain = await engine.history(hits[0].memory!.id);
  assert.equal(chain.length, 2);
  assert.equal(chain[0].text, "Alice works at Google");
  assert.equal(chain[1].text, "Alice works at Meta");
});

test("multilingual: Indonesian facts stay Indonesian", async (t) => {
  const { dir, engine } = await tmpEngine();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const added = await engine.add({
    content: "Nama saya Alesha. Saya suka kopi tubruk.",
  });
  assert.equal(added.length, 2);
  assert.equal(added[0].text, "Nama adalah Alesha");
  assert.equal(added[1].text, "Menyukai kopi tubruk");
  const hits = await engine.search("kopi");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Menyukai kopi tubruk");
  const obs = await engine.add({
    content: "Saya perhatikan deploy selalu gagal hari Jumat.",
  });
  assert.equal(obs[0].kind, "observation");
});
