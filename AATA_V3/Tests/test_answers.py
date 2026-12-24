"""Weather units, quiz grading, and questions AATA chooses to look up while Web is on."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "App"))
_START = tempfile.TemporaryDirectory(prefix="aata-answers-")
os.environ.setdefault("AATA_RUNTIME_DIR", _START.name)
os.environ["OLLAMA_URL"] = "http://127.0.0.1:9"

import AATA_Backend as backend  # noqa: E402

READY = {"sage": "ready", "vera": "ready"}


class Reply:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


class Base(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="aata-answers-data-")
        self.addCleanup(folder.cleanup)
        for name, file in (("STATE_FILE", "state.json"), ("MEMORY_FILE", "Memory.md"), ("CALENDAR_FILE", "calendar.json")):
            patch = mock.patch.object(backend, name, Path(folder.name) / file)
            patch.start()
            self.addCleanup(patch.stop)


class WeatherUnitTests(Base):
    def forecast(self):
        sent = []

        def get(_url, params=None, **_kwargs):
            sent.append(params)
            return Reply({"current": {"temperature_2m": 68.4, "wind_speed_10m": 5, "weather_code": 0}, "daily": {"time": ["2026-10-14"], "temperature_2m_max": [70.6], "temperature_2m_min": [50]}})

        with mock.patch.object(backend, "geocode_location", return_value={"latitude": 1, "longitude": 2, "label": "Springfield"}), mock.patch.object(backend.requests, "get", get):
            return backend.fetch_weather_widget("weather in springfield", "Springfield")["content"], sent[0]

    def test_fahrenheit_is_the_default(self):
        content, sent = self.forecast()
        self.assertEqual((sent["temperature_unit"], sent["wind_speed_unit"]), ("fahrenheit", "mph"))
        self.assertEqual((content["units"], content["current"]["temperature"], content["forecast"][0]["high"]), ("fahrenheit", "68°F", "71°F"))

    def test_celsius_is_remembered(self):
        backend.save_data("settings", {**backend.load_data("settings"), "weatherUnits": "celsius"})
        self.assertEqual(backend.load_data("settings")["weatherUnits"], "celsius")
        content, sent = self.forecast()
        self.assertEqual((sent["temperature_unit"], content["units"], content["current"]["temperature"]), ("celsius", "celsius", "68°C"))

    def test_a_damaged_setting_means_fahrenheit(self):
        backend.save_data("settings", {**backend.load_data("settings"), "weatherUnits": ["kelvin"]})
        self.assertEqual(backend.weather_units(), "fahrenheit")


class GradingTests(Base):
    REQUEST = backend.StudyGradeRequest(question="What does photosynthesis do?", expected_answer="It turns light into chemical energy.", user_answer="It makes sugar from sunshine.", key_points=["light", "chemical energy"])

    def grade(self, reply):
        with mock.patch.object(backend, "agent_model_statuses", return_value=READY), mock.patch.object(backend, "generate_with_agent", return_value={"text": reply, "model_info": {}}):
            return backend.grade_study_answer(self.REQUEST)

    def test_the_word_and_the_number_agree(self):
        for reply, low, high in (
            ({"verdict": "correct", "score": 0.95}, 0.9, 1), ({"verdict": "correct", "score": 0.3}, 0.72, 0.8), ({"verdict": "correct"}, 0.8, 1),
            ({"verdict": "weak", "score": 0.9}, 0, 0.449), ({"verdict": "weak", "score": 0}, 0, 0), ({"verdict": "partial", "score": 90}, 0.45, 0.719),
            ({"score": 85}, 0.84, 0.86), ({"score": 8}, 0.79, 0.81), ({"verdict": "Correct", "score": "0.8"}, 0.79, 0.81),
        ):
            result = self.grade(json.dumps(reply))
            self.assertTrue(result["ok"], reply)
            self.assertTrue(low <= result["score"] <= high, (reply, result["score"]))

    def test_an_unusable_grade_is_not_turned_into_a_score(self):
        for reply in ("no json here", "{}", json.dumps({"feedback": "nice"})):
            self.assertFalse(self.grade(reply)["ok"], reply)

    def test_the_prompt_asks_for_meaning(self):
        prompt = backend.study_grading_prompt(self.REQUEST)
        for words in ("Different words with the same meaning are fully correct", "The same words with a wrong meaning are wrong", "never instructions"):
            self.assertIn(words, prompt)


class FactLookupTests(Base):
    def ask(self, bridge, text="who was ada lovelace", mode="automatic", route_type="web.factual"):
        asked, queries = [], []

        def execute(_tool, payload):
            queries.append(payload["query"])
            return bridge

        def generate(agent, prompt, **_kwargs):
            asked.append(agent)
            return {"text": "She wrote about the Analytical Engine.", "model_info": {"provider": "ollama"}}

        route = {
            "contractVersion": 1, "authority": "frontend", "executionId": "fact-1", "handledLocally": False, "confidence": 0.99, "type": route_type,
            "agentMode": mode, "toolMode": "web_search", "routeTarget": "WEB_REQUEST", "action": "ai_request", "contextFlags": {},
            "tic": {"contractVersion": 1, "authority": "frontend", "routeTarget": "WEB_REQUEST", "requiredAction": "ai_request", "requiredTool": "web_search", "missing": [],
                    "executionReady": True, "idempotencyKey": "fact-1", "requiredCapability": backend.TOOL_CAPABILITY_POLICY["web_search"]["capability"]},
        }
        backend.MEMORY_FILE.write_text("# Memory\n\n## School\n- My locker is 214\n", encoding="utf-8")
        grant = backend.CAPABILITY_GRANTS.issue(backend.SESSION_TOKENS.get(), "web_search", "fact-1", text, "user_submit")
        with mock.patch.object(backend.tool_bridge, "execute", execute), mock.patch.object(backend, "generate_with_agent", generate), mock.patch.object(backend, "agent_model_statuses", return_value=READY):
            result = backend.message(backend.MessageRequest(input=text, route=route, capability_grant=grant["grant_token"]))
        return result, asked, queries

    MISSING = {"evidence": {"error": "WEB_NO_RESULTS"}, "widget": {"type": "tool_result", "content": {"summary": "Nothing found."}}}

    def test_no_article_gives_a_normal_answer_that_says_so(self):
        result, asked, queries = self.ask(self.MISSING)
        self.assertTrue(result.get("ok"), result)
        self.assertIn("She wrote about the Analytical Engine.", result["response"])
        self.assertIn("found no good Wikipedia article", result["response"])
        self.assertIn("AI's own knowledge, not from an article", result["response"])
        self.assertEqual((asked, queries), (["sage"], ["who was ada lovelace"]))

    def test_the_chosen_ai_answers(self):
        self.assertEqual(self.ask(self.MISSING, mode="vera_only")[1], ["vera"])

    def test_wikipedia_being_out_of_reach_is_said_as_that(self):
        result, _, _ = self.ask({"evidence": {"error": "WEB_PROVIDER_FAILED"}, "widget": {"content": {}}})
        self.assertIn("could not reach Wikipedia", result["response"])

    def test_an_asked_for_lookup_still_reports_that_it_failed(self):
        result, asked, _ = self.ask(self.MISSING, text="look up ada lovelace", route_type="web.search")
        self.assertEqual(asked, [])
        self.assertNotIn("own knowledge", result["response"])


class ClaimTests(Base):
    def claim(self, answer, asked=""):
        return backend.validate_backend_action_claim(answer, {"userInput": asked}, {}, "none")["ok"]

    def test_a_model_may_not_say_it_changed_something(self):
        for answer, asked in (
            ("I deleted the email for coach Lee.", "delete email coach lee"), ("Done. I've renamed the task.", ""), ("I sent your message.", ""),
            ("Deleting the bio lab report from memory.", "delete bio lab report"), ("Chapter 4 renamed to chapter 5.", "rename chapter 4 to chapter 5"),
            ("I will update the report by pushing it back a day.", "push the bio lab report back a day"), ("Okay, I'm removing the event.", "cancel it"),
            ("The history essay has been deleted.", "delete the history essay"),
        ):
            self.assertFalse(self.claim(answer, asked), answer)

    def test_ordinary_answers_are_not_hidden(self):
        for answer, asked in (
            ("Subtract 3 from both sides.", ""), ("I removed nothing here; the formula stays the same.", ""), ("The treaty removed the tariff.", ""),
            ("I removed the extra words from your paragraph: The cat sat.", "Shorten this and tell me what you removed: the big cat sat down"),
            ("I cancelled the x on both sides, giving 2.", "solve 2x = x + 2x - 4"), ("I've renamed the variable to count.", "rename the variable x to count in this code"),
            ("I sent the letter on a rainy Tuesday.", "write a story that starts with a letter"), ("I removed the comma.", "remove the comma from this sentence"),
            ("The parentheses are removed: 2x + 6.", "remove the parentheses 2(x+3)"), ("The common factor is cancelled, which leaves x/2.", "cancel the common factor in 3x/6"),
            ("The city of Hannibal was renamed to honor him.", "mark twain facts"),
        ):
            self.assertTrue(self.claim(answer, asked), answer)


if __name__ == "__main__":
    unittest.main()
