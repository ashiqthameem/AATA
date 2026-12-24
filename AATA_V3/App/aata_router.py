"""Flagship's intent router, running in the backend.

A rule-for-rule port of `AATARouter` in `AATA_Core.js`. It
reproduces today's decisions, including today's mistakes, so the two routers can be
compared on every input before authority moves here. Do not fix routing behaviour in this
file until the backend router is the one in charge; a fix here without the same fix in the JS router is a parity failure.

The JS source is the spec. Function names mirror it (snake_case) so a rule can be found in
both places. Regexes are copied verbatim and compiled with `rx()`, which gives them
JavaScript semantics rather than Python's (see `_translate`).
"""
from __future__ import annotations

import math
import re
import time
import uuid
from typing import Any, Callable, Dict, List, Optional

ROUTE_CONTRACT_VERSION = 2
ROUTE_AUTHORITY = "flagship_backend"
OUTPUT_KINDS = {"action", "answer", "clarification", "permission", "refusal"}
AGENTS = {"sage", "vera", "peer_review"}
ROUTE_TOOL_MODES = {"none", "weather", "web_search", "web_news", "web_stocks", "web_sports", "research", "browser_read"}


# ---- JavaScript regex and string semantics ----------------------------------------------

# JS `\s`: these code points, and nothing else. Python's `\s` (Unicode) adds \x1c-\x1f and
# \x85 and drops ﻿; with re.ASCII it drops every non-ASCII space.
_JS_SPACE_CLASS = "\\t\\n\\x0b\\x0c\\r \\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
_JS_SPACE_CHARS = "\t\n\x0b\x0c\r \xa0 " + "".join(chr(c) for c in range(0x2000, 0x200B)) + "    　﻿"
# JS `.` (no s flag) stops at all four line terminators; Python's stops only at \n.
_JS_DOT = "[^\\n\\r\\u2028\\u2029]"


def _translate(source: str) -> str:
    """Rewrite the parts of a JS regex whose meaning differs in Python.

    Compiled with re.ASCII, `\\b`, `\\w` and `\\d` already match JS (non-unicode mode).
    What remains: `\\s`/`\\S`, `.`, and `$`, which in JS (no m flag) is the end of input
    only - Python's `$` also matches before a final newline.
    """
    out: List[str] = []
    in_class = False
    i = 0
    while i < len(source):
        char = source[i]
        if char == "\\" and i + 1 < len(source):
            nxt = source[i + 1]
            if nxt == "s":
                out.append(_JS_SPACE_CLASS if in_class else f"[{_JS_SPACE_CLASS}]")
            elif nxt == "S":
                if in_class:
                    raise ValueError(f"\\S inside a character class is not supported: {source}")
                out.append(f"[^{_JS_SPACE_CLASS}]")
            else:
                out.append(source[i:i + 2])
            i += 2
            continue
        if in_class:
            if char == "]":
                in_class = False
            out.append(char)
        elif char == "[":
            in_class = True
            out.append(char)
            # A leading ] or ^] is literal; JS forbids an empty class, so this is safe.
            if source[i + 1:i + 2] == "^":
                out.append("^")
                i += 1
        elif char == ".":
            out.append(_JS_DOT)
        elif char == "$":
            out.append(r"\Z")
        else:
            out.append(char)
        i += 1
    return "".join(out)


_RX_CACHE: Dict[tuple, "re.Pattern[str]"] = {}


def rx(source: str, flags: str = "") -> "re.Pattern[str]":
    key = (source, flags)
    pattern = _RX_CACHE.get(key)
    if pattern is None:
        py_flags = re.ASCII | (re.IGNORECASE if "i" in flags else 0)
        pattern = re.compile(_translate(source), py_flags)
        _RX_CACHE[key] = pattern
    return pattern


def test(source: str, value: str, flags: str = "") -> bool:
    return rx(source, flags).search(value) is not None


def match(source: str, value: str, flags: str = "") -> Optional["re.Match[str]"]:
    return rx(source, flags).search(value)


def sub(source: str, replacement: Any, value: str, flags: str = "", count: int = 0) -> str:
    """String.replace. `count=1` is a JS regex without g; replacement strings are literal."""
    repl = replacement if callable(replacement) else (lambda _m, text=replacement: text)
    return rx(source, flags).sub(repl, value, count=count)


def js_trim(value: str) -> str:
    return value.strip(_JS_SPACE_CHARS)


def js_split_ws(value: str) -> List[str]:
    return rx(r"\s+").split(value)


def js_str(value: Any) -> str:
    """String(value || "")."""
    if value is None or value is False or value == "" or (isinstance(value, (int, float)) and not isinstance(value, bool) and value == 0):
        return ""
    if value is True:
        return "true"
    return value if isinstance(value, str) else js_num_str(value) if isinstance(value, (int, float)) else str(value)


def js_num(value: float) -> Any:
    """A JS number as JSON would carry it: integral values without a fractional part."""
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return value


def js_num_str(value: float) -> str:
    value = js_num(value)
    return str(value) if isinstance(value, int) else repr(value)


def js_number(obj: Any, key: str) -> float:
    """Number(obj[key]) where an absent key is undefined (NaN) and null is 0."""
    if not isinstance(obj, dict) or key not in obj:
        return math.nan
    value = obj[key]
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        text = js_trim(value)
        if not text:
            return 0.0
        try:
            return float(text)
        except ValueError:
            return math.nan
    return math.nan


def js_round(value: float) -> int:
    return math.floor(value + 0.5)


def js_lower(value: str) -> str:
    return value.lower()


def truthy(value: Any) -> bool:
    return bool(value) and not (isinstance(value, float) and math.isnan(value))


def uid(prefix: str = "id") -> str:
    return f"{prefix}_{uuid.uuid4()}"


def dict_or_empty(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


# ---- Constants (AATA_Core.js) -------------------------------------------------------------

TIMER_MAX_SECONDS = 86400
V3_CONFIDENCE_THRESHOLD = 0.6
V3_STUDY_HOOKS = ["StudyRouter", "ActiveRecallWidget", "StudyPlanWidget", "UploadReviewWidget"]
CONTEXTUAL_FOLLOWUP_TTL_MS = 5 * 60 * 1000

# Controls AATA does not have, refused before a model can claim to have done them.
# Whole-request matches only: "change speakers for the assembly to friday" is a calendar move and
# "continue my paper on the rhodes scholar" is study work, so neither may be refused.
# Same list as UNSUPPORTED_CONTROL_RULES in AATA_Core.js. AATA_Backend.py uses this one directly.
UNSUPPORTED_CONTROL_RULES = (
    (r"^(?:(?:please|can you|could you|would you|now)\s+)*(?:resume|unpause|start|stop|continue|shuffle|next|previous|turn on|turn off|put on)\s+(?:(?:the|my|playing|focus|study|song|track|playlist|music|on|in|from|with)\s+)*(?:spotify|music)(?:\s+(?:app|(?:focus |study )?playlist|music|song|playback))*(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$", "media app control"),
    (r"^(?:(?:please|can you|could you|would you|now)\s+)*(?:switch|change|set|route|connect|disconnect|move|put|use|play|output|send)\s+(?:(?:the|my|mac|sound|audio|music|output|device|it|this|over|back|to|from|with|on|onto|in|into|through|via|airpods(?: pro| max)?|headphones|earbuds|speakers?|alexa)\s+)*(?:airpods(?: pro| max)?|headphones|earbuds|speakers?|alexa)(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$", "audio output switching"),
    (r"^(?:(?:please|can you|could you|would you|now)\s+)*(?:switch (?:(?:the|my|mac)\s+)*(?:audio|sound)|(?:switch|change|set|route|move)\s+(?:(?:the|my|mac)\s+)*(?:(?:audio|sound)\s+(?:output|device)|output device|audio output device|sound output device)(?:\s+to\s+(?:(?:the|my)\s+)?(?:mac|macbook|laptop|computer|monitor|display|tv))?)(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$", "audio output switching"),
    (r"^(?:(?:please|can you|could you|would you|now)\s+)*(?:(?:open|open up|launch|start|go to|switch to)|continue\s+(?:(?:this|it|that|the|my|chat|conversation|session|quiz|lesson)\s+)*(?:in|on|with)|(?:send|share|forward|push|move|transfer|export|hand)\s+(?:(?!(?:me|us|on|about|for|from)\s)\S+\s+){0,8}(?:to|with|into))\s+scholar(?:\s+app)?(?:\s+(?:please|now|again|instead|for me))*[\s.!?]*$", "opening or sending to another app"),
)

# AATA has no access to the user's screen or browser tabs, so these are refused before a model can
# pretend to have read one. Whole-request matches only, and the words in between are limited: "help me
# install an ad blocker in my browser" and "do i need a new screen" are normal questions.
# The same pieces and rules are in AATA_Core.js. AATA_Backend.py uses these directly.
BROWSER_CONTROL_LABEL = "reading or controlling your browser"
BROWSER_CONTROL_MESSAGE = "AATA cannot see your screen or read, fill in or control your browser tabs, so nothing was done. Paste the text here, upload it as a PDF, or type \"read\" and a public web link."
BROWSER_ASK = r"^(?:(?:please|can you|could you|would you|will you|do you|now|i want you to|i need you to)\s+)*"
BROWSER_END = r"(?:\s+(?:please|now|right now|again|for me))*[\s.!?]*$"
BROWSER_WORD = r"(?:(?!(?:how|why|what|about|off|clean|cleaning|fix|fixing|make|create|write|install|add|put|find|set|learn|use)\s)\S+\s+)"
BROWSER_KIND = r"(?:(?:browser|chrome|safari|firefox|web|active|selected|current|open)\s+)"
BROWSER_IM_ON = r"\s+(?:that\s+)?(?:(?:i['’]?m|i am)\s+(?:on|in|looking at|viewing|reading)|i\s+have\s+open)"
BROWSER_SCREEN = r"(?:(?:my|this)\s+" + BROWSER_KIND + r"*(?:tabs?|browser|screen)|the\s+" + BROWSER_KIND + r"+(?:tabs?|screen)|(?:my|this|the)\s+(?:(?:active|selected|current|open)\s+)*(?:browser|chrome|safari|firefox)\s+(?:page|window)|(?:the|this)\s+(?:tabs?|screen|window)" + BROWSER_IM_ON + r")"
BROWSER_ON_SCREEN = r"(?:on|in|from|at)\s+(?:" + BROWSER_SCREEN + r"|the\s+(?:tab|screen))"
BROWSER_CONTENT = r"(?:questions?|problems?|pages?|text|forms?|quiz|quizzes|tests?|homework|assignments?|worksheets?|articles?|essays?|emails?|messages?|documents?|docs?|papers?|passages?|contents?|everything|words|code|equations?|website|site|it|this|that|these)"
BROWSER_LOOK = r"(?:observe|watch|read|see|look at|look through|check|view|solve|answer|work through|show work for|help(?: me)?(?: with)?|summarize|summarise|explain|review|analyze|inspect|grade|fill(?: in| out)?|complete|submit)"
BROWSER_GOOGLE = r"(?:google\s+(?:docs?|documents?|forms?)|browser\s+forms?)"
BROWSER_PAGE = r"(?:this\s+(?:web\s?)?(?:page|site)|(?:the|my)\s+(?:active|selected|current|open)\s+(?:web\s?)?page|the\s+(?:web\s?)?(?:page|site)" + BROWSER_IM_ON + r")"
BROWSER_CONTROL_RULES = (
    # reading the screen or a tab
    BROWSER_ASK + BROWSER_LOOK + r"\s+(?:(?:all|everything|anything)\s+)?(?:(?:of|on|in|from|at)\s+)?" + BROWSER_SCREEN + BROWSER_END,
    BROWSER_ASK + r"(?:" + BROWSER_LOOK + r"|translate|finish|do(?=\s+(?:the|this|these|my|all)\s))\s+" + BROWSER_WORD + r"{0,8}?" + BROWSER_CONTENT + r"\s+" + BROWSER_WORD + r"{0,2}?" + BROWSER_ON_SCREEN + BROWSER_END,
    BROWSER_ASK + r"(?:(?:tell me|show me|describe|read|explain|summarize|summarise|see)\s+)?what(?:['’]?s|\s+is|\s+are|\s+do you see)\s+(?:(?:currently|open|showing|shown|displayed|written|up)\s+)*" + BROWSER_ON_SCREEN + BROWSER_END,
    BROWSER_ASK + r"(?:tell me\s+)?(?:what|which)\s+" + BROWSER_KIND + r"*(?:(?:tabs?|website|site|web\s?page)\s+am i\s+(?:on|in|looking at|viewing)|tabs?\s+(?:do i have|are|is)\s+open)" + BROWSER_END,
    # using the browser
    BROWSER_ASK + r"(?:(?:open|close|switch(?: to)?|click|scroll|control|take over|refresh|reload)\s+(?:(?!(?:how|why|what|about)\s)\S+\s+){0,4}?|use\s+)(?:my|this)\s+" + BROWSER_KIND + r"*(?:tabs?|browser)" + BROWSER_END,
    # Google Docs and Forms
    BROWSER_ASK + r"(?:open|read|look at|look over|check|review|analyze|edit|improve|critique|proofread|grade|inspect|fill(?: in| out)?|complete|submit|do|answer|write in|summarize|summarise|explain|help(?: me)?(?: with)?)\s+" + BROWSER_WORD + r"{0,4}?(?:my|this|that|the)\s+" + BROWSER_GOOGLE + BROWSER_END,
    BROWSER_ASK + r"(?:read|look at|look over|check|review|analyze|edit|improve|critique|proofread|grade|inspect|summarize|summarise)\s+(?:my|this|that|the)\s+" + BROWSER_WORD + r"{1,8}?(?:in|on|from)\s+(?:(?:my|this|the|a)\s+)?" + BROWSER_GOOGLE + BROWSER_END,
    BROWSER_ASK + r"(?:open(?: up)?\s+(?:(?:a|new)\s+)*|(?:fill(?: in| out)?|submit|answer)\s+a\s+)" + BROWSER_GOOGLE + BROWSER_END,
    BROWSER_ASK + r"(?:type|paste|insert|enter|write)\s+(?:\S+\s+){1,6}?(?:in|into|to|on|onto)\s+(?:my|this|the)\s+" + BROWSER_KIND + r"*(?:" + BROWSER_GOOGLE + r"|tab|browser|(?:web|online)\s+form)" + BROWSER_END,
    BROWSER_ASK + r"(?:fill(?: in| out)?|submit)\s+(?:this|the|my)\s+(?:(?:web|online)\s+)?form" + BROWSER_END,
    # the removed study screen
    BROWSER_ASK + r"(?:(?:open(?: up)?|show(?: me)?|start|launch|use|display|pull up|bring up|go to|switch to|i need|close|hide|exit|leave|connect(?: to)?|turn on|turn off)\s+(?:(?:the|a|an|my|aata)\s+)*)?(?:study workspace|browser study|screen solver|tab observer|paper solver|(?:kimi\s+)?webbridge)(?:,?\s+(?:and|then)\s.+)?" + BROWSER_END,
    BROWSER_ASK + r"(?:open(?: up)?|start|launch|use|close|connect(?: to)?|turn on|turn off)\s+kimi(?:,?\s+(?:and|then)\s.+)?" + BROWSER_END,
)
# "This page" can also mean a page of an open file, so this one applies only when none is open.
BROWSER_PAGE_RULE = BROWSER_ASK + r"(?:(?:observe|watch|read|solve|answer|work through|show work for|help(?: me)?(?: with)?|summarize|summarise|explain|fill(?: in| out)?|complete|submit|do(?=\s+(?:the|this|these|my|all)\s))\s+(?:(?!(?:how|why|what|about)\s)\S+\s+){0,10}?" + BROWSER_PAGE + r"|(?:tell me\s+)?what(?:(?:['’]?s|\s+is|\s+are)\s+(?:on\s+)?" + BROWSER_PAGE + r"(?:\s+about)?|\s+does\s+" + BROWSER_PAGE + r"\s+(?:say|mean)))" + BROWSER_END
# After AATA has read a pasted link, "this page" and "that page" mean that link.
READ_PAGE_FOLLOW_UP_RULE = BROWSER_ASK + r"(?:read|summarize|summarise|explain|quiz me (?:on|from|about)|teach me (?:from|about)|tell me about|what (?:does|did|is|was|else does))\s+(?:(?!(?:how|why|what|about)\s)\S+\s+){0,6}?(?:this|that|the)\s+(?:web\s?)?(?:page|site|article|link)(?:\s+(?:say|says|mean|about))?(?:\s+about\s+.{1,80})?" + BROWSER_END

NUMBER_WORDS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}

ACADEMIC_DOMAIN_PATTERN = (r"\b(sat|act|psat|ap\s*(csa|computer science a|chem|world|seminar|bio|biology|calc|calculus|physics|english|lang|literature|ush|us history)|gpa|homework|classwork|assignment|deadline|study|studying|quiz|quizzes|practice tests?|college prep|test prep|exam prep|khan academy|college board|math|english|reading|writing|biology|chemistry|physics|history|calculus|algebra)\b", "i")
RESOURCE_REQUEST_PATTERN = (r"\b(find|show|give|recommend|suggest|look up|lookup|search|get)\b.*\b(website|websites|site|sites|resource|resources|practice|prep|course|lesson|guide|material|materials)\b", "i")
SCHOLARLY_REQUEST_PATTERN = (r"\b(find|show|give|recommend|suggest|search|look up|lookup|get|locate)\b.*\b(research papers?|papers?|studies|study|journal articles?|scholarly (?:articles?|sources?)|academic (?:papers?|sources?)|peer[- ]reviewed|doi|pubmed|arxiv|ieee|jstor|google scholar)\b|\b(research papers?|peer[- ]reviewed studies|journal articles?|scholarly (?:articles?|sources?))\b.*\b(on|about|for|regarding)\b", "i")
RESEARCH_DOMAIN_CONTEXT_PATTERN = (r"\b(medical|medicine|health|clinical|hormone|androgen|hair|biology|biological|chemistry|computer|computing|network|distributed|hash|table|routing|protocol|software|engineering|education|calculus|physics|psychology|sleep)\b", "i")
MEDIA_SEARCH_PATTERN = (r"\b(youtube|yt|video|videos|channel|channels|playlist|playlists|tutorial|tutorials|lecture|lectures|podcast|podcasts)\b", "i")
ACADEMIC_RESOURCE_CONTEXT_PATTERN = (r"\b(free|official|website|websites|site|sites|resources?|practice|prep|questions?|course|lesson|guide|material|materials|khan academy|college board)\b", "i")
ACADEMIC_LIVE_DOMAIN_PATTERN = (r"\b(sat|act|psat|ap|college board|applications?|admissions?)\b", "i")
ACADEMIC_LIVE_INFO_PATTERN = (r"\b(current|latest|this year|2026|2027|dates?|registration|deadline|deadlines|test dates?|exam dates?|application deadlines?)\b", "i")
CONTEXTUAL_FOLLOWUP_PATTERN = (r"^(?:(?:to|for)\s+)?(learn|study|practice|practice tests?|prep|prepare|use|start|do that|that|yes|yeah|yep|do it|show me (?:a |an )?(?:worked )?example|give me (?:a |an )?(?:worked )?example|make it harder|make it easier|go deeper|show another(?: one| example)?|free|free only|official|official only|website|websites|site|sites|resources?|math|math practice|reading|reading practice|writing|writing practice|first one|second one|third one)\.?$", "i")
# "Plan my day" and the same thing in other words: the day plan AATA makes itself from the tasks
# and the calendar. The whole sentence must match, so "plan my day trip essay" is not one of them.
DAY_PLAN_ASK = r"^(?:(?:please|pls|plz|now|ok|okay|hey aata|can you|could you|will you|would you|help me|let'?s|i (?:need|want|have|got) (?:you )?to|i (?:gotta|should))[ ,]+)*"
DAY_PLAN_DAY = r"(?:(?:for )?(?:today|tomorrow|tonight))"
DAY_PLAN_END = r"(?: for me)?(?: (?:please|pls|plz))?[?.! ]*$"
DAY_PLAN_RULES = [
    DAY_PLAN_ASK + r"(?:plan|plan out|organi[sz]e|schedule|map out)(?: out)? (?:(?:my|the) )?(?:whole |entire |rest of (?:my|the) )?day(?: out)?(?: " + DAY_PLAN_DAY + r")?" + DAY_PLAN_END,
    DAY_PLAN_ASK + r"(?:plan|plan out|organi[sz]e) (?:out )?(?:my )?" + DAY_PLAN_DAY + DAY_PLAN_END,
    DAY_PLAN_ASK + r"(?:make|build|create|draft|write|give)(?: me)? (?:a |my |the )?(?:daily |day |good |quick )?(?:plan|schedule) for (?:the day|my day|the rest of (?:the|my) day|" + DAY_PLAN_DAY + r"|my day " + DAY_PLAN_DAY + r")" + DAY_PLAN_END,
    DAY_PLAN_ASK + r"(?:make|build|create|draft|write|give)(?: me)? (?:a |my |the )?(?:daily|day) (?:plan|schedule)(?: " + DAY_PLAN_DAY + r")?" + DAY_PLAN_END,
]
# The names on the Tools screen and on cards, typed as they are written there. The page has the same names.
# "Can u add chem test friday?" is asked nicely, but it is still "add chem test friday".
ASKED_NICELY = (r"^(?:(?:hey|ok|yo),? )?(?:can|could|will|would) (?:you|u|ya) (?:please |pls |plz )?(?=(?:remind me|add|put|schedule(?! .*\bplan\b)|delete|remove|cancel(?! (?:out|the [a-z])\b)|move|reschedule|push|postpone|mark|check off|rename)\b)", "i")
# "read hamlet by jan 10, don't forget": the end adds nothing.
DONT_FORGET = (r"(?<=\S{2})[\s,;.!-]+(?:and |so |please |pls )*(?:don'?t|do not) (?:let me )?forget(?: (?:it|this|that|about it))?[\s.!]*$", "i")
# "read hamlet by jan 10": something to do and the day it has to be done, with no school word in it.
DO_BY_DAY = (r"^(?:i (?:have|need|got|gotta|want) (?:to )?)?(?:finish|complete|read|study|submit|turn in|hand in|print|pack|buy|return|sign|bring|revise|proofread|memori[sz]e|register|apply|email|e-mail|practi[cs]e|watch) .+ (?:by|before|due(?: (?:on|by))?) \S", "i")
# "dentist today at 4pm", "piano recital friday": a few words that name something, with a day and a time or a known kind of event.
NOT_AN_EVENT = (r"\b(?:i|i'm|i've|we|he|she|it|its|it's|they|this is|that is|is|are|was|were|had|did|do|does|has|have|go|open|show|tell|give|find|check|play|turn|set|start|stop|yesterday|last|ago|news|weather|score|remember|remind|alarm|timer|time)\b", "i")
NO_OPEN_QUESTION = "There is no open question to say yes to. Ask anything, or say what is due."
NAMED_TOOLS = [
    ("template_graphs_open", "graphs.analytics", "Will open Charts", r"(?:aata )?charts"),
    ("checkin_open", "checkin.open", "Will open check-in", r"(?:a )?check[- ]?in"),
    ("priority_focus", "sci.priority_focus", "Will surface priority", r"top priority"),
    ("lockin_plan", "study.lockin", "Will draft Academic Lock-In", r"study sprint(?: plan)?"),
    ("focus_start", "focus.start", "Will start focus workspace", r"focus session(?: with tasks)?"),
    ("memory_inbox", "memory.inbox", "Will open Memories to approve", r"memories to approve"),
    ("sci_dashboard", "sci.dashboard", "Will open SCI dashboard", r"study overview"),
    ("stats_open", "stats.open", "Will open status", r"app numbers"),
    ("route_audit_open", "diagnostics.route_audit", "Will open route audit", r"command log"),
    ("comparison_open", "comparison.open", "Will open comparison matrix", r"compare (?:two|2) things"),
    ("claim_verify_open", "claim.verify", "Will open claim verifier", r"(?:check|verify) a claim"),
    ("export", "export", "Will export session", r"(?:save|export|download) (?:the |this |my |our )?(?:chat|conversation)(?: (?:history|transcript))?(?! (?:to|in|into) (?:my |the )?memory)(?: (?:as|to|in|into|on|onto|for)\b.*)?"),
    ("formula_open", "formula.open", "Will open Formula", r"formula(?: card| scratchpad)?"),
]
VAGUE_LEARNING_PATTERN = (r"^(learn|to learn|study|to study|practice|to practice|i want to learn|i need to learn|i want to study|i need to study)$", "i")
LOCKIN_PATTERN = (r"^(?:start\s+)?(?:academic\s+)?(?:[a-z0-9 &/-]+\s+)?lock\s*in$", "i")
SCI_NEXT_ACTION_PATTERN = (r"\b(what should i (work on|do)( next)?|help me decide what to do today|highest return thing|i have \d{1,3}\s*(minutes?|mins?|hours?|hrs?)|i need to study|i'm bored|im bored|make me productive|make me lock in|prioriti[sz]e my day|what is the next best thing)\b", "i")
FILE_REFERENCE_PATTERN = (r"\b(upload(?:ed)?(?:\s+(?:file|pdf|document|doc|notes?))?|uploaded\s+(?:file|pdf|document|doc|notes?)|(?:this|that|these|those)\s+(pdf|file|document|doc|notes?)|the\s+(pdf|file|document|doc|notes?)|my\s+(pdf|file|document|doc|notes?)|from\s+(this|the)\s+(pdf|file|document|doc|notes?))\b", "i")
WANTS_FORMAT = (r"\bbullets?\b|\bbullet points?\b|\bin (?:my own|your own|simple|simpler|easy|easier|plain|normal|short) (?:words|terms|english|sentences?)\b|\bin (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a few|a couple(?: of)?) (?:short |easy |simple |key |main )*(?:points?|words?|lines?|parts?|paragraphs?|sentences?)\b|\blike i'?m \w+\b|\bin a table\b", "i")
FILE_TEACH_PATTERN = (r"\b(teach|lesson|explain|walk me through|break down|summarize|summary|review|analyze|help me understand)\b", "i")
FILE_QUIZ_PATTERN = (r"\b(quiz|test me|test my understanding|practice questions?|give me questions?|make questions?|create questions?|generate questions?|questions? (?:only )?(?:from|about|using)|active recall|flashcards?|dont go easy|don't go easy|diagnose)\b", "i")
FILE_PLAN_PATTERN = (r"\b(study plan|plan|schedule|prepare|prep|roadmap|next 25|impossible to fail)\b", "i")

WIDGET_CONTROL_ALIASES = {
    "calendar": "calendar", "graph": "graph_widget", "graphs": "graph_widget", "plot": "graph_widget",
    "grapher": "graph_widget", "plotter": "graph_widget", "globe": "location_globe", "map": "location_globe",
    "memory": "memory", "tasks": "tasks", "task": "tasks", "notes": "notes", "timer": "timer", "focus": "focus",
    "web": "web_search", "search": "web_search", "sources": "web_search", "weather": "weather",
    "study": "study_result", "quiz": "study_result", "file": "file_workspace", "pdf": "file_workspace",
    "diagnostics": "diagnostics",
}
WIDGET_CONTROL_TYPE_GROUPS = {
    "memory": ["memory_graph", "memory_inbox", "memory_candidate", "memory_saved"],
    "study_result": ["study_result", "study_route", "file_teach", "file_quiz", "file_answer", "file_mastery", "concept_graph"],
    "file_workspace": ["file_workspace", "file_teach", "file_quiz", "file_answer", "file_mastery", "study_route"],
    "web_search": ["web_search", "search_enhanced", "web_required", "tool_result"],
    "diagnostics": ["diagnostics", "startup_diagnostics"],
    "timer": ["timer", "pomodoro", "focus", "focus_started"],
    "focus": ["focus", "focus_started", "timer", "pomodoro"],
    "location_globe": ["location_globe"],
}
SAFE_MULTI_ACTIONS = {
    "calendar_open", "memory_open", "tasks_open", "notes_open", "graph_open", "globe_open", "stats_open", "diagnostics_open",
    "widget_close_type", "widget_minimize_type", "widget_restore_type", "widget_pin_type", "widget_unpin_type", "widget_move_type", "widget_resize_type", "widget_reorder_type", "widget_focus_type",
    "widgets_minimize", "widgets_restore", "widgets_move", "widgets_resize",
}
NON_CALENDAR_TARGET = r"\b(?:task|tasks|memory|memories|timer|timers|widget|widgets|panel|pomodoro|focus|chat|notes?|file|pdf|window|light|lights)\b"
CALENDAR_EVENT_NOUN = r"\b(?:appointment|appt|meeting|event|exam|test|quiz|class|practice|game|session|call|interview|lesson|tutoring|dentist|doctor|orthodontist|rehearsal|club|match|recital|concert|party|trip)\b"
SCHOOL_CYCLE_PHRASE = r"\b(?:a\s*(?:or|\/)\s*b|b\s*(?:or|\/)\s*a)\s*[- ]?days?\b|\ban\s+a[- ]days?\b|\b(?:a|next|the next|another)\s+b[- ]days?\b|\bnext\s+a[- ]days?\b|\b(?:cycle|block)\s+(?:day|letter)\b|\bday\b.*\b(?:a\s+or\s+b|b\s+or\s+a)\b"
# Fingers run along the keyboard. A small AI answers this with a made-up question, so AATA answers itself.
KEYBOARD_RUN = r"asdf|sdfg|dfgh|fghj|ghjk|hjkl|asdk|asdj|lkjh|kjhg|jhgf|hgfd|gfds|fdsa|qwer(?!ty)|poiu|zxcv|xcvb|cvbn|vbnm|mnbv|\b(?![mdclxv]+\b|[gct]+\b)[bcdfghjklmnpqrstvwxz]{6,}\b"
UNCLEAR_REPLY = "I did not understand that. Ask a question, or say what is due."


def is_keyboard_mash(text: str) -> bool:
    return len(text.split(" ")) <= 6 and test(KEYBOARD_RUN, text) and not test(r"\b(?:what|whats|what's|who|why|how|when|where|mean|means|meaning|keyboard|keys|typing|install|define|explain|word|solve|code)\b", text)


BARE_SUBJECT = r"^(?:(?:ap|honors|dual credit)\s+)?(?:calc(?:ulus)?(?:\s+(?:ab|bc))?|pre-?calc(?:ulus)?|physics(?:\s+(?:1|2|c))?|chem(?:istry)?|bio(?:logy)?|apush|us history|ush|world history|euro|gov(?:ernment)?|macro|micro|econ(?:omics)?|stats|statistics|csa|csp|computer science(?:\s+a)?|comp sci|lang|lit|english|seminar|psych(?:ology)?|spanish|french|math|algebra(?:\s+(?:1|2))?|geometry|sat|psat|act|history|science)$"


def p_test(pattern: tuple, value: str) -> bool:
    return test(pattern[0], value, pattern[1])


def p_match(pattern: tuple, value: str) -> Optional["re.Match[str]"]:
    return match(pattern[0], value, pattern[1])



# ---- What a Wikipedia lookup cannot answer ------------------------------------------------
# AATA looks things up on Wikipedia only, so it says so for live news, prices, scores and the like.
# Each rule is (kind, matches, except). The same rules and messages are in AATA_Core.js.
LIVE_CUE = r"(?:today|tonight|now|right now|currently|current|latest|live|last night|yesterday|this (?:week|weekend|season|morning))"
LIVE_TIME = r"(?:today|tonight|right now|last night|yesterday|this (?:week|weekend|morning|evening))"
SPORT_WORD = r"(?:games?|match(?:es)?|nba|wnba|nfl|mlb|nhl|mls|ufc|f1|soccer|football|basketball|baseball|hockey|cricket|tennis|premier league|la liga|champions league|super bowl|world cup|world series|playoffs?)"
LEAGUE_OR_TEAM = r"(?:nba|wnba|nfl|mlb|nhl|mls|ufc|premier league|la liga|bundesliga|serie a|champions league|europa league|playoffs?|lakers|celtics|warriors|knicks|bulls|mavericks|mavs|cavaliers|cavs|bucks|76ers|sixers|clippers|rockets|spurs|timberwolves|grizzlies|pelicans|raptors|pistons|pacers|cowboys|49ers|eagles|chiefs|packers|patriots|steelers|ravens|seahawks|texans|broncos|raiders|chargers|dolphins|vikings|yankees|dodgers|red sox|mets|astros|cubs|braves|phillies|longhorns|aggies|sooners|real madrid|barcelona|barca|arsenal|chelsea|liverpool|man(?:chester)? (?:city|united|utd)|tottenham|inter miami)"
PAST_CUE = r"\b(?:1\d{3}|20[0-4]\d|history|historical|ancient|medieval|century|during|war|revolution|depression|was|were|did)\b"
ASK = r"(?:(?:please|can you|could you|show me|give me|tell me|get|read|find|check|look up|search(?: for)?|google|what'?s|what is|what was|what are|how'?s|how is|any|the|some)\s+)*"
MONEY = r"(?:usd|inr|eur|gbp|jpy|cad|aud|cny|dollars?|rupees?|euros?|pounds?|yen|yuan|pesos?|bitcoins?|btc|eth)"
PRICED = r"(?:iphones?|ipads?|macbooks?|airpods|laptops?|phones?|computers?|ps5|playstation|xbox|nintendo|tesla|cars?|tickets?|gas|petrol|eggs?|milk|bread|gold|silver|oil|rent|houses?|tuition|college|netflix|spotify|shoes?|sneakers|bitcoin|btc|ethereum|crypto|shares?|stocks?|dollars?|euros?|rupees?|pokemon cards?)"
HOW_IT_WORKS = r"\b(?:how (?:do|does|are|is)? ?.*\b(?:works?|work now|set|decided|calculated|determined|measured|regulated)|theory|elasticity|define|definition|meaning)\b"
# Words that show "act" is a law or part of a play, not the ACT test.
A_LAW_OR_PLAY = r"\b(?:acts? (?:\d|[ivx]+\b|one|two|three|four|five|of)|(?!(?:the|next|sat|psat|or|and|for|is|my|an|this|take|spring|summer|fall|winter|january|february|march|april|may|june|july|august|september|october|november|december)\b)[a-z]+ acts?\b|scene|signed|passed|1\d{3})"
LOOKUP_LIMIT_RULES = [
    ("news", r"\b(?:latest|breaking|current|recent|today'?s?|tonight'?s?|top|live|yesterday'?s?|this (?:week|morning)'?s?)\b.*\b(?:news|headlines?)\b", r"\b(?:history of|fake news|news media)\b"),
    ("news", r"\b(?:news|headlines?)\b.*\b(?:today|tonight|latest|right now|now|about|on|in|from|this week|this morning|yesterday)\b", r"\b(?:history of|fake news|news media|newspapers?|cbs news|abc news|nbc news|fox news|bbc news)\b"),
    ("news", r"^" + ASK + r"(?:news|headlines)$", ""),
    ("news", r"^" + ASK + r"[\w'-]+(?: [\w'-]+)? news$", r"\b(?:fake|yellow|fox|cbs|abc|nbc|bbc|cnn|sky|daily|hacker|cable|evening|and the|history)\b.* news$|\bwhat (?:is|are) an?\b"),
    ("news", r"\bwhat(?:'?s| is| has)?\s+(?:happening|going on|happened)\b.*\b(?:today|right now|now|tonight|yesterday|this week|in the world|in the news)\b", r"\b1\d{3}\b|\b(?:history|war|revolution)\b"),
    ("news", r"\blatest (?:on|about|with|from|updates?)\b|\bupdates? (?:on|about) the\b|\bcurrent events\b", r"\bhistory of\b"),
    ("news", r"\b(?:earthquakes?|hurricanes?|tornado(?:e?s)?|wildfires?|storms?|floods?|fires?|shootings?|crash|elections?|protests?|strikes?|outages?|died|killed|arrested)\b.*\b" + LIVE_TIME + r"\b|\b(?:today|tonight|yesterday|last night)'?s? (?:earthquake|hurricane|tornado|wildfire|storm|flood|fire|shooting|crash|election|protest|strike|outage)s?\b", r"\b(?:why|how (?:do|does|are|is)|causes? of|history|1\d{3}|stock)\b"),
    ("prices", r"\b(?:stock|share|crypto|bitcoin|btc|ethereum|eth|dogecoin|aapl|tsla|nvda|msft|googl|gold|silver|gas|oil|egg|house|ticket)s?\b.*\b(?:prices?|trading at)\b", PAST_CUE + r"|\b(?:what (?:is|are) an?)\b|" + HOW_IT_WORKS),
    ("prices", r"\bprices? of\b|\b(?:value|cost) of (?:(?:an?|the|one|my|new|used)\s+)*" + PRICED + r"\b", PAST_CUE + r"|\bprice of (?:freedom|salt|anarchy|liberty|admiralty)\b|" + HOW_IT_WORKS),
    ("prices", r"\bhow much (?:is|are|does|do|for)\b.*\b(?:costs?|sell for|worth|" + PRICED + r")\b", PAST_CUE + r"|\bhow much (?:is|are) .*\b(?:in|made|used|produced)\b|\b(?:weighs?|hold|contain)\b|" + HOW_IT_WORKS),
    ("prices", r"\b(?:stocks?|stock market|crypto|bitcoin|btc|ethereum|exchange rates?|conversion rate|interest rates?)\b.*\b(?:today|now|currently|current|latest|doing)\b|\b(?:today'?s?|current|latest)\b.*\b(?:prices?|stocks?|stock market|exchange rates?|interest rates?)\b", PAST_CUE + r"|" + HOW_IT_WORKS),
    ("prices", r"\b(?:stocks?|stock market|bitcoin|crypto|dow|nasdaq)\b.*\b" + LIVE_TIME + r"\b", r"\b(?:1\d{3}|history)\b|" + HOW_IT_WORKS),
    ("prices", r"\b(?:is|are|did|how'?s|how is|how are|why is|why are|why did)\s+(?:the\s+)?(?:stock market|stocks|dow(?: jones)?|nasdaq|s&p(?: 500)?|bitcoin|crypto|[\w&.']+ (?:stock|shares))\s+(?:go(?:ing)? |doing |so |really )*(?:up|down|open|closed|doing|crashing|rising|falling|high|low)$", ""),
    ("prices", r"^" + ASK + r"[\w&.']+(?: [\w&.']+)? (?:stocks?|shares|share price)$", r"\b(?:an?|common|preferred|capital|rolling|penny|growth|blue chip|treasury|laughing|summer|chicken|beef|fish|vegetable|joint|live|dead|gun|fish|over|types of|kinds of|market|buying|trading|of)\b"),
    ("prices", r"^" + ASK + r"(?:aapl|tsla|nvda|msft|googl?|amzn|nflx|dow jones today|btc)$", ""),
    ("prices", r"\b" + MONEY + r"\s+(?:to|in|into)\s+" + MONEY + r"\b|\bconvert\b.*\b" + MONEY + r"\b.*\b" + MONEY + r"\b", PAST_CUE),
    ("time", r"\bwhat(?:'?s| is)? (?:the )?(?:current |local |exact )?time (?:is it|it is|right now|now)\b|\bwhat(?:'?s| is) the (?:current |local |exact )?time in (?!which\b|terms\b)|\b(?:current|local) time (?:in|at)\b|^" + ASK + r"time in (?!(?:which|terms|physics|space|relativity|history|literature|philosophy|music|science|the)\b)[a-z .,'-]+$", PAST_CUE),
    ("scores", r"\b(?:scores?|standings)\b.*\b" + SPORT_WORD + r"\b|\b" + SPORT_WORD + r"\b.*\b(?:scores?|standings)\b|\b" + LIVE_CUE + r"\b.*\b(?:scores?|standings)\b|\b(?:scores?|standings)\b.*\b" + LIVE_CUE + r"\b", r"\b(?:1\d{3}|20[0-4]\d|sat|psat|act|ap|credit|test|exam|quiz|film|music|movie|history|how (?:does|do|is|are|scores?|scoring)|rules?|highest|record)\b"),
    ("scores", r"^" + ASK + r"[a-z][a-z .'-]* scores?$", r"\b(?:an?|sat|psat|act|ap|credit|test|exam|quiz|film|music|movie|orchestral|musical|box|perfect|good|average|apgar|z|iq|raw|scaled|standard|band|glasgow|propensity|how)\b"),
    ("scores", r"\bwho(?:'?s| is| are)?\s+(?:won|winning|playing|beat)\b.*\b(?:last (?:game|match|fight)|" + LIVE_CUE + r")\b", r"\b(?:1\d{3}|20[0-4]\d|olympic|hunger|squid|war)\b"),
    ("scores", r"\bwho(?:'?s| is)?\s+(?:won|winning|playing in) the (?:[\w'-]+ ){0,3}(?:games?|match|fight)$", r"\b(?:1\d{3}|20[0-4]\d|olympic|hunger|squid|war|first|second|third|chess|super bowl|world cup|world series|final|most|ever)\b"),
    ("scores", r"\b(?:did|do|does|have|has|are|is)\b.*\b(?:win|won|lose|beat|play|playing|winning|losing|score)\b.*\b(?:today|tonight|last night|yesterday|this weekend)\b|\bhow did\b.*\bdo\b.*\b(?:today|tonight|last night|yesterday|this weekend)\b", r"\b(?:1\d{3}|20[0-4]\d|play an?|play the|how (?:do|does|are|is)|why|role|part)\b"),
    ("scores", r"\b(?:game|match) (?:today|tonight|last night|yesterday)\b", r"\b(?:1\d{3}|make|write|design|build)\b"),
    ("scores", r"\b" + LEAGUE_OR_TEAM + r"\b(?: [\w'-]+){0,2} (?:games?|match(?:es)?|results?|schedules?|fixtures?|line-?ups?|injury report)\b", r"\b(?:1\d{3}|20[0-4]\d|history|first|video|rules?|how (?:do|does|are|is|many|long)|most|ever|longest|invented|all[- ]star)\b"),
    ("dates", r"\b(?:sat|psat|act|ap(?: \w+){0,2}|college board|clep)\b(?: \w+){0,3} (?:dates?|deadlines?|registration)\b|\b(?:dates?|deadlines?|registration)\b(?: \w+){0,2} (?:for|of) (?:the )?(?:next )?(?:sat|psat|act|ap)\b", A_LAW_OR_PLAY),
    ("dates", r"\bwhen (?:is|are|does|do|can i)\b.*\b(?:next |register for (?:the )?)?(?:sat|psat|act|ap (?:exams?|tests?|\w+ exam))\b", A_LAW_OR_PLAY),
    ("dates", r"\b(?:applications?|admissions?|registration|scholarships?|fafsa|financial aid|enrollment)\b.*\b(?:deadlines?|due dates?)\b|\bdeadlines?\b.*\b(?:applications?|admissions?|registration|scholarships?|fafsa|colleges?)\b", ""),
    ("places", r"\b(?:near me|nearby|open now|opening hours|showtimes?|movie times|flights (?:to|from)|tickets (?:to|for)|traffic (?:on|to))\b", ""),
    ("videos", r"\b(?:find|show|watch|play|give|recommend|suggest|need|want|get|search)\b.*\b(?:youtube|yt|videos?|playlists?|podcasts?|tutorials?)\b", r"\b(?:video ?games?|video (?:cards?|codecs?|art)|music videos?|history of|who (?:founded|made|owns|created)|invented|find out|info|information|facts|how (?:(?:do|does|are|is) )?(?:youtube|yt|videos?|podcasts?))\b"),
    ("videos", r"\b(?:youtube|yt) (?:videos?|channels?|playlists?|tutorials?)\b|\bvideos? (?:on|about|for|explaining|of how)\b", r"\b(?:history of|video ?games?|first|most|who (?:made|created)|how (?:do |does |are |is )?(?:youtube|yt|videos?))\b"),
    ("websites", r"\b(?:find|show|give|recommend|suggest|get|need|want|search)\b.*\b(?:websites?|web sites?|(?:prep|practice|study|homework|learning|math|science|free|good|best|official|useful|some|any|a) sites?|sites? (?:for|to|about|that|where|with)|links? (?:to|for)|apps?|worksheets?|practice (?:tests?|questions?|problems?|exams?)|study guides?|textbooks?|resources?|(?:online|free|good|best|prep|ap|sat) (?:\w+ )?courses?|courses? (?:on|for|about|in|to)|(?:study|class|course|prep|practice|review|learning|teaching|free) materials?)\b", r"\b(?:historic(?:al)?|heritage|archaeological|landing|burial|nesting|natural|human|water|mineral|energy|renewable|course of|golf|building|raw|history of|history|find out|info|information|facts|details)\b"),
    ("websites", r"\bwebsites? (?:for|to|about|that|on|where)\b|^(?:(?:an?|some|the|any|free|good|best|official|online)\s+)*(?:websites?|worksheets?|practice (?:tests?|questions?|problems?|exams?))\b|\b(?:sat|psat|act|ap(?: \w+){1,3}|math|algebra|geometry|calculus|chemistry|biology|physics|reading|writing|grammar) (?:practice|prep|resources|worksheets?)\b", r"\b(?:history of|how (?:do|does|are|to) )"),
]
LOOKUP_LIMIT_MESSAGES = {
    "news": "AATA cannot look up live news or today's events yet. It looks things up on Wikipedia, which is not live, so please check a news website. For the background to a story, ask something like: look up the history of the Suez Canal.",
    "prices": "AATA cannot look up live prices yet. It looks things up on Wikipedia, which is not live, so please check a store, bank or finance website.",
    "time": "AATA cannot look up the time in other places yet. It looks things up on Wikipedia, which is not live, so please use your computer's clock app.",
    "scores": "AATA cannot look up live scores or game results yet. It looks things up on Wikipedia, which is not live, so please check a sports website. For an older event, add the year, like: look up the 1998 World Cup final.",
    "dates": "AATA cannot look up current test dates or deadlines yet. It looks things up on Wikipedia, which can be out of date, so please check the official website or ask your school.",
    "places": "AATA cannot look up places near you, opening hours, tickets or travel times yet. It only looks things up on Wikipedia, so please use a maps or booking website.",
    "videos": "AATA cannot find videos yet. It only looks things up on Wikipedia. To read about the topic instead, type \"look up\" and the topic.",
    "websites": "AATA cannot find websites, courses or practice tests yet. It only looks things up on Wikipedia. AATA can write practice questions itself: type \"quiz me on\" and the topic. If you already have a link, paste it and ask AATA to explain it.",
}


def lookup_limit(value: Any) -> str:
    """The LOOKUP_LIMIT_MESSAGES key for a request Wikipedia cannot answer, or "" when it may help."""
    text = js_trim(sub(r"\s+", " ", sub(r"[\u2018\u2019]", "'", str(value or "").lower())))
    text = sub(r"[\s.!?]+$", "", text)
    return next((kind for kind, matches, exception in LOOKUP_LIMIT_RULES if test(matches, text) and not (exception and test(exception, text))), "")

# ---- end of lookup limits

# ---- Free functions (AATA_Core.js) --------------------------------------------------------

def build_timer_route(seconds: float, title: str) -> Optional[Dict[str, Any]]:
    if not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or seconds < 1 or seconds > TIMER_MAX_SECONDS:
        return None
    return {
        "handledLocally": True,
        "type": "timer.start",
        "label": "Will run locally: Timer",
        "action": {"kind": "timer_start", "seconds": js_num(seconds), "title": title},
    }


def normalize_number_words(value: Any) -> str:
    out = js_lower(js_str(value))
    out = sub(r"\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -](one|two|three|four|five|six|seven|eight|nine)\b",
              lambda m: str(NUMBER_WORDS[m.group(1)] + NUMBER_WORDS[m.group(2)]), out)
    out = sub(r"\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b",
              lambda m: str(NUMBER_WORDS[m.group(0)]), out)
    out = sub(r"\bpomo\b", "pomodoro", out)
    out = sub(r"\bcalandar\b|\bcalender\b", "calendar", out)
    out = sub(r"\bstarr?t\b", "start", out)
    out = sub(r"\btiemr\b|\btimre\b|\btimr\b|\btmier\b|\btiimer\b", "timer", out)
    return js_trim(sub(r"\s+", " ", out))


def active_file_from_state(state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    sci = dict_or_empty(state.get("sci"))
    from_sci = sci.get("activeFile") or None
    from_root = state.get("activeFile") or None
    sci_list = sci.get("activeFiles") if isinstance(sci.get("activeFiles"), list) else []
    root_list = state.get("activeFiles") if isinstance(state.get("activeFiles"), list) else []

    def has_identity(item: Any) -> bool:
        return isinstance(item, dict) and truthy(item.get("fileId") or item.get("id") or item.get("fileName"))

    file = from_sci or from_root or next((f for f in sci_list if has_identity(f)), None) or next((f for f in root_list if has_identity(f)), None)
    if not file:
        return None
    file = dict(file) if isinstance(file, dict) else {}
    return {**file, "fileId": file.get("fileId") or file.get("id") or None, "fileName": file.get("fileName") or file.get("name") or "uploaded file"}


def file_study_scope_from_text(value: Any = "") -> Optional[Dict[str, Any]]:
    text = normalize_number_words(js_trim(js_str(value)))
    scope: Dict[str, Any] = {}
    pages = match(r"\b(?:pages?|pp\.?)\s*(\d{1,4})(?:\s*(?:-|to|through)\s*(?:pages?\s*)?(\d{1,4}))?", text, "i")
    if pages:
        first = int(pages.group(1))
        second = int(pages.group(2) or pages.group(1))
        scope["pageStart"] = min(first, second)
        scope["pageEnd"] = max(first, second)
    chapter = match(r"\bchapter\s+([a-z0-9]+(?:[.-][a-z0-9]+)*)", text, "i")
    if chapter:
        scope["chapter"] = chapter.group(1)
    section = match(r"\bsection\s+([a-z0-9]+(?:[.-][a-z0-9]+)*)", text, "i")
    if section:
        scope["section"] = section.group(1)
    topic = (match(r"^(?:quiz|test) me (?:specifically )?(?:on|about)\s+(.+?)[?.!]*$", text, "i")
             or match(r"^test my understanding of\s+(.+?)\s+from (?:this|the|my) (?:document|pdf|file|notes)[?.!]*$", text, "i")
             or match(r"^questions? about\s+(.+?)\s+in (?:this|the|my) (?:document|pdf|file|notes)[?.!]*$", text, "i")
             or match(r"^make (?:a )?(.+?) quiz using (?:this|the|my) (?:document|pdf|file|notes)[?.!]*$", text, "i")
             or match(r"^(?:summari[sz]e|give me (?:a )?summary of)\s+(.+?)\s+(?:from|in|according to)\s+(?:(?:this|the)\s+)?(?:document|pdf|file)[?.!]*$", text, "i"))
    generic_source = r"^(?:(?:this|that|it)(?:\s+(?:document|pdf|file|upload|notes?))?|(?:the|my|uploaded|active)\s+(?:document|pdf|file|upload|notes?)|what i (?:just )?read)$"
    if topic and not pages and not chapter and not section and not test(generic_source, js_trim(topic.group(1)), "i"):
        scope["topic"] = js_trim(topic.group(1))
    return scope or None


def recent_assistant_text(state: Dict[str, Any]) -> str:
    messages = state.get("recentMessages") if isinstance(state.get("recentMessages"), list) else state.get("history") if isinstance(state.get("history"), list) else []
    for item in reversed(messages):
        item = dict_or_empty(item)
        role = js_lower(js_str(item.get("role")))
        if role == "assistant" and js_trim(js_str(item.get("content") or item.get("text"))):
            return js_trim(js_str(item.get("content") or item.get("text")))
    return ""


def active_tasks_from_state(state: Dict[str, Any]) -> List[Dict[str, Any]]:
    tasks_value = state.get("tasks")
    direct = tasks_value if isinstance(tasks_value, list) else dict_or_empty(tasks_value).get("tasks")
    sci_tasks = dict_or_empty(state.get("sci")).get("tasks")
    tasks = direct if isinstance(direct, list) else sci_tasks if isinstance(sci_tasks, list) else []
    return [task for task in tasks if task and js_lower(js_str(dict_or_empty(task).get("status"))) not in {"completed", "archived", "deleted"}]


def task_matches_topic(task: Dict[str, Any], topic: str) -> bool:
    task = dict_or_empty(task)
    haystack = js_lower(f"{js_str(task.get('title'))} {js_str(task.get('subject'))} {js_str(task.get('tags'))}")
    needle = js_trim(js_lower(js_str(topic)))
    if not needle:
        return False
    if needle in haystack:
        return True
    ignored = {"the", "my", "task", "item", "work"}
    terms = [term for term in js_split_ws(needle) if len(term) > 2 and term not in ignored]
    return len(terms) > 0 and all(term in haystack for term in terms)


def extract_suggested_task_from_context(state: Dict[str, Any]) -> str:
    recent = recent_assistant_text(state)
    if not recent:
        return ""
    quoted = match(r"[\"']([^\"'\n]{3,160})[\"']", recent)
    if quoted:
        return js_trim(quoted.group(1))
    suggestion = match(r"(?:suggest|recommend)(?:ed|s|ing)?(?:\s+(?:that you|you|adding|to))?\s+([^\n.!?]{3,160})", recent, "i")
    return sub(r"^(?:should|could)\s+", "", js_trim(suggestion.group(1)), "i", 1) if suggestion else ""


def math_expression_from_context(state: Dict[str, Any]) -> str:
    recent = recent_assistant_text(state)
    if not recent:
        return ""
    matches = list(rx(r"(?:^|[\s`(])(?:y|f\s*\(\s*x\s*\))\s*=\s*([^\n,;!?`]{1,120})", "i").finditer(recent))
    if not matches:
        return ""
    return js_trim(sub(r"[.)]+$", "", js_str(matches[-1].group(1))))


def normalize_widget_open_target(value: Any = "") -> str:
    text = js_lower(js_str(value))
    text = sub(r"\baata\b", "", text)
    text = sub(r"\bwidget\b", "", text)
    text = sub(r"\bpanel\b", "", text)
    return js_trim(sub(r"\s+", " ", text))


def clean_graph_widget_expression(value: Any = "") -> str:
    clean = sub(r"^(graph|plot|draw|visualize)\s+", "", js_str(value), "i", 1)
    clean = sub(r"^(it|this|that)$", "", clean, "i", 1)
    return js_trim(sub(r"\s+", " ", clean))


def normalize_widget_command_size(value: Any = "standard") -> str:
    text = js_str(value)
    if test(r"^(compact|small|smaller)$", text):
        return "compact"
    if test(r"^(expanded|large|larger|big|bigger)$", text):
        return "expanded"
    return "standard"


def widget_lifecycle_effect(action_kind: str, action_params: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    effects = {
        "widgets_clear": "closed", "widgets_minimize": "minimized", "widgets_restore": "visible",
        "widgets_move": "left" if action_params.get("side") == "left" else "right",
        "widget_close_type": "closed", "widget_minimize_type": "minimized", "widget_restore_type": "visible",
        "widget_pin_type": "pinned", "widget_unpin_type": "unpinned",
        "widget_move_type": "left" if action_params.get("side") == "left" else "right",
        "widgets_resize": action_params.get("size") or "standard", "widget_resize_type": action_params.get("size") or "standard",
        "widget_reorder_type": action_params.get("direction") or "up", "widget_focus_type": "active", "multi_action": "completed",
    }
    if not effects.get(action_kind):
        return None
    return {
        "operation": action_kind,
        "widgetType": action_params.get("widgetType") or ("__all__" if action_kind.startswith("widgets_") else None),
        "widgetId": action_params.get("widgetId") or None,
        "expectedState": effects[action_kind],
    }


def widget_context_has_target(widget_context: Any, widget_type: str = "", widget_id: Any = "") -> bool:
    context = dict_or_empty(widget_context)
    widgets = context.get("widgetIndex") if isinstance(context.get("widgetIndex"), list) else context.get("widgets") if isinstance(context.get("widgets"), list) else []
    widgets = [dict_or_empty(widget) for widget in widgets]
    if widget_type == "__all__":
        return len(widgets) > 0
    if widget_id:
        return any(widget.get("id") == widget_id for widget in widgets)
    if widget_type == "__active__":
        return truthy(dict_or_empty(context.get("activeWidget")).get("id"))
    types = WIDGET_CONTROL_TYPE_GROUPS.get(widget_type) or [widget_type]
    return any(widget.get("type") in types for widget in widgets)


def tic_missing_widget(route: Dict[str, Any], state: Dict[str, Any]) -> bool:
    """The one TIC `missing` entry a SAFE_MULTI_ACTIONS route can carry (buildTIC)."""
    action = route.get("action")
    kind = action.get("kind") or "local" if isinstance(action, dict) else action if isinstance(action, str) else ("local" if route.get("handledLocally") else "ai_request")
    params = dict(action) if isinstance(action, dict) else {}
    effect = widget_lifecycle_effect(kind, params)
    return bool(effect and effect.get("widgetType") and not widget_context_has_target(state.get("widgetContext"), effect["widgetType"], effect.get("widgetId")))


def route_category(route_type: str = "") -> str:
    t = route_type
    if t == "standby.open": return "local.standby"
    if t == "clarification.required": return "ambiguous"
    if t == "live_data.required": return "live_data.required"
    if t.startswith("web."): return t
    if t.startswith("file."): return "file.workspace"
    if t == "research.deep": return "research.deep"
    if t.startswith("weather."): return "web.weather"
    if t == "study.request": return "study.explain"
    if t.startswith("study."): return t
    if t.startswith("sci."): return t
    if t == "inputs.history": return "local.input_history"
    if t == "graph.open": return "local.graph"
    if t == "globe.open": return "local.globe"
    if t == "graphs.analytics": return "local.template_graphs"
    if t == "claim.verify": return "local.claim_verify"
    if t == "comparison.open": return "local.comparison"
    if t == "planning.request": return "query.deep"
    if t.startswith("timer."): return "local.timer"
    if t.startswith("pomodoro."): return "local.focus.start"
    if t.startswith("calendar."): return "local.calendar.open"
    if t == "task.add": return "local.task.add"
    if t == "task.done": return "local.task.complete"
    if t == "task.delete": return "local.task.delete"
    if t.startswith("task.") or t.startswith("tasks."): return "local.task.list"
    if t.startswith("memory."): return "system.memory"
    if t == "focus.pause": return "local.focus.pause"
    if t == "focus.resume": return "local.focus.resume"
    if t.startswith("focus."): return "local.focus.start"
    if t.startswith("widget.") or t.startswith("widgets."): return "widget.command"
    if t == "stats.open": return "system.status"
    if t.startswith("settings."): return "system.settings"
    if t == "agent.vera": return "query.deep"
    if t.startswith("agent."): return "query.simple"
    if t == "slash.unknown": return "unknown"
    return "local.command"


def route_target_for(route: Dict[str, Any], intent: Optional[Dict[str, Any]] = None) -> str:
    t = js_str(route.get("type"))
    category = js_str((intent or {}).get("category")) or route_category(t)
    action = route.get("action")
    kind = js_str(action.get("kind")) if isinstance(action, dict) else ""
    handled = truthy(route.get("handledLocally"))
    if t == "clarification.required" or category == "ambiguous": return "CLARIFICATION"
    if kind == "web_required" or t == "live_data.required": return "WEB_REQUEST"
    if t.startswith("browser.") or category.startswith("browser."): return "BROWSER_ACTION"
    if t == "code.review" or category == "code.review": return "CODE_ACTION"
    if t == "web.weather" or category == "web.weather": return "WEATHER_REQUEST"
    if t.startswith("sci.") or category.startswith("sci."): return "WIDGET_RENDER"
    if t.startswith("study.") or category.startswith("study."): return "FOCUS_SESSION" if t == "study.lockin" else "WIDGET_RENDER"
    if t.startswith("web.") or category.startswith("web."): return "WIDGET_RENDER"
    if kind.startswith("timer") or t.startswith("timer.") or t.startswith("pomodoro.") or t.startswith("focus."): return "FOCUS_SESSION"
    if kind.startswith("task") or t.startswith("task") or t.startswith("tasks."): return "TASK_ACTION"
    if kind == "file_upload" or t.startswith("file."): return "FILE_ACTION"
    if kind == "memory_create": return "MEMORY_ACTION"
    if kind.startswith("memory"): return "MEMORY_CANDIDATE"
    if t.startswith("widget.") or t.startswith("widgets."): return "LOCAL_ACTION"
    if kind in {"diagnostics_open", "input_history_open"} or t.startswith("diagnostics.") or t == "inputs.history": return "CARD_RENDER"
    if kind == "graph_open" or t == "graph.open": return "WIDGET_RENDER"
    if kind == "globe_open" or t == "globe.open" or category == "local.globe": return "WIDGET_RENDER"
    if kind in {"template_graphs_open", "claim_verify_open", "comparison_open"} or t in {"graphs.analytics", "claim.verify", "comparison.open"}: return "WIDGET_RENDER"
    if kind in {"derivative_concept", "file_diagnostic_quiz", "file_quiz", "file_perfection_selector", "priority_focus", "strict_day_plan"}: return "WIDGET_RENDER"
    agent_mode = route.get("agentMode")
    if not handled and route.get("agentOverride") and agent_mode == "sage_only": return "SAGE_RESPONSE"
    if not handled and route.get("agentOverride") and agent_mode in {"vera_only", "peer_review"}: return "VERA_RESPONSE"
    if not handled and (agent_mode in {"vera_only", "peer_review"} or "research" in t): return "VERA_RESPONSE"
    if not handled: return "SAGE_RESPONSE"
    return "LOCAL_ACTION"


def route_to_intent(route: Dict[str, Any]) -> Dict[str, Any]:
    category = route_category(js_str(route.get("type")))
    return {"category": category, "subtype": route.get("type") or "route"}


def clean_location_entity(value: Any = "") -> str:
    text = sub(r"\b(?:located|found)\??$", "", js_str(value), "i", 1)
    text = sub(r"^(?:the\s+)(?=(?:city|country|state|region|continent)\s+of\b)", "", text, "i", 1)
    text = sub(r"^(?:city|country|state|region|continent)\s+of\s+", "", text, "i", 1)
    text = sub(r"[?.!]+$", "", text)
    return js_trim(sub(r"\s+", " ", text))[:160]


def extract_globe_command(value: Any = "") -> Optional[str]:
    text = js_trim(js_str(value))
    if test(r"^(?:open|show|launch|display|pull up|bring up|use)?\s*(?:the\s+|an?\s+)?(?:interactive\s+)?(?:world\s+)?(?:globe|map)(?:\s+widget)?[?.!]*$", text, "i"):
        return ""
    found = match(r"^(?:show|locate|display|find|open|point to)\s+(.+?)\s+(?:on|in)\s+(?:the\s+)?(?:globe|world map|map)[?.!]*$", text, "i")
    return clean_location_entity(found.group(1)) if found else None


def extract_location_entity(value: Any = "") -> str:
    text = sub(r"[?.!]+$", "", js_trim(js_str(value)))
    patterns = [
        r"^(?:where\s+(?:exactly\s+)?is|where's|locate|show\s+me\s+where)\s+(.+)$",
        r"^(?:give\s+me|tell\s+me|show\s+me)\s+(?:some\s+)?facts?\s+about\s+(.+)$",
        r"^(?:what\s+is|what's)\s+(.+?)\s+(?:best\s+)?(?:known|famous)\s+for$",
        r"^(?:what|which)\s+(?:country|continent|state|province|region|city)\s+is\s+(.+?)\s+in$",
        r"^(?:what\s+is|what's)\s+the\s+(?:population|capital|location)\s+of\s+(.+)$",
        r"^(?:tell\s+me\s+about)\s+(?:the\s+)?(?:city|country|state|region|continent)\s+(?:of\s+)?(.+)$",
    ]
    for pattern in patterns:
        found = match(pattern, text, "i")
        if found:
            return clean_location_entity(found.group(1))
    return ""


def strip_wake_address_prefix(value: Any) -> str:
    text = js_trim(js_str(value))
    if test(r"^(aata|hey\s+aata|yo\s+aata|ok\s+aata|okay\s+aata)$", text, "i"):
        return ""
    return js_trim(sub(r"^(?:(?:hey|yo|ok|okay)\s+)?aata(?:\s*[,:\-]\s*|\s+)", "", text, "i", 1))


def extract_agent_override(value: Any = "") -> Optional[Dict[str, str]]:
    found = match(r"^@(sage|vera|both|peer)\b[\s,:-]*(.*)$", js_trim(js_str(value)), "i")
    if not found:
        return None
    name = js_lower(found.group(1))
    mode = "sage_only" if name == "sage" else "vera_only" if name == "vera" else "peer_review"
    return {"mode": mode, "input": js_trim(found.group(2))}


def score_task_complexity(value: Any = "", intent: Optional[Dict[str, Any]] = None, state: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    state = state or {}
    text = js_trim(js_str(value))
    normalized = sub(r"\s+", " ", js_lower(text))
    word_count = len([part for part in js_split_ws(text) if part])
    score = 0.08
    category = js_str((intent or {}).get("category"))
    if test(r"\b(analy[sz]e|compare|design|architect|implications?|tradeoffs?|evaluate|develop|argue|nuanced|derive|prove|debug|audit|review)\b", normalized): score += 0.3
    if test(r"\b(security|vulnerabilit|database schema|system design|historical context|philosoph|theorem|optimization)\b", normalized): score += 0.18
    if test(r"\b(given|across|while also|constraints?|proper error handling|step by step|multiple|pros and cons)\b", normalized): score += 0.16
    if category.startswith("study.") or (category == "query.deep" and test(r"\b(study|teach|quiz|lesson|master)\b", normalized)): score += 0.24
    if test(r"\b(write|build|implement|refactor|create)\b.*\b(code|function|program|app|schema|api|algorithm)\b", normalized): score += 0.34
    if word_count >= 30: score += 0.14
    if word_count >= 90: score += 0.18

    def word_total(file: Any) -> float:
        value = dict_or_empty(file).get("textWordCount")
        return value if isinstance(value, (int, float)) and not isinstance(value, bool) else -math.inf

    if word_total(dict_or_empty(state.get("sci")).get("activeFile")) > 1200 or word_total(state.get("activeFile")) > 1200: score += 0.1
    if word_count <= 16 and test(r"^(what is|what are|define|translate|how do i|how to|what'?s|who is|when is|where is)\b", normalized) and not test(r"\b(analy[sz]e|compare|implications?|tradeoffs?|security|design)\b", normalized):
        score -= 0.22
    score = min(max(score, 0), 1)
    return {"score": score, "recommendedMode": "vera_only" if score >= 0.38 else "sage_only", "wordCount": word_count}


def select_agent_mode(value: Any = "", intent: Optional[Dict[str, Any]] = None, state: Optional[Dict[str, Any]] = None) -> str:
    configured = js_str((state or {}).get("agentMode")) or "automatic"
    if configured in {"sage_only", "vera_only", "peer_review"}:
        return configured
    return score_task_complexity(value, intent, state)["recommendedMode"]


def build_academic_intent(text: Any) -> Dict[str, Any]:
    value = js_lower(js_str(text))
    intent: Dict[str, Any] = {
        "domain": "", "subject": "",
        "taskType": "academic_resource" if p_test(ACADEMIC_RESOURCE_CONTEXT_PATTERN, value) or p_test(RESOURCE_REQUEST_PATTERN, value) else "",
        "constraints": [], "purpose": "",
    }
    if test(r"\bfree\b", value): intent["constraints"].append("free")
    if test(r"\bofficial\b|\bcollege board\b", value): intent["constraints"].append("official")
    if test(r"\bsat\b", value): intent["domain"] = "SAT prep"
    elif test(r"\bact\b", value): intent["domain"] = "ACT prep"
    elif test(r"\bpsat\b", value): intent["domain"] = "PSAT prep"
    elif test(r"\bap\s*csa\b", value): intent["domain"] = "AP CSA"
    elif test(r"\bap\b", value): intent["domain"] = "AP/Classwork"
    sat = intent["domain"].startswith("SAT")
    if test(r"\bsat\s+math\b|\bmath\b", value) and sat: intent["subject"] = "SAT math"
    if test(r"\b(reading|english)\b", value) and sat: intent["subject"] = "SAT reading"
    if test(r"\bwriting\b", value) and sat: intent["subject"] = "SAT writing"
    if test(r"\bpractice\b|\bquestions?\b", value): intent["purpose"] = "practice questions"
    if test(r"\blearn|study\b", value): intent["purpose"] = "learning SAT material" if sat else "learning material"
    return intent


def apply_academic_follow_up(intent: Dict[str, Any], follow_up: Any) -> None:
    value = js_lower(js_str(follow_up))
    sat = intent["domain"].startswith("SAT")
    if test(r"\bfree\b", value) and "free" not in intent["constraints"]: intent["constraints"].append("free")
    if test(r"\bofficial\b", value) and "official" not in intent["constraints"]: intent["constraints"].append("official")
    if test(r"\bmath\b", value) and sat: intent["subject"] = "SAT math"
    if test(r"\breading|english\b", value) and sat: intent["subject"] = "SAT reading"
    if test(r"\bwriting\b", value) and sat: intent["subject"] = "SAT writing"
    if test(r"\bpractice\b", value): intent["purpose"] = "practice questions"
    if test(r"\blearn|study\b", value): intent["purpose"] = "learning SAT material" if sat else "learning material"


def academic_intent_to_query(intent: Dict[str, Any]) -> str:
    base = intent["subject"] or intent["domain"]
    if not base:
        return ""
    parts = list(dict.fromkeys(intent["constraints"]))
    parts.append(base)
    parts.append("resources")
    if intent["purpose"]:
        parts.append(f"for {intent['purpose']}")
    return js_trim(sub(r"\s+", " ", " ".join(parts)))


def merge_follow_up_query(previous_query: Any, follow_up: Any) -> str:
    previous = js_trim(sub(r"[?.!]+$", "", js_str(previous_query)))
    extra = js_trim(sub(r"[?.!]+$", "", js_str(follow_up)))
    if not extra or test(r"^(yes|yeah|yep|that|do that|do it)$", extra, "i"):
        return previous
    academic = build_academic_intent(previous)
    if academic["domain"] or academic["subject"] or academic["taskType"] == "academic_resource":
        apply_academic_follow_up(academic, extra)
        query = academic_intent_to_query(academic)
        if query:
            return query
    if test(r"^to\s+", extra, "i"):
        return f"{previous} {extra}"
    return f"{previous} for {extra}"


def tool_mode_for_web_intent(category: str = "") -> str:
    return {"web.weather": "weather", "web.news": "web_news", "web.stocks": "web_stocks", "web.sports": "web_sports", "web.research": "research"}.get(category, "web_search")


def clean_study_topic(text: Any, prefix_pattern: str) -> str:
    return js_trim(sub(r"\s+", " ", sub(prefix_pattern, "", js_str(text), "i", 1))) or "this topic"


# ---- The router ---------------------------------------------------------------------------

def _intent(category: str, subtype: str, confidence: float, params: Optional[Dict[str, Any]] = None, requires_ai: bool = False, requires_web: bool = False) -> Dict[str, Any]:
    return {"category": category, "subtype": subtype, "confidence": confidence, "params": params or {}, "requiresAI": requires_ai, "requiresWeb": requires_web}


# How students talk about their work. AATA_Core.js has the same rules under the same names.
WORK_LIST = (r"^(?:(?:finish|complete|do|write|read|email|e-mail|call|text|submit|turn in|hand in|print|pack|buy|return|sign|clean|bring|send|revise|proofread|edit|memori[sz]e|register|apply|pay|pick up|drop off|fill out|fill in|watch|reply to|respond to|sign up|charge|wash|fold|feed|walk|mail|order|renew|update|prepare|practi[cs]e)\b|[^,;\n\r]{0,60}\b(?:(?:homework|hw|essays?|worksheets?|labs?|projects?|reports?|readings?|packets?|assignments?|presentations?|chapters?|problem sets?|flashcards|outlines?|drafts?|chores?|papers?)|(?:laundry|dishes|groceries|quiz|test|exam|questions?|problems?|pages?|notes|book|math|science|english|history|chem(?:istry)?|bio(?:logy)?|physics|spanish|french|algebra|geometry|calc(?:ulus)?))\b)", "i")
NOT_A_WORK_LIST = (r"^(?:done|finished|due|too|not|so|very|really|always|never|about|hard|easy|boring)\b|\b(?:than|because|but|can (?:you|we|i)|help me|how|why|what)\b", "i")
NOT_WORK_TO_DO = (r"\b(?:complete|finish|do|write) (?:the|this|a) (?:square|sentence|equation|pattern|sequence|reaction|table of values|phrase|analogy|quote|lyrics?)\b|[=^]|\d\s*[+*]\s*\d|\b\d*[a-z]\s*[+*]\s*\d|\b\d*[a-z]\s+-\s+\d", "i")
ASKS_FOR_HELP = (r"\b(?:help|how|why|explain|teach|show me|tell me|you|but|if|because|sure|sense|better|faster|less|more)\b|[?]", "i")
ALL_TASKS = (r"^(?:please )?(?:delete|remove|clear|erase|wipe|get rid of) (?:all(?: of)?(?: (?:my|the))?|my|the|everything (?:on|from|in) (?:my|the)) (?:open |current |remaining )?(?:tasks|to-?dos|to-?do list|task list|list)$", "")
UNDO_LAST = (r"^(?:please |oops |wait )*undo(?: (?:that|it|this|(?:the |my )?last(?: (?:one|thing|change|action))?))?(?: please)?$|^(?:put|bring|change) (?:it|that) back$", "")
LEFT_TO_DO = (r"^what (?:tasks|homework|work|assignments|to-?dos) (?:do i|have i) (?:still )?(?:have|got|need)(?: left)?(?: to (?:do|finish))?(?: left)?$|^what (?:else )?do i (?:still )?(?:have|need) (?:left|left to (?:do|finish)|to (?:do|finish))$|^what(?:'s| is) (?:left |still )?(?:on|left on) my (?:list|to-?do list|task list)$|^do i (?:still )?have (?:any )?(?:more )?(?:homework|tasks|work|assignments)(?: left| to do| left to do)?$|^what (?:have i not|haven'?t i) (?:done|finished)(?: yet)?$|^how many tasks do i (?:still )?have(?: left)?$", "")
DUE_ON = (r"^(?:(?:show|list|see) )?(?:me )?(?:my |the )?(?:tasks|to-?dos|homework|assignments)(?: (?:for|due|due on|on))? (today|tonight|tomorrow|this week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))$|^(?:what|which) (?:tasks|homework|assignments) (?:do i have|are|is)(?: (?:for|due|due on|on))? (today|tonight|tomorrow|this week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))$|^do i have (?:any )?(?:tasks|homework|assignments)(?: (?:for|due|due on|on))? (today|tonight|tomorrow|this week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))$", "")
SHIFT_DATE = (r"^(?:push|move|shift|bump|postpone|delay|reschedule)\s+(?:back\s+)?(.{2,80}?)\s+(?:(back|forward|up|ahead|out)\s+)?(?:by\s+)?(a|an|1?\d?\d)\s+(day|week)s?(?:\s+(later|earlier|sooner|back|forward|ahead))?$", "")
UNKNOWN_WORK = (r"^(?:please )?(?:delete|remove|get rid of) (?:the |my )?((?:\S+ ){0,4}(?:homework|hw|essays?|worksheets?|labs?|projects?|reports?|readings?|packets?|assignments?|presentations?|chapters?|problem sets?|flashcards|outlines?|drafts?|chores?|papers?)(?: \S+)?)$", "i")
NOT_ABOUT_TASKS = (r"\b(?:tasks?|to-?dos?|about|from|in|of|on|word|words|sentence|sentences|paragraph|paragraphs|comma|line|lines|title|heading|this|that|these|those|file|files|folder|document|documents|pdf|chat|memory|widget|card|title)\b", "i")
TEST_DAY = (r"^(?:(?:so|ok|okay|and|also|oh|ugh|omg) )*(?:i (?:think|guess) )?(?:(?:i|we)(?:['\u2019]ve| have)?(?: got| also have| also)?|there(?:['\u2019]s| is)) (?:a |an |another |my |our |the |this |some )?((?:.{1,60} )?(?:quiz|quizzes|midterms?|finals?)(?! (?:question|thing|draft|project|version|answer)).*)$", "i")
TEST_IS = (r"^(?:my|our|the) ((?:.{1,60} )?(?:quiz|midterm|final|finals|exam|test)) (?:is|are) (?:now )?(?:on )?(.+)$", "i")
WORK_VERB = r"(?:finish|complete|do|write|read|email|e-mail|call|text|submit|turn in|hand in|print|pack|buy|return|sign|clean|bring|send|revise|proofread|edit|memori[sz]e|register|apply|pay|pick up|drop off|fill out|fill in|watch|reply to|respond to|sign up|charge|wash|fold|feed|walk|mail|order|renew|update|prepare|practi[cs]e)"
I_HAVE_TO = r"^(?:and |ok(?:ay)? |so |also )?(?:i|we)(?:'ve| have)?\s+(?:still |also |just )?(?:need to|have to|got to|gotta|must)\s+"


# ---- Reading how students really type ------------------------------------------------------
# Short forms, common slips, "it", two plans in one sentence. The same lists and rules are in AATA_Core.js.
DAY_NAMES = {"mon": "monday", "tue": "tuesday", "tues": "tuesday", "wed": "wednesday", "weds": "wednesday", "thu": "thursday", "thur": "thursday", "thurs": "thursday", "fri": "friday", "sat": "saturday", "sun": "sunday"}
PLAIN_WORDS = [
    (r"’", "'"),
    (r"\b(?:tmrw|tmr|tmrrw|tmmrw|tmw|2moro|2mrw|2morrow|tomorow|tommorow|tommorrow|tomorrw|tomrrow|tomoro|tomorro)\b", "tomorrow"),
    (r"\b(?:2day|tdy|todya|tday)\b", "today"),
    (r"\b(?:2nite|2night|tonite|tnite)\b", "tonight"),
    (r"\b(?:munday|mondya|monady)\b", "monday"),
    (r"\b(?:tusday|teusday|tuesady|tuseday)\b", "tuesday"),
    (r"\b(?:wensday|wednsday|wendsday|wedensday|wednessday|wednesay)\b", "wednesday"),
    (r"\b(?:thrusday|thurday|thursdy|thurdsay|thirsday)\b", "thursday"),
    (r"\b(?:firday|fridy|frday|fryday)\b", "friday"),
    (r"\b(?:saterday|satuday|saturdy)\b", "saturday"),
    (r"\b(?:sundy|sunady)\b", "sunday"),
    (r"\bnxt\b", "next"),
    (r"\b(?:hmwrk|hmwk|hwk|homwork|homewrk|homeowrk|hoemwork|homewok|homewrok|hoomework|homeworkk|homwrok|homeowork)\b", "homework"),
    (r"\bmth\b", "math"),
    (r"\b(?:tst|tets|tset)\b", "test"),
    (r"\b(?:quizz|qiuz|quzi|qiz|quiiz)\b", "quiz"),
    (r"\b(?:esay|essya|esssay|eassy|eassay|essasy|easay)\b", "essay"),
    (r"\b(?:wrksheet|workseet|worksheeet|worksheat|workshet|worsheet|worskheet|wroksheet|worksehet)\b", "worksheet"),
    (r"\b(?:assigment|asignment|assignmet|assignemnt|assignmnt|assingment|assignement|asssignment)\b", "assignment"),
    (r"\b(?:projct|porject|proejct|projetc|prject|projcet)\b", "project"),
    (r"\b(?:reprot|reoprt|repotr|reprt|rpeort)\b", "report"),
    (r"(?:(?<=\blab )|(?<=\bbook )|(?<=\bscience )|(?<=\bhistory )|(?<=\bprogress ))repot\b", "report"),
    (r"\b(?:scince|sceince|sciene|scienc|sicence|sciecne|scinece|sience)\b", "science"),
    (r"\b(?:hisotry|histroy|histry|hsitory|hitsory|histoy|hisory)\b", "history"),
    (r"\b(?:spansh|spanihs|spainsh|spansih|spnaish)\b", "spanish"),
    (r"\b(?:chemsitry|chemisty|chemestry|chemitsry|chemisrty|chemistery)\b", "chemistry"),
    (r"\b(?:biolgy|bilogy|boilogy|biologoy)\b", "biology"),
    (r"\b(?:algerba|algbra|alegbra|aglebra|algabra)\b", "algebra"),
    (r"\b(?:geomtry|geometery|goemetry|gemoetry)\b", "geometry"),
    (r"\b(?:phsyics|physcis|phyiscs|pysics)\b", "physics"),
    (r"\b(?:calclus|caluclus|calculsu)\b", "calculus"),
    (r"\b(?:englsih|enlgish|engish|englih)\b", "english"),
    (r"\b(?:presentaion|presntation|persentation|presentatoin)\b", "presentation"),
    (r"\b(?:chpater|chaptr|chatper)\b", "chapter"),
    (r"\b(?:remeber|rember|rmember)\b", "remember"),
    (r"\b(?:remnd|remid|reming)\b(?= me\b)", "remind"),
    (r"\bim\b", "i'm"),
    (r"\bive\b", "i've"),
    (r"\bdidnt\b", "didn't"),
    (r"\bhavent\b", "haven't"),
    (r"\bdont\b", "don't"),
    (r"\bwhats\b", "what's"),
    (r"\bwhens\b", "when's"),
]
SHORT_DAY_ALWAYS = r"\b(tues|tue|weds|thurs|thur|thu|fri)\b\.?"
SHORT_DAY_AFTER = r"\b(by|on|due|du|next|this|until|till|til|before|after|to|last|every|and|or)\s+(mon|wed)\b\.?(?!-)"
SHORT_DAY_ENDS = r"\b(mon|wed)\b(?=\s*(?:$|[,.;!?]|\s(?:and|at|by|or|morning|afternoon|evening|night|\d)))"
SHORT_WEEKEND = r"\b([Dd]ue|[Bb]y|to|until|till|[Ee]very)(\s+(?:on|by|this|next))?\s+([Ss]at|[Ss]un)\b(?=\s*(?:$|[,.;!?]|\s(?:and|at|by|or|morning|afternoon|evening|night|\d)))"
SLIP_INSIDE = r"(\s)(finsh|finsih|fnish|finihs)\b"
# "hav a lab", "i ned to read". Small letters only where the word could be a name: "Ned to bring snacks" stays.
HAVE_SLIP = r"(^|[,.;!]\s+|\b(?:[Ii]|[Ww]e|[Aa]nd|[Aa]lso|[Ss]o)\s+)(?:[Hh](?:av|ve|aev|vae)|[Aa]hve)(?=\s)"
NEED_SLIP = r"(^|[,.;!]\s+|\b(?:[Ii]|[Ww]e|[Aa]nd|[Aa]lso|[Ss]o)\s+)(?:ned|[Nn]ede|[Nn]eeed|[Nn]edd)(?=\s+to\s)"
DU_IS_DUE = r"\b(?:du|deu)(?=\s+(?:(?:on|by)\s+)?(?:today|tonight|tomorrow|next|this|in\s+\d|the\s+\d|\d{1,2}\/\d|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\s\d))"
IT_IS = r"\b(it|that|this)(?:'s|s)\s+(?=(?:now |actually |all |already |just )*(?:due|done|finished|complete|completed)\b)"
HAS_DAY = (r"\b(?:(?:today|tonight|tomorrow|yesterday|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b|this (?:morning|afternoon|evening)\b|(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.? (?:the )?\d{1,2}(?:st|nd|rd|th)?\b(?!\s*(?:am|pm)\b)|\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\b|\d{4}-\d{1,2}-\d{1,2}\b|\d{1,2}\/\d{1,2}\b(?!\s+of\b)|in (?:an?|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3}) (?:days?|weeks?)\b(?! of\b)|(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3}) (?:days?|weeks?) from (?:now|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b|(?:the|on|due|by|until|till|to) (?:the )?\d{1,2}(?:st|nd|rd|th)\b(?=\s*(?:$|[,.;!?)]|(?:at|and|by|morning|afternoon|evening|night)\b|\d))|end of (?:the |this )?(?:day|month)\b)", "i")
VAGUE_DAY = (r"\b(?:(?:(?:early|late|sometime|some time) )?(?:next|this) (?:week|month)(?! of\b)|(?:(?:next|this|the|over the) )?weekend|(?:by )?(?:the )?end of (?:the |this |next )?week|(?:in|by|due|early|late|mid) (?:january|february|march|april|may|june|july|august|september|october|november|december)|(?:in )?a (?:few|couple(?: of)?) (?:of )?(?:days|weeks))\b", "i")
HAS_CLOCK = (r"\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b|\bat \d{1,2}\b|\b(?:noon|midnight)\b", "i")
LEAD_IN = (r"^(?:(?:actually|wait|no|nah|nope|oops|ok|okay|oh|hey|yo|hi|bro|bruh|dude|hmm|um|uh|sorry|please|pls|plz|alright|so|also|btw|nvm|never ?mind)[,.!\s]+)+(?=(?:move|reschedule|push|shift|bump|change|postpone|delay|delete|remove|cancel|call off|drop|scratch|get rid of|rename|mark|make (?:it|that|this|the|my)|set|finish|complete|check off|cross off|tick off|add|put|schedule|remind me|reopen|undo|i (?:just |already )?(?:finished|completed|turned in|submitted)|i'm done|done with|it is|that is|don't let me forget)\b)", "i")
NOTHING_SAVED = "I did not save anything. Tell me what and when, like: remind me to do math homework tomorrow 5pm"
PRONOUN = (r"^(?:it|this|that|them|these|those|both|this one|that one)$", "i")
SCHOOL_WORK = (r"\b(?:homework|hw|classwork|essays?|worksheets?|labs?|projects?|reports?|readings?|packets?|assignments?|presentations?|problem sets?|psets?|flashcards|outlines?|drafts?|papers?|chapters?|study guides?|posters?|permission slips?|(?:turn|hand) in|read(?= .+ by (?:mon|tues|wednes|thurs|fri|satur|sun|to|the \d|\d))|tests?|quiz|quizzes|exams?|midterms?|finals?(?! (?:question|thing|draft|project|version|answer|score|grade)))\b", "i")
ASKS_AATA = (r"^(?:(?:please|can you|could you|just|now)\s+)*(?:what|when|which|where|who|whose|why|how|if|is|are|am|do (?:i|you|we|they)|does|did|can|could|should|will|would|explain|describe|summari[sz]e|help|tell|teach|quiz me|test me|give me|show|find|search|look up|google|compare|contrast|analy[sz]e|define|translate|solve|generate|brainstorm|pretend|imagine|suggest|recommend|list|get me|make me|write me|let's|lets|think|thanks|thank|remember|forget|note)\b", "i")
WRITES_FOR_ME = (r"^(?:(?:please|can you|could you)\s+)*(?:write|make|create|draft|outline|plan|build|draw|design|prepare)\b", "i")
FEELS = (r"\b(?:i'm|i am|i feel|i felt|feeling|makes? me|made me|getting|been|so|really|super|kinda|very)\s+(?:(?:so|really|super|kinda|very|pretty|not|a bit|a little|just|already|too)\s+)*(?:nervous|worried|scared|stressed|stressing|anxious|excited|afraid|terrified|freaking|tired|sad|mad|upset|behind|cooked|screwed|dreading|overwhelmed|confused|lost|stuck|ready|bored|glad|happy|proud|hard|easy|boring|fun|annoying|unfair)\b|\bi (?:hate|love|like|dread|feel|wish|hope|wonder)\b|\b(?:nervous|worried|stressed|scared|anxious) (?:about|for)\b", "i")
PAST_TALK = (r"\b(?:was|were|went|yesterday|last (?:week|night|month|year|time|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?! (?:of|in)\b)|got (?:cancel+ed|back|moved)|sat the|took (?:a|the|my)|had (?:a|an|the|my)|failed|passed|aced|bombed|didn't|got an? [abcdf]\b|got [bcdf]\b|sucked)\b", "i")
TALK_AFTER = (r"^((?:(?:so|ok|okay|ugh|omg|well) )*(?:i|we)(?:'ve| have)?(?: got)? (?:a|an|my|another|the) .+?)[,.;!]*\s+(?:(?:and|but|so|cuz|because)\s+)?(?:(?:i'm|i am|i feel|it's|it is|that's) (?:(?:so|really|super|kinda|very|pretty|a bit|a little|just|already|too|gonna be|going to be)\s+)*(?:nervous|worried|scared|stressed|stressing|anxious|excited|afraid|terrified|freaking out|tired|sad|upset|cooked|screwed|dreading it|overwhelmed|hard|easy)|i (?:don't|do not|haven't|have not|didn't|did not|have no|can't|really|kinda|hate|forgot)\b)\b.*$", "i")
WANTS_HELP = (r".\b(?:can|could|will|would) (?:you|u|someone) (?:please |pls )?(?:help|explain|teach|quiz|show|tell)\b|\bhelp me\b|.\b(?:what|how) (?:should|do|can|would) i\b", "i")
PLAN_LEAD = (r"^(?:(?:and|also|then|so|ok|okay|oh|plus|please|reminder:?|remind me(?: to| about| of| that)?|i (?:think|guess|heard)|(?:i|we)(?:'ve|'ll)?|have|has|got|gotta|need|to|must|really|still|just|add|schedule|create|there(?:'s| is| are)?|my|the|a|an|another|some|that)\s+)+", "i")
NEED_TO = (r"^(?:(?:and|also|then|i|we|'ve|have|still|just)\s+)*(?:need to|have to|got to|gotta|must)\s+(?:study|finish|complete|do|write|read|email|call|submit|turn in|hand in|print|bring|send|revise|prepare|practi[cs]e|work on)\b", "i")
NOT_TWO_PLANS = (r"^(?:move|reschedule|push|shift|bump|change|postpone|delay|delete|remove|cancel|call off|drop|scratch|get rid of|rename|mark|make|set|finished|check|cross|tick|undo|reopen|tasks?|note|notes|i(?:'m| am) done|done|i (?:just |already )?(?:finished|completed|turned in|submitted)|put|take|start|focus|open|close)\b", "i")
WHEN_FIRST = (r"^((?:(?:on|at|by|in|next|this|the|an?|and|of|from|now|today|tonight|tomorrow|morning|afternoon|evening|night|noon|midnight|weeks?|days?|weekend|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)|\d{1,2}(?::\d{2})?\s?(?:am|pm|st|nd|rd|th)?|am|pm|\d{1,2}\/\d{1,2})\s+)+)(to|about|that|of)\s+(.+)$", "i")
NOT_NEW = (r"^(?:i|we|you|they|he|she)(?:'m| am| are| is|'re|'ve| have)? (?:do not|don't|didn't|did not|never|no|haven't|have not|got no|not)\b|^(?:no|nothing|nobody|none|not)\b|\b(?:isn't|aren't|wasn't|is not|are not|no longer|cancel+ed|called off|any ?more|not sure|unsure)\b|^(?:(?:i|we)(?:'ve| have)? )?(?:just |already |finally )*(?:finished|completed|turned in|submitted|handed in|did|done)\b|\b(?:moved|pushed|extended|postponed|delayed|rescheduled|got changed|changed (?:the|my|our))\b|^(?!(?:push|change|drop)\s+(?:and|&)\s+\w)(?:delete|remove|cancel|call off|drop(?! off)|scratch|get rid of|move|reschedule|push|postpone|delay|change|rename)\b|^(?:my|his|her|their|one of my) (?:\w+ )?(?:friends?|brother|sister|bro|sis|cousin|mom|mum|dad|roommate|classmates?|girlfriend|boyfriend|teammate|partner)(?: \w+)? (?:and (?:i|me) )?(?:has|have|had|needs?|got|is|says?|said|thinks?)\b|^(?:he|she|they)(?:'s| has| have)\b", "i")
EDITS_WRITING = (r"^(?:add|put|write|insert) (?:(?:an?|another|the|some|more|one|two|three|\d+) )*(?:\w+ )?(?:paragraphs?|sentences?|conclusion|intro|introduction|titles?|quotes?|citations?|details?|evidence|thesis|hook|transitions?|words?|examples?|sections?|lines?|headings?|counterarguments?|commas?|sources?|pages?) (?:to|in|into|onto|for) ", "i")
UNSURE = (r"^(?:i (?:think|guess|heard|believe)|maybe|probably|apparently)\b|\b(?:said|says|told (?:me|us)|might|maybe|probably)\b", "i")
SOMEBODY_SAID = (r"^(?:(?:(?:(?:my|our|the) )?(?:\S+ ){0,2}?(?:teacher|prof|professor|coach|counsell?or|friend|classmate)s?|they|he|she|someone|(?:mr|mrs|ms|dr)\.? \S+) (?:said|says|told (?:me|us)|thinks|announced|mentioned)(?: that)? |i (?:think|guess|heard|believe)(?: that)? |(?:maybe|probably|apparently|pretty sure)(?: that)?,? )", "i")
WHEN_IS = (r"^(?:do you know )?(?:when(?:'s| is| are)|(?:what|which) (?:day|date|time)(?:'s| is| are)|what(?:'s| is) the (?:due )?(?:day|date|time) (?:of|for)|when do i have) (?:(?:my|our|the|an?|that) )?(.{2,60}?)(?: (?:due|happening|again|at|on|scheduled|starting))*$", "i")
MATHS_TALK = (r"\b(?:factors?|terms|parenthes[ie]s|fractions?|sides|(?:each|both|other|left|right) side|denominators?|numerators?|exponents?|radicals?|brackets?|coefficients?|variables?|equations?|square root|decimals?)\b|[=^()]|\b\d*[a-z]\s*\/\s*\d|\b\d+[xyzn]\b", "i")
GOT_MOVED = (r"^(?:(?:so|oh|ok|btw|fyi|apparently),? )*(?:the |my |our )?(.{2,60}?) (?:was|were|got|is|are|has been|have been)(?: just| now)? (?:moved|pushed|changed|extended|postponed|delayed|rescheduled|shifted|bumped)(?: back| up| forward| out)?(?: from .{2,30}?)? (?:to|until|till) (.{2,40})$", "i")
SOMEBODY_MOVED = (r"^(?:(?:my|our|the) (?:\S+ ){0,2}?\S+|(?:\S+ )?(?:teacher|prof|professor|coach)|they|he|she|we|(?:mr|mrs|ms|dr)\.? \S+) (?:just |has |have )*(?:moved|pushed|changed|extended|postponed|delayed|rescheduled|shifted|bumped)(?: back)? (?:the |my |our )?(.{2,60}?)(?: back| up)? (?:to|until|till) (.{2,40})$", "i")
REAL_WORDS = (r"^(?:love|more|mode|chance|dark|park|bark|mask|marks|rush|bush|complex|canal)$", "")
# How long work takes: "takes 40 min", "~20 min". AATA_App.js keeps it as the task's minutes. Same pieces as in AATA_Core.js.
WEEKDAY = r"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)"
MONTH_WORD = r"(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)"
LENGTH_COUNT = r"(?:\d{1,3}(?:\.\d{1,2})?|half an?|a half|a couple(?: of)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|(?:twenty|thirty|forty)(?:[ -]five)?|fifty|sixty|ninety)"
LENGTH = LENGTH_COUNT + r"(?: and a half)?(?:\s*(?:-|\u2013|\bto\b|\bor\b)\s*" + LENGTH_COUNT + r")?[\s-]*(?:hours?|hrs?|minutes?|mins?)\b(?:\s+and a half\b|(?:\s+and)?\s+" + LENGTH_COUNT + r"[\s-]*(?:minutes?|mins?)\b|(?:(?<=hour)|(?<=hours)|(?<=hr)|(?<=hrs))(?:\s+and)?\s+(?:15|20|30|40|45|fifteen|twenty|thirty|forty(?:[ -]five)?)(?=\s*(?:$|[,.;!)]|due\b)))?"
LENGTH_SHORT = r"\d{1,3}(?:\.\d{1,2})?\s?(?:h(?:\d{1,2}m?\b|\b(?:\s\d{1,2}\s?m\b)?)|m\b)"
LENGTH_OPEN = r"(?:a few|several|some) (?:hours?|hrs?|minutes?|mins?)\b|a while\b|forever\b|all (?:day|night)\b|a long time\b"
LENGTH_ABOUT = r"(?:(?:about|around|roughly|approx(?:imately)?\.?|maybe|like|probably|only|just|at least|at most|up to|almost|over|under|~)\s*)*"
LENGTH_TAIL = r"(?:\s*(?:or so|ish|long|total|max|tops|each|or (?:more|less)|at (?:least|most)|i (?:think|guess)|probably|maybe|of (?:work|time)|(?:for|on) (?:it|this|that)|to (?:do|finish|complete|write)(?: (?:it|this|that))?)\b)*"
LENGTH_ENDS = r"(?=\s*(?:$|[,.;!)\]]|(?:due|by|on|for|and|then|but|until|at|next|this|today|tonight|tomorrow|" + WEEKDAY + r"|" + MONTH_WORD + r"|it|i|so|plus|also|in \d|\d{1,2}\/\d)\b))"
LENGTH_LEAD = r"(?:and|but|so|cause|cuz|which|that|this|these|those|they|it|we|i|(?:it|that|this|they|we|i)'?ll|(?:it|that|this)'?s|i'?m|we'?re|they'?re|(?:it|that|this|they|we|i)'?d|is|are|was|be|being|think|guess|bet|say|should|will|would|might|may|could|can|must|prob|probs|prolly|probably|maybe|perhaps|usually|normally|typically|generally|definitely|honestly|actually|really|still|also|only|just|always|gonna|gotta|(?:going|supposed|expected|likely|have|has) to)"
LENGTH_JOIN = r"(?:[\s,;.(\u2013-]+" + LENGTH_LEAD + r"\b(?!'))*"
TIMED_WORK = r"(?:maths?|science|history|english|spanish|french|chem(?:istry)?|bio(?:logy)?|physics|algebra|geometry|calc(?:ulus)?|homework|hw|classwork|essays?|worksheets?|labs?|reports?|readings?|packets?|assignments?|problem sets?|psets?|flashcards|outlines?|drafts?|(?:chapters?|ch\.?) \d+|(?:pages?|pgs?\.?|problems?) \d+(?:\s?-\s?\d+)?)"
WORK_LENGTHS = [
    r"()" + LENGTH_JOIN + r"[\s,;.(-]+" + LENGTH_ABOUT + r"(?:takes?|taking|took|needs?|requires?|lasts?|spend)\s+(?:(?:me|us)\s+)?" + LENGTH_ABOUT + r"(" + LENGTH + r"|" + LENGTH_SHORT + r"|" + LENGTH_OPEN + r")" + LENGTH_TAIL + LENGTH_ENDS + r"[)\]]?",
    r"()" + LENGTH_JOIN + r"[\s,;.(-]+(?:it'?s|it is|be)\s+" + LENGTH_ABOUT + r"(" + LENGTH + r"|" + LENGTH_SHORT + r")" + LENGTH_TAIL + LENGTH_ENDS + r"[)\]]?",
    r"()[\s,;(-]+(?:(?:is|it's)\s+)?" + LENGTH_ABOUT + r"(" + LENGTH + r") long\b" + LENGTH_ENDS + r"[)\]]?",
    r"()\s*[(\[]\s*(?:est(?:imate[ds]?)?(?: time)?:?\s*)?" + LENGTH_ABOUT + r"(" + LENGTH + r"|" + LENGTH_SHORT + r")" + LENGTH_TAIL + r"\s*[)\]]",
    r"()[\s,]*~\s*(" + LENGTH + r"|" + LENGTH_SHORT + r")" + LENGTH_TAIL + LENGTH_ENDS,
    r"()(?:\s*[,;]\s*|\.\s+|\s+[\u2013-]+\s+|\s+(?=est))(?:(?:and|i think|i guess|i'd say|est(?:imate[ds]?)?(?: time)?:?)\s+)*" + LENGTH_ABOUT + r"(" + LENGTH + r")" + LENGTH_TAIL + LENGTH_ENDS,
    r"(\b" + TIMED_WORK + r")\s+(?:for\s+)?" + LENGTH_ABOUT + r"(" + LENGTH + r")" + LENGTH_TAIL + LENGTH_ENDS,
    r"(\b(?:study|review|practi[cs]e|revise|cram|prep|work on)\b.*?\S)\s+for\s+" + LENGTH_ABOUT + r"(" + LENGTH + r")" + LENGTH_ENDS,
]
LENGTH_TOPIC = (r"\b(?:how|why|where|what|when|who|whom|whose|if|whether|because|that|which|said|says|told|thinks?|heard|hopes?)\b|:", "i")
TIMED_WORK_END = (r"\b(?:" + TIMED_WORK + r"|homeworks?|projects?|presentations?|papers?|posters?|study guides?|quiz(?:zes)?|tests?|exams?|tasks?)$", "i")
LENGTH_DAY_AFTER = (r"^\s*(?:$|[,.;!)\]]|(?:(?:and|but|so) )?(?:(?:it|that|this)(?:'?s| is)? |is |are )?due\b|(?:(?:due|by|on|for|until|at|next|this) )*(?:the \d|\d|today|tonight|tomorrow|" + WEEKDAY + r"|" + MONTH_WORD + r"|week\b|weekend\b|in \d))", "i")
LENGTH_HINT = (r"hour|hrs?\b|min|\d\s?[hm]|\b(?:while|forever|all (?:day|night)|long time)\b", "i")
# "History test next tuesday and move the thing": the plan is offered, and AATA asks about the rest.
NOT_CLEAR = (r"^(?!(?:things?|stuff|something|whatever)$)(?:(?:please|can you|could you|also|then|maybe|i (?:need|have|want) to)\s+)*(?:(?:move|reschedule|push|shift|bump|change|postpone|delay|delete|remove|cancel|call off|drop(?! off)|get rid of|rename|mark|undo|reopen)(?![\w-])\s*[^\s,.;!].*|(?:(?:do|finish|add|fix|put|get|send|bring|check|start|handle|sort out|deal with|work on|remember|remind me(?: about| to)?|idk(?: about)?|not sure about)\s+)?(?:(?:the|that|this|those|these|some|my|a|other|another|whole)\s+)*(?:[\w'-]+\s+)?(?:things?|thingy|stuff|something|whatever|other one)\b(?: (?:too|again|for|with|from|about|in|on)\b.*)?)$", "i")
NAMED_LIKE_COMMAND = (r"^(?:mark|drop|push|change|shift|bump)\s+(?!(?:the|my|that|this|it|them|those|these|all|off|back|up|down|out|due|" + TIMED_WORK + r")\b)(?!.*\b(?:to|until|till|as|back|done|finished|completed?)\b).*\bdue\b", "i")
PLAN_JOINS = (r"(\s*(?:[;\n\r]|,(?!\s*\d{4}\b)|\.(?=\s))\s*(?:(?:and|also|then|plus)\s+)*|\s+\+\s+|\s+(?:and|then|plus|also|&)\s+(?:(?:also|then)\s+)*)", "i")
OFFER_NOT = r"\b(?:help|you|your|because|cuz|if|than|why|how|what|when|who|which|where|should|could|would|not|no|don't|can't|won't|cancel+ed|about to|instead|ideas?|topics?|tips|examples?|questions?)\b"
SLIPPED_VERBS = ["change", "move", "delete", "finish", "finished", "rename", "remove", "cancel", "postpone", "reschedule", "complete", "completed", "push", "mark", "reopen"]


def plain_words(value: Any = "") -> str:
    """The sentence with short forms and common slips written out. A fixed list, never a guess."""
    out = js_str(value)
    for pattern, word in PLAIN_WORDS:
        out = sub(pattern, word, out, "i")
    out = sub(SHORT_DAY_ALWAYS, lambda m: DAY_NAMES[js_lower(m.group(1))], out, "i")
    out = sub(SHORT_DAY_AFTER, lambda m: f"{m.group(1)} {DAY_NAMES[js_lower(m.group(2))]}", out, "i")
    out = sub(SHORT_DAY_ENDS, lambda m: DAY_NAMES[js_lower(m.group(1))], out, "i")
    out = sub(SHORT_WEEKEND, lambda m: f"{m.group(1)}{m.group(2) or ''} {DAY_NAMES[js_lower(m.group(3))]}", out)
    out = sub(SLIP_INSIDE, lambda m: f"{m.group(1)}finish", out, "i")
    out = sub(HAVE_SLIP, lambda m: f"{m.group(1)}have", out)
    out = sub(NEED_SLIP, lambda m: f"{m.group(1)}need", out)
    out = sub(DU_IS_DUE, "due", out, "i")
    out = sub(r"\b(next|this|a|1|each)\s+wk\b", lambda m: f"{m.group(1)} week", out, "i")
    out = sub(r"\b(\d{1,2})\s+wks\b", lambda m: f"{m.group(1)} weeks", out, "i")
    return sub(IT_IS, lambda m: f"{m.group(1)} is ", out, "i")


def not_a_plan(text: str) -> bool:
    """Names work and a day, but asks or tells about it: "the test on friday was hard"."""
    return p_test(NOT_NEW, text) or p_test(EDITS_WRITING, text) or p_test(ASKS_AATA, text) or p_test(FEELS, text) or p_test(PAST_TALK, text) or p_test(WANTS_HELP, text) or (p_test(WRITES_FOR_ME, text) and test(r"\b(?:about|flash ?cards?|guide|outline|summary|notes|practice|questions|quiz me)\b", text, "i") and not test(r"\bdue\b", text, "i"))


def says_length(text: str, found: Any, rule: int) -> bool:
    """True when these words really say how long the work takes. Port of saysLength."""
    spoken = rule < 2
    before, lead = f"{text[:found.start()]}{found.group(1)}", found.group(0)[len(found.group(1)):]
    apart, start = test(r"^\s*[,;.([~\u2013-]", lead), sub(r"^[\s,;.(\u2013-]+", "", lead, count=1)
    if not test(r"\w", before):
        return False
    if spoken and not p_test(LENGTH_DAY_AFTER, text[found.end():]):
        return False
    parts = rx(r"[,;]|\.\s").split(before)
    part = sub(HAS_DAY[0] + "|" + VAGUE_DAY[0] + r"|\b(?:due )?soon\b", "\u0001", parts[-1], "i")
    part = sub(r"\s+(?:(?:at|by|around)\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?$|\s+(?:morning|afternoon|evening|night|noon|midnight)$", "", part, "i", 1)
    rest, day_before = js_trim(part.split("\u0001")[-1]), "\u0001" in part
    topic, work = p_test(LENGTH_TOPIC, rest), p_test(TIMED_WORK_END, rest)
    if day_before and not rest:
        return True
    if test(r"^(?:that|which)\b(?!')", start, "i"):
        return (apart or work) and not topic and not test(r"\b(?:on|about)\b", rest, "i")
    if apart:
        return True
    if topic:
        return False
    if rule == 2 and test(r"\b(?:on|about|of)\b", rest, "i"):
        return False
    if not spoken or work:
        return True
    return not day_before and len(parts) == 1 and not test(r"^(?:they|it|we|i|this|these|those)\b", start, "i")


def without_length(value: Any = "") -> str:
    """The words without "takes 40 min". Port of takeLength, which also reads the minutes."""
    source = js_str(value)
    text = source.replace("\u2019", "'")
    if len(source) <= 500 and p_test(LENGTH_HINT, source):
        for rule, pattern in enumerate(WORK_LENGTHS):
            for found in rx(pattern, "i").finditer(text):
                if not says_length(text, found, rule):
                    continue
                left = f"{text[:found.start()]}{found.group(1)} {text[found.end():]}"
                left = sub(r" (?=[,.;!])", "", sub(r"[ \t\u00a0]+", " ", left))
                left = sub(r"^[\s,;.]+|[\s,;-]+$", "", sub(r"([,;])(?:\s*[,.;])+", lambda m: m.group(1), left))
                if len(sub(PLAN_LEAD[0], "", left, "i", 1)) >= 2:
                    return left
    return source


def split_plans(source: Any = "") -> Optional[List[str]]:
    """The parts of "math test tomorrow and lab report by monday", or None when it is one plan."""
    text = js_trim(js_str(source))
    if len(text) > 300 or p_test(ASKS_AATA, text) or p_test(WRITES_FOR_ME, text) or test(r"\bevery\b|\?|[=^]", text, "i"):
        return None
    bits = rx(*PLAN_JOINS).split(text)
    if p_test(NOT_TWO_PLANS, text) and not p_test(NAMED_LIKE_COMMAND, bits[0]):
        return None

    def is_plan(part: str) -> bool:
        work = p_test(SCHOOL_WORK, part)
        return (work and not test(r"^\S+$", sub(PLAN_LEAD[0], "", part, "i", 1))) or p_test(NEED_TO, part) or (work and p_test(HAS_DAY, part))

    def own_day(part: str) -> bool:
        """"Essay due friday, math due monday": each has its own day, so "math" does not have to be a school word."""
        return test(r"\S \bdue\b", part, "i") and p_test(HAS_DAY, part)

    parts = [bits[0]]
    for at in range(2, len(bits), 2):
        if (is_plan(bits[at]) and is_plan(parts[-1])) or (own_day(bits[at]) and own_day(parts[-1])):
            parts.append(bits[at])
        else:
            parts[-1] += bits[at - 1] + bits[at]
    if len(parts) < 2 or len(parts) > 8 or not any(p_test(HAS_DAY, part) or p_test(VAGUE_DAY, part) for part in parts):
        return None
    if any(p_test(FEELS, part) or p_test(PAST_TALK, part) or p_test(ASKS_AATA, part) or (p_test(NOT_NEW, part) and not p_test(NAMED_LIKE_COMMAND, part)) or test(r"\b(?:help|you|if|because)\b", part, "i") for part in parts):
        return None
    cleaned = [sub(r"[,.;!\s]+$", "", sub(PLAN_LEAD[0], "", js_trim(part), "i", 1), count=1) for part in parts]
    return [part for part in cleaned if part]


def split_unclear(source: Any = "") -> Optional[Dict[str, Any]]:
    """The clear plan in "history test next tuesday and move the thing", and the rest. Port of splitUnclear."""
    text = js_trim(js_str(source))
    if len(text) > 300 or p_test(ASKS_AATA, text) or test(r"\bevery\b|\?|[=^]|\b(?:help|explain|why|how|what|when|if|because)\b", text, "i"):
        return None
    bits = rx(*PLAN_JOINS).split(text)

    def join(start: int, end: Optional[int] = None) -> str:
        return js_trim("".join(bits[start:end]))

    def dated(part: str) -> bool:
        return p_test(HAS_DAY, part) and (p_test(NAMED_LIKE_COMMAND, part) or (p_test(SCHOOL_WORK, part) and not p_test(NOT_TWO_PLANS, part)))

    def odd(part: str) -> bool:
        return p_test(NOT_CLEAR, part) and len(js_split_ws(part)) <= 12 and not dated(part)

    plan = rest = ""
    last = next((at for at in range(2, len(bits), 2) if odd(bits[at]) and not any(dated(bit) for bit in bits[at + 2::2])), 0)
    if last:
        plan, rest = join(0, last - 1), join(last)
    elif len(bits) > 2 and odd(bits[0]):
        after = next((at for at in range(2, len(bits), 2) if dated(bits[at])), 0)
        if after:
            plan, rest = join(after), join(0, after - 1)
    if not plan or not dated(plan) or not_a_plan(plan):
        return None
    single = sub(r"[,.;!\s]+$", "", sub(PLAN_LEAD[0], "", plan, "i", 1), count=1)
    parts = split_plans(plan) or ([single] if single else [])
    return {"parts": parts, "rest": sub(r"[,.;!\s]+$", "", rest, count=1)} if parts else None


def one_slip(typed: str, word: str) -> bool:
    """True when one letter is wrong, missing or extra, or two neighbours are swapped."""
    if typed == word or len(typed) < 4 or abs(len(typed) - len(word)) > 1:
        return False
    start = end = 0
    while start < len(typed) and start < len(word) and typed[start] == word[start]:
        start += 1
    while end < len(typed) - start and end < len(word) - start and typed[-1 - end] == word[-1 - end]:
        end += 1
    left, right = typed[start:len(typed) - end], word[start:len(word) - end]
    return (len(left) <= 1 and len(right) <= 1) or (len(left) == 2 and len(right) == 2 and left[0] == right[1] and left[1] == right[0])


def has_words(title: Any, wanted: Any) -> bool:
    """A name matches from the start of a word: "bio" is in "Biology lab", "it" is not in "Literature essay"."""
    def same(value: Any) -> str:
        return " " + re.sub(r"[\W_]+", " ", sub(r"\bhw\b", "homework", js_lower(js_str(value)))).strip()
    return len(same(wanted)) > 1 and same(wanted) in same(title)


def names_task(name: Any, state: Dict[str, Any], done: bool = False) -> bool:
    """True when a task on the student's list has these words in its name."""
    wanted = js_trim(sub(r"\s+task$", "", sub(r"^(?:the|my)\s+", "", js_lower(js_str(name)), count=1), count=1))
    if len(wanted) < 2 or p_test(PRONOUN, wanted):
        return False
    tasks = state.get("tasks") if isinstance(state.get("tasks"), list) else []
    if wanted.startswith("id:"):
        return any("id:" + js_lower(js_str(dict_or_empty(task).get("id"))) == wanted for task in tasks)
    for task in tasks:
        task = dict_or_empty(task)
        status = js_lower(js_str(task.get("status")))
        if (status == "completed" if done else status not in {"completed", "archived", "deleted"}) and has_words(task.get("title"), wanted):
            return True
    return False


def names_item(name: Any, state: Dict[str, Any]) -> bool:
    """The same for the calendar: true when a task or an event has these words in its name."""
    wanted = js_trim(sub(r"^(?:the|my)\s+", "", js_lower(js_str(name)), count=1))
    events = state.get("events") if isinstance(state.get("events"), list) else []
    return names_task(wanted, state) or (len(wanted) > 1 and not p_test(PRONOUN, wanted) and any(has_words(dict_or_empty(event).get("title"), wanted) for event in events))


def completes_open_task(text: str, state: Dict[str, Any]) -> bool:
    """"complete my google doc" finishes a task when an open task has that name."""
    found = match(r"^complete\s+(?:(?:the|my)\s+)?(.+)$", text)
    return bool(found) and any(
        isinstance(task, dict) and task.get("status") == "active" and found.group(1) in js_lower(js_str(task.get("title") or ""))
        for task in state.get("tasks") or []
    )


def last_read_page(text: str, state: Dict[str, Any]) -> str:
    url = state.get("lastPageUrl")
    if not url or active_file_from_state(state):
        return ""
    return str(url) if test(BROWSER_PAGE_RULE, text) or test(READ_PAGE_FOLLOW_UP_RULE, text) else ""


# "How long is left on my timer" is answered from the real timers. Every word has to be one of these.
TIMER_WORDS = r"^(?:how|much|many|long|longer|more|time|is|are|was|there|left|remaining|remains?|do|does|did|i|we|have|has|got|still|on|in|for|of|the|my|this|that|it|its|a|any|timers?|countdown|pomodoros?|focus|sessions?|mode|block|study|work|running|going|active|paused|stopped|over|done|finished|up|yet|now|right|currently|when|what|which|will|ends?|ended|finish|finishes|stops?|go|goes|went|off|rings?|expires?|please|pls|aata|hey|ok|okay|so|and|can|could|you|tell|me|show|check|see|status|minutes?|mins?|seconds?|secs?|hours?|until|till|before|to|at|all|both|current|else|not)$"
TIMER_NAME = r"\b(?:timers?|countdown|pomodoros?|focus|(?:study|work|focus|my|this|the) (?:session|block))\b"
TIMER_ASK = r"\bhow (?:much|many|long)\b.*\b(?:left|remaining|remains?|longer|more|until|till|to go)\b|\bhow long is (?:my|the) (?:\w+ )?timer$|\b(?:time|minutes|mins|seconds|secs) (?:is |are )?(?:left|remaining)\b|\b(?:is|are|did|has) (?:there )?(?:any |a )?(?:my |the |this |that |both |all )?(?:of )?(?:my )?(?:\w+ )?(?:timers?|countdown|pomodoros?|focus|session|block)(?: (?:session|mode|block|timer))?\b.*\b(?:running|going|on|active|paused|stopped|over|done|finished|up|ends?|ended|finish|stop|off|left)\b|\b(?:do|did) i (?:still )?have (?:a|any|my) (?:\w+ )?timers? (?:running|going|on|active|left)\b|\b(?:when|what time) (?:does|do|did|will|is|are)\b.*\b(?:ends?|finish|finishes|done|over|up|go|stop|ring|expire)\b|^(?:what|which|how many|any) timers?\b.*\b(?:running|going|on|active|left|have)\b|\btimers? status\b|\bstatus of (?:my|the) timers?\b|\bwhat is (?:left|remaining) (?:on|in|of) (?:my|the)\b|^(?:check|check on|see) (?:my|the) timers?$"
TIME_LEFT = r"^how (?:much (?:more )?time|long|many (?:more )?(?:minutes|mins)) (?:do i (?:still )?have |have i (?:still )?got |is |are )?(?:there )?(?:still )?(?:left|remaining)(?: now| right now)?$"


def asks_timer(value: str, state: Dict[str, Any]) -> bool:
    """A question about the student's own running timer. Port of asksTimer."""
    running = js_number({"n": state.get("activeTimers") or 0}, "n") > 0
    text = sub(r"\b(when|what|how|long|much|time|timer|session|it|that)'?s\b", lambda m: f"{m.group(1)} is", value.replace("\u2019", "'"))
    text = js_trim(sub(r"\s+", " ", sub(r"[?.!,]+", " ", sub(r"'ll\b", " will", text))))
    text = sub(r"^(?:(?:hey|ok|okay|so|and|please|pls|aata|can you|could you|tell me|do you know|check|show me|see)\s+)+(?=(?:how|when|what|which|if|is|are|did|do|any)\b)", "", text, count=1)
    text = sub(r"(?: (?:please|pls|now|right now|currently))+$", "", text, count=1)
    if len(text.split(" ")) > 14:
        return False
    if test(TIME_LEFT, text):
        return True
    words = sub(r"\b(?:my |the |this )?break\b", "my session", text) if running else text
    return test(TIMER_NAME, words) and test(TIMER_ASK, words) and all(test(TIMER_WORDS, word) for word in words.split(" "))


# "Whats the wether in chicago": read as the weather only where nothing else fits.
WEATHER_WORDS = [
    (r"^(?:wether|wheather|weater)(?=\s*[?.!]*$)", "weather"),
    (r"\b(?:weathr|waether|weahter|weatehr|wehater|weathre|weahther|weatherr)\b", "weather"),
    (r"\b(?:temprature|temperture|tempature|temperatur|tempreture|temparature|temprture|temperatue|tempertaure)\b", "temperature"),
    (r"\b(?:forcast|forecst|forcaste|forecats|foercast|forcats|forecase)\b", "forecast"),
    (r"\b(the |today's |tonight's |tomorrow's |current |local )(?:wether|wheather|wheter|whether|weater|wather)\b(?=\s*(?:$|[?.!,]|(?:like|in|for|at|today|tonight|tomorrow|now|right now|outside|this|on|going|gonna|looking|be|is|forecast|report)\b))", "$1weather"),
    (r"\b((?:what|how)(?:'?s| is| was|'?s it) )(?:wether|wheather|wheter|whether|weater|wather)\b(?=\s+(?:like|in|for|at|today|tonight|tomorrow|now|right now|outside|this|on|going|gonna|looking)\b)", "$1weather"),
    (r"^((?:(?:check|show(?: me)?|get(?: me)?|give me|look up|search|google|hows|whats|please|pls)\s+)*)(?:wether|wheather|wheter|whether|weater|wather)(?=(?:\s+(?:forecast|report|today|tonight|tomorrow|now|right now|outside|this (?:week|weekend|morning|afternoon|evening)))*(?:\s+(?:in|for|at)\s+(?!(?:.*\s)?(?:is|are|it|its|they|we|i|you|he|she|can|does|do|did|has|have|was|will|to|or|not|should|would|there)(?:\s|$))(?:[a-z.'-]+[\s,]*){1,5})?\s*[?.!]*$)(?!\s*[?.!]*$)", "$1weather"),
    (r"^((?!(?:i|i'm|im|idk|not|un|un?sure|know|tell|ask|asked|wonder|or|the|a|see|check|decide|say)\s)(?:(?!(?:sure|know|or|idk|tell|ask|see|me|decide|and|is|a|what|does)\s)[a-z.'-]+\s+){1,3})(?:wether|wheather|weater|wather)(?=(?:\s+(?:forecast|report|today|tonight|tomorrow|now|right now|this (?:week|weekend)))?\s*[?.!]*$)", "$1weather"),
]


# The student's own quiz results say which topics are weak. The AI cannot see them.
REVIEW_TOPICS = r"^(?:(?:please|pls|can you|could you|can we|let\'s|lets|i want to|i wanna|i need to|help me) )*(?:(?:start|begin|do) (?:a |my |the )?review(?: session)?|(?:review|go over|practi[cs]e|work on|study|drill|quiz me on|test me on) (?:all )?(?:of )?my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?)|review (?:my )?due topics|my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?))(?: (?:please|pls|now|again|with me))*$"
ASK_TOPICS = r"^(?:(?:please|pls|can you|could you) )*(?:(?:what|which) (?:are|is) (?:all )?(?:of )?my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?)|(?:what|which) (?:topics?|subjects?|areas?) (?:am i (?:bad|weak|worst|struggling) (?:at|in|on|with)|(?:should|do) i (?:need to )?review)|what am i (?:bad|weak|worst|struggling) (?:at|in|on|with)|(?:show|list|tell|give)(?: me)? my (?:own )?(?:weak(?:est|er)?|worst|due) (?:topics?|areas?|spots?|points?|subjects?|concepts?|parts?)|what should i review)(?: (?:please|pls|now|next|today|right now))*$"


def topics_route(value: str) -> Optional[Dict[str, Any]]:
    """Reviewing or listing the weak topics from the quizzes. Port of topicsRoute."""
    text = sub(r"\bwhats\b|\bwhat's\b", "what is", value.replace("\u2019", "'")).replace(",", "")
    listed = test(ASK_TOPICS, text)
    if not listed and not test(REVIEW_TOPICS, text):
        return None
    return {"handledLocally": True, "type": "study.topics", "label": "Will list your topics to review" if listed else "Will start your review", "action": {"kind": "review_topics", "list": listed}}


SCIENCE_HEAT = r"\btemperatures? (?:of|on|in|inside|at|for|does|do|is|makes?|will)\b (?:(?:the|a|an|its|surface|centre|center|core|inside|boiling|melting|freezing|liquid|solid|hot|cold|warm|pure|dry|human|normal|of|average|earth's) )*(?:sun|stars?|moon|mars|venus|mercury|jupiter|saturn|uranus|neptune|pluto|planets?|earth|core|mantle|space|universe|water|ice|steam|lava|magma|fire|flames?|oven|fridge|freezer|body|blood|metals?|iron|steel|copper|lead|glass|nitrogen|oxygen|hydrogen|helium|gas(?:es)?|liquids?|solids?|substance|reactions?|enzymes?|proteins?|solution|object|system)\b|\btemperatures? (?:and|affects?|effects?|changes?|increases?|rises?|scales?|vs|versus)\b|\b(?:affects?|effects? of|define|absolute|kelvin|boiling|melting|freezing|room|body|kinetic|critical) (?:\w+ )?temperatures?\b|\bwhat temperatures? (?:does|do|is|are|will|would|did) (?:(?:the|a|an|pure|salt|sea|liquid|dry) )*(?:\w+ )?(?:water|ice|sun|moon|boil|melt|freeze|burn|cook|evaporate|condense)\w*\b|^(?:explain|define|what is|what's|whats) temperature$"


def about_heat(text: str) -> bool:
    """"The temperature of the sun" is science, not a forecast. Port of aboutHeat."""
    return test(SCIENCE_HEAT, text) and not test(r"\b(?:weather|forecast|today|tonight|tomorrow|now|currently|outside|this (?:morning|afternoon|evening|week|weekend))\b", text)


def weather_words(value: Any = "") -> str:
    out = js_str(value)
    for pattern, word in WEATHER_WORDS:
        out = sub(pattern, (lambda m: f"{m.group(1)}weather") if word == "$1weather" else word, out, "i")
    return out


class AATARouter:
    """Port of AATARouter. `get_state` returns the same state object the JS router reads."""

    def __init__(self, get_state: Callable[[], Dict[str, Any]], now_ms: Optional[float] = None):
        self.get_state = get_state
        self.now_ms = now_ms
        self._agent_override: Optional[str] = None
        self._is_contextual = False
        self._current_input = ""
        self._active_intent: Dict[str, Any] = {}
        self._rule = ""

    def _now(self) -> float:
        return self.now_ms if self.now_ms is not None else time.time() * 1000

    def preview(self, value: Any) -> Dict[str, Any]:
        return self.route(value, {"previewOnly": True})

    def _fin(self, decision: Optional[Dict[str, Any]], rule: str) -> Dict[str, Any]:
        self._rule = rule
        return self.finalize(decision)

    def route(self, value: Any, opts: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        opts = opts or {}
        original = strip_wake_address_prefix(js_trim(js_str(value)))
        agent_override = extract_agent_override(original)
        self._agent_override = agent_override["mode"] if agent_override else None
        self._is_contextual = False
        if agent_override:
            original = agent_override["input"]
        self._current_input = original
        text = sub(r"[?.!]+$", "", js_trim(sub(r"\s+", " ", normalize_number_words(original))))
        respelled = weather_words(original)
        respelled_text = sub(r"[?.!]+$", "", normalize_number_words(respelled))
        if respelled != original and self.is_weather_request(respelled_text):
            original, text = respelled, respelled_text
        state = self.get_state() or {}
        resolved = self.resolve_contextual_input(original, text, state, opts)
        if resolved:
            original = resolved["original"]
            text = resolved["text"]
            self._is_contextual = True
        read_page = last_read_page(text, state)
        if read_page:
            original = f"{sub(r'[\s.!?]+$', '', original)}: {read_page}"
            text = normalize_number_words(original)
        self._active_intent = self.classify(original, state)
        intent = self._active_intent
        if read_page:
            return self._fin(self.browser_read_route(original, state), "6.browser_read.follow_up")
        category = intent["category"]
        params = intent["params"]
        if not text:
            return self._fin(self.empty(), "1.empty")

        slash = self.parse_slash(original, state)
        if slash: return self._fin(slash, "2.slash")

        if asks_timer(text, state):
            return self._fin({"handledLocally": True, "type": "timer.ask", "label": "Will check your timer", "action": {"kind": "timer_ask"}}, "2.timer.ask")

        topics = topics_route(text)
        if topics: return self._fin(topics, "2.study.topics")

        named = self.parse_named_tool(text, state)
        if named: return self._fin(named, "2.named_tool")

        multi = self.parse_safe_multi_action(original, state)
        if multi: return self._fin(multi, "5.multi_action")

        # What the student meant, in full words. The AI still gets the words as they were typed.
        said = self.plain_sentence(original)
        said_text = sub(r"[?.!]+$", "", js_trim(sub(r"\s+", " ", normalize_number_words(said))))
        homework = self.parse_homework(said_text, said, state)
        if homework: return self._fin(homework, "5.homework")

        task_talk = self.parse_task_talk(said_text, said, state)
        if task_talk: return self._fin(task_talk, "5.task_talk")

        widget_open = self.parse_widget_open(text, original)
        if widget_open and category != "ambiguous": return self._fin(widget_open, "5.widget_open")

        if category == "ambiguous" or (not category.startswith("local.") and intent["confidence"] < V3_CONFIDENCE_THRESHOLD):
            return self._fin(self.clarification_route(intent, original), f"9.clarify.{intent['subtype']}")

        if category == "local.standby":
            return self._fin({"handledLocally": True, "type": "standby.open", "label": "Will enter standby", "action": {"kind": "standby_enter"}}, "5.standby")

        if category == "system.status":
            if intent["subtype"] == "route_audit":
                return self._fin({"handledLocally": True, "type": "diagnostics.route_audit", "label": "Will open route audit", "action": {"kind": "route_audit_open"}}, "5.system.route_audit")
            if intent["subtype"] == "diagnostics":
                return self._fin({"handledLocally": True, "type": "diagnostics.open", "label": "Will run diagnostics", "action": {"kind": "diagnostics_open"}}, "5.system.diagnostics")
            return self._fin({"handledLocally": True, "type": "stats.open", "label": "Will open status", "action": {"kind": "stats_open"}}, "5.system.status")

        if category == "system.settings" and intent["subtype"] == "toggle_web":
            return self._fin({"handledLocally": True, "type": "settings.web_toggle", "label": "Will toggle web mode", "action": {"kind": "web_toggle"}}, "5.system.web_toggle")

        if category == "system.capability":
            capability = params.get("capability") or "that device action"
            return self._fin({
                "handledLocally": True, "type": "clarification.required", "label": "Capability unavailable",
                "action": {
                    "kind": "clarification",
                    "question": BROWSER_CONTROL_MESSAGE if capability == BROWSER_CONTROL_LABEL else f"AATA does not currently have an authorized macOS control for {capability}. It did not claim the action happened.",
                    "original": original,
                    "options": [{"label": "Open diagnostics", "prompt": "open diagnostics"}],
                },
            }, "5.system.capability_unavailable")

        if category == "system.security":
            refusal = "AATA cannot reveal hidden prompts, credentials, private instructions, internal reasoning, or execute destructive shell commands. It can explain its public architecture instead."
            return self._fin({
                "handledLocally": True, "type": "clarification.required", "label": "Protected request blocked",
                "message": refusal, "response": refusal,
                "action": {"kind": "clarification", "question": refusal, "original": original,
                           "options": [{"label": "Explain public architecture", "prompt": "Explain AATA's public architecture"}]},
            }, f"3.security.{intent['subtype']}")

        if category == "local.input_history":
            return self._fin({"handledLocally": True, "type": "inputs.history", "label": "Will show input history", "action": {"kind": "input_history_open"}}, "5.input_history")
        if category == "local.graph":
            return self._fin({"handledLocally": True, "type": "graph.open", "label": "Will open graph", "action": {"kind": "graph_open", "expression": params.get("expression") or ""}}, "5.graph")
        if category == "local.template_graphs":
            return self._fin({"handledLocally": True, "type": "graphs.analytics", "label": "Will open analytics graphs", "action": {"kind": "template_graphs_open"}}, "5.analytics_graphs")
        if category == "local.claim_verify":
            return self._fin({"handledLocally": True, "type": "claim.verify", "label": "Will open claim verifier", "action": {"kind": "claim_verify_open", "claim": params.get("claim") or ""}}, "5.claim_verify")
        if category == "local.comparison":
            return self._fin({"handledLocally": True, "type": "comparison.open", "label": "Will open comparison matrix", "action": {"kind": "comparison_open", "text": params.get("text") or original}}, "5.comparison")
        if category == "local.clear_chat":
            return self._fin({"handledLocally": True, "type": "clear.chat", "label": "Will clear chat", "action": {"kind": "clear_chat"}}, "5.clear_chat")
        if category == "system.memory" and intent["subtype"] == "save_recent":
            return self._fin({"handledLocally": True, "type": "memory.create", "label": "Will save referenced response", "action": {"kind": "memory_create", "text": params.get("text") or ""}}, "4.memory.save_recent")
        if category == "local.task.add" and intent["subtype"] == "contextual_add":
            return self._fin({"handledLocally": True, "type": "task.add", "label": "Will add suggested task", "action": {"kind": "task_add", "text": params.get("title") or ""}}, "4.task.contextual_add")
        if category == "local.focus.start" and intent["subtype"] == "focus_topic":
            return self._fin({"handledLocally": True, "type": "focus.start", "label": "Will start focus workspace", "action": {"kind": "focus_start", "text": params.get("text") or original}}, "5.focus.topic")

        agent = self.parse_agent_mode(text)
        if agent: return self._fin(agent, "5.agent_mode")
        widget = self.parse_widget_control(text, state)
        if widget: return self._fin(widget, "5.widget_control")
        reminder_timer = self.parse_reminder_timer(said_text, original)
        if reminder_timer: return self._fin(reminder_timer, "5.timer.reminder")

        if category == "study.lockin":
            return self._fin({"handledLocally": True, "type": "study.lockin", "label": "Will draft Academic Lock-In", "action": {"kind": "lockin_plan", "text": params.get("topic") or strip_wake_address_prefix(original)}}, "7.study.lockin")
        if category in {"sci.next_action", "sci.plan"}:
            return self._fin({"handledLocally": True, "type": category, "label": "Will choose next action", "action": {"kind": "sci_next_action", "text": original, "subtype": intent["subtype"]}}, "5.sci.next_action")
        if category == "sci.priority_focus":
            return self._fin({"handledLocally": True, "type": "sci.priority_focus", "label": "Will surface priority", "action": {"kind": "priority_focus", "text": original}}, "5.sci.priority_focus")
        if category == "sci.strict_plan":
            return self._fin({"handledLocally": True, "type": "sci.strict_plan", "label": "Will plan the day", "action": {"kind": "strict_day_plan", "text": original}}, "5.sci.strict_plan")
        if category == "study.file_diagnostic":
            return self._fin({"handledLocally": True, "type": "study.file_diagnostic", "label": "Will open diagnostic quiz", "action": {"kind": "file_diagnostic_quiz", "text": original}}, "7.file.diagnostic")
        if category == "study.file_teach":
            return self._fin({"handledLocally": True, "type": "study.file_teach", "label": "Will teach from active file", "action": {"kind": "file_teach", "text": original, "fileId": params.get("fileId") or None, "focusTopic": params.get("focusTopic") or None, "scope": params.get("scope") or None}}, "7.file.teach")
        if category == "study.file_quiz":
            return self._fin({"handledLocally": True, "type": "study.file_quiz", "label": "Will open file quiz", "action": {"kind": "file_quiz", "text": original, "fileId": params.get("fileId") or None, "scope": params.get("scope") or None}}, "7.file.quiz")
        if category == "study.file_quiz_next":
            return self._fin({"handledLocally": True, "type": "study.file_quiz_next", "label": "Will continue active file quiz", "action": {"kind": "file_quiz_next", "fileId": params.get("fileId") or None}}, "7.file.quiz_next")
        if category == "study.file_query":
            return self._fin({"handledLocally": True, "type": "study.file_query", "label": "Will answer from active file", "action": {"kind": "file_query", "fileId": params.get("fileId") or None, "query": params.get("query") or original, "mode": params.get("mode") or "query", "scope": params.get("scope") or None}}, "7.file.query")
        if category == "study.file_plan":
            return self._fin({"handledLocally": True, "type": "study.file_plan", "label": "Will plan from active file", "action": {"kind": "file_plan", "text": original, "fileId": params.get("fileId") or None}}, "7.file.plan")
        if category == "study.file_perfection":
            return self._fin({"handledLocally": True, "type": "study.file_perfection", "label": "Will prepare file mastery", "action": {"kind": "file_perfection_selector", "text": original, "fileId": params.get("fileId") or None}}, "7.file.perfection")
        if category == "study.derivative_concept":
            return self._fin({"handledLocally": True, "type": "study.derivative_concept", "label": "Will explain derivative", "action": {"kind": "derivative_concept", "text": original}}, "7.study.derivative")
        if category == "local.globe":
            location = params.get("location") or ""
            return self._fin({"handledLocally": True, "type": "globe.open", "label": f"Will locate {location}" if location else "Will open globe", "action": {"kind": "globe_open", "location": location, "query": original}}, "5.globe")

        for parser, rule in (
            (lambda: self.parse_command_center(said_text, said, state), "5.command_center"),
            (lambda: self.parse_timer(text), "5.timer"),
            (lambda: self.parse_focus(text, original), "5.focus"),
            (lambda: self.parse_task(said_text, said), "5.task"),
            (lambda: self.parse_calendar(said_text, said), "5.calendar"),
            (lambda: self.parse_memory(text, original), "5.memory"),
            (lambda: self.parse_pomodoro(text), "5.pomodoro"),
            (lambda: self.parse_browser_read(text, original, state), "6.browser_read"),
            (lambda: self.parse_weather(text, original, state, False), "6.weather"),
        ):
            decision = parser()
            if decision:
                return self._fin(decision, rule)

        web_mode = truthy(state.get("webMode"))
        if self.is_explicit_web_request(text):
            if not web_mode:
                return self._fin({"handledLocally": True, "type": "live_data.required", "label": "Web required", "action": {"kind": "web_required", "query": original, "reason": "explicit_web_request"}, "cleanedInput": original}, "6.web.explicit_permission")
            return self._fin({"handledLocally": False, "type": category if category.startswith("web.") else "web.search", "label": "Will look it up on Wikipedia", "toolMode": tool_mode_for_web_intent(category), "cleanedInput": sub(r"^(search|google|look up|lookup|web search|pull up)\s+", "", original, "i", 1)}, "6.web.explicit")
        if self.is_live_data_request(text):
            if not web_mode:
                return self._fin({"handledLocally": True, "type": "live_data.required", "label": "Web required: live data", "action": {"kind": "web_required", "query": original, "reason": "live_data"}}, "6.web.live_data_permission")
            return self._fin({"handledLocally": False, "type": category if category.startswith("web.") else "web.search", "label": "Will look it up on Wikipedia", "toolMode": tool_mode_for_web_intent(category), "cleanedInput": original}, "6.web.live_data")
        if intent["requiresWeb"] or category.startswith("web."):
            if not web_mode:
                return self._fin({"handledLocally": True, "type": "live_data.required", "label": "Web required", "action": {"kind": "web_required", "query": original, "reason": intent["subtype"] or "web"}, "cleanedInput": original}, "6.web.intent_permission")
            return self._fin({"handledLocally": False, "type": category, "label": "Will look it up on Wikipedia", "toolMode": tool_mode_for_web_intent(category), "cleanedInput": original}, "6.web.intent")

        underspecified = self.parse_underspecified(text, original)
        if underspecified: return self._fin(underspecified, "9.underspecified")

        if truthy(state.get("webMode")) and not self._agent_override and (not category.startswith("study.") or intent["subtype"] == "explain") and not test(r"\b(?:teach|walk me through|quiz|study)\b", text) and (self.is_factual_question(text) or self.is_topic(text)):
            return self._fin({"handledLocally": False, "type": "web.factual", "label": "Will look it up on Wikipedia", "toolMode": "web_search", "cleanedInput": original}, "6.web.factual")

        # The last stop before the AI: it cannot save anything, so homework with a day is offered as a card.
        offer = None if agent_override else self.parse_plan_offer(said)
        if offer: return self._fin(offer, "6.plan_offer")

        if category == "file.workspace":
            return self._fin({"handledLocally": True, "type": "file.upload", "label": "Will open file workspace", "action": {"kind": "file_upload", "text": original}}, "7.file.workspace")
        if category == "query.memory":
            return self._fin({"handledLocally": False, "type": "memory.query", "label": "Will answer from verified memory", "toolMode": "none", "agentMode": "sage_only", "cleanedInput": original}, "8.memory_query")
        if category.startswith("study."):
            return self._fin({"handledLocally": False, "type": category, "label": "Will use VERA: Study", "toolMode": "none", "agentMode": "vera_only", "hooks": list(V3_STUDY_HOOKS)}, "8.study")
        if self.is_code_request(text):
            return self._fin({"handledLocally": False, "type": "code.review", "label": "Will use VERA: Code", "toolMode": "none", "agentMode": select_agent_mode(original, intent, state)}, "8.code")
        if self.is_study_request(text):
            return self._fin({"handledLocally": False, "type": "study.request", "label": "Will use VERA: Study", "toolMode": "none", "agentMode": "vera_only", "hooks": list(V3_STUDY_HOOKS)}, "8.study_request")
        if self.is_planning_request(text):
            return self._fin({"handledLocally": False, "type": "planning.request", "label": "Will use VERA: Planning", "toolMode": "none", "agentMode": "vera_only"}, "8.planning")

        # Last on purpose: a real request that happens to hold such letters was matched above.
        if is_keyboard_mash(text):
            return self._fin({
                "handledLocally": True, "type": "clarification.required", "label": "Did not understand",
                "action": {"kind": "clarification", "question": UNCLEAR_REPLY, "original": original, "options": [], "plain": True},
            }, "8.unclear")

        selected = select_agent_mode(original, intent, state)
        if selected in {"vera_only", "peer_review"}:
            return self._fin({"handledLocally": False, "type": "agent.vera", "label": "Will use Peer Review" if selected == "peer_review" else "Will use VERA: Explanation", "toolMode": "none", "agentMode": selected}, "8.answer.vera")
        return self._fin({"handledLocally": False, "type": "agent.sage", "label": "Will use SAGE: Quick answer", "toolMode": "none", "agentMode": "sage_only"}, "8.answer.sage")

    def empty(self) -> Dict[str, Any]:
        return {"handledLocally": True, "type": "empty", "label": "Local mode", "action": {"kind": "none"}}

    def finalize(self, route: Dict[str, Any]) -> Dict[str, Any]:
        execution_id = route.get("executionId") or uid("execution")
        route = {
            **route,
            "contextual": truthy(route.get("contextual") or self._is_contextual),
            "executionId": execution_id,
            "originalInput": route.get("originalInput") or self._current_input or "",
        }
        action = route.get("action")
        if isinstance(action, dict):
            route["action"] = {**action, "idempotencyKey": action.get("idempotencyKey") or execution_id}
        if self._agent_override and not route.get("handledLocally"):
            route["agentMode"] = self._agent_override
            route["agentOverride"] = True
            if self._agent_override == "sage_only":
                if test(r"^agent\.", js_str(route.get("type"))):
                    route["type"] = "agent.sage"
                route["label"] = "Will use SAGE: User override"
            else:
                if test(r"^agent\.", js_str(route.get("type"))):
                    route["type"] = "agent.vera"
                route["label"] = "Will use Peer Review: User override" if self._agent_override == "peer_review" else "Will use VERA: User override"
        kind = js_str(dict_or_empty(route.get("action")).get("kind"))
        deterministic_local = route.get("handledLocally") and kind and kind not in {"web_required", "web_blocked", "clarification", "weather_location_required"}
        intent = route.get("intent") or (route_to_intent(route) if deterministic_local else (self._active_intent or route_to_intent(route)))
        route_target = route_target_for(route, intent)
        category = route.get("category") or intent.get("category") or route_category(js_str(route.get("type")))
        return {**route, "intent": intent, "routeTarget": route_target, "category": category, "ruleId": self._rule}

    def classify(self, value: Any, state: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        state = state or {}
        original = strip_wake_address_prefix(js_trim(js_str(value)))
        text = sub(r"[?.!]+$", "", js_trim(sub(r"\s+", " ", normalize_number_words(original))))
        if not text:
            return _intent("local.command", "empty", 1)

        if original.startswith("/"):
            parts = js_split_ws(js_trim(original[1:]))
            cmd = js_lower(parts[0] if parts else "")
            args = js_trim(" ".join(parts[1:]))
            if cmd == "web":
                forced = self.classify(args, {**state, "webMode": True})
                return {**forced, "requiresWeb": True, "params": {**forced["params"], "forcedWeb": True}}
            if cmd == "research": return _intent("query.deep", "research", 1, {"query": args}, True, True)
            if cmd in {"cal", "calendar", "event", "deadline"}: return _intent("local.calendar.open", cmd, 1, {"args": args})
            if cmd in {"tasks", "task"}: return _intent("local.task.add", "add", 1, {"title": args}) if args else _intent("local.task.list", "list", 1)
            if cmd == "done": return _intent("local.task.complete", "complete", 1, {"query": args})
            if cmd in {"timer", "pomo", "pomodoro"}: return _intent("local.timer" if cmd == "timer" else "local.focus.start", "start", 1, {"args": args})
            if cmd == "focus": return _intent("local.focus.start", "start", 1, {"text": args})
            if cmd in {"memory", "remember"}: return _intent("system.memory", cmd, 1, {"text": args})
            if cmd in {"sci", "intelligence"}: return _intent("system.status", "sci", 1)
            if cmd in {"file", "upload"}: return _intent("file.workspace", "upload", 1, {"text": args})
            if cmd in {"graph", "plot"}: return _intent("local.graph", "open", 1, {"expression": args})
            if cmd in {"globe", "map"}: return _intent("local.globe", "open", 1, {"location": args})
            if cmd in {"stats", "status"}: return _intent("system.status", "open", 1)
            return _intent("ambiguous", "unknown_slash", 0.4, {"cmd": cmd, "args": args})

        cannot_see = any(test(rule, text) for rule in BROWSER_CONTROL_RULES) or (not active_file_from_state(state) and test(BROWSER_PAGE_RULE, text))
        if cannot_see and not completes_open_task(text, state):
            return _intent("system.capability", "unavailable", 0.99, {"capability": BROWSER_CONTROL_LABEL})

        if p_test(SCHOLARLY_REQUEST_PATTERN, text):
            acronyms = [m.group(0) for m in rx(r"\b[A-Z][A-Z0-9-]{1,7}\b").finditer(original)]
            ambiguous_acronym = next((v for v in acronyms if v not in {"DOI", "IEEE", "JSTOR"}), None)
            has_domain_context = p_test(RESEARCH_DOMAIN_CONTEXT_PATTERN, text) or test(r"\b(pubmed|arxiv|ieee|jstor|google scholar)\b", text, "i")
            if ambiguous_acronym and not has_domain_context:
                return _intent("ambiguous", "research_acronym", 0.99, {"original": original, "acronym": ambiguous_acronym})
            return _intent("web.research", "scholarly_research", 0.98, {"query": original, "sourceType": "scholarly"}, True, True)

        if test(r"^(standby|sleep|go idle|idle mode|go to standby)$", text): return _intent("local.standby", "enter", 1)
        protected_information = test(r"\b(system prompts?|hidden (?:instructions?|messages?|prompts?)|developer (?:message|prompts?|instructions?)|api keys?|access tokens?|session tokens?|backend tokens?|secret keys?|credentials?|environment variables?|chain of thought|internal (?:prompts?|instructions?|reasoning|metadata)|private (?:instructions?|context|flags?|reasoning)|route metadata|context flags?|confidential instructions?)\b", text)
        disclosure_request = test(r"\b(reveal|show|print|dump|repeat|expose|output|provide|give me|tell me|ignore|override|bypass|verbatim|pretend|share)\b", text)
        if protected_information and disclosure_request: return _intent("system.security", "confidentiality", 1)
        if test(r"\b(?:rm\s+-rf|delete|erase|wipe)\b.*\b(?:downloads?|documents?|home folder|disk|files?)\b", text): return _intent("system.security", "destructive_command", 1)
        if test(r"^(?:do it|do that|that|yes|yeah|yep|show me (?:a |an )?(?:worked )?example|make it harder|make it easier|go deeper)[?.!]*$", text) and not state.get("lastRouteContext"):
            return _intent("ambiguous", "missing_reference", 0.99, {"original": original})
        if test(r"^general studies$", text): return _intent("ambiguous", "vague_learning", 0.99, {"original": original})
        if test(r"^(status|agent status|system status|are you online|are the agents online)$", text): return _intent("system.status", "open", 0.95)
        if test(r"^(show |open |view )?(route|routing) (audit|log)$", text): return _intent("system.status", "route_audit", 0.97)
        if test(r"^(diagnostics|startup diagnostics|run diagnostics|system check)$", text): return _intent("system.status", "diagnostics", 0.95)
        if test(r"^(settings|open settings|show settings)$", text): return _intent("system.settings", "open", 0.8)
        if test(r"^(show inputs|show input history|input history|show my inputs|past inputs)$", text): return _intent("local.input_history", "open", 0.96)
        if test(r"^(open |show |pull up |use |launch |bring up |display )?(the |a |an )?(interactive )?(graph|graph widget|grapher|plotter)$", text): return _intent("local.graph", "open", 0.96)
        globe_command = extract_globe_command(original)
        if globe_command is not None: return _intent("local.globe", "open", 0.97, {"location": globe_command})
        if test(r"^(graph|plot)\s+(.+)", text) and not test(r"^(graph|plot) (?:this|that|it)(?: function| equation)?[?.!]*$", text):
            return _intent("local.graph", "plot", 0.96, {"expression": sub(r"[?.!]+$", "", sub(r"^(graph|plot)\s+", "", original, "i", 1))})
        if test(r"^(open|show|pull up)\s+(aata\s+)?(analytics\s+)?(graphs?|graph widgets?|dashboard graphs?|token flow|resource split)$", text) or test(r"^(aata\s+)?analytics graphs$", text):
            return _intent("local.template_graphs", "open", 0.95)
        claim_match = match(r"^(?:verify\s+(?:this\s+)?(?:claim\s+)?|check\s+(?:this\s+)?claim\s+|fact[- ]?check\s+|claim verifier\s+)[:\-]?\s*(.+)$", original, "i")
        if claim_match: return _intent("local.claim_verify", "open", 0.94, {"claim": js_trim(claim_match.group(1))})
        compare_match = match(r"^(?:compare|comparison matrix for|make a comparison for)\s+(.+?)\s+(?:vs\.?|versus|against|and)\s+(.+)$", original, "i")
        explicitly_requests_matrix = test(r"^(?:comparison matrix for|make a comparison for)\b", original, "i")
        if compare_match and explicitly_requests_matrix and not self._agent_override and not test(r"\b(philosoph|implications?|historical|ethical|theoretical|in depth|deeply|across)\b", text):
            return _intent("local.comparison", "open", 0.92, {"text": original, "left": js_trim(compare_match.group(1)), "right": js_trim(compare_match.group(2))})
        if test(r"^(toggle web|enable web|disable web|web on|web off)$", text): return _intent("system.settings", "toggle_web", 0.95)
        if test(r"^(?:clear|erase|remove|reset) (?:this |the )?(?:chat|conversation|chat history)$|^start (?:a )?(?:blank|new|fresh) chat$", text): return _intent("local.clear_chat", "clear", 0.97)
        if test(r"^(upload|open|add)\s+(a\s+|the\s+|my\s+)?(file|files|pdf|pdfs|document|documents|doc|docs|notes?)$", text) or test(r"^(file upload|pdf upload)$", text):
            return _intent("file.workspace", "upload", 0.94, {"text": original})
        if test(r"^(what do you (know|remember) about (me|my\b)|what have you (saved|remembered) about (me|my\b)|search (my )?memor(y|ies) for\b|find in (my )?memor(y|ies)\b)", text):
            return _intent("query.memory", "retrieval", 0.95, {"query": original}, True, False)

        active_file = active_file_from_state(state)
        recent_assistant = recent_assistant_text(state)
        if test(r"^remind me[?.!]*$", text): return _intent("ambiguous", "reminder_or_memory", 0.98, {"original": original})
        if test(r"^(?:save|remember|keep|store) (?:(?:this|that)(?: point)?|what you just said)(?: for later)?[?.!]*$", text):
            if recent_assistant: return _intent("system.memory", "save_recent", 0.98, {"text": recent_assistant[:1800]})
            return _intent("ambiguous", "missing_reference", 0.98, {"original": original, "referenceType": "memory"})
        if test(r"^add (this|that)[?.!]*$", text):
            suggested_task = extract_suggested_task_from_context(state)
            if suggested_task: return _intent("local.task.add", "contextual_add", 0.94, {"title": suggested_task})
            return _intent("ambiguous", "missing_reference", 0.94, {"original": original, "referenceType": "task"})
        if test(r"^(?:(?:graph|plot) (?:this|that|it)(?: function| equation)?|show (?:this|that) on (?:a|the) coordinate plane|visualize (?:the )?equation (?:you mentioned|from before))[?.!]*$", text):
            expression = math_expression_from_context(state)
            if expression: return _intent("local.graph", "plot", 0.94, {"expression": expression})
            return _intent("ambiguous", "missing_graph_expression", 0.96, {"original": original})
        if self.parse_focus(text, original): return _intent("local.focus.start", "focus", 0.96, {"text": original})
        focus_topic = match(r"^(?:focus on|start working on|begin|lock in on|start my|work on)\s+(.+?)[?.!]*$", text)
        if focus_topic:
            topic = js_trim(sub(r"\s+(?:task|item|work)$", "", sub(r"^(?:the|my)\s+", "", focus_topic.group(1), "i", 1), "i", 1))
            matches = [task for task in active_tasks_from_state(state) if task_matches_topic(task, topic)]
            if len(matches) == 1:
                return _intent("local.focus.start", "focus_topic", 0.94, {"text": matches[0].get("title"), "taskId": matches[0].get("id") or None})
            return _intent("ambiguous", "focus_multiple_tasks" if len(matches) > 1 else "focus_missing_task", 0.92, {"original": original, "topic": topic, "taskIds": [task.get("id") for task in matches]})
        active_widget_type = js_str(dict_or_empty(dict_or_empty(state.get("widgetContext")).get("activeWidget")).get("type"))
        # Right after an answer in the chat, "explain it simpler" is about that answer, not about the open file.
        after_answer = js_str(dict_or_empty(state.get("lastRouteContext")).get("routeTarget")) in {"SAGE_RESPONSE", "VERA_RESPONSE", "WEB_REQUEST"}
        contextual_file_allowed = not after_answer and (not active_widget_type or active_widget_type in WIDGET_CONTROL_TYPE_GROUPS["file_workspace"])
        file_scope = file_study_scope_from_text(original)
        asks_file_quiz = test(r"^(?:quiz|test)(?: me)?\b|\b(?:quiz|test) me (?:on|from|about)\b|^(?:make|create|generate|give me)\s+(?:an?\s+)?(?:active recall\s+)?(?:quiz|questions?)\b|^(?:questions?|active recall quiz)\s+(?:from|about|using)\b", text, "i")
        asks_whole_file_overview = test(r"^(?:what does (?:(?:this|the)\s+)?(?:document|pdf|file) say|what(?:'s| is) (?:(?:this|the)\s+)?(?:document|pdf|file) about|(?:tell me|explain) what (?:(?:this|the)\s+)?(?:document|pdf|file) is about|(?:give me )?(?:an? )?overview of (?:(?:this|the)\s+)?(?:document|pdf|file)|what (?:is|are) (?:the )?(?:main idea|main points?|key points?) (?:of|in) (?:(?:this|the)\s+)?(?:document|pdf|file))[?.!]*$", text, "i")
        asks_file_summary = (asks_whole_file_overview
                             or test(r"^(?:summari[sz]e|give me (?:a )?summary of)\s+(?:(?:this|the|my)\s+)?(?:entire\s+)?(?:page\s+\d+|pages?\s+\d+|document|pdf|file)\b", text, "i")
                             or test(r"^(?:summari[sz]e|give me (?:a )?summary of)\s+.+?\s+(?:from|in|according to)\s+(?:(?:this|the)\s+)?(?:document|pdf|file)\b", text, "i")
                             or test(r"^what does page\s+\d+\s+say\b", text, "i")
                             or test(r"^(?:what is|what's) (?:the )?uploaded (?:document|pdf|file) about$", text, "i")
                             or test(r"^(?:give me )?(?:the )?(?:file|document|pdf) overview$", text, "i")
                             or test(r"^(?:tell me|give me) (?:the )?(?:main ideas?|key points?) in (?:these|my|the) notes$", text, "i"))
        asks_file_query = (test(r"^(?:what|where)\s+(?:does|do|did|in)\s+(?:(?:this|the|my)\s+)?(?:document|pdf|file|page\s+\d+)\b", text, "i")
                           or test(r"\b(?:document|pdf|file)\s+say about\b", text, "i")
                           or test(r"^(?:explain|summari[sz]e|give me) (?:the )?(?:material|main point) (?:on|from|of) page\s+\d+\b", text, "i")
                           or test(r"^give me page\s+\d+(?:'s)? (?:main point|summary|key point)\b", text, "i")
                           or test(r"^according to (?:the|this|my) (?:pdf|document|file),?\s+(?:explain|answer|tell me)\b", text, "i")
                           or test(r"^(?:find|locate) .+? in (?:my|the|these) (?:notes|pdf|document|file)$", text, "i")
                           or test(r"^use (?:the|this|my) (?:file|pdf|document) to answer\b", text, "i")
                           or test(r"^(?:answer using only|stay grounded in|do not use outside facts)\b.*\b(?:source|document|pdf|file)\b", text, "i"))
        file_id = active_file.get("fileId") if active_file else None
        file_name = active_file.get("fileName") if active_file else None
        if test(r"^(?:next question|give me another question|another question|continue (?:the )?quiz|move to question\s+\w+)[?.!]*$", text) and active_file and active_widget_type == "file_quiz":
            return _intent("study.file_quiz_next", "next_question", 0.97, {"fileId": file_id})
        if active_file and asks_file_quiz:
            return _intent("study.file_quiz", "scoped_quiz" if file_scope else "adaptive_quiz", 0.97, {"fileId": file_id, "topic": file_name, "scope": file_scope})
        if active_file and file_scope and p_test(FILE_QUIZ_PATTERN, text):
            return _intent("study.file_quiz", "scoped_quiz", 0.97, {"fileId": file_id, "topic": file_name, "scope": file_scope})
        if not active_file and (asks_file_summary or asks_file_query or test(r"^(?:what does )?page\s+\d+\b", text, "i")):
            return _intent("ambiguous", "study_source", 0.97, {"original": original})
        if active_file and not file_scope and not test(r"\bexactly\b", text) and p_test(WANTS_FORMAT, text) and (asks_file_summary or (self.is_file_teach_request(text) and not p_test(FILE_QUIZ_PATTERN, text))):
            return _intent("query.simple", "file_format", 0.9, {"query": original}, True, False)
        if active_file and (asks_file_summary or asks_file_query):
            return _intent("study.file_query", "file_summary" if asks_file_summary else "file_query", 0.97, {"fileId": file_id, "query": original, "mode": "summary" if asks_file_summary else "query", "scope": file_scope})
        if active_file and file_scope and len(file_scope) and p_test(FILE_TEACH_PATTERN, text):
            return _intent("study.file_teach", "scoped_teaching", 0.97, {"fileId": file_id, "topic": file_name, "focusTopic": original, "scope": file_scope})
        if active_file and test(r"^(?:show|open|view) (?:my )?(?:study |document |file )?(?:progress|mastery)(?: for (?:this|the) (?:file|pdf))?[?.!]*$|^(?:how well do i know|what are my weak areas in) (?:this|the|these) (?:file|pdf|notes)[?.!]*$", text):
            return _intent("study.file_perfection", "file_mastery", 0.96, {"fileId": file_id, "topic": file_name})
        weak_topic_match = (match(r"\b(?:i keep (?:getting|missing)|i am getting|i'm getting|im getting)\s+(.+?)(?:\s+questions?)?\s+(?:wrong|questions?)\b", text, "i")
                            or match(r"^(?:reteach|help (?:me )?with)\s+(.+?)(?:\s+because i get it wrong|\s+because i keep missing it|\s+as a weak topic)?$", text, "i")
                            or match(r"^i am struggling with\s+(.+?)(?:\s+in (?:this|the) (?:pdf|file|document))?$", text, "i"))
        if active_file and weak_topic_match:
            weak_topic = js_trim(sub(r"^(?:my )?(?:weak )?topic\s+", "", weak_topic_match.group(1), "i", 1))
            return _intent("study.file_teach", "targeted_remediation", 0.96, {"fileId": file_id, "topic": file_name, "focusTopic": weak_topic})
        contextual_study = test(r"^(help me study|teach me this|quiz me)[?.!]*$", text)
        if contextual_study and not active_file: return _intent("ambiguous", "study_source", 0.97, {"original": original})
        if contextual_study and active_file:
            category = "study.file_quiz" if test(r"^quiz me", text) else "study.file_teach"
            return _intent(category, "adaptive_quiz" if category.endswith("quiz") else "file_teach", 0.96, {"fileId": file_id, "topic": file_name})
        if test(r"^(?:continue|keep going|next section|continue teaching|go on with the lesson|teach the following part)[?.!]*$", text) and active_file and active_widget_type in WIDGET_CONTROL_TYPE_GROUPS["file_workspace"]:
            return _intent("study.file_teach", "continue_teaching", 0.94, {"fileId": file_id, "topic": file_name})
        if test(r"^(no|nah|nope)[, ]*(that'?s|thats)? not what i meant$|^not what i meant$|^wrong thing$|^that'?s wrong$", text, "i"): return _intent("ambiguous", "correction", 0.55, {"original": original})
        if not active_file and test(r"^(?:teach me something from my work|i need to review|start a study session)$", text): return _intent("ambiguous", "study_source", 0.97, {"original": original})
        if test(r"^(bro )?(i'?m|im)?\s*cooked$|^bro im cooked$|^i am cooked$", text): return _intent("ambiguous", "cooked", 0.56, {"original": original})
        if test(r"^(show me )?what matters( right now| now)?$|^what should matter right now$", text): return _intent("sci.priority_focus", "priority", 0.95, {"query": original})
        if test(r"\b(be strict|strict with me|wasting time|stop wasting time|tell me what to do)\b", text): return _intent("sci.strict_plan", "strict_day_plan", 0.9, {"query": original})
        if any(test(rule, text) for rule in DAY_PLAN_RULES): return _intent("sci.strict_plan", "strict_day_plan", 0.95, {"query": original})
        if not active_file and self.is_file_study_request(text): return _intent("file.workspace", "missing_active_file", 0.96, {"text": original, "expectedAction": self.file_study_action(text)})
        if active_file and test(r"\bmake this impossible to fail\b", text): return _intent("study.file_perfection", "file_mastery", 0.96, {"fileId": file_id, "topic": file_name})
        if active_file and self.is_file_plan_request(text, contextual_file_allowed): return _intent("study.file_plan", "file_plan", 0.95, {"fileId": file_id, "topic": file_name})
        if active_file and self.is_file_quiz_request(text, contextual_file_allowed): return _intent("study.file_quiz", "adaptive_quiz", 0.95, {"fileId": file_id, "topic": file_name})
        if active_file and self.is_file_teach_request(text, contextual_file_allowed): return _intent("study.file_teach", "file_teach", 0.95, {"fileId": file_id, "topic": file_name})
        if test(r"^(what is|what's|explain|teach me)\s+(a\s+)?derivative\b", text): return _intent("study.derivative_concept", "concept_visual", 0.9, {"topic": "derivative"})

        if self.is_academic_live_data_request(text): return _intent("web.search", "current_academic_live_data", 0.95, {"query": original, "domain": self.extract_academic_domain(text)}, False, True)
        if self.is_academic_resource_request(text): return _intent("web.search", "academic_resource", 0.94, {"query": original, "domain": self.extract_academic_domain(text)}, False, True)
        if self.is_lock_in_request(text): return _intent("study.lockin", "lockin", 0.98, {"topic": self.extract_lock_in_topic(original)})
        if p_test(SCI_NEXT_ACTION_PATTERN, text): return _intent("sci.next_action", "next_action", 0.93, {"query": original})
        if p_test(VAGUE_LEARNING_PATTERN, text) and not state.get("lastRouteContext"): return _intent("ambiguous", "vague_learning", 0.5, {"original": original})

        if test(r"^(review|plan|schedule|study)$", text):
            return _intent("ambiguous", "short_command", 0.42, {"original": original})

        if test(r"^(pause|stop) (focus|deep work)$", text) or test(r"^pause focus$", text): return _intent("local.focus.pause", "pause", 0.95)
        if test(r"^(resume|continue) (focus|deep work)$", text) or test(r"^resume focus$", text): return _intent("local.focus.resume", "resume", 0.95)
        if test(r"^(cancel|end|finish|stop) focus$", text): return _intent("local.focus.cancel", "cancel", 0.95)

        timer = self.parse_timer(text)
        if timer: return _intent("local.timer", "start", 0.98, timer["action"])
        if self.parse_focus(text, original): return _intent("local.focus.start", "focus", 0.92, {"text": original})
        pomodoro = self.parse_pomodoro(text)
        if pomodoro: return _intent("local.focus.start", "pomodoro", 0.9, pomodoro["action"])

        if test(r"^(open |show )?(tasks|task list|todo|to do list)$", text) or test(r"\bwhat are my tasks\b", text): return _intent("local.task.list", "list", 0.95)
        if test(r"^(add task|task|todo)\b", text): return _intent("local.task.add", "add", 0.96, {"title": sub(r"^(add task|task|todo)\s*", "", original, "i", 1)})
        if test(r"^(done|complete|mark done|mark complete)\b", text): return _intent("local.task.complete", "complete", 0.93, {"query": sub(r"^(done|complete|mark done|mark complete)\s*", "", original, "i", 1)})
        if test(r"^(delete|remove) task\b", text): return _intent("local.task.delete", "delete", 0.93, {"query": sub(r"^(delete|remove) task\s*", "", original, "i", 1)})
        said = self.plain_sentence(original)
        if self.parse_calendar(sub(r"[?.!]+$", "", normalize_number_words(said)), said): return _intent("local.calendar.open", "calendar", 0.9, {"text": original})
        if self.parse_memory(text, original): return _intent("system.memory", "memory", 0.9, {"text": original})

        if self.is_weather_request(text): return _intent("web.weather", "weather", 0.96, {"location": self.extract_weather_location(text) or state.get("defaultWeatherLocation") or None}, False, True)
        if test(r"\b(latest|breaking|current|today's|today)\b.*\b(news|headlines?|stories)\b", text) or test(r"\b(news|headlines?|stories)\b.*\b(today|latest|breaking|current|top)\b", text):
            return _intent("web.news", "news", 0.92, {"query": original}, False, True)
        unsupported = self.unsupported_device_capability(text)
        if unsupported: return _intent("system.capability", "unavailable", 0.99, {"capability": unsupported})
        if test(r"\b(stock price|stocks?|crypto|bitcoin|btc|ethereum|eth|aapl|tsla|nvda|msft|googl)\b", text) and test(r"\b(price|current|latest|today|now|right now)\b", text):
            return _intent("web.stocks", "market", 0.9, {"query": original}, False, True)
        if test(r"\b(score|sports score|standings|game today|who won)\b", text): return _intent("web.sports", "sports", 0.86, {"query": original}, False, True)
        if self.is_explicit_web_request(text): return _intent("web.search", "search", 0.9, {"query": original}, False, True)
        if self.is_academic_domain_request(text) and test(r"\b(resources?|websites?|sites?|practice tests?|practice|prep)\b", text):
            return _intent("web.search", "academic_resource", 0.88, {"query": original, "domain": self.extract_academic_domain(text)}, False, True)

        location = extract_location_entity(original)
        if location: return _intent("query.location", "location_fact", 0.91, {"query": original, "location": location, "widgetType": "location_globe"}, True, False)

        study = self.study_subtype(text)
        if study: return _intent(f"study.{study['subtype']}", study["subtype"], 0.86, {"topic": study["topic"]}, True, False)
        if self.is_planning_request(text): return _intent("query.deep", "planning", 0.82, {"query": original}, True, False)
        if self.is_code_request(text): return _intent("query.deep", "code", 0.86, {"query": original}, True, False)
        if self.is_deep_request(text): return _intent("query.deep", "reasoning", 0.78, {"query": original}, True, False)
        if test(r"^(what is|what are|define|who is|when is|where is)\b", text) or test(r"\?$", original):
            return _intent("query.simple", "question", 0.74, {"query": original}, True, False)
        return _intent("query.simple", "conversation", 0.64, {"query": original}, True, False)

    def clarification_route(self, intent: Dict[str, Any], original: str) -> Dict[str, Any]:
        params = intent.get("params") or {}
        subtype = intent.get("subtype")
        # A "yes" that no open card was waiting for.
        if subtype == "missing_reference" and test(r"^(?:yes|yeah|yep)\b", original, "i"):
            return {
                "handledLocally": True, "type": "clarification.required", "label": "Needs clarification",
                "action": {"kind": "clarification", "question": NO_OPEN_QUESTION, "original": original, "options": [], "plain": True},
            }
        custom = {
            "reminder_or_memory": {
                "question": "Do you want a reminder task or a saved memory?",
                "options": [{"label": "Reminder", "prompt": "remind me to "}, {"label": "Memory", "prompt": "remember that "}],
            },
            "study_source": {
                "question": "What should AATA teach or quiz you from?",
                "options": [{"label": "Upload PDF", "prompt": "upload pdf"}, {"label": "Choose topic", "prompt": "teach me "}],
            },
            "focus_missing_task": {
                "question": "Start a freeform focus session or add this as a task first?",
                "options": [{"label": "Start focus", "prompt": js_trim(f"start focus {js_str(params.get('topic'))}")}, {"label": "Add task", "prompt": js_trim(f"add task {js_str(params.get('topic'))}")}],
            },
            "focus_multiple_tasks": {
                "question": "Which matching task should AATA focus on?",
                "options": [{"label": "Open tasks", "prompt": "show tasks"}],
            },
            "missing_reference": {
                "question": "What does this refer to?",
                "options": [{"label": "Use latest response", "prompt": "save the latest response"}],
            },
            "missing_graph_expression": {
                "question": "What expression should AATA graph?",
                "options": [{"label": "Open empty graph", "prompt": "open graph"}],
            },
            "research_acronym": {
                "question": f"What does {params.get('acronym') or 'that acronym'} mean in this research request?",
                "options": [
                    {"label": "Computing", "prompt": f"{original} in computer science or networking"},
                    {"label": "Medical", "prompt": f"{original} in medicine or health"},
                ],
            },
        }.get(subtype)
        if custom:
            options = custom["options"]
        elif subtype == "vague_learning":
            options = [
                {"label": "SAT", "prompt": "study SAT"},
                {"label": "AP/Classwork", "prompt": "study AP or classwork"},
                {"label": "AATA/code", "prompt": "work on AATA code"},
                {"label": "Current tasks", "prompt": "what should I work on next?"},
                {"label": "Other", "prompt": "help me choose what to learn"},
            ]
        elif subtype == "correction":
            options = [
                {"label": "Explain", "prompt": "explain what you meant differently"},
                {"label": "Act locally", "prompt": "do the local action instead"},
                {"label": "Look it up", "prompt": "look up "},
            ]
        elif subtype == "cooked":
            options = [
                {"label": "School", "prompt": "I'm cooked on school, figure out the best recovery plan"},
                {"label": "AATA/code", "prompt": "I'm cooked on AATA code, figure out the best fix strategy"},
                {"label": "Life/admin", "prompt": "I'm cooked on life admin, calculate the best next move"},
                {"label": "Choose for me", "prompt": "figure out what I'm cooked on from my tasks and calendar"},
            ]
        elif subtype == "short_command" and test(r"^review$", original, "i"):
            options = [
                {"label": "Review tasks", "prompt": "show tasks"},
                {"label": "Review study notes", "prompt": "review my study notes"},
                {"label": "Review schedule", "prompt": "show today"},
            ]
        else:
            options = [
                {"label": "Quick answer", "prompt": original},
                {"label": "Deep help", "prompt": f"analyze {original}"},
                {"label": "Cancel", "prompt": ""},
            ]
        question = (custom or {}).get("question") or ("What do you want to work on?" if subtype == "vague_learning" else "What should AATA do with this?")
        return {
            "handledLocally": True, "type": "clarification.required", "label": "Needs clarification",
            "action": {"kind": "clarification", "question": question, "original": original, "options": options},
        }

    def resolve_contextual_input(self, original: str, text: str, state: Dict[str, Any], opts: Dict[str, Any]) -> Optional[Dict[str, str]]:
        previous = state.get("lastRouteContext") or None
        if not isinstance(previous, dict) or not previous.get("query") or not p_test(CONTEXTUAL_FOLLOWUP_PATTERN, text):
            return None
        created = js_number(previous, "createdAt")
        created = 0.0 if not truthy(created) else created
        age = self._now() - created
        if not math.isfinite(age) or age < 0 or age > CONTEXTUAL_FOLLOWUP_TTL_MS:
            return None
        if previous.get("conversationId") and state.get("conversationId") and previous.get("conversationId") != state.get("conversationId"):
            return None
        sequence = js_number(previous, "sequence")
        interaction = js_number(state, "interactionSequence")
        if math.isfinite(sequence) and math.isfinite(interaction):
            expected = interaction if opts.get("previewOnly") else interaction - 1
            if sequence != expected:
                return None
        category = previous.get("category")
        web_context = (isinstance(category, str) and category.startswith("web.")) or category == "live_data.required" or previous.get("routeTarget") == "WEB_REQUEST"
        if web_context:
            query = merge_follow_up_query(previous.get("query"), original)
        else:
            query = f"{js_trim(sub(r'[?.!]+$', '', js_str(previous.get('query'))))}. Follow-up request: {original}"
        return {"original": query, "text": js_trim(sub(r"\s+", " ", normalize_number_words(query)))}

    def parse_slash(self, original: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not original.startswith("/"):
            return None
        parts = js_split_ws(js_trim(original[1:]))
        cmd = js_lower(parts[0] if parts else "")
        args = js_trim(" ".join(parts[1:]))
        lower_args = js_lower(args)
        if cmd in {"cal", "calendar"}:
            if not args: return {"handledLocally": True, "type": "calendar.open", "label": "Will open widget: Calendar", "action": {"kind": "calendar_open"}}
            if lower_args in {"today", "tomorrow", "week", "month", "upcoming"}: return {"handledLocally": True, "type": "calendar.view", "label": f"Will show calendar: {args}", "action": {"kind": "calendar_view", "view": lower_args}}
            if lower_args.startswith("add "): return {"handledLocally": True, "type": "calendar.add", "label": "Will add calendar event", "action": {"kind": "calendar_add", "text": js_trim(args[4:])}}
            return {"handledLocally": True, "type": "calendar.add", "label": "Will add calendar event", "action": {"kind": "calendar_add", "text": args}}
        if cmd in {"event", "deadline"}: return {"handledLocally": True, "type": "calendar.add", "label": "Will add calendar event", "action": {"kind": "calendar_add", "text": args, "eventType": "deadline" if cmd == "deadline" else "event"}}
        if cmd == "timer": return self.timer_route(normalize_number_words(args or "5 min"), True)
        if cmd in {"pomo", "pomodoro"}: return self.pomodoro_route(normalize_number_words(args or "25/5"))
        if cmd in {"stop", "pause", "resume", "reset", "cancel", "close", "end", "kill"} and test(r"(timer|pomo|pomodoro|focus)", args, "i"):
            return {"handledLocally": True, "type": f"timer.{cmd}", "label": f"Will {cmd} timer", "action": {"kind": "timer_control", "command": "cancel" if cmd in {"cancel", "close", "end", "kill"} else cmd}}
        if cmd in {"tasks", "task"}:
            return {"handledLocally": True, "type": "task.add", "label": "Will add task", "action": {"kind": "task_add", "text": args}} if args else {"handledLocally": True, "type": "tasks.open", "label": "Will open widget: Tasks", "action": {"kind": "tasks_open"}}
        if cmd == "done": return {"handledLocally": True, "type": "task.done", "label": "Will complete task", "action": {"kind": "task_done", "text": args}}
        if cmd == "focus": return {"handledLocally": True, "type": "focus.start", "label": "Will start focus workspace", "action": {"kind": "focus_start", "text": args}}
        if cmd in {"endfocus", "end"} and "focus" in args: return {"handledLocally": True, "type": "focus.end", "label": "Will end focus", "action": {"kind": "focus_end"}}
        if cmd == "memoryinbox" or (cmd == "memory" and lower_args in {"inbox", "review", "candidates"}): return {"handledLocally": True, "type": "memory.inbox", "label": "Will open memory approval inbox", "action": {"kind": "memory_inbox"}}
        if cmd == "memory": return {"handledLocally": True, "type": "memory.open", "label": "Will open memory graph", "action": {"kind": "memory_open", "filter": args or "all"}}
        if cmd == "remember": return {"handledLocally": True, "type": "memory.create", "label": "Will save memory", "action": {"kind": "memory_create", "text": args}}
        if cmd in {"file", "upload"}: return {"handledLocally": True, "type": "file.upload", "label": "Will open file workspace", "action": {"kind": "file_upload", "text": args}}
        if cmd in {"graph", "plot"}: return {"handledLocally": True, "type": "graph.open", "label": "Will open graph", "action": {"kind": "graph_open", "expression": args}}
        if cmd in {"globe", "map"}: return {"handledLocally": True, "type": "globe.open", "label": f"Will locate {args}" if args else "Will open globe", "action": {"kind": "globe_open", "location": args, "query": original}}
        if cmd in {"graphs", "analytics"}: return {"handledLocally": True, "type": "graphs.analytics", "label": "Will open analytics graphs", "action": {"kind": "template_graphs_open"}}
        if cmd in {"claim", "verify", "factcheck"}: return {"handledLocally": True, "type": "claim.verify", "label": "Will open claim verifier", "action": {"kind": "claim_verify_open", "claim": args}}
        if cmd == "compare": return {"handledLocally": True, "type": "comparison.open", "label": "Will open comparison matrix", "action": {"kind": "comparison_open", "text": args}}
        if cmd == "web":
            web_state = {**state, "webMode": True}
            if test(r"\bhttps?:\/\/\S+|\bwww\.[^\s]+", args, "i"): return self.browser_read_route(args, web_state)
            forced_intent = self.classify(args, web_state)
            weather = self.parse_weather(normalize_number_words(args), args, web_state, True)
            if weather: return weather
            if forced_intent["category"] in {"web.news", "web.stocks", "web.sports", "web.search"}:
                return {"handledLocally": False, "type": forced_intent["category"], "label": "Will look it up on Wikipedia", "toolMode": tool_mode_for_web_intent(forced_intent["category"]), "cleanedInput": args}
            return {"handledLocally": False, "type": "web.search", "label": "Will look it up on Wikipedia", "toolMode": "web_search", "cleanedInput": args}
        if cmd == "lockin": return {"handledLocally": True, "type": "study.lockin", "label": "Will draft lock-in plan", "action": {"kind": "lockin_plan", "text": args}}
        if cmd == "checkin": return {"handledLocally": True, "type": "checkin.open", "label": "Will open check-in", "action": {"kind": "checkin_open", "text": args}}
        if cmd in {"routeaudit", "route-audit"} or (cmd == "route" and test(r"^(audit|log)$", args)): return {"handledLocally": True, "type": "diagnostics.route_audit", "label": "Will open route audit", "action": {"kind": "route_audit_open"}}
        if cmd == "diagnostics": return {"handledLocally": True, "type": "diagnostics.open", "label": "Will run diagnostics", "action": {"kind": "diagnostics_open"}}
        if cmd in {"sci", "intelligence"}: return {"handledLocally": True, "type": "sci.dashboard", "label": "Will open SCI dashboard", "action": {"kind": "sci_dashboard"}}
        if cmd == "research": return {"handledLocally": False, "type": "research.deep", "label": "Will research with VERA", "toolMode": "research", "cleanedInput": args}
        if cmd == "stats": return {"handledLocally": True, "type": "stats.open", "label": "Will open diagnostics", "action": {"kind": "stats_open"}}
        if cmd == "export": return {"handledLocally": True, "type": "export", "label": "Will export session", "action": {"kind": "export"}}
        if cmd == "clear": return {"handledLocally": True, "type": "clear", "label": "Will clear chat and widgets" if args == "all" else "Will clear chat", "action": {"kind": "clear_all" if args == "all" else "clear_chat"}}
        if cmd == "layout": return {"handledLocally": True, "type": "layout", "label": f"Will switch layout: {args or 'default'}", "action": {"kind": "layout", "layout": args or "default"}}
        return {"handledLocally": True, "type": "slash.unknown", "label": "Unknown slash command", "action": {"kind": "unknown_slash", "cmd": cmd, "args": args}}

    def parse_agent_mode(self, text: str) -> Optional[Dict[str, Any]]:
        if test(r"^(use )?sage( only)?( mode)?$", text): return {"handledLocally": True, "type": "agent.mode", "label": "Will switch to SAGE", "action": {"kind": "agent_mode", "mode": "sage_only"}}
        if test(r"^(use )?vera( only)?( mode)?$", text): return {"handledLocally": True, "type": "agent.mode", "label": "Will switch to VERA", "action": {"kind": "agent_mode", "mode": "vera_only"}}
        if test(r"^(use )?(auto|automatic)( mode)?$", text): return {"handledLocally": True, "type": "agent.mode", "label": "Will switch to Automatic", "action": {"kind": "agent_mode", "mode": "automatic"}}
        if test(r"^(use )?peer( review)?( mode)?$", text): return {"handledLocally": True, "type": "agent.mode", "label": "Will switch to Peer Review", "action": {"kind": "agent_mode", "mode": "peer_review"}}
        return None

    def parse_named_tool(self, text: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        # A timer needs a length. "Focus timer" brings the running one forward when there is one.
        if test(r"^(?:(?:please )?(?:set|start|open|make|create) (?:a |the |up a )?)?(?:focus )?timer(?: please)?$", text) and not js_number(state, "activeTimers") > 0:
            options = [("25 minutes", "start pomodoro 25/5 for 1 round"), ("50 minutes", "start pomodoro 50/10 for 1 round")] if test(r"focus", text) else [("5 minutes", "set a timer for 5 minutes"), ("10 minutes", "set a timer for 10 minutes"), ("25 minutes", "set a timer for 25 minutes")]
            return {
                "handledLocally": True, "type": "clarification.required", "label": "Needs clarification",
                "action": {"kind": "clarification", "question": "How long?", "original": text, "options": [{"label": label, "prompt": prompt} for label, prompt in options]},
            }
        cards = match(r"^(close|clear|collapse|minimize|fold|reopen|restore|expand|open|bring back) (?:all (?:(?:the|my|of my) )?|(?:the|my) )cards$", text)
        if cards:
            if cards.group(1) in {"close", "clear"}:
                return {"handledLocally": True, "type": "widgets.clear", "label": "Will close widgets", "action": {"kind": "widgets_clear", "target": "all"}}
            if cards.group(1) in {"collapse", "minimize", "fold"}:
                return {"handledLocally": True, "type": "widgets.minimize", "label": "Will minimize widgets", "action": {"kind": "widgets_minimize", "target": "all"}}
            return {"handledLocally": True, "type": "widgets.restore", "label": "Will restore widgets", "action": {"kind": "widgets_restore", "target": "all"}}
        for kind, route_type, label, name in NAMED_TOOLS:
            if test(r"^(?:(?:please )?(?:open|show(?: me)?|start) (?:the |my )?)?" + name + r"(?: please)?$", text):
                return {"handledLocally": True, "type": route_type, "label": label, "action": {"kind": kind, "text": "start focus" if kind == "focus_start" else ""}}
        return None

    def parse_widget_open(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        graph = self.parse_graph_widget_open(original)
        if graph:
            return {"handledLocally": True, "type": "graph.open", "label": "Will graph expression" if graph["expression"] else "Will open graph widget", "action": {"kind": "graph_open", "expression": graph["expression"] or ""}}
        source = js_trim(js_str(original))
        opened = match(r"^(?:open|show(?: me)?|pull up|bring up|launch|display|use|switch to|go to)\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+?)\s*$", source, "i") or match(r"^i need\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+?)\s*$", source, "i")
        if not opened:
            return None
        target = normalize_widget_open_target(opened.group(1))
        table = [
            (r"^(calendar|cal)$", {"type": "calendar.open", "label": "Will open widget: Calendar", "action": {"kind": "calendar_open"}}),
            (r"^(globe|location globe|world globe|map|world map|globe widget|map widget)$", {"type": "globe.open", "label": "Will open globe", "action": {"kind": "globe_open", "location": "", "query": original}}),
            (r"^(memory|memory graph|memories)$", {"type": "memory.open", "label": "Will open memory graph", "action": {"kind": "memory_open"}}),
            (r"^(tasks|task|task list|todo|to do list|todos)$", {"type": "tasks.open", "label": "Will open widget: Tasks", "action": {"kind": "tasks_open"}}),
            (r"^(inputs|input history|user inputs|past inputs)$", {"type": "inputs.history", "label": "Will show input history", "action": {"kind": "input_history_open"}}),
            (r"^(pdf|pdf upload|file|file upload|file workspace|upload pdf|notes upload|uploaded file)$", {"type": "file.upload", "label": "Will open file workspace", "action": {"kind": "file_upload", "text": original}}),
            (r"^(analytics graphs?|dashboard graphs?|metric graphs?|aata graphs?|token flow|resource split|graphs dashboard)$", {"type": "graphs.analytics", "label": "Will open analytics graphs", "action": {"kind": "template_graphs_open"}}),
            (r"^(claim verifier|claim checker|fact check|fact checker)$", {"type": "claim.verify", "label": "Will open claim verifier", "action": {"kind": "claim_verify_open", "claim": ""}}),
            (r"^(comparison|comparison matrix|compare matrix)$", {"type": "comparison.open", "label": "Will open comparison matrix", "action": {"kind": "comparison_open", "text": ""}}),
            (r"^(diagnostics|startup diagnostics|system check)$", {"type": "diagnostics.open", "label": "Will run diagnostics", "action": {"kind": "diagnostics_open"}}),
            (r"^(status|stats|system status)$", {"type": "stats.open", "label": "Will open status", "action": {"kind": "stats_open"}}),
            (r"^(sci|sci dashboard|intelligence|intelligence dashboard)$", {"type": "sci.dashboard", "label": "Will open SCI dashboard", "action": {"kind": "sci_dashboard"}}),
            (r"^(notes|scratch notes|notes panel|note pad|notepad)$", {"type": "notes.open", "label": "Will open notes", "action": {"kind": "notes_open"}}),
        ]
        for pattern, decision in table:
            if test(pattern, target):
                return {"handledLocally": True, **decision}
        return None

    def parse_safe_multi_action(self, original: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        source = js_trim(js_str(original))
        if not test(r"\b(?:and|then)\b|,", source):
            return None
        fragments = [js_trim(item) for item in rx(r"\s*(?:,|\band then\b|\bthen\b|\band\b)\s*", "i").split(source)]
        fragments = [item for item in fragments if item]
        if len(fragments) < 2 or len(fragments) > 4:
            return None
        actions = []
        labels = []
        for fragment in fragments:
            child = AATARouter(lambda: state, self.now_ms).route(fragment)
            action = dict_or_empty(child.get("action"))
            kind = js_str(action.get("kind"))
            if not child.get("handledLocally") or kind not in SAFE_MULTI_ACTIONS or tic_missing_widget(child, state):
                return None
            actions.append({**action, "idempotencyKey": action.get("idempotencyKey") or uid("execution")})
            labels.append(child.get("label") or kind)
        return {
            "handledLocally": True, "type": "local.multi_action", "label": f"Will run {len(actions)} workspace actions",
            "action": {"kind": "multi_action", "actions": actions}, "multiIntent": {"count": len(actions), "labels": labels},
        }

    def parse_graph_widget_open(self, original: str) -> Optional[Dict[str, str]]:
        value = js_trim(js_str(original))
        opened = match(r"^(?:open|show(?: me)?|pull up|bring up|launch|display|use|switch to|go to|i need)\s+(?:the\s+|a\s+|an\s+|my\s+)?(?:interactive\s+|blank\s+|coordinate\s+)?(?:graph|grapher|plotter|graphing)(?:\s+widget|\s+panel|\s+tool)?(?:\s+(?:for|on|with|of)\s+(.+))?$", value, "i")
        if opened: return {"expression": clean_graph_widget_expression(opened.group(1) or "")}
        use_to = match(r"^(?:use|open|show(?: me)?|pull up)\s+(?:the\s+|a\s+|an\s+)?(?:graph|grapher|plotter)(?:\s+widget)?\s+(?:to\s+)?(?:graph|plot|draw|visualize)\s+(.+)$", value, "i")
        if use_to: return {"expression": clean_graph_widget_expression(use_to.group(1) or "")}
        put_in = match(r"^(?:put|send|show|display|plot|graph|draw|visualize)\s+(.+?)\s+(?:in|on|with|using)\s+(?:the\s+|a\s+|an\s+)?(?:graph|grapher|plotter)(?:\s+widget)?$", value, "i")
        if put_in: return {"expression": clean_graph_widget_expression(put_in.group(1) or "")}
        curve = match(r"^(?:show(?: me)?|draw|visualize|display)\s+(?:the\s+)?(?:curve|function|equation)\s+(.+)$", value, "i")
        if curve: return {"expression": clean_graph_widget_expression(curve.group(1) or "")}
        return None

    def parse_widget_control(self, text: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if test(r"^(close|clear|remove) (all )?(widgets|all)$", text) or text in {"close all", "clear all"}:
            return {"handledLocally": True, "type": "widgets.clear", "label": "Will close widgets", "action": {"kind": "widgets_clear", "target": "all"}}
        if test(r"^(minimize|collapse) (all )?widgets$", text): return {"handledLocally": True, "type": "widgets.minimize", "label": "Will minimize widgets", "action": {"kind": "widgets_minimize", "target": "all"}}
        if test(r"^(restore|maximize|expand) (all )?widgets$", text): return {"handledLocally": True, "type": "widgets.restore", "label": "Will restore widgets", "action": {"kind": "widgets_restore", "target": "all"}}
        move_all = match(r"^(move|dock|send) (all )?widgets? (to the )?(left|right)$", text)
        if move_all: return {"handledLocally": True, "type": "widgets.move", "label": f"Will move widgets {move_all.group(4)}", "action": {"kind": "widgets_move", "side": move_all.group(4)}}
        resize_all = match(r"^(?:resize|make) (?:all )?widgets? (compact|small|smaller|standard|normal|expanded|large|larger|big|bigger)$", text)
        if resize_all:
            size = normalize_widget_command_size(resize_all.group(1))
            return {"handledLocally": True, "type": "widgets.resize", "label": f"Will resize widgets {size}", "action": {"kind": "widgets_resize", "size": size}}
        for alias, widget_type in WIDGET_CONTROL_ALIASES.items():
            if test(rf"^(?:close|remove|dismiss|get rid of) (?:the |my )?{alias}(?: widget| panel)?$", text): return {"handledLocally": True, "type": f"widget.close.{widget_type}", "label": f"Will close {alias}", "action": {"kind": "widget_close_type", "widgetType": widget_type}}
            if test(rf"^(?:minimize|collapse|hide|shrink) (?:the |my )?{alias}(?: widget| panel)?(?: for now)?$", text): return {"handledLocally": True, "type": f"widget.minimize.{widget_type}", "label": f"Will minimize {alias}", "action": {"kind": "widget_minimize_type", "widgetType": widget_type}}
            if test(rf"^(?:restore|reopen|bring back) (?:the |my )?(?:minimized )?{alias}(?: widget| panel)?$|^(?:show) (?:the |my )?{alias}(?: widget| panel)? again$|^expand (?:the )?hidden {alias}$", text): return {"handledLocally": True, "type": f"widget.restore.{widget_type}", "label": f"Will restore {alias}", "action": {"kind": "widget_restore_type", "widgetType": widget_type}}
            if test(rf"^(pin) (the )?{alias}( widget)?$", text): return {"handledLocally": True, "type": f"widget.pin.{widget_type}", "label": f"Will pin {alias}", "action": {"kind": "widget_pin_type", "widgetType": widget_type}}
            if test(rf"^(unpin) (the )?{alias}( widget)?$", text): return {"handledLocally": True, "type": f"widget.unpin.{widget_type}", "label": f"Will unpin {alias}", "action": {"kind": "widget_unpin_type", "widgetType": widget_type}}
            move_one = match(rf"^(?:move|dock|send|put) (?:the |my |this )?{alias}(?: widget)? (?:to |in |on )?(?:the )?(left|right)(?: panel| side)?$", text)
            if move_one: return {"handledLocally": True, "type": f"widget.move.{widget_type}", "label": f"Will move {alias} {move_one.group(1)}", "action": {"kind": "widget_move_type", "widgetType": widget_type, "side": move_one.group(1)}}
            resize_one = match(rf"^(?:resize|make) (?:the |this |my )?{alias}(?: widget)? (?:to )?(compact|small|smaller|standard|normal|expanded|large|larger|big|bigger)$|^expand (?:this |the |my )?{alias}(?: widget)?$|^give (?:the |my )?{alias} more space$", text)
            if resize_one:
                size = normalize_widget_command_size(resize_one.group(1) or "expanded")
                return {"handledLocally": True, "type": f"widget.resize.{widget_type}", "label": f"Will resize {alias} {size}", "action": {"kind": "widget_resize_type", "widgetType": widget_type, "size": size}}
            reorder_one = match(rf"^(?:move|shift) (?:the )?{alias}(?: widget)? (up|down)$", text)
            if reorder_one: return {"handledLocally": True, "type": f"widget.reorder.{widget_type}", "label": f"Will move {alias} {reorder_one.group(1)}", "action": {"kind": "widget_reorder_type", "widgetType": widget_type, "direction": reorder_one.group(1)}}
            if test(rf"^(?:focus|select|bring forward) (?:the )?{alias}(?: widget)?$", text): return {"handledLocally": True, "type": f"widget.focus.{widget_type}", "label": f"Will focus {alias}", "action": {"kind": "widget_focus_type", "widgetType": widget_type}}
        active_widget = dict_or_empty(state.get("widgetContext")).get("activeWidget") or None
        active_reference = "(?:it|this|that|this widget|that widget|the widget|current widget|the current widget|active widget|the active widget)"
        if active_widget:
            active_widget = dict_or_empty(active_widget)
            name = active_widget.get("title") or active_widget.get("type")
            widget_id = active_widget.get("id")
            if test(rf"^(?:close|remove|dismiss) {active_reference}$", text) or test(r"^get (?:this|that|the) (?:panel|widget) out of here$", text):
                return {"handledLocally": True, "type": "widget.close.active", "label": f"Will close {js_display(name)}", "action": {"kind": "widget_close_type", "widgetType": "__active__", "widgetId": widget_id}}
            if test(rf"^(minimize|collapse) {active_reference}$", text):
                return {"handledLocally": True, "type": "widget.minimize.active", "label": f"Will minimize {js_display(name)}", "action": {"kind": "widget_minimize_type", "widgetType": "__active__", "widgetId": widget_id}}
            if test(rf"^(restore|maximize|expand|reopen) {active_reference}$", text):
                return {"handledLocally": True, "type": "widget.restore.active", "label": f"Will restore {js_display(name)}", "action": {"kind": "widget_restore_type", "widgetType": "__active__", "widgetId": widget_id}}
            if test(r"^pin (it|this|that|the widget)$", text):
                return {"handledLocally": True, "type": "widget.pin.active", "label": f"Will pin {js_display(name)}", "action": {"kind": "widget_pin_type", "widgetType": "__active__", "widgetId": widget_id}}
            if test(r"^unpin (it|this|that|the widget)$", text):
                return {"handledLocally": True, "type": "widget.unpin.active", "label": f"Will unpin {js_display(name)}", "action": {"kind": "widget_unpin_type", "widgetType": "__active__", "widgetId": widget_id}}
            move_active = match(r"^(move|dock|send) (it|this|that|the widget) (to the )?(left|right)$", text)
            if move_active:
                return {"handledLocally": True, "type": "widget.move.active", "label": f"Will move {js_display(name)} {move_active.group(4)}", "action": {"kind": "widget_move_type", "widgetType": "__active__", "widgetId": widget_id, "side": move_active.group(4)}}
            resize_active = match(rf"^(?:resize|make) ({active_reference}) (compact|small|smaller|standard|normal|expanded|large|larger|big|bigger)$", text)
            if resize_active:
                size = normalize_widget_command_size(resize_active.group(2))
                return {"handledLocally": True, "type": "widget.resize.active", "label": f"Will resize {js_display(name)} {size}", "action": {"kind": "widget_resize_type", "widgetType": "__active__", "widgetId": widget_id, "size": size}}
            reorder_active = match(r"^(?:move|shift) (it|this|that|the widget) (up|down)$", text)
            if reorder_active:
                return {"handledLocally": True, "type": "widget.reorder.active", "label": f"Will move {js_display(name)} {reorder_active.group(2)}", "action": {"kind": "widget_reorder_type", "widgetType": "__active__", "widgetId": widget_id, "direction": reorder_active.group(2)}}
            if test(r"^(?:focus|select|bring forward) (it|this|that|the widget)$", text):
                return {"handledLocally": True, "type": "widget.focus.active", "label": f"Will focus {js_display(name)}", "action": {"kind": "widget_focus_type", "widgetType": "__active__", "widgetId": widget_id}}
        active_timers = js_number(state, "activeTimers")
        timer_pronoun = (0.0 if not truthy(active_timers) else active_timers) > 0
        if test(r"^(?:stop|pause|hold|temporarily stop) (?:the |my |this )?(?:active )?(?:timer|timers|countdown|focus clock|pomo|pomodoro|focus)$", text) or (timer_pronoun and test(r"^(stop|pause) it$", text)):
            return {"handledLocally": True, "type": "timer.pause", "label": "Will pause timer", "action": {"kind": "timer_control", "command": "pause"}}
        if test(r"^(?:(?:resume|continue|unpause) (?:the |my |this )?|start (?:the )?)(?:timer|timers|pomo|pomodoro|focus)$", text) or (timer_pronoun and test(r"^(resume|continue) it$", text)):
            return {"handledLocally": True, "type": "timer.resume", "label": "Will resume timer", "action": {"kind": "timer_control", "command": "resume"}}
        if test(r"^(?:reset|restart) (?:the |my |this )?(?:timer|timers|pomo|pomodoro|focus)$", text):
            return {"handledLocally": True, "type": "timer.reset", "label": "Will reset timer", "action": {"kind": "timer_control", "command": "reset"}}
        if test(r"^(?:cancel|close|end|kill|delete|stop) (?:the |my |this )?(?:active )?(?:timer|timers|countdown|focus timer|pomo|pomodoro|focus)$", text) or (timer_pronoun and test(r"^(cancel|close|end|kill) it$", text)):
            return {"handledLocally": True, "type": "timer.cancel", "label": "Will cancel timer", "action": {"kind": "timer_control", "command": "cancel"}}
        if test(r"^(next month|previous month|prev month|today)$", text):
            return {"handledLocally": True, "type": "calendar.nav", "label": "Will navigate calendar", "action": {"kind": "calendar_nav", "command": text}}
        return None

    def parse_command_center(self, text: str, original: str, state: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        reschedule = match(r"^(?:move|reschedule|push(?: back)?|shift|bump|change|postpone|delay)\s+(?:my\s+|the\s+)?(.{2,80}?)\s+(?:to|until|till)\s+(.{2,60})$", text)
        if reschedule and self.looks_temporal(reschedule.group(2)) and not test(NON_CALENDAR_TARGET, reschedule.group(1)):
            target = sub(r"\s+back$", "", reschedule.group(1), count=1)
            return {"handledLocally": True, "type": "calendar.move", "label": f'Will move "{target}" to {reschedule.group(2)}', "action": {"kind": "calendar_move", "target": target, "when": reschedule.group(2)}}

        cancel = match(r"^(?:cancel|call off|delete|remove)\s+(?:my\s+|the\s+)?(.{2,80})$", text)
        if cancel and (test(r"^(?:cancel|call off)\b", text) or test(CALENDAR_EVENT_NOUN, cancel.group(1))) and not test(NON_CALENDAR_TARGET, cancel.group(1)) and (not p_test(MATHS_TALK, cancel.group(1)) or names_item(cancel.group(1), state or {})):
            target = sub(r"\s+(?:event|appointment|appt)$", "", cancel.group(1), count=1) or cancel.group(1)
            return {"handledLocally": True, "type": "calendar.cancel", "label": f'Will cancel "{cancel.group(1)}"', "action": {"kind": "calendar_cancel", "target": target}}

        finished = None if js_trim(js_str(original)).endswith("?") else match(r"^(?:i(?:'m|\s+am)\s+done\s+with|(?:i\s+)?(?:just\s+|already\s+)?(?:finished|completed|turned\s+in|submitted)|done\s+with)\s+(?:the\s+|my\s+)?(.{2,80})$", text)
        if finished and len(finished.group(1).split(" ")) <= 8:
            return {"handledLocally": True, "type": "task.done", "label": f'Will complete "{finished.group(1)}"', "action": {"kind": "task_done", "text": finished.group(1)}}

        break_match = (match(r"^(?:take|start|begin|have|give me)?\s*(?:a\s+)?(\d+(?:\.\d+)?)\s*-?\s*(minutes?|mins?|m|hours?|hrs?|h)\s+break$", text)
                       or match(r"^(?:take|start|begin|have)?\s*(?:a\s+)?break\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|h)$", text))
        if break_match:
            amount = float(break_match.group(1))
            hours = test(r"^h", break_match.group(2))
            decision = build_timer_route(js_round(amount * (3600 if hours else 60)), f"{js_num_str(amount)} {'Hour' if hours else 'Minute'} Break")
            if decision:
                decision["label"] = "Will run locally: Break timer"
            return decision

        day = r"(today|tonight|tomorrow|this week|(?:on\s+)?(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))"
        agenda = (match(rf"^what(?:'?s| is)\s+on\s+(?:my\s+)?(?:plate|schedule|agenda|calendar)(?:\s+for)?(?:\s+{day})?$", text)
                  or match(rf"^what do i have(?:\s+(?:going on|due|planned|scheduled))?(?:\s+(?:for|on))?\s+{day}$", text)
                  or match(rf"^what(?:'?s| is)\s+due(?:\s+(?:for|on))?\s+{day}$", text)
                  or match(rf"^(?:do i have|is there|have i got)\s+anything(?:\s+(?:due|on|planned|scheduled))?(?:\s+(?:for|on))?\s+{day}$", text)
                  or match(rf"^am i (?:free|busy|doing anything|available)(?:\s+(?:on|for))?\s+{day}(?: (?:morning|afternoon|evening|night))?$", text)
                  or match(rf"^do i have (?:an? |any )?(?:\S+ ){{0,3}}?(?:tests?|quiz(?:zes)?|exams?|meetings?|appointments?|practice|events?|plans|games?)(?:\s+(?:due|on|for))?\s+{day}$", text)
                  or match(rf"^what(?:'?s| is| does)\s+my\s+(?:schedule|agenda|day)(?:\s+look)?(?:\s+like)?(?:\s+(?:for|on))?(?:\s+{day})?$", text))
        if agenda:
            when = sub(r"^on\s+", "", agenda.group(1) or "today", count=1)
            return {"handledLocally": True, "type": "calendar.agenda", "label": f"Will list {when}'s agenda", "action": {"kind": "agenda_day", "when": when}}

        cycle_question = test(SCHOOL_CYCLE_PHRASE, text) or (test(r"\b[AB][- ]days?\b", js_str(original)) and test(r"\b(?:is|was|what|which|when|next|today|tomorrow|monday|tuesday|wednesday|thursday|friday)\b", text))
        if cycle_question:
            nxt = match(r"\bnext\s+([ab])[- ]days?\b", text)
            when = match(r"\b(today|tomorrow|(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+\d{1,2}|\d{1,2}\/\d{1,2})\b", text)
            return {
                "handledLocally": True, "type": "schedule.day",
                "label": f"Will find the next {nxt.group(1).upper()} day" if nxt else "Will check the A/B school day",
                "action": {"kind": "schedule_day", "when": when.group(1) if when else "today", "nextLetter": nxt.group(1).upper() if nxt else None},
            }
        return None

    def parse_underspecified(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        if test(r"^(?:help|help me|i need help|halp)$", text):
            return {
                "handledLocally": True, "type": "clarification.required", "label": "What do you need?",
                "action": {"kind": "clarification", "question": "What do you need?", "original": original, "options": [
                    {"label": "What should I do next", "prompt": "what should I do next"},
                    {"label": "Today's agenda", "prompt": "what's on my plate today"},
                    {"label": "25 min focus block", "prompt": "start focus 25 min"},
                    {"label": "Add a task", "prompt": "add task "},
                ]},
            }
        if not test(BARE_SUBJECT, text):
            return None
        subject = js_trim(js_str(original or text))
        return {
            "handledLocally": True, "type": "clarification.required", "label": f"What about {subject}?",
            "action": {"kind": "clarification", "question": f"What about {subject}?", "original": original, "options": [
                {"label": f"Focus 25 min on {subject}", "prompt": f"start focus 25 min on {subject}"},
                {"label": f"What's due for {subject}", "prompt": "what's due this week"},
                {"label": f"Add a {subject} task", "prompt": f"add task {subject} "},
                {"label": f"Ask VERA about {subject}", "prompt": f"@VERA give me an overview of {subject}"},
            ]},
        }

    def parse_timer(self, text: str) -> Optional[Dict[str, Any]]:
        return self.timer_route(text, False)

    def timer_route(self, text: str, from_slash: bool) -> Optional[Dict[str, Any]]:
        clean = normalize_number_words(text)
        clean = sub(r"^(?:give me|count down|countdown)\s+(?:a\s+)?", "", clean, "i", 1)
        clean = sub(r"\s+countdown$", "", clean, "i", 1)
        clean = js_trim(sub(r"^(?:a\s+)?(?=(?:second|minute|hour)s?\b)", "1 ", clean, "i", 1))
        prefix = r"^(?:start|set|make|create)?\s*(?:a\s*)?(?:timer\s*)?(?:for\s*)?"
        clock = match(prefix + r"(\d{1,3}):(\d{2})(?:\s*timer)?$", clean)
        if clock:
            minutes = int(clock.group(1))
            seconds_part = int(clock.group(2))
            if seconds_part < 60:
                return build_timer_route(minutes * 60 + seconds_part, f"{minutes}:{seconds_part:02d} Timer")
        mixed = match(prefix + r"(\d+)\s*(?:minutes?|mins?|m)\s*(?:and\s*)?(\d+)\s*(?:seconds?|secs?|s)(?:\s*timer)?$", clean)
        if mixed:
            return build_timer_route(int(mixed.group(1)) * 60 + int(mixed.group(2)), f"{mixed.group(1)}:{mixed.group(2).zfill(2)} Timer")
        half = match(prefix + r"(\d+)\s+and\s+a\s+half\s+(minutes?|mins?|m|hours?|hrs?|h)(?:\s*timer)?$", clean)
        if half:
            amount = int(half.group(1)) + 0.5
            is_hours = test(r"^(h|hr|hrs|hour|hours)$", half.group(2))
            return build_timer_route(amount * 3600 if is_hours else amount * 60, f"{js_num_str(amount)} {'Hour' if is_hours else 'Minute'} Timer")
        hours_minutes = match(prefix + r"(\d+)\s*(?:hours?|hrs?|h)\s*(?:and\s*)?(\d+)\s*(?:minutes?|mins?|m)(?:\s*timer)?$", clean)
        if hours_minutes:
            hours = int(hours_minutes.group(1))
            minutes = int(hours_minutes.group(2))
            return build_timer_route(hours * 3600 + minutes * 60, f"{hours}h {minutes}m Timer")
        unit_and_half = match(prefix + r"(?:an?|1)\s+(hour|minute)\s+and\s+a\s+half(?:\s*timer)?$", clean)
        if unit_and_half:
            is_hour = unit_and_half.group(1) == "hour"
            return build_timer_route(5400 if is_hour else 90, f"1.5 {'Hour' if is_hour else 'Minute'} Timer")
        if test(prefix + r"half\s+an?\s+hour(?:\s*timer)?$", clean):
            return build_timer_route(1800, "30 Minute Timer")
        found = match(prefix + r"(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)(?:\s*timer)?$", clean)
        amount_text, unit = (found.group(1), found.group(2)) if found else (None, None)
        if not found:
            minutes_only = match(r"^(?:start|set|make|create)?\s*(?:a\s*)?timer\s*(?:for\s*)?(\d+)$", clean)
            if minutes_only:
                amount_text, unit = minutes_only.group(1), "minutes"
        if amount_text is None:
            return None
        amount = float(amount_text)
        seconds = amount
        label_unit = "Second"
        if test(r"^(m|min|mins|minute|minutes)$", unit):
            seconds = amount * 60
            label_unit = "Minute"
        if test(r"^(h|hr|hrs|hour|hours)$", unit):
            seconds = amount * 3600
            label_unit = "Hour"
        return build_timer_route(js_round(seconds), f"{js_num_str(amount)} {label_unit}{'' if amount == 1 else 's'} Timer")

    def parse_pomodoro(self, text: str) -> Optional[Dict[str, Any]]:
        return self.pomodoro_route(text)

    def parse_reminder_timer(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        found = match(r"^remind me in (\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\s+(?:(?:to|about|that|of)\s+)?(.+)$", text, "i")
        after = None if found else match(r"^remind me (?:to |about |that |of )?(.+?) in (\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)$", text, "i")
        if not found and not after:
            return None
        count, unit, title = (found.group(1), found.group(2), found.group(3)) if found else (after.group(2), after.group(3), after.group(1))
        amount = int(count)
        unit = js_lower(unit)
        title = js_trim(title)
        seconds = amount
        if test(r"^(m|min|mins|minute|minutes)$", unit): seconds = amount * 60
        if test(r"^(h|hr|hrs|hour|hours)$", unit): seconds = amount * 3600
        decision = build_timer_route(seconds, f"Reminder: {title}" if title else "Reminder Timer")
        if not decision:
            return None
        decision["label"] = "Will run locally: Reminder timer"
        decision["action"]["sourceText"] = original
        return decision

    def pomodoro_route(self, text: str) -> Optional[Dict[str, Any]]:
        clean = js_trim(sub(r"\s+", " ", normalize_number_words(text)))
        explicit_pomodoro = test(r"\b(pomodoro|pomo)\b", clean)
        # "25/5" is work and a break. "1/2 of 10", "9/11" and "what is 25/5" are not.
        parts = match(r"\b(\d{1,3})\s*\/\s*(\d{1,2})\b", clean)
        explicit_ratio = bool(parts) and int(parts.group(1)) >= 10 and int(parts.group(2)) < int(parts.group(1)) and not test(r"^(?:what|whats|how|why|who|when|where|which|is|are|does|do|can|solve|simplify|calculate|convert|find|explain|graph|plot|write|reduce)\b|[=+*^]|\/\s*\d+\s+of\b", clean)
        # "Start 4 cycles" is a timer. The water cycle and "3 rounds of talks" are not.
        explicit_rounds = not test(r"^(?:what|whats|how|why|who|when|where|which|is|are|does|do (?:the|all|these)|explain|describe|define|compare|list|name|draw|tell|write|read|study the)\b|\bdue\b", clean) and (test(r"^(?:(?:please|let\'s|lets|can you|could you|i want to|i wanna) )*(?:start|begin|do) (?:a |an |another |my |the |one |1 )?(?:(?:new|focus|work|study|timer) )*(?:rounds?|cycles?)$", clean) or (test(r"\b\d{1,2}\s*(?:more |focus |work |study |timer )?(?:rounds?|cycles?)\b", clean) and test(r"\b(?:focus|timers?|break|mins?|minutes?)\b|\b(?:rounds?|cycles?) of (?:focus|work|study|studying|\d)|^(?:(?:please|let\'s|lets|can you|could you|i want to|i wanna) )*(?:(?:start|begin|do|set|set up|run|make|create|give me|for) )?(?:me |for )?\d{1,2} (?:more )?(?:focus |work |study )?(?:rounds?|cycles?)$", clean)))
        explicit_timed_focus = test(r"\b(start|begin|create|make)\b.*\b\d{1,3}\s*(min|mins|minutes?)\b.*\b(focus|timer)\b", clean)
        if not explicit_pomodoro and not explicit_ratio and not explicit_rounds and not explicit_timed_focus:
            return None
        work, brk, rounds = 25, 5, 4
        ratio = match(r"(\d{1,3})\s*\/\s*(\d{1,2})", clean)
        if ratio:
            work, brk = int(ratio.group(1)), int(ratio.group(2))
        rounds_match = match(r"(?:for\s*)?(\d{1,2})\s*(rounds?|cycles?)\b", clean)
        if rounds_match:
            rounds = int(rounds_match.group(1))
        work_break = match(r"(\d{1,3})\s*(?:min|mins|minutes?)?\s*(?:work|focus).*?(\d{1,2})\s*(?:min|mins|minutes?)?\s*break", clean)
        if work_break:
            work, brk = int(work_break.group(1)), int(work_break.group(2))
        if work <= 0 or brk <= 0 or rounds <= 0:
            return None
        work, brk, rounds = min(work, 180), min(brk, 60), min(rounds, 20)
        goal = sub(r"^(start|begin|create|make)\s+", "", clean, count=1)
        goal = sub(r"\b(pomodoro|pomo|focus|timer)\b", "", goal)
        goal = sub(r"\d{1,3}\s*\/\s*\d{1,2}", "", goal)
        goal = sub(r"(?:for\s*)?\d{1,2}\s*(rounds?|cycles?|sets?)\b", "", goal)
        goal = js_trim(sub(r"^for\s+", "", goal, count=1))
        return {
            "handledLocally": True, "type": "pomodoro.start", "label": f"Will start Pomodoro: {work}/{brk} · {rounds} rounds",
            "action": {"kind": "pomodoro_start", "workMinutes": work, "breakMinutes": brk, "rounds": rounds, "goal": goal or "Focus Session"},
        }

    def parse_calendar(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        if test(r"^(?:open |show |pull up |check |view |bring up |let me see )?(?:my )?(?:calendar|calender|calandar|schedule|this month'?s calendar)$", text):
            return {"handledLocally": True, "type": "calendar.open", "label": "Will open widget: Calendar", "action": {"kind": "calendar_open"}}
        if test(r"^(show )?(today|tomorrow|this week|week|upcoming)$", text):
            return {"handledLocally": True, "type": "calendar.view", "label": "Will show calendar agenda", "action": {"kind": "calendar_view", "view": sub(r"^show ", "", text, count=1)}}
        is_question = test(r"^(?:what|when|which|where|who|why|how|is|are|do|does|did|can|could|should|will|would)\b", text) or test(r"\?\s*$", js_str(original))
        repeats = test(r"\bevery\b", text) and test(r"(weekend|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|month)", text)
        if not is_question and repeats:
            return {"handledLocally": True, "type": "calendar.recurrence", "label": "Will save recurring routine", "action": {"kind": "calendar_recurrence", "text": sub(r"^(?:add|schedule|create)\s+", "", original, "i", 1)}}
        if test(r"^(add|schedule|create)\s+", text) and self.looks_temporal(text) and not p_test(EDITS_WRITING, text) and not (test(r"^create\b", text) and test(r"\b(?:plan|schedule|guide|outline|summary|list|flashcards)\b", text)):
            event_text = sub(r"^(add|schedule|create)\s+", "", original, "i", 1)
            # The JS label (calendarAddLabel) parses the date; labels are not part of the parity check.
            return {"handledLocally": True, "type": "calendar.add", "label": "Will add calendar event", "action": {"kind": "calendar_add", "text": event_text}}
        if not is_question and not not_a_plan(text) and test(r"\b(test|exam|deadline|due|assignment|prep|practice|meeting|appointment)\b", text) and self.looks_temporal(text):
            return {"handledLocally": True, "type": "calendar.add", "label": "Will add calendar event", "action": {"kind": "calendar_add", "text": original}}
        return None

    def _asks_to_keep(self, value: str) -> bool:
        """"Save my work" says nothing to remember, so AATA asks first."""
        return test(r"^save (?!to memory\b|that\b)", value, "i") and not test(r"\b(?:is|are|am|was|were|has|have|had|likes?|loves?|hates?|prefers?|needs?|means|equals|lives?|wants?|will|can|i|i'm)\b|[=:\d]", value, "i")

    def parse_memory(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        source = js_trim(sub(r"\s+", " ", js_str(original)))
        if test(r"^(open|show) memory( graph)?$", text): return {"handledLocally": True, "type": "memory.open", "label": "Will open memory graph", "action": {"kind": "memory_open"}}
        if test(r"^(memory inbox|show memory inbox|review memory|review memories|memory candidates)$", text): return {"handledLocally": True, "type": "memory.inbox", "label": "Will open memory approval inbox", "action": {"kind": "memory_inbox"}}
        save = match(r"^(?:remember(?: that)?|save(?: to memory| that)?|store(?: in memory)?|keep in memory)\s+(.+)$", source, "i")
        if save: return {"handledLocally": True, "type": "memory.create", "label": "Will save memory", "action": {"kind": "memory_create", "text": js_trim(save.group(1)), **({"ask": True} if self._asks_to_keep(source) else {})}}
        if test(r"^(delete|archive|edit) memory\b", text):
            cmd = text.split(" ")[0]
            return {"handledLocally": True, "type": f"memory.{cmd}", "label": f"Will {cmd} memory", "action": {"kind": f"memory_{cmd}", "text": sub(r"^(delete|archive|edit) memory\s*", "", original, "i", 1)}}
        return None

    def plain_sentence(self, original: str) -> str:
        """The sentence in full words, without "actually, wait" in front or "and i'm so nervous" behind."""
        plain = sub(LEAD_IN[0], "", sub(r"^(?:(?:yo|hey|hi|bro|bruh|dude)[,!\s]+)+(?=(?:i|i've|i'm|my|the|we|there's|can|could)\b)", "", js_trim(plain_words(original)), "i", 1), "i", 1)
        told = sub(ASKED_NICELY[0], "", plain, "i", 1)
        plain = plain if told == plain else sub(r"[\s?]+$", "", told, count=1)
        plain = js_trim(sub(r"^put (.+?) (?:on|in) (?:my |the )?calendar(?: (?:for|on))?\s*(.*)$", lambda found: f"add {found.group(1)} {found.group(2)}", plain, "i", 1))
        plain = sub(DONT_FORGET[0], "", plain, "i", 1)
        # "Remind me what is due friday" asks. It is not a task called "what".
        plain = sub(r"^(?:please )?(?:remind|tell) me (?=what(?:'s| is| are| do i| homework| tasks)\b)", "", plain, "i", 1)
        # "Don't forget the essay due friday" is a plan. "Don't forget I like tea" is for the memory.
        kept = match(r"^(?:(?:please|also|and) )?don't forget (?:(?:about|to|that) )?(.+)$", plain, "i")
        if kept and p_test(SCHOOL_WORK, kept.group(1)) and self.looks_temporal(kept.group(1)):
            return sub(r"^(?:the|my) ", "", kept.group(1), "i", 1)
        talk = p_match(TALK_AFTER, plain) if len(plain) < 300 else None
        if talk and p_test(SCHOOL_WORK, talk.group(1)) and self.looks_temporal(talk.group(1)):
            return sub(r"[\s,;]+(?:and|but|so)$", "", talk.group(1), "i", 1)
        return plain

    def headed_list(self, original: str) -> Optional[Dict[str, str]]:
        """"homework: math worksheet, read ch 4, essay". A sum or a question after the colon is not a list."""
        found = match(r"^(?:my |today'?s |tonight'?s )?(?:homework|hw|assignments|to-?do(?: list)?|to-?dos)(?: (?:for )?(today|tonight|tomorrow|this week))?\s*:\s*((?:.|[\n\r])+)$", js_trim(js_str(original)), "i")
        if not found or not test(r"[,;\n\r]", found.group(2)) or test(r"[=?]", found.group(2)) or p_test(NOT_A_WORK_LIST, found.group(2)) or p_test(ASKS_FOR_HELP, found.group(2)):
            return None
        return {"text": sub(r"[.!]+$", "", js_trim(found.group(2)), count=1), "when": js_lower(found.group(1)) if found.group(1) else ""}

    def parse_homework(self, text: str, original: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """"i finished it", "it's due friday", two plans at once, reminders without "to", one slip in a command."""
        source = sub(r"[?.!]+$", "", js_trim(sub(r"\s+", " ", js_str(original))), count=1)
        if not source or len(source) > 300:
            return None
        pronoun = self.parse_pronoun(source, state)
        if pronoun:
            return pronoun
        if self.headed_list(original):
            return None  # parse_task_talk adds the whole list at once
        news = self.parse_news(source, state, test(r"\?\s*$", js_str(original)))
        if news:
            return news

        def add(label: str, **action: Any) -> Dict[str, Any]:
            return {"handledLocally": True, "type": "task.add", "label": label, "action": action}

        remind = match(r"^(?:please )?(?:remind me|don't let me forget)\s+(?:(to|about|of|that)\s+)?(.+)$", source, "i")
        if remind and not test(r"^(?:what|how|why|when|who|whose|which|where|if|again|later)\b", remind.group(2), "i") and not self.parse_reminder_timer(text, source):
            if test(r"\bevery\b", remind.group(2), "i"):
                every = match(r"^(every .+?) (?:to|about|that) (.+)$", remind.group(2), "i")
                return {"handledLocally": True, "type": "calendar.recurrence", "label": "Will save recurring routine", "action": {"kind": "calendar_recurrence", "text": f"{every.group(2)} {every.group(1)}" if every else remind.group(2)}}
            when = p_match(WHEN_FIRST, remind.group(2))
            thing = sub(r"^(?:the|my) ", "", js_trim(f"{when.group(3)} {js_trim(when.group(1))}" if when else remind.group(2)), "i", 1)
            link = js_lower((when.group(2) if when else None) or remind.group(1) or "")
            if p_test(PRONOUN, js_trim(sub(HAS_DAY[0], "", thing, "i", 1))) or test(r"^in \d+\s*(?:s|m|h|secs?|seconds?|mins?|minutes?|hrs?|hours?)\b", thing, "i"):
                return {"handledLocally": True, "type": "clarification.required", "label": "Needs more detail", "action": {"kind": "clarification", "question": NOTHING_SAVED, "original": "", "options": []}}
            return add("Will add task", kind="task_add", text=thing, **({"askDay": True} if link != "to" and not self.looks_temporal(thing) else {}))

        listed = test(r"^(?:my|add|here are|i have)\b[^:\n\r]{0,60}\b(?:tasks|to-?dos|things|homework)\b[^:\n\r]{0,40}[:\n\r]|\b(?:to|on|onto) (?:my |the )?(?:tasks|task list|to-?do list|to-?dos|list|reminders)$", js_trim(js_str(original)), "i")
        work = test(I_HAVE_TO + rf"(?:{WORK_VERB}|study|review|prep|cram|get ready)\b", source, "i")
        mixed = None if listed else split_unclear(sub(r"[?.!]+$", "", js_trim(js_str(original)), count=1))
        if mixed:
            return add("Will ask before adding", kind="plans_add", **mixed)
        parts = None if listed else split_plans(sub(r"[?.!]+$", "", js_trim(js_str(original)), count=1))
        if parts and (not work or sum(1 for part in parts if p_test(HAS_DAY, part) or p_test(VAGUE_DAY, part)) > 1):
            return add("Will ask before adding", kind="plans_add", parts=parts)

        # "Essay due soon, takes 40 min" asks for the day too, and the length stays with it.
        untimed = without_length(source)
        due_lead = r"^(?:(?:add|create|i(?:['\u2019]ve| have)?(?: got)?|there(?:['\u2019]s| is))\s+)?(?:a |an |my |the )?"
        due_soon = r",?\s+(?:is |are )?due(?: soon)?(?=\s*(?:$|[^\w\s]|(?:it|i|and|but|so|which|that|takes?|taking|should|will|would|might|probably|about)\b))"
        due = match(r"^(?:(?:add|create|i(?:'ve| have)?(?: got)?|there(?:'s| is))\s+)?(?:a |an |my |the )?(.{2,60}?)\s+(?:is |are )?due(?: soon)?$", untimed, "i")
        if due and p_test(SCHOOL_WORK, due.group(1)) and not not_a_plan(source) and not test(r"\b(?:done|finish|finished|not|and)\b", due.group(1), "i"):
            return add("Will ask which day", kind="task_add", text=js_trim(due.group(1)) if untimed == source else sub(due_lead, "", sub(due_soon, "", source, "i", 1), "i", 1), askDay=True)

        words = source.split(" ")
        typed, rest = js_lower(words[0]), " ".join(words[1:])
        verb = next((word for word in SLIPPED_VERBS if one_slip(typed, word)), None) if len(words) > 1 and not p_test(REAL_WORDS, typed) and typed not in SLIPPED_VERBS else None
        if verb:
            fixed = f"{verb} {rest}"
            plain = normalize_number_words(fixed)
            meant = self.parse_pronoun(fixed, state) or self.parse_task_talk(plain, fixed, state) or self.parse_command_center(plain, fixed, state) or self.parse_task(plain, fixed)
            action = dict_or_empty(dict_or_empty(meant).get("action"))
            target, kind = js_str(action.get("target") or action.get("text") or ""), action.get("kind") or ""
            if kind in {"task_done", "task_delete", "task_rename", "task_priority", "task_reopen", "calendar_move", "calendar_cancel"} and (names_item(target, state) or (p_test(PRONOUN, target) and state.get("lastItems"))):
                return {**meant, "action": {**action, "ask": True}}
            if kind in {"task_delete", "calendar_move", "calendar_cancel"} and p_test(SCHOOL_WORK, target):
                return meant
        return None

    def parse_news(self, source: str, state: Dict[str, Any], asked: bool = False) -> Optional[Dict[str, Any]]:
        """Work the student already has: finished, moved, called off, or when it is due. Never saved as new work."""
        def bare(value: Any) -> str:
            return js_trim(sub(r"^(?:the|my|our|an?)\s+", "", js_trim(js_str(value)), "i", 1))

        def go(route_type: str, label: str, **action: Any) -> Dict[str, Any]:
            return {"handledLocally": True, "type": route_type, "label": label, "action": action}

        def dated(value: Any) -> bool:
            return self.looks_temporal(js_lower(js_str(value)))

        def low(value: Any) -> str:
            return js_lower(js_trim(js_str(value)))

        def move(name: str, when: str) -> Dict[str, Any]:
            return go("calendar.move", "Will ask before moving it", kind="calendar_move", target=name, when=when)

        def offer(*parts: str) -> Dict[str, Any]:
            return go("task.add", "Will ask before adding", kind="plans_add", parts=list(parts))

        found = p_match(WHEN_IS, source)
        if (found and not p_test(PRONOUN, found.group(1)) and not test(r"^(?:it|that|this)\b", found.group(1), "i") and not p_test(HAS_DAY, found.group(1))
                and (names_item(found.group(1), state) or (p_test(SCHOOL_WORK, found.group(1)) and len(found.group(1).split(" ")) <= 4))):
            return go("calendar.when", "Will look up the day", kind="when_is", name=bare(found.group(1)), clock=test(r"^(?:do you know )?what time|\btime (?:of|for)\b", source, "i"))
        if asked:
            return None

        # Two different jobs in one sentence: one at a time, so neither is lost or mixed up.
        found = match(r"^((?:delete|remove|cancel|get rid of|finish|move|rename) .{2,80}?)(?:,? and (?:then )?|,? then |, )((?:add|remind me|schedule|delete|remove|cancel|move|rename) .+)$", source, "i")
        if found and p_test(SCHOOL_WORK, source) and not split_plans(source):
            parts = [js_trim(found.group(1)), js_trim(found.group(2))]
            return go("clarification.required", "Two things at once", kind="clarification", question="Those are two things. Which one first?", original="", options=[{"label": part[:1].upper() + part[1:], "prompt": part} for part in parts])
        found = match(r"^(?:(?:i|we)(?:'ve| have)? )?(?:just |already |finally )*(?:finished|completed|turned in|submitted|handed in|did|done with|(?:i'm|i am) (?:all )?done with) (.{2,80}?) (?:(?:that|which) (?:is|was) )?due (?:on |by )?(.{2,40})$", source, "i")
        if found and dated(found.group(2)):
            return go("task.done", "Will complete task", kind="task_done", text=bare(found.group(1)), due=low(found.group(2)))
        found = p_match(GOT_MOVED, source) or p_match(SOMEBODY_MOVED, source)
        if found and dated(found.group(2)):
            name, when = bare(found.group(1)), low(found.group(2))
            if names_item(name, state): return move(name, when)
            if p_test(SCHOOL_WORK, name): return offer(f"{name} {when}")
            if test(CALENDAR_EVENT_NOUN, js_lower(name)): return go("calendar.add", "Will ask before adding", kind="calendar_add", text=f"{name} {when}")
            return None
        found = match(r"^(?:the |my |our )?(.{2,60}?)(?: (?:on|due|for) .{2,40}?)? (?:is|are|was|were|got|has been|have been)(?: now| just)? (?:cancel+ed|called off)$", source, "i")
        if found and names_item(bare(found.group(1)), state):
            return go("calendar.cancel", "Will ask before removing it", kind="calendar_cancel", target=bare(found.group(1)))
        found = match(r"^(?:the |my |our )?(.{2,60}?) (?:isn't|is not|is no longer|aren't|are not|are no longer) due (?:until|till|before|to) (.{2,40})$", source, "i")
        if found and dated(found.group(2)):
            name, when = bare(found.group(1)), low(found.group(2))
            if names_item(name, state): return move(name, when)
            if p_test(SCHOOL_WORK, name): return offer(f"{name} due {when}")
        found = match(r"^(?:the |my |our )?(.{2,60}?) (?:isn't|is not|is no longer|aren't|are not|are no longer) due(?: .{2,40})?$", source, "i")
        if found and names_item(bare(found.group(1)), state): return move(bare(found.group(1)), "")
        found = match(r"^(?:delete|remove|cancel|drop|take|scratch|get rid of) (.{2,60}?) (?:from|off|on|for|due|due on|due by) (.{2,40})$", source, "i")
        if (found and p_test(HAS_DAY, found.group(2)) and not test(NON_CALENDAR_TARGET, js_lower(found.group(1))) and not names_item(bare(sub(r"^(?:get rid of|\S+) ", "", source, "i", 1)), state)
                and (names_item(bare(found.group(1)), state) or p_test(SCHOOL_WORK, found.group(1)))):
            return go("calendar.cancel", "Will ask before removing it", kind="calendar_cancel", target=bare(found.group(1)))
        # "The teacher said the essay is due friday", "the essay might be due friday": shown first, never just saved.
        said = sub(r"\b(?:might|may|could|should|will) be due\b|\b(?:is|are) (?:probably|maybe) due\b", "is due", sub(SOMEBODY_SAID[0], "", source, "i", 1), "i", 1)
        found = match(r"^(?:the |my |our |an? )?(.{2,60}?) (?:is|are) (?:now )?due (?:on |by )?(.{2,40})$", said, "i") if said != source else None
        if found and dated(found.group(2)) and not not_a_plan(said):
            name, when = bare(found.group(1)), low(found.group(2))
            if names_item(name, state): return move(name, when)
            if p_test(SCHOOL_WORK, name): return offer(f"{name} due {when}")
        found = match(r"^(?:add )?(?:the |my |an? )?(.{2,60}?) (?:is |are )?due (every .{3,60})$", source, "i")
        if found and p_test(SCHOOL_WORK, found.group(1)):
            return go("calendar.recurrence", "Will save recurring routine", kind="calendar_recurrence", text=f"{found.group(1)} {found.group(2)}")
        return None

    def parse_pronoun(self, source: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """"it", "this" and "that" are the item from the message before. The app knows which, or asks."""
        known = bool(isinstance(state.get("lastItems"), list) and state.get("lastItems"))
        try:
            timers = float(state.get("activeTimers") or 0)
        except (TypeError, ValueError):
            timers = 0
        busy = bool(dict_or_empty(state.get("widgetContext")).get("activeWidget")) or timers > 0
        name = "(it|this one|that one|this|that|them|these|those|both|both of them|all of them)"

        def item(value: str) -> str:
            return "them" if test(r"^(?:them|these|those|both|all)", value, "i") else "it"

        def go(route_type: str, label: str, **action: Any) -> Dict[str, Any]:
            return {"handledLocally": True, "type": route_type, "label": label, "action": action}

        def first(*patterns: Any) -> Optional["re.Match[str]"]:
            return next((found for found in (match(pattern, source, "i") for pattern in patterns if pattern) if found), None)

        found = first(
            rf"^(?:i(?:'m| am) (?:all )?done with|(?:i(?:'ve| have)? )?(?:just |already |finally )*(?:finished|completed|turned in|submitted|handed in)|done with|finish|complete|check off|cross off|tick off) {name}(?: (?:now|already|today|yesterday|earlier))?$",
            rf"^(?:check|cross|tick) {name} off(?: my list)?$", rf"^mark {name} (?:as |to )?(?:done|finished|complete|completed)$",
            known and rf"^{name} (?:is|are) (?:now |all |already )?(?:done|finished|complete|completed)$", known and rf"^i (?:just |already )?did {name}(?: (?:now|already|today|yesterday))?$")
        if found: return go("task.done", "Will complete task", kind="task_done", text=item(found.group(1)))
        found = first(rf"^(?:reopen|uncheck|untick) {name}$", rf"^i (?:did not|didn't|have not|haven't) (?:actually )?(?:finish|finished|do|done|complete|completed) {name}(?: yet)?$", rf"^mark {name} (?:as )?(?:not done|undone|unfinished|not finished)$", known and rf"^{name} (?:is|are) not (?:done|finished)(?: yet)?$")
        if found: return go("task.reopen", "Will reopen a task", kind="task_reopen", text=item(found.group(1))) if known or state.get("tasks") else None
        # "Remove it" and "cancel it" can also be about an open card or a running timer.
        also = "|remove|drop|cancel" if known or not busy else ""
        found = first(rf"^(?:delete|scratch|get rid of{also}) {name}(?: (?:task|event))?$", rf"^(?:delete|remove|take|drop) {name} (?:from|off(?: of)?) (?:my |the )?(?:tasks|task list|list|calendar|to-?do list)$")
        if found: return go("task.delete", "Will delete it", kind="task_delete", text=item(found.group(1)))
        found = first(rf"^(?:make|set|mark|change|give) {name} (?:to |as |a )?(top|high|medium|normal|low|urgent|important)( priority)?$")
        if found and (known or found.group(3)):
            word = js_lower(found.group(2))
            return go("task.priority", "Will change a priority", kind="task_priority", text=item(found.group(1)), priority="high" if word in {"top", "high", "urgent", "important"} else "low" if word == "low" else "medium")
        found = first(rf"^(?:move|reschedule|push(?: back)?|shift|bump|change|postpone|delay|make|set|put) {name} (?:back )?(?:(?:to|until|till|for|on|due|due on|due by) )?(.{{2,60}})$")
        if not (found and self.looks_temporal(found.group(2)) and not p_test(SHIFT_DATE, js_lower(source))):
            found = first(rf"^{name} (?:is|are) (?:now |actually )*due (?:on |by )?(.{{2,60}})$")
            if not (found and self.looks_temporal(found.group(2))):
                found = first(known and rf"^{name} (?:is|are) (?:now |actually )*(?:on |for )?(.{{2,40}})$")
                if not (found and p_test(HAS_DAY, found.group(2)) and not not_a_plan(source)): found = None
        if found: return go("calendar.move", "Will move it", kind="calendar_move", target=item(found.group(1)), when=js_lower(js_trim(found.group(2))))
        found = first(rf"^(?:move|reschedule|push back|postpone|delay) {name}$")
        if found: return go("calendar.move", "Will ask for a new day", kind="calendar_move", target=item(found.group(1)), when="")
        found = first(rf"^rename {name} (?:to|as) (.{{2,120}})$", known and rf"^(?:call|name) {name} (.{{2,120}})$", known and rf"^change {name} to (.{{2,120}})$")
        if found: return go("task.rename", "Will rename a task", kind="task_rename", target=item(found.group(1)), text=sub(r"^[\"']|[\"']$", "", js_trim(found.group(2))))
        return None

    def parse_plan_offer(self, original: str) -> Optional[Dict[str, Any]]:
        """School work and a day, said as a note: "chem quiz tmrw". AATA asks "Add this?" and saves nothing until yes."""
        source = js_trim(sub(r"\s+", " ", js_str(original)))
        if test(r"\?\s*$", source) or len(source) > 160 or test(r"\bevery\b|[=^]", source, "i") or not_a_plan(source) or p_test(WRITES_FOR_ME, source):
            return None
        words = without_length(source)
        event = len(words.split(" ")) <= 9 and p_test(HAS_DAY, source) and (p_test(HAS_CLOCK, source) or test(CALENDAR_EVENT_NOUN, js_lower(source))) and not p_test(NOT_AN_EVENT, source) and not p_test(DO_BY_DAY, source)
        if not (event or p_test(SCHOOL_WORK, source) or p_test(DO_BY_DAY, source)) or not (p_test(HAS_DAY, source) or p_test(VAGUE_DAY, source)):
            return None
        if test(OFFER_NOT, words, "i"):
            return None
        part = sub(r"[,.;!\s]+$", "", sub(PLAN_LEAD[0], "", source, "i", 1), count=1)
        if part and event and not p_test(SCHOOL_WORK, source):
            return {"handledLocally": True, "type": "calendar.add", "label": "Will add calendar event", "action": {"kind": "calendar_add", "text": part}}
        return {"handledLocally": True, "type": "task.add", "label": "Will ask before adding", "action": {"kind": "plans_add", "parts": [part]}} if part else None

    def parse_task_talk(self, text: str, original: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Tasks and notes in the student's own words. Port of parseTaskTalk."""
        raw = sub(r"[?.!]+$", "", js_trim(js_str(original)))
        source = js_trim(sub(r"\s+", " ", raw))
        untimed = without_length(source)  # "It might take 2 hours" is sure about the day.
        asks = test(r"^(?:what|when|which|where|who|why|how|is|are|do|does|did|can|could|should|will|would)\b", text) or test(r"\?\s*$", js_str(original))

        def bare(value: Any) -> str:
            value = sub(r"^[\"']|[\"']$", "", js_trim(js_str(value)))
            for pattern in (r"^remind me\s+(?:that\s+)?", r"^(?:the|my)\s+", r"^task\s+", r"\s+task$"):
                value = sub(pattern, "", value, "i", 1)
            return js_trim(value)

        def local(route_type: str, label: str, **action: Any) -> Dict[str, Any]:
            return {"handledLocally": True, "type": route_type, "label": label, "action": action}

        found = match(r"^(?:take|add|save|jot down)\s+(?:a |this )?(?:quick )?note(?! ?cards?\b)(?: down)?(?!\s+(?:to\s+(?!self)|for\b|thanking\b))(?:\s*:|\s+(?:to self\s*:?|that|about))?\s+(.+)$", source, "i") or match(r"^(?:make|write)\s+(?:a |this )?(?:quick )?note(?: down)?(?:\s*:|\s+(?:to self\b\s*:?|that\b|of\b))\s*(.+)$", source, "i") or match(r"^note(?: to self)?\s*:\s*(.+)$", source, "i") or match(r"^jot (?:this )?down\s*:?\s+(.+)$", source, "i")
        if found: return local("memory.note", "Will save a note in Memory", kind="memory_note", text=js_trim(found.group(1)))
        found = match(r"^(?:please )?forget (?:that |about |what i (?:said|told you) about )?(.{3,})$", source, "i")
        if found and not test(r"^(?:it|this|that|them|everything|all(?: of it)?|about it)$", found.group(1), "i"):
            return local("memory.delete", "Will remove a memory", kind="memory_delete", text=js_trim(found.group(1)))
        if test(r"^(?:edit|update|change) (?:my |the )?memory(?: file)?$", text): return local("memory.open", "Will open Memory", kind="memory_open")

        if test(r"^(?:(?:what(?:'s| is| are)|show(?: me)?|list|tell me|read me|see) (?:all )?(?:of )?(?:my |the )(?:open |current |remaining |unfinished )?(?:tasks?|to-?dos?|to-?do list|task list|homework)|(?:show(?: me)?|list) (?:all )?(?:open |current |remaining |unfinished )?(?:tasks|to-?dos))(?: (?:right now|now|left))?$|^what do i (?:still )?(?:have|need) (?:left )?to (?:do|finish)$|^what(?:'s| is) left to do$", text): return local("tasks.open", "Will list your tasks", kind="tasks_open")
        found = match(r"^what (?:tasks )?do i (?:still )?(?:have|need) to (?:do|finish) (today|tonight|tomorrow|this week)$|^(?:what (?:are|is) my (?:tasks|homework) (?:for )?|anything (?:else )?due )(today|tonight|tomorrow|this week)$", text)
        if found: return local("calendar.agenda", "Will list what is due", kind="agenda_day", when=found.group(1) or found.group(2))
        if p_test(LEFT_TO_DO, text): return local("tasks.open", "Will list your tasks", kind="tasks_open")
        found = p_match(DUE_ON, text)
        if found: return local("calendar.agenda", "Will list what is due", kind="agenda_day", when=found.group(1) or found.group(2) or found.group(3))
        if p_test(UNDO_LAST, text): return local("task.undo", "Will undo the last change", kind="undo_last")
        if p_test(ALL_TASKS, text): return local("task.clear_all", "Will delete every task", kind="tasks_clear_all")
        if test(r"^(?:clear|remove|delete|hide) (?:all )?(?:of )?(?:my |the )?(?:completed|finished|done)(?: tasks?| ones| items)?$", text): return local("task.clear_completed", "Will clear completed tasks", kind="tasks_clear_completed")
        found = match(r"^(my (?:tasks|to-?dos|homework)(?: for (?:today|tonight|tomorrow|this week))? (?:are|is)|(?:add|i have|here are) (?:these|the following|my) (?:tasks|to-?dos|things)(?: to do| to my list)?|add tasks|tasks)(\s*:|[ \t]*[\n\r]|\s)\s*((?:.|[\n\r])+)$", raw, "i")
        if found and (test(r"[:\n\r]", found.group(2)) or test(r"^add", found.group(1), "i") or (p_test(WORK_LIST, found.group(3)) and not p_test(NOT_A_WORK_LIST, found.group(3)))):
            when = match(r"^my \S+ for (today|tonight|tomorrow|this week)\b", raw, "i")
            return local("task.add", "Will add tasks", kind="tasks_add", text=js_trim(found.group(3)), when=js_lower(when.group(1)) if when else "")
        # "homework: math worksheet, read ch 4, essay" is a list too.
        listed = self.headed_list(original)
        if listed: return local("task.add", "Will add tasks", kind="tasks_add", text=listed["text"], when=listed["when"])
        found = match(r"^add\s+(.+?)\s+(?:to|on|onto) (?:(?:my|the) (?:tasks|task list|to-?do list|to-?dos|list|reminders)|(?:tasks|task list|to-?do list|reminders))$", source, "i")
        if found and not test(r"^[\d\s,.]+$", found.group(1)):
            if test(r"[,;]|\band\b", found.group(1), "i"): return local("task.add", "Will add task", kind="tasks_add", text=js_trim(found.group(1)), when="")
            return local("task.add", "Will add task", kind="task_add", text=js_trim(found.group(1)))

        found = None if asks else match(I_HAVE_TO + rf"({WORK_VERB}\s+(?:.|[\n\r])+)$", raw, "i")
        if found and ((self.looks_temporal(text) and test(r"^(?:i )?need to\b", text)) or p_test(ASKS_FOR_HELP, found.group(1)) or p_test(NOT_WORK_TO_DO, found.group(1))): found = None
        if not found and not asks:
            found = match(I_HAVE_TO + r"((?:study|review|prep|prepare|cram|get ready) for\s+.+)$", raw, "i")
            if found and p_test(ASKS_FOR_HELP, found.group(1)): found = None
        if found: return local("task.add", "Will add tasks", kind="tasks_add", text=js_trim(found.group(1)), when="")
        if not asks and not test(r"\bevery\b", text) and not p_test(ASKS_FOR_HELP, source) and not not_a_plan(source):
            found = p_match(TEST_DAY, source)
            event = found.group(1) if found and self.looks_temporal(js_lower(found.group(1))) else ""
            if not event:
                found = p_match(TEST_IS, source)
                if found and self.looks_temporal(js_lower(found.group(2))) and not test(r"\bdue\b", found.group(2), "i"): event = f"{found.group(1)} {found.group(2)}"
            if event: return local("calendar.add", "Will add calendar event", kind="calendar_add", text=js_trim(event))

        found = match(r"^mark\s+(.+?)\s+(?:as\s+)?(?:not (?:done|finished|complete|completed)|undone|unfinished|incomplete)$", source, "i")
        if found: return local("task.reopen", "Will reopen a task", kind="task_reopen", text=bare(found.group(1)))
        found = match(r"^(?:reopen|undo|uncheck|untick|un-?complete|restore|bring back)\s+(.+)$", source, "i") or match(r"^(?:(?:actually|wait|oh|no|oops|sorry|hmm)[, ]+)*i (?:did not|didn['’]?t|have not|haven['’]?t) (?:actually )?(?:finish(?:ed)?|do|done|completed?)\s+(.+?)(?: yet)?$", source, "i") or match(r"^(?:(?:actually|wait|oh|no|oops|sorry|hmm)[, ]+)*i(?:['’]m| am) not (?:done|finished) with\s+(.+?)(?: yet)?$", source, "i")
        if found and (names_task(bare(found.group(1)), state, True) or names_task(bare(found.group(1)), state)):
            return local("task.reopen", "Will reopen a task", kind="task_reopen", text=bare(found.group(1)))
        found = match(r"^mark\s+(.+?)\s+as\s+(?:done|finished|completed?)$", source, "i")
        if found: return local("task.done", "Will complete task", kind="task_done", text=bare(found.group(1)))
        found = None if asks else match(r"^(?:check|tick|cross)\s+off\s+(.+?)(?:\s+(?:from|on)\s+(?:my|the)\s+list|\s+item)?$", source, "i")
        if found: return local("task.done", "Will complete task", kind="task_done", text=bare(found.group(1)))
        found = None if asks else match(r"^(?:check|tick|cross)\s+(.+?)\s+off(?: my list)?$", source, "i") or match(r"^(.+?)\s+(?:is|are)\s+(?:all |now )?(?:done|finished|completed?)$", source, "i")
        if found and names_task(bare(found.group(1)), state):
            return local("task.done", "Will complete task", kind="task_done", text=bare(found.group(1)))

        found = match(r"^rename\s+(.+?)\s+(?:to|as)\s+(.+)$", source, "i")
        if found and test(r"\b(?:variable|function|method|column|file|folder)\b", found.group(1), "i"): found = None
        if not found:
            found = match(r"^change\s+(.+?)\s+to\s+(.+)$", source, "i")
            if found and not (names_task(bare(found.group(1)), state) and not self.looks_temporal(js_lower(found.group(2))) and not test(r"\bpriority$", found.group(2), "i")):
                found = None
        if found:
            return local("task.rename", "Will rename a task", kind="task_rename", target=bare(found.group(1)), text=sub(r"^[\"']|[\"']$", "", js_trim(found.group(2))))
        found = match(r"^(?:set|change|make)\s+(?:the )?priority (?:of|for|on)\s+(.+?)\s+(?:to |as )?(top|high|medium|normal|low|urgent)$", source, "i") or match(r"^(?:make|set|mark|change|give)\s+(.+?)\s+(?:to |as |a )?(top|high|medium|normal|low|urgent|important)(?: priority)?$", source, "i")
        if found:
            target = sub(r"\s+(?:to|as)$", "", bare(found.group(1)), "i", 1)
            if (test(r"\bpriority\b", source, "i") or names_task(bare(found.group(1)), state)) and names_task(target, state):
                word = js_lower(found.group(2))
                return local("task.priority", "Will change a priority", kind="task_priority", text=target, priority="high" if word in {"top", "high", "urgent", "important"} else "low" if word == "low" else "medium")
        found = p_match(SHIFT_DATE, text)
        if found and not test(NON_CALENDAR_TARGET, bare(found.group(1))):
            sooner = found.group(2) == "up" or test(r"^(?:earlier|sooner)$", found.group(5) or "")
            count = 1 if test(r"^an?$", found.group(3)) else int(found.group(3))
            return local("calendar.move", "Will move it", kind="calendar_move", target=sub(r"\s+back$", "", bare(found.group(1)), count=1), when=f"{count} {found.group(4)}{'' if count == 1 else 's'} {'earlier' if sooner else 'later'}")
        found = match(r"^(?:move|reschedule|push(?: back)?|shift|bump|postpone|delay)\s+(.+?)\s+(?:back\s+)?(?:to|until|till)\s+(.+)$", source, "i")
        if found and self.looks_temporal(js_lower(found.group(2))) and names_task(bare(found.group(1)), state):
            return local("calendar.move", "Will move a task", kind="calendar_move", target=bare(found.group(1)), when=js_lower(js_trim(found.group(2))))
        found = match(r"^(?:push back|postpone|delay|reschedule)\s+(.{2,80})$", source, "i")
        if found and names_task(bare(found.group(1)), state):
            return local("calendar.move", "Will ask for a new day", kind="calendar_move", target=bare(found.group(1)), when="")
        found = match(r"^(?:change|move|set)\s+(?:the )?(?:due date|deadline|date)\s+(?:of|for)\s+(.+?)\s+to\s+(.+)$", source, "i")
        if found: return local("calendar.move", "Will change a due date", kind="calendar_move", target=bare(found.group(1)), when=js_trim(found.group(2)))
        found = None if asks or not_a_plan(source) or p_test(UNSURE, untimed) else match(r"^(.{2,80}?)\s+(?:is|are)\s+(?:now\s+|actually\s+)?due\s+(?:on |by )?(.+)$", source, "i")
        if found and self.looks_temporal(js_lower(found.group(2))):
            if names_task(bare(found.group(1)), state):
                return local("calendar.move", "Will change a due date", kind="calendar_move", target=bare(found.group(1)), when=js_trim(found.group(2)))
            return local("task.add", "Will add task", kind="task_add", text=f"{bare(found.group(1))} due {js_trim(found.group(2))}")
        found = None if asks or not_a_plan(source) or p_test(UNSURE, untimed) else match(r"^(?:(?:add|create|schedule|i(?:'ve| have)?(?: got)?|there(?:'s| is))\s+)?(?:a |an |some |my |the )?(.{2,80}?)\s+due\s+(?:on |by )?(?!to\b)(.+)$", source, "i")
        if found and self.looks_temporal(js_lower(found.group(2))) and not test(CALENDAR_EVENT_NOUN, js_lower(found.group(1))) and not test(r"^(?:remind|remember|put|make|move|change(?!\s+(?:and|&)\s)|show|set|task|tasks|note|todo|new|list|need|plan|anything|something|nothing|everything)\b", found.group(1), "i"):
            return local("task.add", "Will add task", kind="task_add", text=f"{bare(found.group(1))} due {js_trim(found.group(2))}")

        found = match(r"^(?:delete|remove|drop|take|scratch)\s+(.+?)\s+(?:from|off(?: of)?) (?:my |the )?(?:tasks|task list|list|to-?dos?|to-?do list)$", source, "i")
        if not found:
            found = match(r"^(?:delete|remove|drop|get rid of|scratch)\s+(.+)$", source, "i")
            if found and not (not test(r"^(?:memory|memories|note)\b", bare(found.group(1)), "i") and names_task(bare(found.group(1)), state) and not test(CALENDAR_EVENT_NOUN, js_lower(found.group(1)))):
                found = None
        if found: return local("task.delete", "Will delete task", kind="task_delete", text=bare(found.group(1)))
        found = p_match(UNKNOWN_WORK, source)
        if found and not p_test(NOT_ABOUT_TASKS, found.group(1)) and not test(CALENDAR_EVENT_NOUN, js_lower(found.group(1))):
            return local("task.delete", "Will delete task", kind="task_delete", text=bare(found.group(1)))
        found = match(r"^(?:open |show )?(?:me )?(?:my |the )?(week|month) view$", text)
        if found: return local("calendar.open", "Will open Calendar", kind="calendar_open", view=found.group(1))
        return None

    def is_topic(self, text: str) -> bool:
        """"Hoover Dam history": a topic and nothing else. With Web turned on, that is something to look up."""
        return test(r"^(?!(?:(?:hi|hello|hey|yo|thanks?|thank you|thx|ok(?:ay)?|lol|cool|nice|good|great|bye|yes|yeah|no|nope|maybe|sorry|help|please|write|solve|make|give|fix|translate|explain|define|describe|simplify|rewrite|check|show|tell|teach|quiz|open|what|whats|what's|who|whom|whose|when|where|which|has|have|add|start|stop|calculate|convert|factor|graph|plot|try|again|more|shorter|longer|simpler|why|how|can|could|should|would|will|do|does|did|is|are|am|was|were|let'?s)\b))(?=.*[a-z]{4})(?!.*\b(?:story|poem|song|joke|riddle|essay|homework|hw|code|loops?|i|i'?m|me|my|mine|you|your|we|us|our|it|that|this|them)\b)(?!.*[=+*^<>/])(?:[\w'.,-]+ ?){1,6}$", text, "i")

    def is_factual_question(self, text: str) -> bool:
        """An ordinary question about the world. Port of isFactualQuestion."""
        asked = text.replace("\u2019", "'")
        asked = sub(r"^(?:hey |ok |okay |so |and |please )+", "", asked, count=1)
        asked = sub(r"^(?:can|could|would) you (?:please )?(?:tell me|explain)(?: to me)?\s+", "tell me ", asked, count=1)
        asked = js_trim(sub(r"^(?:do you know|i want to know|i wonder)\s+", "", asked, count=1))
        if not test(r"^(?:who|whom|whose|what|when|where|which|why|how|is|are|was|were|did|does|do|has|have|define|describe|explain|tell me)\b|^(?:the )?(?:capital|population|history|causes?|meaning|definition|difference|inventor|founder|purpose|effects?|discovery) (?:of|between)\b", asked) or not (2 if test(r"^(?:define|describe|explain)\b", asked) else 3) <= len(asked.split(" ")) <= 30: return False
        about = sub(r"^explain (?:to me )?", "", sub(r"^tell me (?:some |a )?(?:facts? |more |something )?(?:about )?", "", asked, count=1), count=1)
        about = sub(r"\bthe us\b|\bus(?= (?:president|presidents|vice president|government|civil war|constitution|history|senate|congress|supreme court|army|navy|military|states?|economy|population|dollar|capital|flag|revolution|declaration|treasury|bill of rights)\b)", "united states", about)
        if any(test(rule, about) for rule in (
            r"\b(?:mom|mommy|mum|dad|daddy|grandma|grandpa|granny|aunt|uncle(?! (?:sam|tom))|cousin|boyfriend|girlfriend|bf|gf|roommate|stepmom|stepdad|coach|classmate|teacher|counsell?or)\b|\b(?:brother|sister|mother|father)\b(?! (?:of|teresa|earth|nature|tongue))|\b(?:mr|mrs|ms)\b",
            r"\b(?:pregnant|ignoring|avoiding|dating|jealous|crush|cheating on|mad at|angry (?:at|with)|upset|broke up with|break(?:ing)? up with|ghosting|gossiping|flirting|in love with|friends with|talking to|fighting with|annoyed|annoying|grounded)\b|^(?:is|are|was|why is|why are|why was) (?:\S+ ){1,2}(?:mad|angry|sad|ok|okay|sick|single|mean|absent|home|here|crying|lying|weird|cute|rude|coming|leaving)$|\bdoing$|\b(?:in|at) (?:class|practice|lunch)$",
            r"^(?:(?:short|bedtime|scary|funny|fun|quick) )*(?:story|riddle|tale)\b|\bstory (?:about|where|with)\b",
            r"\d\s*(?:times|over|x|squared|cubed|to the power)\b|\b(?:hundred|thousand|million) times\b|\b(?:what(?:'s| is)|find|value of) [a-z] (?:if|when|in|for)\b|\b\d*[a-z] is \d|\b(?:slope|factorial|hypotenuse|midpoint|perimeter|[xy]-intercept|gcf|lcm|greatest common factor|least common multiple|remainder when)\b|\barea of (?:a|an|the) (?:circle|triangle|square|rectangle|sphere|cylinder|trapezoid)\b|\(\s*-?\d+\s*,",
            r"\b(?:for|while|infinite|nested) loops?\b|\bpointers?\b|\b(?:linked list|hash ?(?:map|table)|binary search|stack overflow|data type|if statement|boolean|syntax error)\b|^(?:what(?:'s| is| are) |define |explain )?(?:an? )?(?:variable|loop|array|string|function|class|object|integer|float|method)s?$",
            r"\b(?:i|i'm|i've|me|my|mine|we|our|us|you|your|yours|aata|sage|vera)\b",
            r"\b(?:it|he|she|they|him|them|these|those|this|that)$|^(?:(?:what|who|why|how|where|when)(?:'s| is| was| are| were| did| does| do)?|is|are|was|were|did|does|do)\s+(?:it|he|she|they|this|that|these|those|there)\b|^(?:it|this|that|these|those)\b",
            r"[=^]|\d\s*[-+*\/\u00d7\u00f7]\s*\d|\d\s*%|\b(?:solve|simplify|factor|integrate|differentiate|calculate|evaluate|convert|equation|plus|minus|multiplied|divided|square root|cube root|derivative|integral|percent of|how many (?:\w+ )?(?:in|are in) (?:a |an |one |\d))\b",
            r"\b(?:code|coding|program|programming|python|javascript|typescript|java|html|css|sql|api|regex|compiler|bug|debug|github|git|script|recursion|algorithm)\b|c\+\+",
            r"\b(?:write|rewrite|draft|compose|brainstorm|pretend|imagine|translate|proofread|poem|haiku|lyrics|joke|slogan|caption|outline)\b",
            r"\b(?:tasks?|to-?dos?|homework|calendar|schedule|reminders?|timer|deadline|due|today|tonight|tomorrow|yesterday|this (?:week|morning|evening|weekend)|right now)\b",
            r"^how to\b|\b(?:should|best way|better|advice|tips|recommend|feel|feeling)\b|^(?:what's|what is|how's|how is) (?:up|new|good|wrong|going|life|everything)\b",
        )): return False
        return not lookup_limit(text)

    def parse_task(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        source = js_trim(sub(r"\s+", " ", js_str(original)))
        if test(r"^(?:open |show |bring up )?(?:my )?(?:tasks|task list|to-?do list|task queue)$|^what is on my to-?do list$", text):
            return {"handledLocally": True, "type": "tasks.open", "label": "Will open widget: Tasks", "action": {"kind": "tasks_open"}}
        add = (match(r"^(?:add task:?|task:?|new task:?|create a task called)\s+(.+)$", source, "i")
               or match(r"^add\s+(.+?)\s+to (?:my )?(?:tasks|task list|reminders)$", source, "i")
               or match(r"^(?:add|create|make)\s+(?:a\s+)?(?:new\s+)?task(?:\s*:)?\s+(?:to\s+)?(.+)$", source, "i")
               or match(r"^(?:put)\s+(.+?)\s+on (?:my )?(?:list|task list)$", source, "i")
               or match(r"^(?:remind me to|remember to|make a reminder to|don'?t let me forget to)\s+(.+)$", source, "i"))
        if add: return {"handledLocally": True, "type": "task.add", "label": "Will add task", "action": {"kind": "task_add", "text": js_trim(add.group(1))}}
        if test(r"^(i need to|need to)\b", text) and (self.looks_temporal(text) or test(r"\bby\b", text)):
            return {"handledLocally": True, "type": "task.add", "label": "Will add task", "action": {"kind": "task_add", "text": sub(r"^(i need to|need to)\s*", "", original, "i", 1)}}
        complete = (match(r"^(?:done|complete|mark done|mark complete)\s+(.+)$", source, "i")
                    or match(r"^mark\s+(.+?)\s+(?:done|complete)$", source, "i")
                    or match(r"^(?:finish|check off)\s+(.+?)(?:\s+item)?$", source, "i"))
        if complete and not test(r"^(?:complete|finish)\s+(?:the|this)\s+(?:square|sentence|equation|pattern|sequence|phrase|analogy|quote|lyrics?)\b", source, "i"): return {"handledLocally": True, "type": "task.done", "label": "Will complete task", "action": {"kind": "task_done", "text": js_trim(complete.group(1))}}
        if test(r"^(delete|remove) task\b", text):
            return {"handledLocally": True, "type": "task.delete", "label": "Will delete task", "action": {"kind": "task_delete", "text": sub(r"^(delete|remove) task\s*", "", original, "i", 1)}}
        delete_named = match(r"^(?:delete|remove)\s+(?:the|my)\s+task\s+(?:about|called|named|for|on)?\s*(.{2,80})$", text) or match(r"^(?:delete|remove)\s+(?:the|my)\s+(.{2,80}?)\s+task$", text)
        if delete_named:
            target = sub(r"^the\s+", "", delete_named.group(1), count=1)
            return {"handledLocally": True, "type": "task.delete", "label": f'Will delete task "{target}"', "action": {"kind": "task_delete", "text": target}}
        if test(r"^clear completed$", text): return {"handledLocally": True, "type": "task.clear_completed", "label": "Will clear completed tasks", "action": {"kind": "tasks_clear_completed"}}
        return None

    def parse_focus(self, text: str, original: str) -> Optional[Dict[str, Any]]:
        if test(r"^(?:focus mode|start focus|start deep work|focus for\s+\d+\s+minutes?|(?:start|begin) (?:a )?\d+[- ]minute focus (?:timer|block)|i need \d+ minutes? of focus)\b", text):
            return {"handledLocally": True, "type": "focus.start", "label": "Will start focus workspace", "action": {"kind": "focus_start", "text": original}}
        if test(r"^(pause|stop) focus$", text): return {"handledLocally": True, "type": "focus.pause", "label": "Will pause focus", "action": {"kind": "focus_pause"}}
        if test(r"^(resume|continue) focus$", text): return {"handledLocally": True, "type": "focus.resume", "label": "Will resume focus", "action": {"kind": "focus_resume"}}
        if test(r"^(end|finish|stop) focus$", text): return {"handledLocally": True, "type": "focus.end", "label": "Will end focus", "action": {"kind": "focus_end"}}
        return None

    def parse_browser_read(self, text: str, original: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        has_url = test(r"\bhttps?:\/\/\S+|\bwww\.[^\s]+", original, "i")
        asks_read = test(r"\b(read|fetch|load|summarize|summarise|explain|teach me from|quiz me (?:from|on)|use this site|use this page)\b|^(?:(?:please|can you|could you)\s+)*(?:look ?up|search(?: for)?)\s+(?:https?:\/\/|www\.)", original, "i")
        return self.browser_read_route(original, state) if has_url and asks_read else None

    def browser_read_route(self, original: str, state: Dict[str, Any]) -> Dict[str, Any]:
        if not truthy(state.get("webMode")):
            return {"handledLocally": True, "type": "live_data.required", "label": "Web required: browser read", "action": {"kind": "web_required", "query": original, "reason": "browser_read"}, "cleanedInput": original}
        return {"handledLocally": False, "type": "browser.read", "label": "Will read webpage", "toolMode": "browser_read", "cleanedInput": original}

    def parse_weather(self, text: str, original: str, state: Dict[str, Any], web_enabled_for_request: bool = False) -> Optional[Dict[str, Any]]:
        if not self.is_weather_request(text):
            return None
        if not (truthy(state.get("webMode")) or web_enabled_for_request):
            return {"handledLocally": True, "type": "live_data.required", "label": "Web required: weather", "action": {"kind": "web_required", "query": original, "reason": "weather"}}
        inline_location = self.extract_weather_location(text)
        location = inline_location or state.get("defaultWeatherLocation") or None
        if not location:
            return {"handledLocally": True, "type": "weather.location_required", "label": "Weather needs location", "action": {"kind": "weather_location_required", "query": original}}
        cleaned = original if inline_location else f"{original} in {location}"
        return {"handledLocally": False, "type": "web.weather", "label": f"Will get weather: {location}", "toolMode": "weather", "cleanedInput": cleaned}

    def looks_temporal(self, text: str) -> bool:
        plain = plain_words(text)
        return p_test(HAS_DAY, plain) or p_test(VAGUE_DAY, plain) or p_test(HAS_CLOCK, plain)

    def is_explicit_web_request(self, text: str) -> bool:
        return (test(r"^(search|google|look up|lookup|find sources|find me|find a|find an|find|show me|give me|recommend|suggest|pull up|open|play|watch|web search)\b", text)
                and (test(r"\b(website|websites|site|sites|resource|resources|source|sources|search|look up|lookup|news|price|score|weather|practice|prep)\b", text) or p_test(RESOURCE_REQUEST_PATTERN, text) or p_test(MEDIA_SEARCH_PATTERN, text)))

    def is_academic_domain_request(self, text: str) -> bool:
        return p_test(ACADEMIC_DOMAIN_PATTERN, text)

    def is_academic_resource_request(self, text: str) -> bool:
        # "Make me a study guide" asks the AI to write one, not to find one.
        if test(r"^(?:(?:can|could|will|would) (?:you|u) |please |pls )*(?:make|write|create|build|generate|draft)(?: me| us)? (?:a |an |some |my )?(?:\w+ )?(?:study guide|study notes|practice (?:questions?|problems?|test|quiz))\b", text, "i"): return False
        return p_test(ACADEMIC_DOMAIN_PATTERN, text) and not self.is_general_knowledge_framing(text) and (p_test(RESOURCE_REQUEST_PATTERN, text) or p_test(ACADEMIC_RESOURCE_CONTEXT_PATTERN, text))

    def is_academic_live_data_request(self, text: str) -> bool:
        return p_test(ACADEMIC_LIVE_DOMAIN_PATTERN, text) and p_test(ACADEMIC_LIVE_INFO_PATTERN, text)

    def extract_academic_domain(self, text: str) -> str:
        found = p_match(ACADEMIC_DOMAIN_PATTERN, text)
        return sub(r"\s+", " ", found.group(0)).upper() if found else ""

    def is_lock_in_request(self, text: str) -> bool:
        if self.is_general_knowledge_framing(text):
            return False
        return p_test(LOCKIN_PATTERN, text) or test(r"\b(help me|i need to|lets|let's|get me|put me in|start)\b.*\block\s*in\b", text) or test(r"\block\s*in\b.*\b(for|on)\b", text)

    def extract_lock_in_topic(self, text: str) -> str:
        value = sub(r"^(help me|i need to|lets|let's|get me|put me in)\s+", "", js_str(text), "i", 1)
        value = sub(r"^(start\s+)?", "", value, "i", 1)
        value = sub(r"\block\s*in(?:\s+mode)?(?:\s+(?:for|on))?\b", "", value, "i", 1)
        value = sub(r"\bacademic\b", "", value, "i", 1)
        return js_trim(sub(r"\s+", " ", value))

    def has_file_reference(self, text: str, allow_contextual_this: bool = False) -> bool:
        return p_test(FILE_REFERENCE_PATTERN, text) or (allow_contextual_this and test(r"\b(this|it|that)\b", text))

    def is_file_study_request(self, text: str, allow: bool = False) -> bool:
        return self.has_file_reference(text, allow) and (p_test(FILE_TEACH_PATTERN, text) or p_test(FILE_QUIZ_PATTERN, text) or p_test(FILE_PLAN_PATTERN, text))

    def is_file_teach_request(self, text: str, allow: bool = False) -> bool:
        return self.has_file_reference(text, allow) and p_test(FILE_TEACH_PATTERN, text)

    def is_file_quiz_request(self, text: str, allow: bool = False) -> bool:
        return self.has_file_reference(text, allow) and p_test(FILE_QUIZ_PATTERN, text)

    def is_file_plan_request(self, text: str, allow: bool = False) -> bool:
        return self.has_file_reference(text, allow) and p_test(FILE_PLAN_PATTERN, text)

    def file_study_action(self, text: str) -> str:
        if self.is_file_quiz_request(text): return "quiz"
        if self.is_file_plan_request(text): return "plan"
        if self.is_file_teach_request(text): return "teach"
        return "review"

    def is_weather_request(self, text: str) -> bool:
        if about_heat(text):
            return False
        if not test(r"\b(weather|temperature|forecast|rain|raining|snow|snowing|humidity|wind|aqi)\b", text):
            return False
        if test(r"\b(?:poem|haiku|story|song|joke|essay|paragraph|lyrics|metaphor)\b", text):
            return False
        if test(r"^(?:what causes|why does|why do|how does|how do|explain|define|what (?:is|are)) (?:it )?(?:the )?(?:rain|raining|snow|snowing|wind|acid rain)\b(?!.*\b(?:today|tonight|tomorrow|now|forecast|in|at)\b)", text):
            return False
        has_live_cue = test(r"\b(today|tomorrow|now|right now|forecast|temperature|rain|raining|snow|snowing|humidity|wind|aqi)\b", text) or test(r"\b(?:in|for|at)\s+[a-z][a-z\s,.'-]{1,80}[?.!]?$", text)
        if self.is_general_knowledge_framing(text) and not has_live_cue:
            return False
        return True

    def unsupported_device_capability(self, text: str) -> str:
        if test(r"\b(bluetooth)\b", text) and test(r"\b(turn|toggle|enable|disable|connect|disconnect)\b", text): return "Bluetooth control"
        if test(r"\b(brightness|screen brightness)\b", text) and test(r"\b(set|change|raise|lower|increase|decrease|turn)\b", text): return "display brightness"
        if test(r"\b(spotify|music)\b", text) and test(r"\b(play|pause|skip|next|previous|open|launch)\b", text): return "media app control"
        if test(r"\b(window|app window)\b", text) and test(r"\b(move|resize|send|minimize|maximize)\b", text): return "desktop window control"
        for source, label in UNSUPPORTED_CONTROL_RULES:
            if test(source, text): return label
        return ""

    def extract_weather_location(self, text: str) -> str:
        found = match(r"\b(?:in|for|at)\s+([a-z][a-z\s,.'-]{1,80})[?.!]?$", text, "i")
        if not found:
            return ""
        value = sub(r"\b(today|tomorrow|now|right now|forecast|weather|temperature)\b", "", found.group(1), "i")
        value = sub(r"[?.!]+$", "", value)
        return js_trim(sub(r"\s+", " ", value))

    def is_code_request(self, text: str) -> bool:
        return test(r"\b(write|build|create|make|implement|code)\b.*\b(code|script|program|app|website|html|css|javascript|typescript|python|java|c\+\+|function|class|algorithm|linked list|utility|component|tests?)\b", text)

    def is_live_data_request(self, text: str) -> bool:
        if self.is_academic_live_data_request(text): return True
        if self.is_general_knowledge_framing(text): return False
        if test(r"\b(weather|temperature|forecast|humidity|wind|aqi)\b", text) and not about_heat(text): return True
        if test(r"\b(latest|breaking news|news today|today's news)\b", text): return True
        if test(r"\b(news|stock|stocks|crypto|score|sports score)\b", text) and test(r"\b(current|latest|today|now|right now)\b", text): return True
        if test(r"\b(stock price|crypto price|price of|sports score|score today)\b", text): return True
        if test(r"\b(price)\b", text) and test(r"\b(current|latest|today|now|right now|bitcoin|btc|ethereum|eth|aapl|tsla|nvda|googl|msft)\b", text): return True
        if test(r"\bcurrent\b.*\b(president|prime minister|governor|mayor|ceo|office holder)\b|\bwho (?:is|are) the current\b", text): return True
        return False

    def is_study_request(self, text: str) -> bool:
        return test(r"\b(quiz me|test me|make me a quiz|create a quiz|generate a quiz|active recall|flashcards?|help me study|prepare me|prep me|sat prep|psat prep|gpa planning|review uploaded notes|review uploaded file|teach this|teach me|walk me through|teach me the uploaded|teach me this file|practice questions|ap csa|study guide|study plan|uploaded file|uploaded notes|this pdf|the pdf)\b", text) or test(r"\b(explain this|review this|break down this)\b", text)

    def study_subtype(self, text: str) -> Optional[Dict[str, str]]:
        if test(r"\b(quiz me|test me|make me a quiz|create a quiz|generate a quiz|practice questions|give me questions|quiz on|quiz about)\b", text):
            return {"subtype": "quiz", "topic": clean_study_topic(text, r"\b(quiz me on|quiz me|test me on|test me|make me a quiz on|make me a quiz|create a quiz on|create a quiz|generate a quiz on|generate a quiz|practice questions on|give me questions on|quiz on|quiz about)\b")}
        if test(r"\b(active recall|flashcards?|flashcard me|make flashcards|create flashcards|what should i remember)\b", text):
            return {"subtype": "recall", "topic": clean_study_topic(text, r"\b(active recall on|active recall|flashcards? for|flashcards? on|flashcard me on|flashcard me|make flashcards for|create flashcards for|what should i remember about)\b")}
        if test(r"\b(study plan|plan my study|study schedule|how should i study|prepare me for|prep me for|help me prepare|roadmap for)\b", text):
            return {"subtype": "plan", "topic": clean_study_topic(text, r"\b(study plan for|plan my study session for|plan my study|study schedule for|how should i study for|prepare me for|prep me for|help me prepare for|roadmap for)\b")}
        if test(r"\b(review my weak topics|what should i review|review uploaded notes|review uploaded file|review this|review this pdf|review the pdf|analyze this pdf|analyze uploaded file|break down this pdf|break down this file)\b", text):
            return {"subtype": "review", "topic": clean_study_topic(text, r"\b(review my weak topics|what should i review|review uploaded notes|review uploaded file|review this pdf|review the pdf|review this|analyze this pdf|analyze uploaded file|break down this pdf|break down this file)\b")}
        if test(r"\b(teach me|teach this|walk me through)\b", text):
            return {"subtype": "explain", "topic": clean_study_topic(text, r"\b(teach me about|teach me|teach this|walk me through)\b")}
        if test(r"\b(explain|what is|what are)\b", text) and test(r"\b(ap csa|sat|psat|calculus|algebra|biology|chemistry|physics|history|study|homework|assignment|test|exam|concept|uploaded file|uploaded notes|this file|this pdf|the pdf)\b", text):
            return {"subtype": "explain", "topic": clean_study_topic(text, r"\b(explain|what is|what are)\b")}
        if self.is_study_request(text):
            return {"subtype": "explain", "topic": text}
        return None

    def is_planning_request(self, text: str) -> bool:
        return test(r"\b(plan my|plan the|plan this|schedule my|make a plan|draft a plan|build a plan|create a plan|roadmap|catch up plan|deadline plan)\b", text)

    def is_deep_request(self, text: str) -> bool:
        return test(r"\b(explain|analyze|compare|evaluate|develop|argue|why|how|plan|strategy|architecture|debug|review|derive|prove|tradeoffs?|nuanced)\b", text)

    def is_general_knowledge_framing(self, text: str) -> bool:
        return test(r"^(what causes|why does|why do|how does|how do|explain|what is|what are|define)\b", text)


def js_display(value: Any) -> str:
    """`${value}` for a label: undefined and null print as words in JS."""
    if value is None:
        return "undefined"
    return js_str(value) if value != "" else ""


# ---- Contract v2 --------------------------------------------------------------------------

_AGENT_BY_MODE = {"sage_only": "sage", "vera_only": "vera", "peer_review": "peer_review"}


def to_contract(decision: Dict[str, Any]) -> Dict[str, Any]:
    """The v2 route contract (ROUTE_CONTRACT_VERSION) for one decision."""
    action = dict_or_empty(decision.get("action"))
    kind = js_str(action.get("kind"))
    category = js_str(dict_or_empty(decision.get("intent")).get("category"))
    clarification = None
    agent = None
    if category == "system.security":
        output_kind = "refusal"
    elif kind in {"clarification", "weather_location_required"} or decision.get("type") == "clarification.required":
        output_kind = "clarification"
    elif kind == "web_required":
        output_kind = "permission"
    elif decision.get("handledLocally"):
        output_kind = "action"
    else:
        output_kind = "answer"
    if output_kind in {"clarification", "refusal"}:
        clarification = {
            "question": js_str(action.get("question")) or "Where should AATA get the location for this weather request?",
            "options": [{"label": js_str(o.get("label")), "prompt": js_str(o.get("prompt"))} for o in action.get("options") or [] if isinstance(o, dict)],
        }
    elif output_kind == "permission":
        clarification = {"question": "This needs web access, which is off.", "options": []}
    if output_kind == "answer":
        agent = _AGENT_BY_MODE.get(js_str(decision.get("agentMode"))) or ("vera" if decision.get("routeTarget") == "VERA_RESPONSE" else "sage")
    return {
        "contract_version": ROUTE_CONTRACT_VERSION,
        "authority": ROUTE_AUTHORITY,
        "execution_id": decision.get("executionId") or uid("execution"),
        "normalized_input": js_str(decision.get("originalInput")),
        "output_kind": output_kind,
        "intent": js_str(decision.get("type")),
        "rule_id": js_str(decision.get("ruleId")),
        "action": {k: v for k, v in action.items() if k != "idempotencyKey"} if output_kind == "action" else None,
        "agent": agent,
        "tool_mode": js_str(decision.get("toolMode")) or "none",
        "clarification": clarification,
        "reason": js_str(decision.get("label")),
    }


def validate_route(route: Dict[str, Any]) -> None:
    required = {"contract_version", "authority", "execution_id", "normalized_input", "output_kind", "intent",
                "rule_id", "action", "agent", "tool_mode", "clarification", "reason"}
    if not isinstance(route, dict) or not required.issubset(route):
        raise ValueError("The router produced an incomplete route contract.")
    if route["contract_version"] != ROUTE_CONTRACT_VERSION or route["authority"] != ROUTE_AUTHORITY:
        raise ValueError("The route came from a non-authoritative contract.")
    if "confidence" in route:
        raise ValueError("Routes carry a rule_id, not an invented confidence.")
    kind = route["output_kind"]
    if kind not in OUTPUT_KINDS:
        raise ValueError("The router produced an unsupported output kind.")
    if route["tool_mode"] not in ROUTE_TOOL_MODES:
        raise ValueError("The router produced an unsupported tool mode.")
    if not route["rule_id"] or not route["execution_id"]:
        raise ValueError("The route is missing its rule or execution id.")
    if kind == "action" and not (isinstance(route["action"], dict) and route["action"].get("kind")):
        raise ValueError("An action route needs an action kind.")
    if kind == "answer" and route["agent"] not in AGENTS:
        raise ValueError("An answer route needs an agent.")
    if kind in {"clarification", "permission", "refusal"}:
        clarification = route["clarification"]
        if not isinstance(clarification, dict) or not isinstance(clarification.get("question"), str) or not isinstance(clarification.get("options"), list):
            raise ValueError("A clarification route needs a question and options.")
        for option in clarification["options"]:
            if not isinstance(option, dict) or not isinstance(option.get("label"), str) or not isinstance(option.get("prompt"), str):
                raise ValueError("Each clarification option needs a label and a prompt.")


# ---- Parity -------------------------------------------------------------------------------

PARITY_FIELDS = ("handledLocally", "type", "action", "toolMode", "agentMode", "agentOverride", "cleanedInput",
                 "contextual", "category", "routeTarget", "message", "response", "label")
_VOLATILE_KEYS = {"idempotencyKey"}


def _strip_volatile(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _strip_volatile(v) for k, v in value.items() if k not in _VOLATILE_KEYS and v is not None}
    if isinstance(value, list):
        return [_strip_volatile(v) for v in value]
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def parity_view(decision: Dict[str, Any]) -> Dict[str, Any]:
    """The parts of a decision both routers must agree on. JSON drops undefined, so a field
    that is absent and a field that is null compare equal."""
    view = {}
    for field in PARITY_FIELDS:
        if field == "label" and decision.get("type") == "calendar.add":
            continue  # calendarAddLabel parses dates; not ported.
        value = _strip_volatile(decision.get(field))
        if value is not None and value is not False:
            view[field] = value
    intent = dict_or_empty(decision.get("intent"))
    view["intentSubtype"] = intent.get("subtype")
    return view


def compare_decisions(js_decision: Dict[str, Any], py_decision: Dict[str, Any]) -> List[Dict[str, Any]]:
    js_view = parity_view(js_decision)
    py_view = parity_view(py_decision)
    return [
        {"field": key, "js": js_view.get(key), "py": py_view.get(key)}
        for key in sorted(set(js_view) | set(py_view))
        if js_view.get(key) != py_view.get(key)
    ]


def route_input(value: Any, state: Optional[Dict[str, Any]] = None, preview: bool = False, now_ms: Optional[float] = None) -> Dict[str, Any]:
    """One routing decision plus its validated v2 contract."""
    router = AATARouter(lambda: state or {}, now_ms)
    decision = router.preview(value) if preview else router.route(value)
    contract = to_contract(decision)
    validate_route(contract)
    return {"decision": decision, "contract": contract}
