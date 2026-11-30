// muse-memory JS SDK — tests (node:test, stdlib only). Local mode only;
// remote mode is exercised by the web-app smoke test (curl against /api/*).
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MuseMemory } from "../src/index.js";

test("SDK local: add → profile → search → forget round trip", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-js-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mem = new MuseMemory({ dir });
  const added = await mem.add({ content: "My name is Alesha. I prefer dark mode." });
  assert.equal(added.length, 2);
  const profile = await mem.profile();
  assert.ok(profile.dynamic.length >= 2, "fresh memories show in dynamic");
  const hits = await mem.search("dark mode");
  assert.equal(hits[0].text, "Prefers dark mode");
  const ok = await mem.forget(added[0].id);
  assert.equal(ok, true);
  assert.equal((await mem.list()).length, 1);
});

test("SDK local: correction supersedes, expiry works", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-js-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mem = new MuseMemory({ dir });
  await mem.add({ content: "I prefer dark mode." });
  await mem.add({ content: "I prefer light mode." });
  const hits = await mem.search("prefer mode");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Prefers light mode");
  await mem.add({
    content: "Promo code X is live.",
    kind: "fact",
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(await mem.expire(), 1);
});

test("SDK local: containerTag scoping", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-js-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mem = new MuseMemory({ dir });
  await mem.add({ content: "I prefer strong coffee.", containerTag: "personal" });
  assert.equal((await mem.search("coffee", { containerTag: "work" })).length, 0);
  assert.equal((await mem.search("coffee", { containerTag: "personal" })).length, 1);
});

test("SDK verbs: retain/recall are first-class, reflect works", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-js-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mem = new MuseMemory({ dir });
  await mem.retain({ content: "Alice works at Google." });
  await mem.retain({ content: "Alice works at Meta." });
  const hits = await mem.recall("Where does Alice work?");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Alice works at Meta");
  const r = await mem.reflect("Alice work");
  assert.ok(r.summary.includes("Based on"));
  assert.ok(r.risks.some((x) => x.includes("Changed position")));
});

test("LLM wrapper: recalls before the call, retains after it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "muse-memory-js-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mem = new MuseMemory({ dir });
  await mem.retain({ content: "My name is Alesha." });
  let seenMessages: unknown[] = [];
  const fakeClient = {
    chat: {
      completions: {
        create: async (params: Record<string, unknown>) => {
          seenMessages = params.messages as unknown[];
          return {
            choices: [{ message: { role: "assistant", content: "Noted, Alesha." } }],
          };
        },
      },
    },
  };
  const { withMemory } = await import("../src/llm.js");
  const wrapped = withMemory(fakeClient, mem);
  await wrapped.chat.completions.create({
    messages: [{ role: "user", content: "I prefer dark mode, by the way. What is my name?" }],
  });
  const injected = seenMessages.find(
    (m) => (m as Record<string, unknown>).role === "system",
  ) as Record<string, unknown> | undefined;
  assert.ok(injected, "a system message with recalled context was injected");
  assert.ok(String(injected.content).includes("Name is Alesha"));
  // The exchange was retained: the preference from the user turn is now stored.
  const hits = await mem.recall("dark mode");
  assert.ok(hits.some((h) => h.text.includes("Prefers dark mode")));
});
