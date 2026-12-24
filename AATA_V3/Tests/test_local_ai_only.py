"""Every AI request must stay on this computer.

A fake Ollama runs on 127.0.0.1 and every outgoing connection is recorded. Each way of asking
the AI something is then used, with a dummy NVIDIA key in the environment and the old "prefer
online" settings switched on. Only the fake Ollama may ever be contacted.
"""

import json
import os
import re
import socket
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "App"))

SAGE, VERA = "gemma2:2b", "llama3.1:8b"
DUMMY_KEY = "nvapi-dummy-key-for-this-test"
OLD_ONLINE_FIELDS = {"provider_mode": "online_preferred", "cloud_context_allowed": True}


class FakeOllama(BaseHTTPRequestHandler):
    installed = [SAGE, VERA]
    reply = "A local answer."
    status = 200
    received = []

    def log_message(self, *_args):
        pass

    def _send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._send(200, {"models": [{"name": name} for name in FakeOllama.installed]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        FakeOllama.received.append({"path": self.path, "headers": str(self.headers), "body": body})
        if body["model"] not in FakeOllama.installed:
            return self._send(404, {"error": "model not found"})
        reply = FakeOllama.reply(body) if callable(FakeOllama.reply) else FakeOllama.reply
        self._send(FakeOllama.status, {"response": reply})


server = ThreadingHTTPServer(("127.0.0.1", 0), FakeOllama)
threading.Thread(target=server.serve_forever, daemon=True).start()
PORT = server.server_address[1]

# Set before the import: the backend reads its settings when it loads.
os.environ["OLLAMA_URL"] = f"http://127.0.0.1:{PORT}"
os.environ["NVIDIA_API_KEY"] = DUMMY_KEY
for name in ("AATA_SAGE_MODEL", "AATA_VERA_MODEL"):
    os.environ.pop(name, None)

import AATA_Backend as backend  # noqa: E402

connections = []
_real_connect = socket.socket.connect


def recording_connect(self, address):
    connections.append(address)
    if address[:2] != ("127.0.0.1", PORT):
        raise ConnectionRefusedError(f"blocked by test: {address}")
    return _real_connect(self, address)


def route(target="SAGE_RESPONSE", mode="sage_only", tool="none", execution="local-only-1"):
    return {
        "contractVersion": 1, "authority": "frontend", "executionId": execution, "handledLocally": False,
        "confidence": 0.99, "agentMode": mode, "toolMode": tool, "routeTarget": target, "action": "ai_request",
        # The strongest case for the old online path: complex, with no private context attached.
        "complexity": {"score": 0.95}, "contextFlags": {"includeHistory": True},
        "tic": {
            "contractVersion": 1, "authority": "frontend", "routeTarget": target, "requiredAction": "ai_request",
            "requiredTool": tool, "missing": [], "executionReady": True, "idempotencyKey": execution,
            "requiredCapability": backend.TOOL_CAPABILITY_POLICY.get(tool, {}).get("capability", "none"),
        },
    }


def ask(text="explain recursion", **kwargs):
    grant = kwargs.pop("grant", None)
    return backend.message(backend.MessageRequest(input=text, route=route(**kwargs), capability_grant=grant, **OLD_ONLINE_FIELDS))


GRADE = dict(question="What is DNA?", expected_answer="It stores genes.", user_answer="It holds genes.")


class LocalAIOnlyTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix="aata-local-only-")
        self.addCleanup(self.folder.cleanup)
        folder = Path(self.folder.name)
        connections.clear()
        FakeOllama.received = []
        FakeOllama.installed, FakeOllama.reply, FakeOllama.status = [SAGE, VERA], "A local answer.", 200
        for patch in (
            mock.patch.object(socket.socket, "connect", recording_connect),
            mock.patch.object(backend, "STATE_FILE", folder / "state.json"),
            mock.patch.object(backend, "MEMORY_FILE", folder / "Memory.md"),
            mock.patch.object(backend, "CALENDAR_FILE", folder / "calendar.json"),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def models_used(self):
        return [item["body"]["model"] for item in FakeOllama.received]

    def assert_only_local(self):
        self.assertTrue(connections, "the test must have seen at least one connection")
        self.assertEqual({address[:2] for address in connections}, {("127.0.0.1", PORT)})
        self.assertNotIn(DUMMY_KEY, json.dumps(FakeOllama.received))

    def test_the_recorder_would_catch_an_outside_request(self):
        with self.assertRaises(Exception):
            backend.requests.get("http://203.0.113.1/", timeout=1)
        self.assertEqual(connections[-1][0], "203.0.113.1")

    def test_sage_vera_and_peer_answers_are_local(self):
        for target, mode, expected in (
            ("SAGE_RESPONSE", "sage_only", [SAGE]),
            ("VERA_RESPONSE", "vera_only", [VERA]),
            ("VERA_RESPONSE", "peer_review", [SAGE, VERA]),
        ):
            FakeOllama.received = []
            result = ask(target=target, mode=mode)
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["response"], "A local answer.")
            self.assertEqual(result["model_info"]["provider"], "ollama")
            self.assertEqual(self.models_used(), expected)
        self.assert_only_local()

    def test_code_drafts_are_local_and_use_sage_when_vera_is_missing(self):
        FakeOllama.reply = '{"response": "Drafted.", "code_task": {"language": "python", "files": []}}'
        self.assertEqual(ask("write a loop", target="CODE_ACTION", mode="vera_only")["response"], "Drafted.")
        FakeOllama.installed = [SAGE]
        self.assertEqual(ask("write a loop", target="CODE_ACTION", mode="vera_only")["response"], "Drafted.")
        self.assertEqual(self.models_used(), [VERA, SAGE])
        self.assert_only_local()

    def test_research_answers_are_written_locally(self):
        hit = {"title": "Paper", "url": "https://en.wikipedia.org/wiki/Paper", "snippet": "Measured."}
        article = {"title": "Paper", "url": hit["url"], "description": "", "ambiguous": False, "text": "A study of DHT."}
        FakeOllama.reply = "This is a study of DHT [S1]."
        grant = backend.CAPABILITY_GRANTS.issue(backend.SESSION_TOKENS.get(), "research", "local-only-1", "study DHT", "user_submit")
        with mock.patch.object(backend.wikipedia, "search", return_value={"hits": [hit], "suggestion": "", "exact": None, "named": "", "other": ""}), \
                mock.patch.object(backend.wikipedia, "read_article", return_value=article):
            result = ask("study DHT", target="VERA_RESPONSE", mode="vera_only", tool="research", grant=grant["grant_token"])
        self.assertEqual(result["widget"]["type"], "deep_research", result)
        self.assertEqual(self.models_used(), [VERA, VERA])
        self.assert_only_local()

    def test_study_grading_is_local(self):
        FakeOllama.reply = json.dumps({"score": 0.9})
        self.assertTrue(backend.grade_study_answer(backend.StudyGradeRequest(**GRADE, **OLD_ONLINE_FIELDS))["ok"])
        self.assertEqual(self.models_used(), [VERA])
        self.assert_only_local()

    def test_old_online_settings_load_and_change_nothing(self):
        old = {"version": 3, "agentMode": "vera_only", "quietAlerts": True, "providerMode": "online_preferred", "cloudContextAllowed": True}
        backend.STATE_FILE.write_text(json.dumps({"version": 2, "settings": old}), encoding="utf-8")
        self.assertEqual(backend.get_settings()["agentMode"], "vera_only")
        self.assertTrue(backend.get_settings()["quietAlerts"])
        self.assertEqual(backend.update_settings(backend.DataEnvelope(data=old))["status"], "saved")
        self.assertTrue(ask()["ok"])
        self.assertNotIn("online_preferred", json.dumps(FakeOllama.received))
        self.assert_only_local()
        self.assertFalse({"providerMode", "cloudContextAllowed"} & set(backend.default_state()["settings"]))

    def test_health_reports_only_ollama(self):
        health = backend.health()
        self.assertEqual(health["agents"]["sage"], {
            "label": "SAGE", "status": "ready", "role": "Simple And General Execution",
            "install_command": f"ollama pull {SAGE}", "model": SAGE,
        })
        self.assertFalse({"model_providers", "online"} & (set(health) | set(health["agent_status"])))
        self.assertNotRegex(json.dumps(health), re.compile(r"nvidia|cloud|nvapi", re.I))
        self.assert_only_local()

    def test_a_missing_model_names_the_exact_command(self):
        FakeOllama.installed = [SAGE]
        command = "ollama pull llama3.1:8b"
        for result in (ask(target="VERA_RESPONSE", mode="vera_only"), ask(target="VERA_RESPONSE", mode="peer_review")):
            self.assertFalse(result["ok"])
            self.assertEqual(result["errors"], ["MODEL_MISSING"])
            self.assertIn(command, result["response"])
            self.assertEqual(result["widget"]["content"]["copyableCommand"], command)
        graded = backend.grade_study_answer(backend.StudyGradeRequest(**GRADE))
        self.assertFalse(graded["ok"])
        self.assertEqual(graded["code"], "MODEL_MISSING")
        self.assertIn(command, graded["message"])
        self.assertEqual(FakeOllama.received, [], "nothing may answer in the missing model's place")

    def test_ollama_off_says_so(self):
        with mock.patch.object(backend, "OLLAMA_URL", "http://127.0.0.1:1"):
            result = ask()
            graded = backend.grade_study_answer(backend.StudyGradeRequest(**GRADE))
        self.assertFalse(result["ok"])
        self.assertEqual(result["errors"], ["OLLAMA_OFFLINE"])
        self.assertIn("ollama serve", result["response"])
        self.assertEqual(graded["code"], "OLLAMA_OFFLINE")

    def test_failures_during_an_answer_are_explained(self):
        cases = (
            (backend.requests.exceptions.ReadTimeout(), "MODEL_TIMEOUT"),
            (backend.requests.exceptions.ConnectionError(), "OLLAMA_OFFLINE"),
        )
        for error, code in cases:
            with mock.patch.object(backend.requests, "post", side_effect=error):
                self.assertEqual(ask(target="VERA_RESPONSE", mode="vera_only")["errors"], [code])
                self.assertEqual(backend.grade_study_answer(backend.StudyGradeRequest(**GRADE))["code"], code)
        FakeOllama.status = 500
        self.assertEqual(ask()["errors"], ["MODEL_FAILED"])

    def test_ollamas_online_models_are_refused(self):
        for name in ("gpt-oss:120b-cloud", "glm-4.6:cloud"):
            FakeOllama.installed = [SAGE, VERA, name]
            with mock.patch.dict(backend.MODEL_MAP, {"vera": name}):
                self.assertEqual(backend.agent_status()["agents"]["vera"]["status"], "not_local")
                self.assertEqual(ask(target="VERA_RESPONSE", mode="vera_only")["errors"], ["MODEL_NOT_LOCAL"])
                self.assertEqual(backend.grade_study_answer(backend.StudyGradeRequest(**GRADE))["code"], "MODEL_NOT_LOCAL")
                with self.assertRaises(backend.LocalModelError):
                    backend.ollama_generate(name, "hi")
        # A renamed online model is still marked by Ollama with a remote host.
        probe = {"reachable": True, "models": ["mine:latest", SAGE], "remote_models": ["mine:latest"]}
        with mock.patch.dict(backend.MODEL_MAP, {"vera": "mine"}):
            self.assertEqual(backend.agent_status_from_probe(probe)["agents"]["vera"]["status"], "not_local")
        self.assertEqual(FakeOllama.received, [], "no prompt may reach an online model")

    def test_label_says_local_only_when_ollama_is_on_this_computer(self):
        self.assertEqual(backend.ollama_place(), "Local")
        with mock.patch.object(backend, "OLLAMA_URL", "http://192.0.2.7:11434"):
            self.assertEqual(backend.ollama_place(), "at 192.0.2.7")

    def test_every_prompt_gets_a_window_it_fits_in(self):
        for size, window in ((100, 4096), (15_000, 8192), (34_000, 16384)):
            self.assertEqual(backend.ollama_generate_payload(VERA, "a" * size)["options"]["num_ctx"], window)
        for model, size in ((VERA, 60_000), (SAGE, 30_000)):
            with self.assertRaises(backend.LocalModelError) as caught:
                backend.ollama_generate(model, "a" * size)
            self.assertEqual(caught.exception.code, "PROMPT_TOO_LONG")
        self.assertEqual(FakeOllama.received, [])

    def test_research_keeps_the_question_and_every_source(self):
        sources = [{"sourceId": f"S{n}", "title": "T", "url": "https://example.test", "text": "word " * 1200, "snippet": "s"} for n in range(1, 6)]
        prompt = backend.research_synthesis_prompt("What colour is octopus blood?", {}, sources, [], {"contextFlags": {}})
        self.assertTrue(prompt.endswith("What colour is octopus blood?"))
        for item in sources:
            self.assertIn(f'"sourceId": "{item["sourceId"]}"', prompt)
        self.assertIn("num_ctx", backend.ollama_generate_payload(VERA, prompt)["options"])

    def test_research_searches_never_see_private_data(self):
        private = "PRIVATE-MARKER"
        backend.MEMORY_FILE.write_text(f"## About me\n- Studying DHT for {private}\n", encoding="utf-8")
        flags = {"contextFlags": {"includeMemory": True, "includeHistory": True, "includeTasks": True, "includeCalendar": True}}
        history = [{"role": "user", "content": private, "text": private}]
        prompts, searched, typed = [], [], []

        def repeat_everything(prompt):
            prompts.append(prompt)
            return json.dumps({"title": "t", "search_queries": [prompt]})

        hit = {"title": "T", "url": "https://en.wikipedia.org/wiki/T", "snippet": "s"}
        article = {"title": "T", "url": hit["url"], "description": "", "ambiguous": False, "text": "study DHT"}
        with mock.patch.object(backend.wikipedia, "search", side_effect=lambda q, limit=4, names=None: searched.append(q) or typed.extend(names or []) or {"hits": [hit], "suggestion": "", "exact": None, "named": "", "other": ""}), \
                mock.patch.object(backend.wikipedia, "read_article", return_value=article):
            backend.run_deep_research("study DHT", history, flags, repeat_everything)
        self.assertEqual(len(searched), 2, "the student's own words, then VERA's query")
        self.assertEqual(searched[0], "DHT")
        self.assertEqual(typed, ["study DHT", "DHT"], "article names come from the request only")
        self.assertNotIn(private, " ".join(searched))
        self.assertIn(private, prompts[1], "the local writing step may still use saved context")

    def test_lookups_never_see_private_data(self):
        private = "PRIVATE-MARKER"
        backend.MEMORY_FILE.write_text(f"## About me\n- {private}\n", encoding="utf-8")
        FakeOllama.reply = "Distributed hash table"
        sent = []
        text = "who first described the DHT"
        grant = backend.CAPABILITY_GRANTS.issue(backend.SESSION_TOKENS.get(), "web_search", "local-only-1", text, "user_submit")
        with mock.patch.object(backend.wikipedia.CLIENT, "_send", side_effect=lambda url, params: sent.append((url, params)) or {"query": {}}):
            result = ask(text, target="WEB_REQUEST", tool="web_search", grant=grant["grant_token"])
        self.assertEqual(result["_toolProof"]["error"], "WEB_NO_RESULTS", result)
        self.assertEqual({url for url, _ in sent}, {"https://en.wikipedia.org/w/api.php"})
        self.assertEqual([params["srsearch"] for _, params in sent], ["first described the DHT", "Distributed hash table"])
        self.assertNotIn(private, json.dumps([sent, FakeOllama.received]))
        self.assert_only_local()

    def test_model_overrides_still_work(self):
        FakeOllama.installed = ["mistral:latest"]
        with mock.patch.dict(backend.MODEL_MAP, {"sage": "mistral"}):
            self.assertEqual(backend.agent_status()["agents"]["sage"]["status"], "ready")
            self.assertEqual(backend.agent_status()["agents"]["sage"]["install_command"], "ollama pull mistral")

    def test_frontend_waits_longer_than_the_backend(self):
        core = (ROOT / "App" / "AATA_Core.js").read_text(encoding="utf-8")

        def seconds(name):
            return int(re.search(rf"{name}: (\d+)", core).group(1)) / 1000

        self.assertGreater(seconds("requestTimeoutMs"), backend.MESSAGE_MAX_SECONDS)
        self.assertGreaterEqual(backend.MESSAGE_MAX_SECONDS, 2 * backend.VERA_TIMEOUT + backend.DEFAULT_TIMEOUT)
        self.assertGreater(seconds("gradeTimeoutMs"), backend.GRADE_TIMEOUT + 5)
        self.assertGreater(seconds("healthTimeoutMs"), 5)

    def test_app_files_have_no_online_ai_or_key_handling(self):
        banned = re.compile(r"nvidia|nemotron|minimax|nvapi|keychain|find-generic-password|providerMode|provider_mode|cloud_?context", re.I)
        files = [path for path in (ROOT / "App").iterdir() if path.suffix in {".py", ".js", ".html", ".css", ".command", ".bat"}]
        self.assertGreater(len(files), 15)
        for path in [*files, ROOT.parent / "README.md", ROOT / "Setup" / "HELP.md"]:
            self.assertIsNone(banned.search(path.read_text(encoding="utf-8")), path.name)


if __name__ == "__main__":
    unittest.main(verbosity=2)
