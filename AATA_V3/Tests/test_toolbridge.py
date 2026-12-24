import re
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "App"))

import AATA_Backend as backend
import aata_wikipedia as wikipedia


_MISSING = object()


class SimpleMonkeyPatch:
    def __init__(self):
        self._changes = []

    def setattr(self, target, name, value=_MISSING):
        old = getattr(target, name)
        self._changes.append((target, name, old))
        setattr(target, name, value)

    def undo(self):
        for target, name, old in reversed(self._changes):
            setattr(target, name, old)


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


def weather_payload():
    return {
        "current": {
            "temperature_2m": 30,
            "apparent_temperature": 34,
            "relative_humidity_2m": 70,
            "wind_speed_10m": 12,
            "weather_code": 1,
        },
        "daily": {
            "time": ["2026-07-08", "2026-07-09"],
            "temperature_2m_max": [33, 32],
            "temperature_2m_min": [27, 26],
            "precipitation_probability_max": [20, 40],
            "weather_code": [1, 61],
        },
    }


def test_weather_provider_cache(monkeypatch):
    calls = []

    monkeypatch.setattr(
        backend,
        "geocode_location",
        lambda location: {"latitude": 13.0827, "longitude": 80.2707, "label": "Chennai, India"},
    )

    def fake_get(*args, **kwargs):
        calls.append(kwargs.get("params", {}))
        return FakeResponse(weather_payload())

    monkeypatch.setattr(backend.requests, "get", fake_get)
    provider = backend.WeatherProvider()

    first = provider.execute("weather", {"query": "weather in Chennai", "location": "Chennai"})
    second = provider.execute("weather", {"query": "weather in Chennai", "location": "Chennai"})

    assert first.success
    assert second.success
    assert first.evidence["cached"] is False
    assert second.evidence["cached"] is True
    assert len(calls) == 1
    assert first.raw["location"] == "Chennai, India"


# ---- Wikipedia. Every reply below is made up, in the shape Wikipedia's API uses. ----

def as_html(text):
    """Wikipedia sends simple HTML: a heading or a paragraph per line. Text with tags in it is left alone."""
    lines = (re.sub(r"^== (.*) ==$", r"<h2>\1</h2>", line) for line in text.split("\n"))
    return text if "<" in text else "\n".join(line if line.startswith("<h2>") else f"<p>{line}</p>" for line in lines)


class FakeWikipedia:
    """Stands in for requests.get. `searches` maps search words to a reply, `articles` maps a title to its text."""

    def __init__(self, searches, articles, ambiguous=(), redirects=None):
        self.redirects = redirects or {}
        self.searches, self.articles, self.ambiguous, self.sent = searches, articles, set(ambiguous), []

    def page(self, title):
        props = {"wikibase-shortdesc": "short note"}
        if title in self.ambiguous:
            props["disambiguation"] = ""
        return {"ns": 0, "title": title, "pageprops": props, "extract": as_html(self.articles[title])}

    def __call__(self, url, params=None, headers=None, timeout=0, allow_redirects=True):
        self.sent.append(SimpleNamespace(url=url, params=params, headers=headers))
        names = {title.lower(): title for title in self.articles}
        pages = [self.page(names[title.lower()]) if title.lower() in names else {"ns": 0, "title": title, "missing": True} for title in params["titles"].split("|")]
        moved = {title: self.redirects[title] for title in params["titles"].split("|") if title in self.redirects}
        pages += [self.page(title) for title in dict.fromkeys(moved.values())]
        query = {"pages": pages, "redirects": [{"from": old, "to": new} for old, new in moved.items()]}
        if "srsearch" in params:
            hits, suggestion = self.searches.get(params["srsearch"], ([], ""))
            query["search"] = [{"ns": 0, "title": title, "snippet": f"about <span class=\"searchmatch\">{title}</span> &amp; more"} for title in hits]
            query["searchinfo"] = {"suggestion": suggestion} if suggestion else {}
        return reply(200, {"query": query})


def reply(status, data=None, headers=None):
    return SimpleNamespace(status_code=status, headers=headers or {}, json=lambda: data)


def use_wikipedia(monkeypatch, fake):
    monkeypatch.setattr(wikipedia, "CLIENT", wikipedia.WikipediaClient())
    monkeypatch.setattr(wikipedia.requests, "get", fake)
    return fake


READY = {"sage": "ready", "vera": "ready"}


def look_up(text, **params):
    return backend.ToolBridge().execute("web_search", {"query": text, **params})


def test_lookup_returns_articles_with_links(monkeypatch):
    fake = use_wikipedia(monkeypatch, FakeWikipedia({"photosynthesis": (["Photosynthesis", "Artificial photosynthesis"], "")}, {"Photosynthesis": "Photosynthesis turns light into energy."}))
    result = look_up("please look up photosynthesis for my essay")
    content = result["widget"]["content"]
    assert result["widget"]["type"] == "search_enhanced", result
    assert content["results"] == [{"title": "Photosynthesis", "url": "https://en.wikipedia.org/wiki/Photosynthesis", "snippet": "about Photosynthesis & more"}]
    assert "CC BY-SA" in content["note"]
    assert result["evidence"]["provider"] == "wikipedia" and result["evidence"]["toolMode"] == "web_search"
    assert "found" not in result["evidence"], "the article text must not be repeated in the evidence"
    assert {call.url for call in fake.sent} == {"https://en.wikipedia.org/w/api.php"} and len(fake.sent) == 2


def test_no_match_is_said_plainly(monkeypatch):
    # Search engines always find something. An article without the name asked for is not a match.
    use_wikipedia(monkeypatch, FakeWikipedia({"zorblax quintuple theorem": (["Quintuple product identity"], "")}, {"Quintuple product identity": "A theorem about a quintuple product."}))
    for text in ("zorblax quintuple theorem", "qqqq"):
        result = look_up(text)
        assert result["evidence"]["error"] == "WEB_NO_RESULTS" and result["evidence"]["resultCount"] == 0
        assert "no Wikipedia article" in result["widget"]["content"]["summary"] and result["widget"]["title"] == "No article found"
        assert "found" not in result


def test_spelling_suggestion_is_used_and_said(monkeypatch):
    fake = use_wikipedia(monkeypatch, FakeWikipedia({"fotosynthesis": (["ELTon awards"], "photosynthesis"), "photosynthesis": (["Photosynthesis"], "")}, {"Photosynthesis": "Photosynthesis turns light into energy."}))
    found = look_up("fotosynthesis")["found"]
    assert [item["title"] for item in found["articles"]] == ["Photosynthesis"] and found["corrected"] == "photosynthesis"
    assert 'looked up "photosynthesis"' in backend.lookup_notes("fotosynthesis", found)
    assert [call.params.get("srsearch") for call in fake.sent] == ["fotosynthesis", "photosynthesis", None]


def test_ambiguous_name_asks_which_one(monkeypatch):
    page = "Mercury most commonly refers to:\n\nMercury (planet), the closest planet to the Sun\nMercury (element), a chemical element\nMercury may also refer to:\n\n== Companies ==\nMercury (toy manufacturer), a brand"
    use_wikipedia(monkeypatch, FakeWikipedia({"mercury": (["Mercury"], "")}, {"Mercury": page}, ambiguous=["Mercury"]))
    result = look_up("look up mercury")
    assert result["widget"]["type"] == "clarification" and "error" not in result["evidence"], result
    assert result["widget"]["content"]["options"] == [{"label": "Mercury (planet)", "prompt": "/web Mercury (planet)"}, {"label": "Mercury (element)", "prompt": "/web Mercury (element)"}]


def test_vague_question_uses_article_names_only_to_search(monkeypatch):
    fake = use_wikipedia(monkeypatch, FakeWikipedia({"that guy who painted the ceiling in rome": (["Hall of Mirrors"], "")}, {
        "Michelangelo": "Michelangelo painted the Sistine Chapel ceiling in Rome.", "Hall of Mirrors": "A hall in France."}))
    found = look_up("that guy who painted the ceiling in rome", suggest_titles=lambda text: ["Michelangelo"])["found"]
    assert [item["title"] for item in found["articles"]] == ["Michelangelo"]
    assert len(fake.sent) <= 4, "one lookup should stay small"


def test_answers_name_and_link_their_article(monkeypatch):
    articles = [{"title": "Eiffel Tower", "url": wikipedia.article_url("Eiffel Tower"), "text": "The Eiffel Tower was built from 1887 to 1889 by Gustave Eiffel's company."},
                {"title": "Paris (city)", "url": wikipedia.article_url("Paris (city)"), "text": "Paris is a city."}]
    found = {"articles": articles, "results": [], "words": ["eiffel", "tower"], "plain": False, "corrected": "", "also": [], "more": []}
    prompts, replies = [], []

    def fake(agent, prompt, timeout=0, temperature=None):
        prompts.append(prompt)
        return {"text": replies.pop(0), "model_info": {"agent": agent}}

    monkeypatch.setattr(backend, "generate_with_agent", fake)

    def answer(text, question="when was the eiffel tower built", models=READY, **changes):
        replies.append(text)
        return backend.answer_from_wikipedia(question, {**found, **changes}, models)["response"]

    good = answer("It was built from 1887 to 1889 [1]. Made up [7].")
    assert "[1] [Eiffel Tower](https://en.wikipedia.org/wiki/Eiffel_Tower)" in good and "CC BY-SA 4.0" in good
    assert "Paris" not in good and "[7]" not in good and "Check before you use this" not in good
    assert "Use only the text below" in prompts[0] and "untrusted" in prompts[0] and "1887 to 1889" in prompts[0]
    # Without a number in the text, the article that holds the words is credited.
    assert "[Eiffel Tower]" in answer("Gustave Eiffel's company built the tower.")
    # Parentheses in a title must not break the link.
    assert "(https://en.wikipedia.org/wiki/Paris_%28city%29)" in answer("Paris is a city [2].")
    # A sentence the article does not back up is taken out, and AATA says so.
    mixed = answer("It was built from 1887 to 1889 [1]. Thomas Edison lit it with 5000 lamps [1].")
    assert "Edison" not in mixed and "1887 to 1889" in mixed and "left out 1 sentence" in mixed, mixed
    invented = answer("Thomas Edison lit it with 5000 lamps [1].")
    assert "Edison" not in invented and "did not match the article" in invented and "[Eiffel Tower]" in invented, invented
    # One wrong number in a sentence that otherwise fits gets a warning.
    wrong = answer("The Eiffel Tower was built from 1887 to 1901 by Gustave Eiffel's company [1].")
    assert "did not find 1901" in wrong, wrong
    assert "can be out of date" in answer("The Eiffel Tower is in the text [1].", "is the eiffel tower open now")
    for text, changes in (("who is the president of france", True), ("who is the current prime minister of india", True), ("who is ada lovelace", False), ("who was the king of france in 1700", False)):
        assert backend.can_be_out_of_date(text) is changes, text
    missing = answer("NOT_FOUND")
    assert "did not find an answer" in missing and "[Eiffel Tower]" in missing
    off = backend.answer_from_wikipedia("eiffel tower", found, {"sage": "offline", "vera": "offline"})["response"]
    assert "the AI did not write an answer" in off and "1887" in off and "[Eiffel Tower]" in off
    assert wrong.endswith("The AI wrote this from the article, so open it to check."), wrong
    assert not any("The AI wrote this" in text for text in (invented, missing, off)), "text copied from the article is not called the AI's"


def test_an_answer_can_come_from_the_next_article(monkeypatch):
    use_wikipedia(monkeypatch, FakeWikipedia({}, {"Second": "The tower is 330 metres tall."}))
    replies = ["NOT_FOUND", "It is 330 metres tall [2]."]
    monkeypatch.setattr(backend, "generate_with_agent", lambda agent, prompt, timeout=0, temperature=None: {"text": replies.pop(0), "model_info": {"agent": agent}})
    first = {"title": "First", "url": wikipedia.article_url("First"), "text": "A tower."}
    found = {"articles": [first], "results": [{"title": "First"}], "words": ["tower"], "plain": False, "query": "tall is the tower", "exact": "", "corrected": "", "also": [], "more": [{"title": "Second", "url": "", "snippet": ""}]}
    text = backend.answer_from_wikipedia("how tall is the tower", found, READY)["response"]
    assert "330 metres" in text and "[2] [Second]" in text and "Check before" not in text, text


def test_powers_and_formulas_keep_their_meaning(monkeypatch):
    # The shapes below are how Wikipedia writes raised numbers, ions, isotopes and formulas.
    extract = ("<p>One mole is <span>6.022<span>140</span><span>76</span><span>\u00d7</span>10<sup>23</sup></span> particles.</p>"
               "<p>The charge is 1.602\u00d710<sup>\u221219</sup> C, in m<sup>2</sup>, on the 19<sup>th</sup> try with <sup>14</sup>C and H<sub>2</sub>O.</p>"
               "<p>Sulfate is SO<span><span>2\u2212</span><br><span>4</span></span>.</p>"
               "<p>Einstein wrote <math><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup><annotation>E=mc^{2}</annotation></math> and "
               "<math><mfrac><mi>x</mi><mrow><mn>2</mn><mi>a</mi></mrow></mfrac></math>.</p><h2>References</h2><p>secret</p>")
    use_wikipedia(monkeypatch, FakeWikipedia({}, {"Mole": extract}))
    text = wikipedia.read_article("Mole")["text"]
    for part in ("6.02214076\u00d710^23 particles", "10^\u221219 C", "m^2", "19th try", "14C and H2O", "SO4^2\u2212", "E = mc^2", "x/(2a)"):
        assert part in text, (part, text)
    assert "secret" not in text and "1023" not in text
    articles = [{"title": "Mole", "url": "", "text": text, "number": 1}]
    assert "10^23" in backend.checked_answer("One mole is 6.02214076\u00d710\u00b2\u00b3 particles [1].", articles, text)
    assert "Check before you use this" not in backend.checked_answer("One mole is 6.02214076\u00d710^{23} particles [1].", articles, text)
    assert "did not find 1023" in backend.checked_answer("One mole is 6.02214076\u00d71023 particles [1].", articles, text)


def test_names_that_look_like_commands(monkeypatch):
    names = {title: f"{title} is described here." for title in (
        "Search engine", "Engine", "On the Road", "Road", "Google Maps", "Map", "Study hall", "Show Boat", "Boat", "The Who", "World Health Organization",
        "C Sharp (programming language)", "C", "Beijing", "Cell", "The Cell", "Love", "What Is Love", "Photosynthesis")}
    names["World Health Organization"] = "The WHO is an agency."
    use_wikipedia(monkeypatch, FakeWikipedia({"engine": (["Engine"], ""), "Who": (["World Health Organization"], "")}, names, redirects={"\u5317\u4eac": "Beijing"}))
    monkeypatch.setattr(wikipedia.CLIENT, "REQUESTS_PER_MINUTE", 1000)  # The limit has its own test.
    for text, title in (
        ("look up search engine", "Search engine"), ("search engine", "Search engine"), ("look up On the Road", "On the Road"), ("google maps", "Google Maps"),
        ("study hall", "Study hall"), ("look up Show Boat for my essay", "Show Boat"), ("look up The Who", "The Who"), ("look up C#", "C Sharp (programming language)"),
        ("what is C#", "C Sharp (programming language)"), ("look up \u5317\u4eac", "Beijing"), ("the cell", "Cell"), ("The Cell", "The Cell"),
        ("what is love", "Love"), ("What Is Love", "What Is Love"), ("google photosynthesis", "Photosynthesis"),
    ):
        found = wikipedia.find_articles(text)
        assert [item["title"] for item in found["articles"]] == [title], (text, found["articles"])
    assert wikipedia.find_articles("the cell")["also"] == ["The Cell"], "the other meaning is named"
    assert wikipedia.with_sharps("the key of c# minor") == "the key of C-sharp minor"
    assert wikipedia.keywords("\u092e\u0939\u093e\u0924\u094d\u092e\u093e \u0917\u093e\u0902\u0927\u0940") == ["\u092e\u0939\u093e\u0924\u094d\u092e\u093e", "\u0917\u093e\u0902\u0927\u0940"]


def test_a_part_of_an_article_is_looked_up_in_that_article(monkeypatch):
    lodge = "The lodge has history rooms about the Hoover Dam."
    names = {"Hoover Dam": "The dam was built from 1931 to 1936.", "Hoover Dam Lodge": lodge, "History of Rome": "Rome is old.", "Rome": "Rome is a city."}
    use_wikipedia(monkeypatch, FakeWikipedia({"hoover dam history": (["Hoover Dam Lodge", "Hoover Dam"], "")}, names))
    for text, title in (("hoover dam history", "Hoover Dam"), ("history of the hoover dam", "Hoover Dam"), ("history of rome", "History of Rome")):
        assert [item["title"] for item in wikipedia.find_articles(text)["articles"]] == [title], text


def test_a_name_in_another_script_can_be_translated(monkeypatch):
    use_wikipedia(monkeypatch, FakeWikipedia({}, {"Mahatma Gandhi": "Gandhi was an Indian lawyer."}))
    found = wikipedia.find_articles("\u092e\u0939\u093e\u0924\u094d\u092e\u093e \u0917\u093e\u0902\u0927\u0940", lambda text: ["Mahatma Gandhi"])
    assert [item["title"] for item in found["articles"]] == ["Mahatma Gandhi"] and found["corrected"] == "Mahatma Gandhi"
    # In our own letters a guess that does not hold the words is still not a match.
    assert not wikipedia.find_articles("zorblax", lambda text: ["Mahatma Gandhi"])["articles"]


def test_page_links_say_why_they_failed(monkeypatch):
    def failing(error):
        def fetch(*_args, **_kwargs):
            raise error
        return fetch

    for error, code, words in ((wikipedia.WikipediaBusy("x"), "WIKIPEDIA_BUSY", "slow down"), (wikipedia.WikipediaError("x"), "WEB_PROVIDER_FAILED", "could not reach Wikipedia"),
                               (backend.NoArticleError("x"), "WEB_NO_RESULTS", "no Wikipedia article"), (backend.requests.ConnectionError("x"), "PAGE_NOT_REACHED", "internet connection"),
                               (ValueError("x"), "PAGE_READ_FAILED", "could not read that page")):
        monkeypatch.setattr(backend, "fetch_url_text", failing(error))
        result = backend.ToolBridge().execute("browser_read", {"query": "summarize https://en.wikipedia.org/wiki/A"})
        assert result["evidence"]["error"] == code and words in result["widget"]["content"]["summary"], result


def test_a_wikipedia_link_gets_credit(monkeypatch):
    prompts = []
    monkeypatch.setattr(backend, "generate_with_agent", lambda agent, prompt, timeout=0: prompts.append(prompt) or {"text": "A summary.", "model_info": {}})
    page = {"title": "Mercury (planet) (Wikipedia)", "url": "https://en.wikipedia.org/wiki/Mercury_(planet)", "text": "A planet.", "license": "From Wikipedia, CC BY-SA 4.0"}
    text = backend.answer_from_page("look up https://en.wikipedia.org/wiki/Mercury_(planet)", page, READY)["response"]
    assert text.endswith("From Wikipedia (CC BY-SA 4.0): [Mercury (planet)](https://en.wikipedia.org/wiki/Mercury_%28planet%29). The AI wrote this from the page, so open it to check."), text
    assert prompts[0].endswith("Summarize this page in 3 to 6 sentences.")
    assert backend.page_request("how far is it: https://example.com").startswith("how far")
    assert "Wikipedia" not in backend.answer_from_page("summarize https://example.com", {"title": "x", "url": "https://example.com", "text": "y"}, READY)["response"]
    assert backend.answer_from_page("summarize https://example.com", {"title": "x", "url": "https://example.com", "text": "y"}, READY)["response"].endswith("The AI wrote this from the page you linked. Open the page to check it.")


def test_live_requests_are_refused_without_a_request(monkeypatch):
    def no_network(*_args, **_kwargs):
        raise AssertionError("nothing may be sent")

    monkeypatch.setattr(wikipedia.requests, "get", no_network)
    monkeypatch.setattr(backend, "agent_model_statuses", lambda: READY)
    monkeypatch.setattr(backend, "generate_with_agent", no_network)
    for number, (text, mode, word) in enumerate((
        ("latest news about ukraine", "web_news", "live news"), ("bitcoin price today", "web_stocks", "live prices"),
        ("lakers score", "web_sports", "live scores"), ("find me a video on mitosis", "web_search", "videos"),
        ("tesla stock", "web_search", "live prices"), ("did the lakers win last night", "web_search", "live scores"), ("what time it is in tokyo", "web_search", "the time in other places"),
        ("the latest news on climate change", "research", "live news"), ("what time is it in tokyo", "none", "the time in other places"), ("what happened today in the world", "none", "live news"),
    )):
        execution = f"limit-{number}"
        route = {"contractVersion": 1, "authority": "frontend", "handledLocally": False, "routeTarget": "SAGE_RESPONSE" if mode == "none" else "WEB_REQUEST",
                 "toolMode": mode, "agentMode": "sage_only", "confidence": 0.9, "executionId": execution}
        grant = ""
        route["tic"] = {"contractVersion": 1, "authority": "frontend", "routeTarget": route["routeTarget"], "requiredAction": "ai_request", "requiredTool": mode,
                        "requiredCapability": backend.TOOL_CAPABILITY_POLICY.get(mode, {"capability": "none"})["capability"],
                        "missing": [], "executionReady": True, "idempotencyKey": execution}
        if mode != "none":
            grant = backend.CAPABILITY_GRANTS.issue(backend.SESSION_TOKENS.get(), mode, execution, text, "user_submit")["grant_token"]
        result = backend.message(backend.MessageRequest(input=text, tool_mode=mode, route=route, capability_grant=grant))
        assert result.get("ok") is not False and word in result["response"] and "yet" in result["response"], result


def wikipedia_date(seconds):
    from email.utils import formatdate
    return formatdate(seconds, usegmt=True)


def test_wikipedia_rules_are_followed(monkeypatch):
    clock = SimpleNamespace(now=1000.0, slept=[])

    def sleep(seconds):
        clock.slept.append(round(seconds, 1))
        clock.now += seconds

    monkeypatch.setattr(wikipedia, "time", SimpleNamespace(time=lambda: clock.now, monotonic=lambda: clock.now, sleep=sleep))
    answers, sent = [], []

    def get(url, params=None, headers=None, timeout=0, allow_redirects=True):
        sent.append(headers)
        return answers.pop(0) if answers else reply(200, {"query": {}})

    monkeypatch.setattr(wikipedia.requests, "get", get)
    client = wikipedia.WikipediaClient()
    client.get({"titles": "A"})
    client.get({"titles": "A"})
    assert len(sent) == 1, "a repeated request should come from the saved copy"
    agent = sent[0]["User-Agent"]
    assert re.match(r"AATA/\d+\.\d+\.\d+ \(", agent) and "gzip" in sent[0]["Accept-Encoding"]
    assert not re.search(r"@|https?:|github|Mozilla", agent, re.I), "no contact details and no pretend browser"
    # It waits as long as Wikipedia says, then tries once more.
    answers[:] = [reply(429, headers={"retry-after": "7"})]
    client.get({"titles": "B"})
    assert clock.slept == [7.0] and len(sent) == 3
    answers[:] = [reply(503), reply(503)]
    try:
        client.get({"titles": "C"})
        raise AssertionError("a busy Wikipedia is not a result")
    except wikipedia.WikipediaBusy:
        assert clock.slept == [7.0, 5.0] and len(sent) == 5
    # The wait can also be given as a date.
    clock.now += 100
    answers[:] = [reply(429, headers={"retry-after": wikipedia_date(clock.now + 20)})]
    client.get({"titles": "C2"})
    assert 19 <= clock.slept.pop() <= 20
    sent.pop(), sent.pop()
    # A long wait is passed on to the student instead of a frozen screen.
    clock.now += 100
    answers[:] = [reply(429, headers={"retry-after": "600"})]
    for title in ("D", "E"):
        try:
            client.get({"titles": title})
            raise AssertionError("AATA should not ignore the wait")
        except wikipedia.WikipediaBusy:
            pass
    assert len(sent) == 6, "nothing may be sent while Wikipedia asked for quiet"
    # Never more than 10 requests in a minute.
    client, clock.slept = wikipedia.WikipediaClient(), []
    for number in range(11):
        client.get({"titles": f"N{number}"})
    assert clock.slept == [60.0]


def test_busy_and_offline_are_not_no_match(monkeypatch):
    def failing(error):
        def search(*_args, **_kwargs):
            raise error
        return search

    for error, code, words in ((wikipedia.WikipediaBusy("x"), "WIKIPEDIA_BUSY", "slow down"), (wikipedia.WikipediaError("x"), "WEB_PROVIDER_FAILED", "could not reach Wikipedia")):
        monkeypatch.setattr(wikipedia, "search", failing(error))
        result = look_up("photosynthesis")
        assert result["evidence"]["error"] == code and words in result["widget"]["content"]["summary"], result
        research = backend.run_deep_research("photosynthesis", [], {}, lambda _prompt: "{}")
        assert research["errors"] == [code] and words in research["response"], research


def test_article_text_is_cleaned_and_matching_parts_are_kept(monkeypatch):
    filler = "\n".join(f"Filler paragraph {number} about nothing at all in this long article." for number in range(200))
    text = f"Opening line.\n== Energy ==\nEnergy holds.\n{filler}\n== Discovery ==\nIt was discovered by Marie Curie in 1898.\n== References ==\nsecret footnote"
    use_wikipedia(monkeypatch, FakeWikipedia({}, {"Radium": text}))
    article = wikipedia.read_article("Radium")
    assert "holds." in article["text"] and "footnote" not in article["text"]
    part = wikipedia.best_passages(article["text"], ["discovered", "radium"], 1500)
    assert len(part) <= 1500 and part.startswith("Opening line.") and "Marie Curie" in part


def test_pasted_wikipedia_links_use_the_official_service(monkeypatch):
    fake = use_wikipedia(monkeypatch, FakeWikipedia({}, {"Ada Lovelace": "Ada Lovelace was a mathematician."}))
    page = backend.fetch_url_text("https://en.m.wikipedia.org/wiki/Ada_Lovelace#Early_life")
    assert page["title"] == "Ada Lovelace (Wikipedia)" and "mathematician" in page["text"] and "CC BY-SA" in page["license"]
    assert fake.sent[0].url.endswith("/w/api.php")
    assert wikipedia.linked_article("https://es.wikipedia.org/wiki/Luna") == ("Luna", "es")
    for link in ("https://wikipedia.org.example.com/wiki/A", "https://example.com/wiki/A", "https://en.wikipedia.org/w/index.php?title=A"):
        assert wikipedia.linked_article(link) is None, link


def test_requests_become_search_words(monkeypatch):
    for text, topic, plain in (
        ("can you look up who ada lovelace was", "ada lovelace", True), ("for the french revolution", "french revolution", True),
        ("wikipedia for frida kahlo", "frida kahlo", True), ("the web for black holes", "black holes", True),
        ("when was the eiffel tower built", "eiffel tower built", False), ("how does photosynthesis work", "photosynthesis", False),
        ("What's DNA?", "DNA", True), ("find a research paper on sleep", "sleep", True),
    ):
        assert (wikipedia.core_topic(text), wikipedia.is_plain_topic(text)) == (topic, plain), text
    assert wikipedia.search_words('"insource:secret" -cats *') == "insource secret cats"


def test_no_other_search_site_is_left(monkeypatch):
    app = Path(backend.__file__).resolve().parent
    for path in [*app.glob("*.py"), *app.glob("*.js"), app / "AATA.html", app.parents[1] / "README.md", app.parent / "Setup" / "HELP.md"]:
        assert not re.search(r"duckduckgo|weather_fallback", path.read_text(encoding="utf-8"), re.I), path


def test_page_read_downloads_the_pasted_link(monkeypatch):
    asked = []

    def fake_fetch(url, limit=8000):
        asked.append(url)
        return {"title": "Lesson", "url": url, "text": "Cells divide."}

    monkeypatch.setattr(backend, "fetch_url_text", fake_fetch)
    for query, url in (
        ("summarize (https://example.com/lesson).", "https://example.com/lesson"),
        ("read www.example.com/lesson please", "https://www.example.com/lesson"),
        ("summarize https://en.wikipedia.org/wiki/Mercury_(planet).", "https://en.wikipedia.org/wiki/Mercury_(planet)"),
        ("summarize (https://en.wikipedia.org/wiki/Mercury_(planet))", "https://en.wikipedia.org/wiki/Mercury_(planet)"),
    ):
        result = backend.ToolBridge().execute("browser_read", {"query": query})
        assert result["widget"]["type"] == "tool_result", result
        assert result["widget"]["content"]["text"] == "Cells divide."
        assert result["evidence"]["provider"] == "web-page"
        assert asked[-1] == url


def test_page_read_failures_are_not_success(monkeypatch):
    provider = backend.WebPageProvider()
    assert provider.execute("browser_read", {"query": "read this"}).error == "PAGE_LINK_REQUIRED"
    # The real download path refuses addresses on this computer and the home network.
    assert provider.execute("browser_read", {"query": "read http://127.0.0.1:8000/health"}).error == "PAGE_NOT_PUBLIC"

    class Reply:
        headers = {"content-type": "application/pdf"}
        text = "%PDF"

    with mock.patch.object(backend, "fetch_public_url", return_value=Reply()):
        assert provider.execute("browser_read", {"query": "read https://example.com/a.pdf"}).error == "PAGE_IS_FILE"
        card = backend.ToolBridge().execute("browser_read", {"query": "read https://example.com/a.pdf"})["widget"]
        assert "upload it here" in card["content"]["summary"], card
    monkeypatch.setattr(backend, "fetch_url_text", lambda url, limit=8000: {"title": "", "url": url, "text": " "})
    assert provider.execute("browser_read", {"query": "read https://example.com"}).error == "PAGE_HAS_NO_TEXT"


def test_a_request_about_a_page_reaches_a_model(monkeypatch):
    for text in ("https://example.com/quiz", "read https://example.com please", "can you open this page: www.example.com"):
        assert not backend.page_needs_answer(text), text
    for text in ("summarize https://example.com", "quiz me on https://example.com", "what does this page say: https://example.com"):
        assert backend.page_needs_answer(text), text
    page = {"title": "Lesson", "url": "https://example.com", "text": "Cells divide. " * 4000}
    prompts = []

    def fake(agent, prompt, timeout=0):
        prompts.append((agent, prompt))
        return {"text": "A summary.", "model_info": {"agent": agent}}

    monkeypatch.setattr(backend, "generate_with_agent", fake)
    answer = backend.answer_from_page("summarize https://example.com", page, {"sage": "ready", "vera": "ready"})
    assert answer["response"].startswith("A summary.") and "only its first part" in answer["response"]
    assert prompts[0][0] == "vera" and len(prompts[0][1]) < 18000 and "Cells divide." in prompts[0][1]
    assert backend.answer_from_page("summarize https://example.com", page, {"sage": "ready", "vera": "missing"})["model_info"]["agent"] == "sage"
    assert "5 numbered questions" not in prompts[0][1]
    assert "5 numbered questions" in backend.page_answer_prompt("quiz me on https://example.com", page)
    off = backend.answer_from_page("summarize https://example.com", page, {"sage": "offline", "vera": "offline"})
    assert "the AI did not answer" in off["response"] and len(prompts) == 2


PUBLIC = "93.184.216.34"


def test_only_public_addresses_are_read(monkeypatch):
    for raw in ("127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fec0::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::"):
        assert not backend.is_public_address(raw), raw
    for raw in (PUBLIC, "2606:4700:4700::1111", "64:ff9b::5db8:d822"):
        assert backend.is_public_address(raw), raw
    monkeypatch.setattr(backend.socket, "getaddrinfo", lambda host, port, *a, **k: [(2, 1, 6, "", (PUBLIC, port))])
    assert backend.validate_public_http_url("https://example.com/a?b=1#c") == "https://example.com/a?b=1"
    for link in ("http://127.0.0.1:1\\@example.com/", "http://user@example.com/", "http://example.com/a b", "http://exam\tple.com/", "file:///etc/hosts", "ftp://example.com/"):
        try:
            backend.validate_public_http_url(link)
        except ValueError:
            continue
        raise AssertionError(f"{link!r} must be refused")


def test_the_page_reader_stays_off_this_computer_and_stops_in_time(monkeypatch):
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    asked = []

    class Site(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            asked.append(self.path)
            target = {"/moved": "/next", "/trick": f"http://127.0.0.1:{port}\\@example.com/tasks", "/inside": f"http://127.0.0.1:{port}/tasks"}.get(self.path)
            if target:
                self.send_response(302)
                self.send_header("Location", target)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/zip" if self.path == "/file" else "text/html")
            self.end_headers()
            try:
                if self.path in ("/big", "/file"):
                    for _ in range(400):
                        self.wfile.write(b"word " * 13_000)
                elif self.path == "/slow":
                    for _ in range(60):
                        self.wfile.write(b"x")
                        time.sleep(0.1)
                else:
                    self.wfile.write(b"<title>Hello</title><p>Cells divide.</p>")
            except OSError:
                pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
    server.daemon_threads = True
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    real_lookup, real_check = backend.socket.getaddrinfo, backend.is_public_address

    def refused(path, error):
        try:
            backend.fetch_public_url(f"http://site.example:{port}{path}")
        except error:
            return True
        raise AssertionError(f"{path} must be refused")

    try:
        # The name points to a public address when it is checked, and to this computer when it is opened.
        answers = [PUBLIC, "127.0.0.1"]
        monkeypatch.setattr(backend.socket, "getaddrinfo", lambda host, p, *a, **k: [(2, 1, 6, "", (answers.pop(0), p))])
        assert refused("/tasks", backend.PrivateAddressError) and asked == []

        # From here on the test site counts as a public one, but only as often as "passes" says.
        passes = [99]

        def check(raw):
            passes[0] -= 1
            return passes[0] >= 0 or real_check(raw)

        monkeypatch.setattr(backend, "is_public_address", check)
        monkeypatch.setattr(backend.socket, "getaddrinfo", lambda host, p, *a, **k: real_lookup("127.0.0.1", p, *a, **k))
        assert backend.fetch_url_text(f"http://site.example:{port}/")["text"].endswith("Cells divide.")
        assert "Cells divide." in backend.fetch_public_url(f"http://site.example:{port}/moved").text
        asked.clear()
        assert refused("/trick", ValueError) and len(asked) == 1
        passes[0] = 2
        assert refused("/inside", backend.PrivateAddressError) and "/tasks" not in asked
        passes[0] = 99
        assert refused("/file", backend.LinkIsFileError)
        assert len(backend.fetch_public_url(f"http://site.example:{port}/big").content) == backend.PAGE_MAX_BYTES
        monkeypatch.setattr(backend, "PAGE_MAX_SECONDS", 1)
        started = time.monotonic()
        assert refused("/slow", backend.requests.Timeout) and time.monotonic() - started < 3
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    for test in [test_a_request_about_a_page_reaches_a_model, test_page_read_downloads_the_pasted_link, test_page_read_failures_are_not_success, test_weather_provider_cache,
                 test_lookup_returns_articles_with_links,
                 test_powers_and_formulas_keep_their_meaning, test_names_that_look_like_commands, test_a_name_in_another_script_can_be_translated,
                 test_page_links_say_why_they_failed, test_a_wikipedia_link_gets_credit,
                 test_a_part_of_an_article_is_looked_up_in_that_article,
                 test_no_match_is_said_plainly,
                 test_spelling_suggestion_is_used_and_said,
                 test_ambiguous_name_asks_which_one,
                 test_vague_question_uses_article_names_only_to_search,
                 test_answers_name_and_link_their_article,
                 test_an_answer_can_come_from_the_next_article,
                 test_live_requests_are_refused_without_a_request,
                 test_wikipedia_rules_are_followed,
                 test_busy_and_offline_are_not_no_match,
                 test_article_text_is_cleaned_and_matching_parts_are_kept,
                 test_pasted_wikipedia_links_use_the_official_service,
                 test_requests_become_search_words,
                 test_no_other_search_site_is_left,
                 test_only_public_addresses_are_read,
                 test_the_page_reader_stays_off_this_computer_and_stops_in_time]:
        patcher = SimpleMonkeyPatch()
        try:
            test(patcher)
        finally:
            patcher.undo()
    print("AATA ToolBridge tests passed.")
