"""Turn class syllabi and unit calendars into dated calendar items.

Teachers publish plans in at least three shapes, and this module normalises all of them
onto real dates:

* **dated** — a unit calendar that already names the day ("A: M 8/17", "8/17 A").
* **quarter_weeks** — a syllabus that only says "Quarter 1, Week 3". These are resolved
  through `school_calendar.quarter_week`, which counts instructional weeks the way a
  syllabus counts them.
* **fixed** — a one-off deadline stated in prose ("finish a full draft by February 16").

Classification exists so the calendar can distinguish *a thing that is due* from *what the
class happens to be covering*. A syllabus line is mostly the latter; the deadlines are the
part worth putting in front of someone.

Nothing here writes to the calendar. `build_items` returns candidates, in keeping with the
project rule that nothing is stored on the user's behalf without review.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field, asdict
from datetime import date
from pathlib import Path
from typing import Any

import school_calendar as sc

PLANS_PATH = Path(__file__).resolve().parent.parent / "Data" / "AATA_CoursePlans.json"

# Ordered: the first pattern that matches wins, so "Mock AP Exam" is an exam rather than
# being caught by a looser rule later.
KIND_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    # A bare "Exam" has to count: "Multiple Choice Question Review and Exam" is a real
    # exam and was being filed as a topic because only specific phrasings were listed.
    ("exam", re.compile(r"\b(exam|ap testing|test|summative assessment)\b", re.I)),
    ("quiz", re.compile(r"\b(quiz|reading check|concept check)\b", re.I)),
    ("due", re.compile(r"\b(due|turn in|submit|deadline|finish a full draft|binder check)\b", re.I)),
    ("assignment", re.compile(r"\b(homework|hw|annotated bibliography|lab notebook|practice frq|frq practice)\b", re.I)),
]

# Lines that mention an assessment but are lessons *about* one. Checked before the
# patterns above, so "Test Review" and "Mock AP Exam Score Review" stay topics — putting
# a fake exam on the calendar is worse than missing a lesson title.
NOT_A_DEADLINE = re.compile(
    r"\b(test review|review for|exam review|prepare for|practice test|"
    r"retest remediation|score review|remediations?)\b", re.I)


@dataclass
class PlanItem:
    """One dated line from a course plan, still a candidate until approved."""
    course: str
    title: str
    kind: str                      # exam | quiz | due | assignment | topic
    date: str                      # ISO
    period: str = ""
    cycle_day: str = ""
    room: str = ""
    teacher: str = ""
    source: str = ""               # where this line came from, so it can be checked
    warnings: list[str] = field(default_factory=list)

    @property
    def is_deadline(self) -> bool:
        return self.kind in {"exam", "quiz", "due", "assignment"}

    def to_dict(self) -> dict[str, Any]:
        return {**asdict(self), "isDeadline": self.is_deadline}


def classify(text: str) -> str:
    """What kind of thing a plan line describes."""
    value = str(text or "")
    if NOT_A_DEADLINE.search(value):
        # "Test Review" is a lesson about an upcoming test, not the test.
        return "topic"
    for kind, pattern in KIND_PATTERNS:
        if pattern.search(value):
            return kind
    return "topic"


def split_lines(text: str) -> list[str]:
    """A single cell often lists several things ("Binder Check 1.1-1.5; Test Review")."""
    parts = re.split(r"\s*[;\n]\s*|\s+●\s*", str(text or ""))
    return [p.strip(" .-•") for p in parts if p and p.strip(" .-•")]


def load_plans(path: str | None = None) -> dict[str, Any]:
    target = Path(path) if path else PLANS_PATH
    try:
        return json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise RuntimeError(f"No course plans at {target}.") from exc


def build_items(plans: dict[str, Any], calendar: dict[str, Any]) -> list[PlanItem]:
    """Expand every course plan into dated candidates, deadlines first."""
    items: list[PlanItem] = []
    for course in plans.get("courses", []):
        meta = {
            "course": course.get("title", "Untitled course"),
            "period": str(course.get("period", "")),
            "cycle_day": str(course.get("cycleDay", "")),
            "room": str(course.get("room", "")),
            "teacher": str(course.get("teacher", "")),
        }
        source = str(course.get("source", ""))
        for entry in course.get("items", []):
            for item in _expand(entry, meta, source, calendar):
                items.append(item)
    items.sort(key=lambda item: (item.date, item.course))
    return items


def _expand(entry: dict[str, Any], meta: dict[str, str], source: str,
            calendar: dict[str, Any]) -> list[PlanItem]:
    text = str(entry.get("text", "")).strip()
    if not text:
        return []

    warnings: list[str] = []
    when: date | None = None

    if entry.get("date"):
        try:
            when = date.fromisoformat(str(entry["date"]))
        except ValueError:
            warnings.append("unreadable date")
    elif entry.get("quarter") and entry.get("week"):
        window = sc.quarter_week(str(entry["quarter"]), int(entry["week"]), calendar)
        if window:
            # A week-numbered syllabus gives no weekday, so anchor to the last day of that
            # week the class actually meets. Using the week's last school day regardless
            # put A-day classes on B days about half the time, since the cycle drifts.
            meetings = sc.meeting_dates(meta.get("cycle_day", ""), window[0], window[1], calendar)
            when = meetings[-1] if meetings else window[1]
            warnings.append("date inferred from the syllabus week, not stated")
        else:
            warnings.append(f"{entry['quarter']} week {entry['week']} is outside the calendar")

    if when is None:
        return []

    if not sc.is_school_day(when, calendar):
        warnings.append("falls on a non-school day")
    elif meta.get("cycle_day"):
        letter = sc.cycle_letter(when, calendar)
        if letter != meta["cycle_day"]:
            # A deadline stated as a date ("full draft due by February 16") need not land
            # on a day the class meets. Keep the date the teacher gave and say so, rather
            # than quietly shifting it to the next class and misquoting the syllabus.
            warnings.append(
                f"not a {meta['cycle_day']}-day class meeting"
                + (f" ({letter} day)" if letter else " (no classes rotate that day)")
            )

    results: list[PlanItem] = []
    for line in split_lines(text):
        results.append(PlanItem(
            title=line,
            kind=classify(line),
            date=when.isoformat(),
            source=source,
            warnings=list(warnings),
            **meta,
        ))
    return results


def deadlines(items: list[PlanItem]) -> list[PlanItem]:
    return [item for item in items if item.is_deadline]
