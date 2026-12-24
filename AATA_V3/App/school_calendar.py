"""A/B block-cycle arithmetic over a district academic calendar.

A block schedule does not repeat weekly. The cycle letter advances one step per *school
day*, so it drifts across weekdays and, critically, past every holiday: if Monday is an A
day and Friday is a student holiday, the following Monday is a B day. Treating "Days A" as
a weekly recurrence — which is what the calendar layer previously did for every class —
produces a schedule that is correct for about a week and confidently wrong afterwards.

Everything here is a deterministic projection over the calendar file, so it is replayable
and testable rather than a stored counter that can drift out of sync.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterator

CALENDAR_PATH = Path(__file__).resolve().parent.parent / "Data" / "AATA_SchoolCalendar.json"


class SchoolCalendarError(RuntimeError):
    """The calendar file is missing or unusable."""


@lru_cache(maxsize=4)
def load_calendar(path: str | None = None) -> dict[str, Any]:
    target = Path(path) if path else CALENDAR_PATH
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise SchoolCalendarError(f"No school calendar at {target}.") from exc
    except json.JSONDecodeError as exc:
        raise SchoolCalendarError(f"School calendar at {target} is not valid JSON: {exc}") from exc
    for required in ("firstDay", "lastDay", "cycle", "nonSchoolDays"):
        if required not in data:
            raise SchoolCalendarError(f"School calendar is missing '{required}'.")
    return data


def _parse(value: str) -> date:
    return date.fromisoformat(str(value))


def non_school_days(calendar: dict[str, Any], include_conditional: bool = True) -> set[date]:
    """Dates with no classes. Bad-weather make-up days are only used if school was
    cancelled earlier, so they count as non-school until the district says otherwise."""
    out: set[date] = set()
    for entry in calendar.get("nonSchoolDays", []):
        if not include_conditional and entry.get("conditional"):
            continue
        out.add(_parse(entry["date"]))
    return out


def is_school_day(day: date, calendar: dict[str, Any]) -> bool:
    if day.weekday() >= 5:                      # Saturday/Sunday
        return False
    if not (_parse(calendar["firstDay"]) <= day <= _parse(calendar["lastDay"])):
        return False
    return day not in non_school_days(calendar)


def no_cycle_days(calendar: dict[str, Any]) -> set[date]:
    """School days that run a special schedule and do not advance the A/B rotation.

    An exam day is the known case: classes do not meet normally, so the cycle picks up where
    it left off the next day. Counting such a day as an ordinary cycle day shifts every
    later date onto the wrong letter — silently, and for the rest of the year.
    """
    return {_parse(entry["date"]) for entry in calendar.get("noCycleDays", [])}


def is_cycle_day(day: date, calendar: dict[str, Any]) -> bool:
    return is_school_day(day, calendar) and day not in no_cycle_days(calendar)


def school_days(start: date, end: date, calendar: dict[str, Any]) -> Iterator[date]:
    day = start
    while day <= end:
        if is_school_day(day, calendar):
            yield day
        day += timedelta(days=1)


def cycle_days(start: date, end: date, calendar: dict[str, Any]) -> Iterator[date]:
    day = start
    while day <= end:
        if is_cycle_day(day, calendar):
            yield day
        day += timedelta(days=1)


def count_school_days(start: date, end: date, calendar: dict[str, Any]) -> int:
    return sum(1 for _ in school_days(start, end, calendar))


def count_cycle_days(start: date, end: date, calendar: dict[str, Any]) -> int:
    return sum(1 for _ in cycle_days(start, end, calendar))


def cycle_letter(day: date, calendar: dict[str, Any]) -> str:
    """Which cycle letter falls on `day`, or "" if it is not a school day.

    Counts school days from the anchor rather than calendar days, which is what makes
    holidays shift the cycle instead of being skipped over.
    """
    if not is_cycle_day(day, calendar):
        return ""
    cycle = calendar["cycle"]
    letters = list(cycle.get("letters") or ["A", "B"])
    anchor = _parse(cycle["anchorDate"])
    try:
        offset = letters.index(str(cycle.get("anchorLetter") or letters[0]))
    except ValueError as exc:
        raise SchoolCalendarError("anchorLetter is not one of the configured cycle letters.") from exc

    if day >= anchor:
        elapsed = count_cycle_days(anchor, day, calendar) - 1
    else:
        elapsed = -count_cycle_days(day, anchor, calendar) + 1
    return letters[(offset + elapsed) % len(letters)]


def instructional_weeks(start: date, end: date, calendar: dict[str, Any]) -> list[tuple[date, date]]:
    """The Mon-Fri windows that actually contain class, numbered as a syllabus numbers them.

    Syllabi count "Week 3" in instructional weeks, so a week with no school at all
    (Thanksgiving, Spring Break) is not counted rather than being counted and skipped.
    Returns (first_school_day, last_school_day) per week, which is what a deadline like
    "Week 5: Unit Test" needs to land on.
    """
    weeks: list[tuple[date, date]] = []
    cursor = start - timedelta(days=start.weekday())      # back up to that week's Monday
    while cursor <= end:
        week_days = [
            day for day in (cursor + timedelta(days=offset) for offset in range(5))
            if start <= day <= end and is_school_day(day, calendar)
        ]
        if week_days:
            weeks.append((week_days[0], week_days[-1]))
        cursor += timedelta(days=7)
    return weeks


def quarter_week(quarter_name: str, week_number: int, calendar: dict[str, Any]) -> tuple[date, date] | None:
    """Resolve "Quarter 1", week 3 to the real dates of that instructional week."""
    for term in calendar.get("terms", []):
        if str(term.get("name", "")).strip().lower() == str(quarter_name).strip().lower():
            weeks = instructional_weeks(_parse(term["start"]), _parse(term["end"]), calendar)
            if 1 <= week_number <= len(weeks):
                return weeks[week_number - 1]
            return None
    return None


def meeting_dates(letter: str, start: date, end: date, calendar: dict[str, Any]) -> list[date]:
    """Every school day in [start, end] whose cycle letter matches."""
    wanted = str(letter or "").strip().upper()
    if not wanted:
        return []
    return [day for day in cycle_days(start, end, calendar) if cycle_letter(day, calendar) == wanted]
