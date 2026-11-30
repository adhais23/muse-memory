"""muse-memory Python SDK — unit tests (unittest, stdlib only).

Run: python3 -m unittest discover -s tests -v
Mirrors packages/core/test/engine.test.ts, plus a format-parity test:
a hand-written store.json in the exact TS format must load correctly.
"""

import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timezone

# Make the src-layout package importable without an install.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from muse_memory import (  # noqa: E402
    Bm25Strategy,
    LocalFileAdapter,
    Memory,
    MemoryEngine,
    SecretDetectedError,
    apply_defense,
    extract_claims,
    parse_date_expr,
    scan_for_secrets,
    with_memory,
)
from muse_memory.storage import empty_store  # noqa: E402

NOW = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)


def tmp_engine():
    d = tempfile.mkdtemp(prefix="muse-memory-test-")
    engine = MemoryEngine(LocalFileAdapter(d), now=lambda: NOW)
    return d, engine


class ExtractionTests(unittest.TestCase):
    def test_identity_preference_decision_person(self):
        claims = extract_claims(
            "My name is Alesha. I prefer dark mode. "
            "We decided to skip paid events. Budi is my mentor.",
            now=NOW,
        )
        by_key = {c.key: c for c in claims}
        self.assertEqual(by_key["name"].text, "Name is Alesha")
        self.assertEqual(by_key["name"].kind, "fact")
        self.assertEqual(by_key["preference:mode"].kind, "preference")
        self.assertEqual(by_key["decision:skip paid events"].kind, "decision")
        person = by_key["person:budi"]
        self.assertEqual(person.kind, "person")
        self.assertEqual(person.entity, "Budi")

    def test_deadline_parses_to_expiry_date(self):
        claims = extract_claims("I will launch the site by 1 Dec 2026.", now=NOW)
        self.assertEqual(len(claims), 1)
        self.assertEqual(claims[0].kind, "decision")
        self.assertEqual(claims[0].expiresAt, "2026-12-01T00:00:00.000Z")

    def test_parse_date_expr(self):
        self.assertEqual(parse_date_expr("2026-12-25", NOW), "2026-12-25T00:00:00.000Z")
        self.assertEqual(parse_date_expr("25 Dec 2026", NOW), "2026-12-25T00:00:00.000Z")
        self.assertEqual(parse_date_expr("Dec 25", NOW)[:10], "2026-12-25")
        self.assertEqual(parse_date_expr("tomorrow", NOW), "2026-12-02T00:00:00.000Z")
        self.assertEqual(parse_date_expr("in 5 days", NOW), "2026-12-06T00:00:00.000Z")
        self.assertIsNone(parse_date_expr("not a date", NOW))


class EngineTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        return d, engine

    def test_add_supersede(self):
        _, engine = self._engine()
        first = engine.add("I prefer dark mode.")[0]
        second = engine.add("I prefer light mode.")[0]
        self.assertEqual(first.key, second.key)
        self.assertEqual(second.supersedes, first.id)
        all_mems = engine.list(active_only=False)
        old = next(m for m in all_mems if m.id == first.id)
        new = next(m for m in all_mems if m.id == second.id)
        self.assertFalse(old.active)
        self.assertEqual(old.supersededBy, second.id)
        self.assertTrue(new.active)
        chain = engine.history(second.id)
        self.assertEqual(len(chain), 2)
        self.assertEqual(chain[0].id, first.id)
        self.assertEqual(chain[1].id, second.id)
        # Search only returns the live claim.
        hits = engine.search("prefer mode")
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0].text, "Prefers light mode")

    def test_profile_static_vs_dynamic(self):
        d, _ = tmp_engine()
        self._dirs.append(d)
        adapter = LocalFileAdapter(d)
        # Seed an old fact (10 days ago) + a fresh decision via the engine.
        store = empty_store()
        store.memories.append(
            # Build via dict round-trip to exercise the TS-shaped fields.
            Memory.from_dict({
                "id": "mem_oldfact",
                "text": "Name is Alesha",
                "kind": "fact",
                "containerTag": "default",
                "dateLearned": "2026-11-21T00:00:00.000Z",
                "source": "chat",
                "confidence": 0.95,
                "expiresAt": None,
                "supersedes": None,
                "supersededBy": None,
                "active": True,
                "key": "name",
            })
        )
        adapter.save(store)
        engine = MemoryEngine(adapter, now=lambda: NOW)
        engine.add("We decided to ship the beta on Friday.")
        profile = engine.profile("default")
        self.assertTrue(any(m.key == "name" for m in profile.static),
                        "old fact is static")
        self.assertTrue(any(m.kind == "decision" for m in profile.dynamic),
                        "fresh decision is dynamic")
        self.assertFalse(any(m.kind == "decision" for m in profile.static))

    def test_search_hybrid_and_container_scoping(self):
        _, engine = self._engine()
        engine.add("I prefer dark mode.", containerTag="work")
        engine.add("I prefer strong coffee.", containerTag="personal")
        engine.add_document(
            title="Deploy notes",
            content="Deploy the worker with wrangler.\n\n"
                    "The deploy command is wrangler deploy.",
            containerTag="work",
        )
        work_hits = engine.search("deploy wrangler", containerTag="work")
        self.assertEqual(work_hits[0].source, "document")
        self.assertEqual(work_hits[0].document["title"], "Deploy notes")
        personal_hits = engine.search("coffee", containerTag="personal")
        self.assertEqual(len(personal_hits), 1)
        self.assertEqual(personal_hits[0].source, "memory")
        scoped = engine.search("coffee", containerTag="work")
        self.assertEqual(len(scoped), 0, "personal memory must not leak into work scope")

    def test_expiry(self):
        _, engine = self._engine()
        engine.add(
            "Promo code ULTGO is active.",
            kind="fact",
            expiresAt="2026-11-30T00:00:00.000Z",  # yesterday relative to NOW
        )
        # expire() sweeps it immediately (add() also sweeps on its read path,
        # so check expiry before adding anything else).
        expired = engine.expire()
        self.assertEqual(expired, 1)
        engine.add("My name is Alesha.")
        active = engine.list(active_only=True)
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0].key, "name")
        hits = engine.search("promo code")
        self.assertEqual(len(hits), 0)

    def test_forget(self):
        _, engine = self._engine()
        mem = engine.add("My name is Alesha.")[0]
        self.assertTrue(engine.forget(mem.id))
        self.assertFalse(engine.forget(mem.id))
        self.assertEqual(len(engine.list()), 0)

    def test_explicit_kind_add(self):
        _, engine = self._engine()
        mem = engine.add(
            "Ship v0.2 before Friday.",
            kind="decision",
            key="decision:ship-v02",
            source="user",
        )[0]
        self.assertEqual(mem.kind, "decision")
        self.assertEqual(mem.key, "decision:ship-v02")
        self.assertEqual(mem.confidence, 0.9)

    def test_local_adapter_persistence_across_reloads(self):
        d, engine = self._engine()
        engine.add("My name is Alesha.")
        engine2 = MemoryEngine(LocalFileAdapter(d), now=lambda: NOW)
        all_mems = engine2.list()
        self.assertEqual(len(all_mems), 1)
        self.assertEqual(all_mems[0].text, "Name is Alesha")


class DefenseTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self, **kwargs):
        d = tempfile.mkdtemp(prefix="muse-memory-defense-")
        self._dirs.append(d)
        return d, MemoryEngine(LocalFileAdapter(d), now=lambda: NOW, **kwargs)

    def test_block_by_default_never_stores(self):
        _, engine = self._engine()
        with self.assertRaises(SecretDetectedError) as ctx:
            engine.add("My OpenAI key is sk-proj-abcdefghij1234567890.")
        self.assertIn("Memory defense blocked", str(ctx.exception))
        self.assertEqual(ctx.exception.kinds, ["api-key"])
        # The error lists kinds only — never the secret value.
        self.assertNotIn("sk-proj-abcdefghij1234567890", str(ctx.exception))
        self.assertEqual(len(engine.list()), 0, "blocked item stored nothing")
        with self.assertRaises(SecretDetectedError) as ctx2:
            engine.add("-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBg==")
        self.assertEqual(ctx2.exception.kinds, ["private-key"])
        self.assertEqual(len(engine.list()), 0)

    def test_block_applies_to_documents_too(self):
        _, engine = self._engine()
        with self.assertRaises(SecretDetectedError):
            engine.add_document(
                title="keys",
                content="token: abcdefghij1234567890",
            )
        self.assertEqual(len(engine.dump().documents), 0)

    def test_redact_mode_keeps_the_rest(self):
        d, _ = self._engine()
        redacted = MemoryEngine(LocalFileAdapter(d), now=lambda: NOW,
                                defense="redact")
        (mem,) = redacted.add(
            "My OpenAI key is sk-proj-abcdefghij1234567890 and I use it daily.",
            kind="fact",
        )
        self.assertIn("[REDACTED]", mem.text)
        self.assertNotIn("sk-proj-", mem.text)

    def test_off_mode_stores_verbatim(self):
        d, _ = self._engine()
        off = MemoryEngine(LocalFileAdapter(d), now=lambda: NOW, defense="off")
        (plain,) = off.add("My key is sk-proj-abcdefghij1234567890.",
                           kind="fact")
        self.assertIn("sk-proj-abcdefghij1234567890", plain.text)

    def test_per_call_defense_override(self):
        _, engine = self._engine()  # default block
        (mem,) = engine.add("My key is sk-proj-abcdefghij1234567890.",
                            kind="fact", defense="redact")
        self.assertIn("[REDACTED]", mem.text)

    def test_scan_kinds_only(self):
        findings = scan_for_secrets(
            "api_key = abcdefghij1234567890 and password: hunter2")
        self.assertEqual({f.kind for f in findings}, {"api-key", "password"})
        self.assertTrue(all(isinstance(f.index, int)
                            and isinstance(f.length, int) for f in findings))
        # 0x + 64 hex is a private key; a 12-word seed phrase is anchored
        # on the keyword, not on the words alone.
        self.assertEqual(
            [f.kind for f in scan_for_secrets("key 0x" + "ab" * 32)],
            ["private-key"])
        words = ("apple banana cherry dragon eagle falcon garden harbor "
                 "island jungle kitchen lemon")
        self.assertEqual(
            [f.kind for f in scan_for_secrets(f"my seed phrase is {words}")],
            ["seed-phrase"])
        # Bare words with no keyword anchor are not a finding.
        self.assertEqual(scan_for_secrets(words), [])
        self.assertEqual(
            apply_defense("token: abcdefghij1234567890", "redact")["action"],
            "redacted")

    def test_ordinary_pii_is_not_blocked(self):
        _, engine = self._engine()
        engine.add("My email is alesha@example.com.")
        engine.add("My wallet is 0x6d5fafC7115E047C6f4684263d2B5Fda4b0100A2.")
        self.assertEqual(len(engine.list(active_only=True)), 2)


class ObservationTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        return d, engine

    def test_new_evidence_refines_proof_count_grows(self):
        _, engine = self._engine()
        (first,) = engine.add(
            "I noticed the deploy fails every Friday.",
            kind="observation",
            key="observation:deploy-fails-friday",
            quote="deploy failed Fri 21 Nov, 500 on /api/health",
        )
        (second,) = engine.add(
            "I noticed the deploy fails every Friday again.",
            kind="observation",
            key="observation:deploy-fails-friday",
            quote="deploy failed Fri 28 Nov, same 500",
        )
        self.assertEqual(first.id, second.id, "same belief, refined — not replaced")
        self.assertEqual(second.proof_count, 2)
        self.assertEqual(len(second.evidence), 2)
        self.assertEqual(second.evidence[0],
                         "deploy failed Fri 21 Nov, 500 on /api/health")
        self.assertEqual(len(engine.list()), 1)
        self.assertGreater(second.confidence, first.confidence,
                           "confidence strengthens")
        self.assertLessEqual(second.confidence, 0.99)

    def test_observation_via_extraction_refines(self):
        _, engine = self._engine()
        (first,) = engine.add("I noticed the deploy fails every Friday.")
        (second,) = engine.add("I noticed the deploy fails every Friday again.")
        self.assertEqual(first.kind, "observation")
        self.assertEqual(first.id, second.id)
        self.assertEqual(second.proof_count, 2)
        self.assertEqual(len(second.evidence), 2)
        self.assertEqual(second.text, "The deploy fails every Friday again")

    def test_pages_show_evidence_count(self):
        _, engine = self._engine()
        engine.add("I noticed the deploy fails every Friday.")
        engine.add("I noticed the deploy fails every Friday again.")
        self.assertIn("(evidence ×2)", engine.pages()["MEMORY.md"])


class ReflectTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        return d, engine

    def test_connections_overdue_risks_open_items(self):
        _, engine = self._engine()
        engine.add("Budi is my mentor.")
        engine.add("Budi reviews the deploy pipeline.", kind="fact",
                   entity="Budi")
        engine.add("I will ship the beta by 1 Nov 2026.")
        r = engine.reflect("Budi ship beta")
        self.assertTrue(
            any("Budi" in c["relation"] for c in r["connections"]),
            "shared person links the memories")
        self.assertTrue(
            any("Overdue decision" in x and "ship the beta" in x
                for x in r["risks"]),
            "overdue decision surfaces as a risk")
        self.assertGreaterEqual(len(r["based_on"]), 2)
        self.assertIn("Based on", r["summary"])

    def test_due_soon_open_items_and_changed_positions(self):
        _, engine = self._engine()
        engine.add("I will launch the site by 5 Dec 2026.")
        engine.add("I will write the report by 1 Jan 2027.")
        engine.add("I prefer dark mode.")
        engine.add("I prefer light mode.")
        r = engine.reflect("launch report prefer mode")
        self.assertTrue(any("Decision due soon" in x for x in r["risks"]))
        self.assertTrue(any("write the report" in m.text
                            for m in r["open_items"]),
                        "future decision stays open")
        self.assertTrue(any("Changed position" in x
                            and "Prefers dark mode" in x
                            and "Prefers light mode" in x
                            for x in r["risks"]),
                        "supersede chain surfaces as a changed position")


class PagesTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        return d, engine

    def test_store_exports_as_living_markdown(self):
        d, engine = self._engine()
        engine.add("My name is Alesha. I prefer dark mode.")
        engine.add("Budi is my mentor.")
        files = engine.pages("default")
        md = files["MEMORY.md"]
        for section in ("## Facts", "## Preferences", "## Commitments",
                        "## Observations", "## People"):
            self.assertIn(section, md)
        self.assertIn("Name is Alesha", md)
        self.assertIn("Prefers dark mode", md)
        self.assertIn("Budi is the user's mentor",
                      files["people/Budi.md"])
        out_dir = os.path.join(d, "pages-out")
        written = engine.export_pages(out_dir, "default")
        self.assertEqual(len(written), 2)
        with open(os.path.join(out_dir, "MEMORY.md"), encoding="utf-8") as f:
            exported = f.read()
        self.assertIn("# Memory — default", exported)
        self.assertTrue(all(os.path.isfile(p) for p in written))

    def test_corrections_section_lists_superseded_claims(self):
        _, engine = self._engine()
        engine.add("I prefer dark mode.")
        engine.add("I prefer light mode.")
        md = engine.pages()["MEMORY.md"]
        self.assertIn("## Corrections", md)
        self.assertIn("~~Prefers dark mode~~ → Prefers light mode", md)


class BanksTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def test_strict_isolation_same_key_lives_independently(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        engine.add("I prefer dark mode.", containerTag="work")
        engine.add("I prefer light mode.", containerTag="personal")
        # No cross-bank supersede: both stay active.
        self.assertEqual(len(engine.list(active_only=True)), 2)
        self.assertEqual(engine.banks(), ["personal", "work"])
        self.assertEqual(
            len(engine.search("prefer mode", containerTag="work")), 1)
        self.assertEqual(
            len(engine.search("prefer mode", containerTag="personal")), 1)


class Bm25RecallTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        return d, engine

    def test_bm25_ranks_most_relevant_first(self):
        _, engine = self._engine()
        engine.add("I prefer dark mode.")
        engine.add("The deploy uses wrangler deploy every Friday.",
                   kind="fact")
        engine.add_document(
            title="Wrangler guide",
            content="Run wrangler deploy to ship the worker.\n\n"
                    "Wrangler needs an API token in wrangler.toml.",
        )
        hits = engine.search("wrangler deploy")
        self.assertGreaterEqual(len(hits), 2)
        self.assertIn("wrangler", hits[0].text.lower())
        # Both sources rank: the memory (deploy named twice) and the doc chunks.
        self.assertTrue(any(h.source == "document" for h in hits))
        self.assertTrue(any(h.source == "memory" for h in hits))

    def test_retain_recall_are_primary_verbs(self):
        _, engine = self._engine()
        retained = engine.retain("My name is Alesha.")
        self.assertEqual(retained[0].text, "Name is Alesha")
        hits = engine.recall("name alesha")
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0].text, "Name is Alesha")
        # add/search remain as aliases.
        self.assertEqual(engine.search("name alesha")[0].text,
                         "Name is Alesha")

    def test_bm25_strategy_directly(self):
        strategy = Bm25Strategy()
        ctx = {"corpus_size": 10, "doc_freq": {"wrangler": 2},
               "avg_doc_length": 5.0}
        self.assertGreater(
            strategy.score(["wrangler"], ["wrangler", "deploy"], ctx),
            strategy.score(["wrangler"], ["deploy", "ship"], ctx))
        self.assertEqual(strategy.score([], ["wrangler"], ctx), 0)
        self.assertEqual(strategy.score(["wrangler"], [], ctx), 0)


class LearningLoopTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def test_correction_supersedes_recall_returns_new_fact(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        engine.retain("Alice works at Google.")
        engine.retain("Alice works at Meta.")
        hits = engine.recall("Where does Alice work?")
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0].text, "Alice works at Meta")
        # The correction is kept as evidence: history shows Google → Meta.
        chain = engine.history(hits[0].memory.id)
        self.assertEqual(len(chain), 2)
        self.assertEqual(chain[0].text, "Alice works at Google")
        self.assertEqual(chain[1].text, "Alice works at Meta")

    def test_employment_extraction(self):
        claims = extract_claims("Alice works at Google.", now=NOW)
        self.assertEqual(len(claims), 1)
        self.assertEqual(claims[0].kind, "fact")
        self.assertEqual(claims[0].key, "employment:alice")
        self.assertEqual(claims[0].entity, "Alice")
        self.assertEqual(claims[0].text, "Alice works at Google")


class MultilingualTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _engine(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        return d, engine

    def test_indonesian_facts_stay_indonesian(self):
        _, engine = self._engine()
        added = engine.add("Nama saya Alesha. Saya suka kopi tubruk.")
        self.assertEqual(len(added), 2)
        self.assertEqual(added[0].text, "Nama adalah Alesha")
        self.assertEqual(added[1].text, "Menyukai kopi tubruk")
        hits = engine.search("kopi")
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0].text, "Menyukai kopi tubruk")
        obs = engine.add("Saya perhatikan deploy selalu gagal hari Jumat.")
        self.assertEqual(obs[0].kind, "observation")

    def test_indonesian_location_and_preferences(self):
        claims = extract_claims(
            "Saya tinggal di Jakarta. Aku suka begadang.", now=NOW)
        by_key = {c.key: c for c in claims}
        self.assertEqual(by_key["location"].text, "Tinggal di Jakarta")
        self.assertEqual(by_key["location"].kind, "fact")
        self.assertEqual(by_key["preference:begadang"].text,
                         "Menyukai begadang")
        self.assertEqual(by_key["preference:begadang"].kind, "preference")
        noticed = extract_claims(
            "Saya perhatikan deploy selalu gagal hari Jumat.", now=NOW)
        self.assertEqual(noticed[0].kind, "observation")


class DecisionExpiryTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def test_decisions_are_exempt_from_auto_expiry(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        engine.add("I will ship the beta by 1 Nov 2026.")
        # The deadline passed relative to NOW, but the decision is NOT erased.
        self.assertEqual(engine.expire(), 0)
        active = engine.list(active_only=True)
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0].kind, "decision")
        # ...it is overdue instead, surfaced by reflect().
        r = engine.reflect("ship beta")
        self.assertTrue(any("Overdue decision" in x for x in r["risks"]))


class LlmWrapperTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def _fake_client(self):
        from types import SimpleNamespace

        calls = []

        def create(params=None, **kwargs):
            calls.append((params, kwargs))
            return {"choices": [{"message": {
                "role": "assistant",
                "content": "Alice works at Meta."}}]}

        client = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(create=create)))
        return client, calls

    def test_recall_inject_retain_exchange(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        engine.retain("Alice works at Google.")
        client, calls = self._fake_client()
        wrapped = with_memory(client, engine)
        res = wrapped.chat.completions.create({
            "messages": [{"role": "user",
                          "content": "Where does Alice work?"}],
            "model": "test",
        })
        self.assertEqual(res["choices"][0]["message"]["content"],
                         "Alice works at Meta.")
        params, _ = calls[0]
        self.assertEqual(params["messages"][0]["role"], "system")
        self.assertIn("Alice works at Google",
                      params["messages"][0]["content"])
        # The reply was retained: recall now returns Meta, not Google.
        hits = engine.recall("Where does Alice work?")
        self.assertEqual(hits[0].text, "Alice works at Meta")

    def test_kwargs_style_and_streaming_passthrough(self):
        d, engine = tmp_engine()
        self._dirs.append(d)
        engine.retain("Alice works at Google.")
        client, calls = self._fake_client()
        wrapped = with_memory(client, engine)
        wrapped.chat.completions.create(
            messages=[{"role": "user", "content": "Where does Alice work?"}],
            model="test")
        _, kwargs = calls[0]
        self.assertEqual(kwargs["messages"][0]["role"], "system")
        # Streaming passes straight through: no recall, no injection.
        wrapped.chat.completions.create(
            messages=[{"role": "user", "content": "Where does Alice work?"}],
            model="test", stream=True)
        params, kwargs = calls[1]
        self.assertEqual(len(kwargs["messages"]), 1)
        self.assertEqual(kwargs["messages"][0]["role"], "user")


class FormatParityTests(unittest.TestCase):
    """A store.json written in the exact TS format must load correctly."""

    TS_STORE_FIXTURE = {
        "version": 1,
        "memories": [
            {
                "id": "mem_oldfact",
                "text": "Name is Alesha",
                "kind": "fact",
                "containerTag": "default",
                "dateLearned": "2026-11-21T00:00:00.000Z",
                "source": "chat",
                "confidence": 0.95,
                "expiresAt": None,
                "supersedes": None,
                "supersededBy": "mem_newfact",
                "active": False,
                "key": "name",
            },
            {
                "id": "mem_newfact",
                "text": "Name is Alesha Wijaya",
                "kind": "fact",
                "containerTag": "default",
                "dateLearned": "2026-11-25T00:00:00.000Z",
                "source": "chat",
                "confidence": 0.95,
                "expiresAt": None,
                "supersedes": "mem_oldfact",
                "supersededBy": None,
                "active": True,
                "key": "name",
            },
            {
                "id": "mem_person1",
                "text": "Budi is the user's mentor",
                "kind": "person",
                "containerTag": "default",
                "dateLearned": "2026-11-25T00:00:00.000Z",
                "source": "chat",
                "confidence": 0.9,
                "expiresAt": None,
                "supersedes": None,
                "supersededBy": None,
                "active": True,
                "key": "person:budi",
                "entity": "Budi",
            },
        ],
        "documents": [
            {
                "id": "doc_deploy",
                "title": "Deploy notes",
                "content": "Deploy the worker with wrangler.",
                "containerTag": "default",
                "source": "upload",
                "dateAdded": "2026-11-25T00:00:00.000Z",
            }
        ],
    }

    def test_ts_store_loads(self):
        d = tempfile.mkdtemp(prefix="muse-memory-parity-")
        try:
            with open(os.path.join(d, "store.json"), "w", encoding="utf-8") as f:
                json.dump(self.TS_STORE_FIXTURE, f, indent=2)
            engine = MemoryEngine(LocalFileAdapter(d), now=lambda: NOW)
            all_mems = engine.list()
            self.assertEqual(len(all_mems), 3)
            live = engine.list(active_only=True)
            self.assertEqual(len(live), 2)
            self.assertEqual(
                {m.key for m in live}, {"name", "person:budi"})
            # Supersede chain survives the round-trip.
            chain = engine.history("mem_newfact")
            self.assertEqual(len(chain), 2)
            self.assertEqual(chain[0].id, "mem_oldfact")
            self.assertEqual(chain[1].id, "mem_newfact")
            # Search returns only the live claim, not the superseded one.
            hits = engine.search("name alesha")
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0].text, "Name is Alesha Wijaya")
            # The person entity and the document survive too.
            profile = engine.profile("default")
            self.assertIn("Budi", profile.people)
            doc_hits = engine.search("deploy wrangler")
            self.assertEqual(doc_hits[0].source, "document")
            self.assertEqual(doc_hits[0].document["title"], "Deploy notes")
            # And a Python write keeps the TS field layout (round-trip).
            engine.add("I prefer dark mode.")
            with open(os.path.join(d, "store.json"), encoding="utf-8") as f:
                rewritten = json.load(f)
            self.assertEqual(rewritten["version"], 1)
            self.assertEqual(len(rewritten["memories"]), 4)
            self.assertEqual(
                set(rewritten["memories"][0].keys()),
                {"id", "text", "kind", "containerTag", "dateLearned", "source",
                 "confidence", "expiresAt", "supersedes", "supersededBy",
                 "active", "key"},
            )
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_ts_store_with_observation_fields_loads(self):
        """New optional fields (proofCount/evidence) are tolerated both
        when present (TS-written observation) and when absent (old facts)."""
        d = tempfile.mkdtemp(prefix="muse-memory-parity-obs-")
        try:
            fixture = {
                "version": 1,
                "memories": [
                    {
                        "id": "mem_obs1",
                        "text": "The deploy fails every Friday",
                        "kind": "observation",
                        "containerTag": "default",
                        "dateLearned": "2026-11-21T00:00:00.000Z",
                        "source": "chat",
                        "confidence": 0.85,
                        "expiresAt": None,
                        "supersedes": None,
                        "supersededBy": None,
                        "active": True,
                        "key": "observation:deploy fails every",
                        "proofCount": 3,
                        "evidence": ["quote one", "quote two", "quote three"],
                    },
                    {
                        "id": "mem_plain",
                        "text": "Name is Alesha",
                        "kind": "fact",
                        "containerTag": "default",
                        "dateLearned": "2026-11-21T00:00:00.000Z",
                        "source": "chat",
                        "confidence": 0.95,
                        "expiresAt": None,
                        "supersedes": None,
                        "supersededBy": None,
                        "active": True,
                        "key": "name",
                    },
                ],
                "documents": [],
            }
            with open(os.path.join(d, "store.json"), "w", encoding="utf-8") as f:
                json.dump(fixture, f, indent=2)
            engine = MemoryEngine(LocalFileAdapter(d), now=lambda: NOW)
            obs = next(m for m in engine.list()
                       if m.kind == "observation")
            self.assertEqual(obs.proof_count, 3)
            self.assertEqual(obs.evidence,
                             ["quote one", "quote two", "quote three"])
            plain = next(m for m in engine.list() if m.kind == "fact")
            self.assertIsNone(plain.proof_count)
            self.assertIsNone(plain.evidence)
            # A TS-written observation refines in Python (proof 3 → 4).
            (refined,) = engine.add(
                "I noticed the deploy fails every Friday again.")
            self.assertEqual(refined.id, "mem_obs1")
            self.assertEqual(refined.proof_count, 4)
            self.assertEqual(len(refined.evidence), 4)
            # Round-trip keeps proofCount/evidence on the observation and
            # omits them on the plain fact (TS field layout).
            with open(os.path.join(d, "store.json"), encoding="utf-8") as f:
                rewritten = json.load(f)
            by_id = {m["id"]: m for m in rewritten["memories"]}
            self.assertEqual(by_id["mem_obs1"]["proofCount"], 4)
            self.assertEqual(len(by_id["mem_obs1"]["evidence"]), 4)
            self.assertNotIn("proofCount", by_id["mem_plain"])
            self.assertNotIn("evidence", by_id["mem_plain"])
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
