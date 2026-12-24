"""Looks things up on Wikipedia through its official public API. No key, account or scraping.

Wikimedia's rules (checked 2026-12-21: API:Etiquette, Wikimedia APIs/Rate limits, User-Agent
Policy) and how this file follows them:
- Say which app is asking: USER_AGENT. The policy also asks for a contact address. AATA leaves
  it out so that nothing about the owner or the student is sent, and therefore keeps itself to
  the lowest published limit, 10 requests a minute, meant for clients without one.
- One request at a time, combined where possible, compressed, and saved for an hour.
- "Too many requests" and "busy" answers: wait as long as Wikipedia says, then try once more.

Only words from the student's own request are ever sent, never memory, tasks, calendar or chat.
"""
from __future__ import annotations

import html
import re
import sys
import threading
import time
import unicodedata
from collections import deque
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple
from urllib.parse import quote, unquote, urlparse

import requests
from bs4 import BeautifulSoup, NavigableString
from bs4.element import PreformattedString

LICENSE = "CC BY-SA 4.0"


def _app_version() -> str:
    try:
        page = (Path(__file__).resolve().parent / "AATA.html").read_text(encoding="utf-8")
        return re.search(r"AATA_App\.js\?v=([\d.]+)", page).group(1)
    except (OSError, AttributeError):
        return "4"


USER_AGENT = f"AATA/{_app_version()} (study app on a student's computer; looks up articles one at a time when asked) python-requests/{requests.__version__}"


class WikipediaError(RuntimeError):
    """Wikipedia could not be reached or gave an answer AATA cannot use."""


class WikipediaBusy(WikipediaError):
    """Wikipedia asked AATA to slow down."""


class WikipediaClient:
    REQUESTS_PER_MINUTE = 10
    # Seconds Wikipedia may ask for before AATA tells the student to try later. AATA's own limit can
    # take up to a minute after several lookups in a row; the page says so while the student waits.
    LONGEST_WAIT = 30
    CACHE_SECONDS = 3600
    CACHE_MAX = 64

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sent: Deque[float] = deque()
        self._quiet_until = 0.0
        self._cache: Dict[Tuple, Tuple[float, Dict[str, Any]]] = {}

    def get(self, params: Dict[str, Any], lang: str = "en") -> Dict[str, Any]:
        full = {"action": "query", "format": "json", "formatversion": "2", "redirects": "1", **params}
        key = (lang, tuple(sorted(full.items())))
        with self._lock:  # Held while waiting too, so requests never overlap.
            saved = self._cache.get(key)
            if saved and time.time() - saved[0] < self.CACHE_SECONDS:
                return saved[1]
            data = self._send(f"https://{lang}.wikipedia.org/w/api.php", full)
            self._cache.pop(key, None)
            while len(self._cache) >= self.CACHE_MAX:
                self._cache.pop(next(iter(self._cache)))
            self._cache[key] = (time.time(), data)
            return data

    def _send(self, url: str, params: Dict[str, Any]) -> Dict[str, Any]:
        for attempt in (1, 2):
            self._wait_for_turn()
            self._sent.append(time.monotonic())
            try:
                res = requests.get(url, params=params, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "gzip"}, timeout=12, allow_redirects=False)
            except requests.RequestException as exc:
                raise WikipediaError("Wikipedia could not be reached.") from exc
            if res.status_code in {429, 503}:
                self._quiet_until = time.monotonic() + self._retry_seconds(res, attempt)
                continue
            if res.status_code != 200:
                raise WikipediaError(f"Wikipedia answered with HTTP {res.status_code}.")
            try:
                data = res.json()
            except ValueError as exc:
                raise WikipediaError("Wikipedia sent an answer AATA cannot read.") from exc
            code = str((data.get("error") or {}).get("code") or "") if isinstance(data, dict) else "unreadable"
            if code in {"ratelimited", "maxlag"}:
                self._quiet_until = time.monotonic() + self._retry_seconds(res, attempt)
                continue
            if code:
                raise WikipediaError(f"Wikipedia refused the request ({code}).")
            return data
        raise WikipediaBusy("Wikipedia is busy.")

    @staticmethod
    def _retry_seconds(res: Any, attempt: int) -> float:
        asked = str(res.headers.get("retry-after") or "").strip()  # A number of seconds, or a date.
        try:
            return max(1.0, float(asked) if re.fullmatch(r"[\d.]+", asked) else parsedate_to_datetime(asked).timestamp() - time.time())
        except (TypeError, ValueError, IndexError):
            return 5.0 * attempt  # The rules say at least five seconds when no time is given.

    def _wait_for_turn(self) -> None:
        now = time.monotonic()
        if self._quiet_until - now > self.LONGEST_WAIT:
            raise WikipediaBusy("Wikipedia asked AATA to wait.")
        while self._sent and now - self._sent[0] >= 60:
            self._sent.popleft()
        turn = self._sent[-self.REQUESTS_PER_MINUTE] + 60 if len(self._sent) >= self.REQUESTS_PER_MINUTE else 0.0
        wait = max(turn, self._quiet_until) - now
        if wait > 0:
            time.sleep(wait)


CLIENT = WikipediaClient()


# ---- Turning a request into search words --------------------------------------------------

_LEAD_IN = (
    r"(?:(?:hey|ok|okay|hi|so|um|please|pls|aata|now|also|and)\b[\s,]*"
    r"|(?:can|could|would|will) (?:you|u)\s+|(?:i|we) (?:just )?(?:want|need|would like|have|am trying|'?m trying)(?: you)? to (?:know|learn|find out|understand|do|write|read)?\s*"
    r"|(?:do you know|i was wondering|i wonder|help me(?: to)?(?: with| understand| find| learn)?|teach me|tell me|let me know)\s+"
    r"|(?:search|look|google|find|get|pull|show|give|read|check|research|investigate|summari[sz]e|explain|describe|define|learn|study|compare)(?:\s+(?:up|out|me|us))*\s+"
    r"|(?:some |any |more |a |an |the )?(?:basic |quick |good )?(?:info|information|facts?|details?|articles?|pages?|sources?|entry|summary|overview|report|essay|research papers?|papers?|studies|study|something|stuff)\s+(?=(?:about|on|for|of|regarding)\b)"
    r"|(?:(?:on|in|through|using|from) )?(?:the )?(?:web|internet|online|wikipedia|wiki)\s+(?=(?:for|about|on|to)\b|what|who|when|where|why|how)"
    r"|(?:for|about|on|of|regarding|if|whether)\s+)")
_LEAD_INS = re.compile(rf"^{_LEAD_IN}+", re.I)
_FIRST_LEAD_IN = re.compile(rf"^{_LEAD_IN}", re.I)
_TRAILERS = re.compile(
    r"(?:[\s,]+(?:please|pls|thanks|thank you|for me|real quick|quickly|asap|(?:on|in|from|using|with) (?:the )?(?:web|internet|wikipedia|wiki)|online"
    r"|(?:for|in) (?:my|a|an|our) (?:\w+ )?(?:essay|paper|homework|hw|project|class|test|quiz|exam|report|presentation|assignment)))+$", re.I)
_QUESTION = re.compile(
    r"^(?:(?:what|who|whom|whose|when|where|why|which|how)(?:'?s|'?re)?(?:\s+(?:many|much|long|far|old|big|tall|fast|come|exactly))?|is|are|was|were|did|does|do)\b"
    r"(?:\s+(?:is|are|was|were|did|does|do|has|have|had|can|could|would|should|will)\b)?(?:\s+(?:it|there) (?:that|true that)?)?", re.I)
_ARTICLE = re.compile(r"^(?:a|an|the)\s+", re.I)
_NAMING = re.compile(r"^(?:(?:what|who)(?:'?s|\s+(?:is|are|was|were))\b|define\b|describe\b)", re.I)
_FILLER_END = re.compile(r"\s+(?:work|works|happen|happens|happened|mean|means|exist|called|about|again|all about)$", re.I)

STOPWORDS = frozenset("""
a about above after again all also am an and any are as at be because been before being between both but by can come could did do does doing done down
during each exactly explain few find for from get give good had has have having he her here him his how i if in info information into is it its just know
later learn like list look made main make many me mean means more most much my name need no not of off on one only or other our out over own please really
same she should show simple so some something such take tell than that the their them then there these they thing things this those through time to too
under until up us use used very want was way we went were what when where which while who whom whose why will with work works would you your
article articles online web wikipedia internet essay homework project class school student guy guys person people
""".split())


def subject_of(request: str) -> str:
    """The request without its command words: "can you look up who ada lovelace was" -> "who ada lovelace was"."""
    text = re.sub(r"\s+", " ", str(request or "").replace("\u2019", "'")).strip()
    text = re.sub(r"[\s?.!,;:]+$", "", text)
    for _ in range(2):
        text = _TRAILERS.sub("", _LEAD_INS.sub("", text)).strip()
    return text or re.sub(r"[\s?.!]+$", "", str(request or "").strip())


def core_topic(request: str) -> str:
    """The words to search for, without the question around them."""
    subject = subject_of(request)
    topic = _ARTICLE.sub("", _QUESTION.sub("", subject, count=1).strip())
    if _QUESTION.match(subject):
        topic = re.sub(r"\s+(?:is|are|was|were)$", "", topic, flags=re.I)
    topic = _FILLER_END.sub("", topic).strip(" \"'")
    return topic if keywords(topic) else subject


def with_sharps(text: str) -> str:
    """Wikipedia titles cannot hold "#": C# is "C Sharp (programming language)" and C# minor is "C-sharp minor"."""
    text = re.sub(r"\b([A-G])#(?=[\s-]*(?:major|minor|chord|scale|note|key)\b)", lambda m: f"{m.group(1).upper()}-sharp", str(text or ""), flags=re.I)
    return re.sub(r"\b([CFJ])#(?!\w)", lambda m: f"{m.group(1).upper()} Sharp (programming language)", text, flags=re.I)


def possible_names(request: str) -> List[str]:
    """The request as it was typed, then with one command word less each time, longest first.

    "search engine", "On the Road" and "Show Boat" are names although they start like a command, so
    each form is checked as an article name before the shorter one is believed."""
    text = re.sub(r"[\s?.!,;:]+$", "", re.sub(r"\s+", " ", str(request or "").replace("\u2019", "'")).strip())
    names: List[str] = []
    while text:
        for form in (text, _TRAILERS.sub("", text)):
            # "what is love" asks about love; "What Is Love" and "how to train your dragon" are names.
            asks = re.match(r"^(?:what|who|whom|whose|when|where|which|how|is|are|was|were|did|does|do)(?:'?s|'?re)?\s+(?:is|are|was|were|did|does|do|has|have|had|can|could|would|should|will|the|a|an|it|there|many|much)\b|^(?:what|who|where|how|when)'?s\b", form, re.I)
            if form and len(form.split()) <= 10 and (not asks or re.match(r"^\S+ [A-Z]", form)) and form not in names:
                names.append(form)
        shorter = _FIRST_LEAD_IN.sub("", text).strip()
        if shorter == text:
            break
        text = shorter
    return names[:8]


def is_plain_topic(request: str) -> bool:
    """True for "photosynthesis" or "who was Ada Lovelace": one thing to look up, no question about it."""
    subject = subject_of(request)
    if _QUESTION.match(subject) and not _NAMING.match(subject) and not re.match(r"^(?:who|what)\b.*\b(?:is|are|was|were)$", subject, re.I):
        return False
    topic = core_topic(request)
    if len(topic.split()) > 6 or re.search(r"\b(?:that|which|who|when|because|vs|versus|compared|difference|and)\b", topic, re.I):
        return False
    return not (_NAMING.match(subject) and re.search(r"\b(?:of|for|in|by|from|between)\b", topic, re.I))


def stem(word: str) -> str:
    for ending, swap, least in (("ies", "y", 5), ("ing", "", 6), ("ed", "", 5), ("es", "", 5), ("s", "", 4), ("e", "", 5)):
        if word.endswith(ending) and len(word) >= least and not word.endswith("ss"):
            return word[: -len(ending)] + swap
    return word


# Hindi, Arabic, Thai and other scripts write vowels as separate marks that belong to the letter before them.
_MARKS = "".join(re.escape(chr(code)) for code in range(0x300, sys.maxunicode + 1) if unicodedata.category(chr(code)) in {"Mn", "Mc"})
_WORD = re.compile(rf"(?:[^\W_][{_MARKS}\u200c\u200d]*)+(?:'[^\W_]+)?")


def _words(text: str) -> List[str]:
    return _WORD.findall(str(text or "").lower())


def keywords(text: str) -> List[str]:
    found: List[str] = []
    for word in _words(text):
        word = re.sub(r"'s?$|'s$", "", word)
        if word not in STOPWORDS and (len(word) > 1 or word.isdigit()) and word not in found:
            found.append(word)
    return found


def stems(text: str) -> set:
    return {stem(re.sub(r"'s$", "", word)) for word in _words(text)}


def coverage(words: List[str], text_stems: set) -> float:
    return sum(stem(word) in text_stems for word in words) / len(words) if words else 0.0


def mentions(words: List[str], *parts: str) -> float:
    """How many of the words are in the text, from 0 to 1. Chinese, Japanese and Thai have no spaces, so
    words in other scripts are looked for inside the text."""
    text = " ".join(parts)
    found, lowered = stems(text), text.lower()
    return sum(stem(word) in found or not word.isascii() and word in lowered for word in words) / len(words) if words else 0.0


def search_words(text: str) -> str:
    """Plain words only: the search box gives quotes, colons, stars and a leading minus special meanings."""
    value = re.sub(r"[\"“”:*~?!\\/|<>\[\]{}()=^;,]+", " ", str(text or ""))
    value = re.sub(r"(?:^|\s)-+", " ", value)
    return re.sub(r"\s+", " ", value).strip()[:200]


def page_title(text: str) -> str:
    value = re.sub(r"[#<>\[\]{}|\n\r]+", " ", str(text or ""))
    return re.sub(r"\s+", " ", value).strip()[:200]


# ---- Reading Wikipedia --------------------------------------------------------------------

def article_url(title: str, lang: str = "en") -> str:
    return f"https://{lang}.wikipedia.org/wiki/{quote(title.replace(' ', '_'), safe=':,/')}"


def _plain(snippet: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", str(snippet or "")))).strip()


def _spellings(name: str) -> List[str]:
    """A name as typed and with capitals, because article names care about them."""
    words = name.split()
    capitals = [word[:1].upper() + word[1:] for word in words]
    headline = [word if index and word.lower() in _SMALL_WORDS else capitals[index] for index, word in enumerate(words)]
    return [name, " ".join(capitals), " ".join(headline)]


_SMALL_WORDS = frozenset("a an the and or but nor of in on at to for by with from as vs".split())


def search(text: str, limit: int = 8, names: Optional[List[str]] = None) -> Dict[str, Any]:
    """One search. Also says whether an article has exactly this name, and any better spelling.

    `names` are longer forms of the request, best first. "named" says which form the exact article has."""
    words = search_words(text)
    if not words:
        return {"hits": [], "suggestion": "", "exact": None, "named": "", "other": ""}
    forms = [form for form in dict.fromkeys(page_title(name) for name in [*(names or []), text]) if form] or [words]
    titles = list(dict.fromkeys(spelling for form in forms for spelling in _spellings(form)))[:48]
    query = CLIENT.get({
        "list": "search", "srsearch": words, "srlimit": str(limit), "srinfo": "suggestion", "srprop": "snippet",
        "titles": "|".join(titles), "prop": "pageprops", "ppprop": "disambiguation",
    }).get("query") or {}
    pages = {item["title"]: item for item in query.get("pages") or [] if item.get("title") and not item.get("missing") and not item.get("invalid") and item.get("ns") == 0}
    moved = {str(item.get("from")): str(item.get("to")) for kind in ("redirects", "normalized") for item in query.get(kind) or []}

    def page_for(form: str) -> Optional[Dict[str, Any]]:
        for title in _spellings(form):
            for _ in range(3):
                if title in pages:
                    return pages[title]
                first = title[:1].upper() + title[1:]
                title = moved.get(title) or moved.get(first) or first
            if title in pages:
                return pages[title]
        return next((item for name, item in pages.items() if name.lower() == form.lower()), None)

    page, named, other, last = None, "", "", forms[-1]
    for form in forms:
        page = page_for(form)
        # "the cell" means Cell, but "The Cell" is a film. Only capitals can tell, unless there is just one of them.
        if page and form != last and _ARTICLE.sub("", form).lower() == last.lower() and not re.match(r"^(?:A|An|The) [A-Z]", form) and page_for(last):
            other, page, named = page["title"], page_for(last), last
            break
        if page:
            named = form
            break
    return {
        "hits": [{"title": str(item.get("title") or ""), "url": article_url(str(item.get("title") or "")), "snippet": _plain(item.get("snippet"))}
                 for item in query.get("search") or [] if item.get("title")],
        "suggestion": str((query.get("searchinfo") or {}).get("suggestion") or ""),
        "exact": {"title": page["title"], "ambiguous": "disambiguation" in (page.get("pageprops") or {})} if page else None,
        "named": named,
        "other": other if page and other != page["title"] else "",
    }


def search_request(request: str, limit: int = 8) -> Dict[str, Any]:
    """The first search for a request, plus "topic", "words" and "plain" (one thing to look up, not a question).

    When the longest form of the request is an article name, that name is the topic."""
    request = with_sharps(request)
    topic, plain = core_topic(request), is_plain_topic(request)
    names = possible_names(request)
    found = search(topic, limit, names)
    named = found["named"]
    if found["exact"] and named in map(page_title, names) and (not _QUESTION.match(named) or re.match(r"^\S+ [A-Z]", named)):
        plain = True
        if named.lower() != page_title(topic).lower():
            # The hits were for the shorter words, such as "engine" for "search engine".
            topic, found["hits"] = named, [hit for hit in found["hits"] if hit["title"] == found["exact"]["title"]]
    return {**found, "topic": topic, "plain": plain, "words": keywords(topic) or _words(topic)}


# ---- Article text ---------------------------------------------------------------------------

_BLOCKS = {"p", "div", "li", "ul", "ol", "dl", "dt", "dd", "br", "tr", "table", "blockquote", "pre", "center", "section"}
_NOT_POWERS = re.compile(r"^(?:st|nd|rd|th|e|er|re|o|a|tm|sm|mr?s?|®|™|\[.*\]|\*|†|‡)$", re.I)


def _grouped(text: str) -> str:
    return text if re.fullmatch(r"[+\-\u2212\u2013]?[\w.,]*[+\-\u2212\u2013]?", text) else f"({text})"


def _side(text: str) -> str:
    """Part of a fraction: brackets unless it is one number or symbol, so 1/(2a) is not read as (1/2)a."""
    text = text.strip()
    return text if re.fullmatch(r"\d[\d.,]*|[^\W\d_](?:_\w+|\^\d+)?", text) else f"({text})"


def _power(before: str, text: str) -> str:
    """"23" after "10" becomes "^23". Raised text that is not a power, as in "19th" or the 14 of 14C, stays as it is."""
    text = text.strip()
    if not text or text in "\u2032\u2033\u2034'°" or _NOT_POWERS.match(text) or not re.search(r"[\w)\]]$", before):
        return text
    return "°" if text in "\u2218" else f"^{_grouped(text)}"


def _math(node: Any) -> str:
    """A formula (MathML) as one line of text, such as E = mc^2 or a/b."""
    if isinstance(node, NavigableString):
        return "" if isinstance(node, PreformattedString) else re.sub(r"[\s\u2061-\u2064]+", " ", str(node))
    if node.name in {"annotation", "annotation-xml", "mspace", "mphantom"}:
        return " " if node.name == "mspace" else ""
    parts = [_math(child) for child in node.children if not isinstance(child, NavigableString) or node.name in {"mi", "mn", "mo", "mtext", "ms"} or str(child).strip()]
    if node.name == "mo":
        sign = "".join(parts).strip()
        return f" {sign} " if sign in {"=", "≈", "≠", "<", ">", "≤", "≥", "≡", "∝", "→", "⟶", "⇒"} else sign
    if node.name in {"mi", "mn"}:
        return "".join(parts).strip()
    if node.name in {"msup", "mover"} and len(parts) == 2:
        return parts[0] + (_power(parts[0] or "x", parts[1]) if node.name == "msup" else "")
    if node.name in {"msub", "munder"} and len(parts) == 2:
        return f"{parts[0]}_{_grouped(parts[1].strip())}" if parts[1].strip() else parts[0]
    if node.name in {"msubsup", "munderover"} and len(parts) == 3:
        return f"{parts[0]}_{_grouped(parts[1].strip())}{_power(parts[0] or 'x', parts[2]) or ''}"
    if node.name == "mfrac" and len(parts) == 2:
        return f"{_side(parts[0])}/{_side(parts[1])}"
    if node.name == "msqrt":
        return f"√{_grouped(''.join(parts).strip())}"
    if node.name == "mroot" and len(parts) == 2:
        return f"{_grouped(parts[0].strip())}^(1/{parts[1].strip()})"
    return (" " if node.name in {"mtr", "mtable"} else "").join(parts) + (" " if node.name in {"mtd", "mtr"} else "")


def plain_text(extract: str) -> str:
    """Wikipedia's extract as plain lines with "== Heading ==" lines.

    Its own plain-text form loses raised numbers, so 6.022×10^23 reads as 6.022×1023."""
    out: List[str] = [""]

    def add(text: str) -> None:
        out[-1] += text

    def walk(node: Any) -> None:
        for child in node.children:
            if isinstance(child, NavigableString):
                if not isinstance(child, PreformattedString):
                    add(re.sub(r"\s+", " ", str(child)))
            elif child.name == "math":
                formula = re.sub(r"\s+", " ", _math(child)).strip()
                add(f" {formula} " if child.get("display") == "block" else formula)
            elif child.name == "sup":
                add(_power(out[-1], child.get_text()))
            elif child.name == "span" and (ion := _ion(child)):
                add(ion)
            elif re.fullmatch(r"h[1-6]", child.name or ""):
                marks, heading = "=" * int(child.name[1]), " ".join(child.get_text().split())
                out.extend([f"{marks} {heading} {marks}", ""])
            elif child.name in _BLOCKS:
                out.append("")
                walk(child)
                out.append("")
            elif child.name in {"td", "th"}:
                walk(child)
                add(" ")
            elif child.name not in {"style", "script"}:
                walk(child)

    walk(BeautifulSoup(re.sub(r"[\u200b\u2060]", "", str(extract or "")), "html.parser"))
    return "\n".join(line for line in (re.sub(r"[ \xa0]+", " ", line).strip() for line in out) if line)


def _ion(node: Any) -> str:
    """The raised charge above the lowered number in SO4^2− is written as two stacked parts, charge first."""
    parts = [child for child in node.children if not isinstance(child, NavigableString) or str(child).strip()]
    if len(parts) == 3 and getattr(parts[1], "name", "") == "br":
        del parts[1]
    texts = [part.get_text().strip() for part in parts]
    return f"{texts[1]}^{texts[0]}" if len(texts) == 2 and re.fullmatch(r"\d*[+\-\u2212]", texts[0]) and re.fullmatch(r"\d+", texts[1]) else ""


_RAISED = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻", "0123456789+\u2212")


def same_powers(text: str) -> str:
    """Writes 10²³, 10^{23} and 10^(-19) the way article text does: 10^23, 10^−19."""
    text = re.sub(r"(?<=[\w)])[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+", lambda m: "^" + m.group(0).translate(_RAISED), str(text or ""))
    return re.sub(r"\^\s*(?:[{(]\s*([+\-\u2212\u2013]?)\s*(\d+)\s*[})]|([+\-\u2212\u2013]?)(\d+))",
                  lambda m: "^" + re.sub(r"[-\u2013]", "\u2212", m.group(1) or m.group(3) or "") + (m.group(2) or m.group(4)), text)


_BACK_MATTER = re.compile(r"^(?:see also|references?|notes?|footnotes|citations?|sources|bibliography|further reading|external links|works cited|notes and references)$", re.I)


def read_article(title: str, lang: str = "en") -> Optional[Dict[str, Any]]:
    """The article's own text, without its reference lists. None when there is no such article."""
    query = CLIENT.get({"titles": page_title(title), "prop": "extracts|pageprops", "ppprop": "disambiguation|wikibase-shortdesc"}, lang).get("query") or {}
    page = next((item for item in query.get("pages") or [] if not item.get("missing") and not item.get("invalid")), None)
    if not page or not page.get("title"):
        return None
    text, keep = [], True
    for line in plain_text(page.get("extract")).split("\n"):
        heading = re.match(r"^==\s*([^=].*?)\s*==$", line)
        if heading:
            keep = not _BACK_MATTER.match(heading.group(1))
        if keep:
            text.append(line.rstrip())
    props = page.get("pageprops") or {}
    return {
        "title": page["title"],
        "url": article_url(page["title"], lang),
        "description": str(props.get("wikibase-shortdesc") or ""),
        "ambiguous": "disambiguation" in props,
        "text": "\n".join(text).strip(),
    }


def meanings(page: Dict[str, Any], limit: int = 5) -> List[Dict[str, str]]:
    """The first few entries of a "may refer to" page, such as Mercury (planet). The common ones come first."""
    opening = page["text"].split("\n==", 1)[0]
    if opening != page["text"]:
        common = meanings({"title": page["title"], "text": opening}, limit)
        if len(common) > 1:
            return common
    base = re.sub(r"\s*\(disambiguation\)$", "", page["title"]).lower()
    found: List[Dict[str, str]] = []
    for line in page["text"].split("\n"):
        entry = re.match(r"^[-*\s]*([^,=]{2,80}?)(?:,\s+| [-–] )(.{3,})$", line.strip())
        if not entry or base not in entry.group(1).lower() or line.rstrip().endswith(":") or entry.group(1).startswith("For "):
            continue
        title = re.sub(r"\s*\([^)]*\d{3,4}[^)]*[–-][^)]*\)$", "", entry.group(1)).replace('"', "").strip()  # "Name (1901–1980)" is not a title.
        if title.lower() not in {page["title"].lower(), *(item["title"].lower() for item in found)}:
            found.append({"title": title, "about": re.sub(r"\s+", " ", entry.group(2)).strip()[:90]})
        if len(found) >= limit:
            break
    return found


def linked_article(url: str) -> Optional[Tuple[str, str]]:
    """(title, language) for a link to a Wikipedia article, so it is read through the API too."""
    parsed = urlparse(str(url or ""))
    host = re.fullmatch(r"(?:([a-z][a-z-]{1,11})\.)?(?:m\.)?wikipedia\.org", (parsed.hostname or "").lower())
    if not host or not parsed.path.startswith("/wiki/"):
        return None
    lang = host.group(1) if host.group(1) not in {None, "www", "m"} else "en"
    return unquote(parsed.path[6:]).replace("_", " "), lang


def best_passages(text: str, words: List[str], limit: int) -> str:
    """The opening plus the paragraphs that match the request, in article order."""
    if len(text) <= limit:
        return text
    heading, blocks = "", []
    for line in text.split("\n"):
        title = re.match(r"^=+\s*(.*?)\s*=+$", line)
        if title:
            heading = title.group(1)
        elif line.strip():
            blocks.append((heading, line.strip()))
    wanted = [stem(word) for word in words]
    block_stems = [stems(f"{section} {body}") for section, body in blocks]
    rarity = {word: 1 / (1 + sum(word in found for found in block_stems)) for word in wanted}
    scores = [sum(rarity[word] for word in set(wanted) if word in found) for found in block_stems]
    picked, used = set(), 0
    opening = [index for index, (section, _) in enumerate(blocks) if not section]
    ranked = sorted((index for index in range(len(blocks)) if scores[index] > 0), key=lambda index: (-scores[index], index))
    for index in opening + ranked + list(range(len(blocks))):
        cap = limit * 0.4 if index in opening and index not in ranked[:3] else limit
        size = len(blocks[index][1]) + len(blocks[index][0]) + 4
        if index in picked or used + size > cap:
            continue
        picked.add(index)
        used += size
    if not picked and blocks:
        return blocks[0][1][:limit]
    out, last = [], ""
    for index in sorted(picked):
        section, body = blocks[index]
        if section and section != last:
            out.append(f"== {section} ==")
        last = section
        out.append(body)
    return "\n".join(out)


# ---- Checking an answer against the articles -----------------------------------------------

SUPPORT_NEEDED = 0.72
_CONNECTORS = frozenset("""
however overall contrast hand including included includes various several example also although while whereas therefore thus additionally furthermore known
type types particularly especially involve involves involved occur occurs different similar key significant crucial important role result results resulting
""".split())
_SAYS_MISSING = re.compile(r"\b(?:text|articles?|sources?|extracts?|wikipedia)\b.*\b(?:not|n't|no)\b|\bnot (?:mentioned|stated|given|covered)\b", re.I)


def _roots(text: str) -> set:
    """Stems plus word beginnings, so "separation" matches "separate"."""
    found = stems(text)
    return found | {word[:6] for word in found if len(word) >= 7}


def sentences(line: str) -> List[str]:
    parts: List[str] = []
    for part in re.findall(r"\S.*?(?:[.!?]+[\"')\u201d]*(?:\s*\[S?\d+\])*(?=\s|$)|$)", line):
        if parts and re.search(r"(?:\b[A-Z]|\b(?:Dr|Mr|Mrs|Ms|St|Jr|Sr|vs|c|ca|No))\.$", parts[-1]):
            parts[-1] += f" {part}"
        elif part:
            parts.append(part)
    return parts


def keep_supported(answer: str, texts: List[str]) -> Tuple[str, int]:
    """Drops the sentences whose words are not found together in one paragraph of the articles.

    A small local AI sometimes adds things it remembers or makes up. This cannot prove a sentence
    is right, but it keeps the answer to what the articles talk about. Returns (text, how many dropped).
    """
    paragraphs = [_roots(f"{text.splitlines()[0][:80]} {line}") for text in texts for line in text.splitlines() if line.strip() and not line.startswith("=")]
    dropped, lines = 0, []
    for line in answer.split("\n"):
        kept = []
        for sentence in sentences(line):
            plain = re.sub(r"\[S?\d+\]", "", sentence)
            words = [word for word in keywords(plain) if word not in _CONNECTORS]
            names = set(keywords(" ".join(re.findall(r"(?<=\S[ (\u2013-])[A-Z][^\W_]+|\d[\d,.]*", plain))))
            weight = lambda found: sum(2 if word in names else 1 for word in found)  # Names and numbers matter most.
            hits = [{word for word in words if stem(word) in found or (len(stem(word)) >= 7 and stem(word)[:6] in found)} for found in paragraphs]
            best = max(hits, key=weight, default=set())
            if re.search(r"\b(?:while|whereas|unlike|both|but)\b", plain):  # A comparison may need two paragraphs.
                best = max((best | other for other in hits), key=weight, default=best)
            if words and weight(best) / weight(words) < (SUPPORT_NEEDED if len(words) > 2 else 0.5) and not _SAYS_MISSING.search(plain):
                dropped += 1
            else:
                kept.append(sentence)
        if kept or not line.strip():
            lines.append(" ".join(kept))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip(), dropped


# ---- Finding the right articles -----------------------------------------------------------

def _close(left: str, right: str) -> bool:
    return SequenceMatcher(None, left.lower(), right.lower()).ratio() >= 0.75


def rank(hit_lists: List[List[Dict[str, str]]], words: List[str], preferred: List[str]) -> List[Dict[str, str]]:
    """Best first: named exactly, then found by several searches, high up, with the request's words in the title."""
    scores: Dict[str, float] = {}
    hits: Dict[str, Dict[str, str]] = {}
    for found in hit_lists:
        for place, hit in enumerate(found):
            title = hit["title"]
            if title not in hits:
                hits[title] = hit
                scores[title] = 1.5 * coverage(words, stems(title)) + (1.5 if title.lower() in preferred else 0)
                if re.search(r"\(disambiguation\)$|^List of ", title):
                    scores[title] -= 3
            scores[title] += 1 - place / 8
    return sorted(hits.values(), key=lambda hit: -scores[hit["title"]])


_PART_OF = re.compile(r"^(?:(.+\S) (?:history|facts|timeline|biography|causes?|effects?|summary|overview|importance|significance)|(?:history|causes?|effects?|importance|significance) of (?:the )?(.+))$", re.I)


def find_articles(request: str, suggest_titles=None, most: int = 2) -> Dict[str, Any]:
    """Finds and reads the articles for one request.

    suggest_titles(request) may ask the local AI for likely article names. It only steers the
    search: the answer still has to come from the article text.

    Returns {"articles", "results", "query", "corrected", "meanings", "also", "more", "words", "plain", "exact"}.
    """
    found = search_request(request)
    if not found["exact"]:
        # "Hoover Dam history" is a part of the article "Hoover Dam", not another article.
        part = _PART_OF.match(found["topic"])
        bare = search_request(part.group(1) or part.group(2)) if part else None
        if bare and bare["exact"] and not bare["exact"]["ambiguous"]:
            found = {**bare, "plain": True}
    topic, plain, words = found["topic"], found["plain"], found["words"]
    outcome: Dict[str, Any] = {"articles": [], "results": [], "query": topic, "corrected": "", "meanings": [], "also": [], "more": [],
                               "words": words, "plain": plain, "exact": found["exact"]["title"] if found["exact"] else ""}
    named = lambda result: any(mentions(words, hit["title"]) == 1 for hit in result["hits"][:3])
    if found["suggestion"] and not found["exact"] and not (words and named(found)):
        better = found["suggestion"]
        retried = search(better)
        if retried["hits"] or retried["exact"]:
            found, outcome["corrected"], outcome["query"] = retried, better, better
            topic, words = better, keywords(better) or _words(better)
            outcome["words"], outcome["exact"] = words, found["exact"]["title"] if found["exact"] else ""
    exact = found["exact"]
    if plain and exact and exact["ambiguous"]:
        page = read_article(exact["title"])
        outcome["meanings"] = meanings(page) if page else []
        if len(outcome["meanings"]) > 1:
            return outcome
    lists, preferred = [found["hits"]], []
    if exact and not exact["ambiguous"]:
        preferred.append(exact["title"].lower())
        lists.insert(0, [{"title": exact["title"], "url": article_url(exact["title"]), "snippet": next((hit["snippet"] for hit in found["hits"] if hit["title"] == exact["title"]), "")}])
    if suggest_titles and not (plain and (preferred or named(found))):
        for guess in suggest_titles(request)[:2]:
            known = next((hit["title"] for hit in found["hits"] if hit["title"].lower() == guess.lower()), "")
            if known:
                preferred.append(known.lower())
            elif len(lists) < 3 and keywords(guess):
                extra = search(guess, limit=4)
                if extra["exact"] and not extra["exact"]["ambiguous"]:
                    title = extra["exact"]["title"]
                    preferred.append(title.lower())
                    if words and not re.search(r"[a-z]", " ".join(words)):
                        # The name was typed in another script, so the English article may not contain it.
                        outcome["exact"], outcome["corrected"] = outcome["exact"] or title, outcome["corrected"] or title
                    lists.append([{"title": title, "url": article_url(title), "snippet": next((hit["snippet"] for hit in extra["hits"] if hit["title"] == title), "")}])
                else:
                    lists.append(extra["hits"][:3])
    ranked = rank(lists, words, preferred)
    if plain and preferred:
        most = 1
    read_from(ranked, request, outcome, most, plain)
    if plain and outcome["articles"]:
        base = re.sub(r"\s*\(.*\)$", "", outcome["articles"][0]["title"])
        outcome["also"] = [hit["title"] for hit in found["hits"] if hit["title"].startswith(f"{base} (") and hit["title"] != outcome["articles"][0]["title"] and "disambiguation" not in hit["title"]][:3]
        if found["other"]:
            outcome["also"].insert(0, found["other"])
        if not outcome["corrected"] and coverage(words, stems(outcome["articles"][0]["title"])) < 1 and _close(topic, outcome["articles"][0]["title"]):
            outcome["corrected"] = outcome["articles"][0]["title"]
    return outcome


def is_about(topic: str, words: List[str], page: Dict[str, Any], plain: bool) -> bool:
    if words and not keywords(topic):  # Only common words, as in "The Who": they have to stand together.
        return topic.lower() in f"{page['title']} {page['text']}".lower()
    # A name has to be there in full, or be a near spelling of the title. A question may share only half its words.
    return mentions(words, page["title"], page["text"]) >= (1 if plain else 0.5) or plain and _close(topic, page["title"])


def read_from(ranked: List[Dict[str, str]], request: str, outcome: Dict[str, Any], most: int, plain: bool) -> None:
    """Reads up to `most` articles that really are about the request, and leaves the rest in "more"."""
    words, waiting = outcome["words"], list(ranked)
    tries = most + 1
    while waiting and tries and len(outcome["articles"]) < most:
        hit = waiting.pop(0)
        tries -= 1
        page = read_article(hit["title"])
        if not page or page["ambiguous"] or not page["text"]:
            continue
        # An article with exactly the name asked for needs no other check.
        if not is_about(outcome["query"], words, page, plain) and hit["title"] != outcome["exact"]:
            continue
        outcome["articles"].append(page)
        outcome["results"].append({"title": page["title"], "url": page["url"], "snippet": hit["snippet"] or page["description"]})
    outcome["more"] = waiting[:4]
