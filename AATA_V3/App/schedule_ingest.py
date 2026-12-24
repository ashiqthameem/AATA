"""Turn a screenshot of a class schedule into calendar events.

Pipeline: macOS Vision reads the pixels (offline, free, no API key), the rows are
reconstructed into a table, then parsed deterministically. A model is only needed when
the deterministic pass cannot find classes — parsing this shape of table does not
require inference, and keeping it deterministic makes it testable and replayable.

Nothing here writes to the calendar. `extract_schedule` returns *candidates* for the
user to approve, per the project rule that user facts are never stored silently.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, asdict
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable

# Weekday tokens as they appear in schedule tables, mapped to iCalendar day codes.
# Order matters: longer tokens first so "Th" is not consumed by "T".
DAY_TOKENS: list[tuple[str, str]] = [
    ("SU", "SU"), ("SUN", "SU"), ("SUNDAY", "SU"),
    ("SA", "SA"), ("SAT", "SA"), ("SATURDAY", "SA"),
    ("TH", "TH"), ("THU", "TH"), ("THUR", "TH"), ("THURS", "TH"), ("THURSDAY", "TH"),
    ("TU", "TU"), ("TUE", "TU"), ("TUES", "TU"), ("TUESDAY", "TU"),
    ("MO", "MO"), ("M", "MO"), ("MON", "MO"), ("MONDAY", "MO"),
    ("WE", "WE"), ("W", "WE"), ("WED", "WE"), ("WEDNESDAY", "WE"),
    ("FR", "FR"), ("F", "FR"), ("FRI", "FR"), ("FRIDAY", "FR"),
    ("T", "TU"), ("R", "TH"), ("U", "SU"),
]
DAY_LOOKUP = {token: code for token, code in DAY_TOKENS}
ICAL_WEEKDAY = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}

TIME_RANGE = re.compile(
    r"(\d{1,2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?\s*(?:-|–|—|to)\s*"
    r"(\d{1,2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?"
)
DATE_RANGE = re.compile(
    r"([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?\s*(?:-|–|—|to|through)\s*"
    r"(?:([A-Za-z]{3,9})\.?\s+)?(\d{1,2})(?:,?\s*(\d{4}))?",
)
# Portals often print the term as slash dates ("Term 1 (08/11/26 - 10/08/26)"), which the
# month-name pattern above cannot see. Without this the term silently comes back empty and
# every class recurs forever.
NUMERIC_DATE_RANGE = re.compile(
    r"(\d{1,2})/(\d{1,2})/(\d{2,4})\s*(?:-|–|—|to|through)\s*(\d{1,2})/(\d{1,2})/(\d{2,4})"
)
ROOM_HINT = re.compile(r"^(?:room\s*)?(?:[A-Z]{0,3}\s?\d{1,4}[A-Z]?|lab\s+[A-Z0-9]+|gym|aud(?:itorium)?)$", re.I)
# Block schedules label meeting days by cycle letter ("Days A") rather than by weekday.
# These do not map to weekdays at all: an A/B cycle advances one letter per *school day*,
# so it drifts across the week and past holidays.
CYCLE_DAY = re.compile(r"\bday(?:s)?\s*([A-Z])\b", re.I)


@dataclass
class ClassEvent:
    """One recurring class, still a candidate until the user approves it."""
    title: str
    days: list[str]
    start_time: str = ""          # "HH:MM" 24h
    end_time: str = ""
    room: str = ""
    teacher: str = ""
    period: str = ""
    term_start: str = ""          # ISO date
    term_end: str = ""
    source_row: str = ""          # the OCR text this came from, so the user can check
    confidence: float = 0.0
    warnings: list[str] = field(default_factory=list)
    cycle_day: str = ""           # "A"/"B" for block schedules; empty for weekday schedules
    # A class split around a lunch shift meets twice in one day (12:18-1:18, then
    # 1:48-2:18). start_time/end_time hold the first block; the rest live here so the
    # calendar can leave the lunch gap free instead of showing one long class.
    extra_blocks: list[dict[str, str]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _normalize_days(raw: str) -> list[str]:
    """'M, W, F' / 'MWF' / 'Tue & Thu' -> ['MO','WE','FR']."""
    if not raw:
        return []
    text = raw.upper().replace(".", " ")
    codes: list[str] = []

    # Separated forms first: commas, slashes, ampersands, whitespace.
    parts = [p for p in re.split(r"[,\s/&]+", text) if p]
    if len(parts) > 1 or (parts and parts[0] in DAY_LOOKUP):
        for part in parts:
            if part in DAY_LOOKUP:
                codes.append(DAY_LOOKUP[part])
        if codes:
            return list(dict.fromkeys(codes))

    # Run-together forms: MWF, TTh, MTWThF. Every character must be consumed by a day
    # token, otherwise ordinary words qualify — "US Government" yields U/R/M/T and
    # outscores the real day column, which silently stole the course name.
    compact = re.sub(r"[^A-Z]", "", text)
    if not compact or len(compact) > 10:
        return []
    index = 0
    while index < len(compact):
        for size in (5, 4, 3, 2, 1):
            token = compact[index:index + size]
            if token in DAY_LOOKUP:
                codes.append(DAY_LOOKUP[token])
                index += size
                break
        else:
            return []            # leftover letters mean this was never a day list
    return list(dict.fromkeys(codes))


def _parse_time_range(raw: str) -> tuple[str, str, list[str]]:
    """'12:40 - 1:30 PM' -> ('12:40', '13:30', []).

    A meridiem written once applies to both ends; if that ordering is impossible the
    start is flipped, which is what '11:00 - 1:00 PM' actually means.
    """
    ranges = _parse_time_ranges(raw)
    if not ranges:
        return "", "", ["unreadable time"] if TIME_RANGE.search(raw or "") else []
    return ranges[0][0], ranges[0][1], ranges[0][2]


def _parse_time_ranges(raw: str) -> list[tuple[str, str, list[str]]]:
    """Every time range on the row, in order.

    A class split around a lunch shift prints two ranges ("12:18 PM - 1:18 PM" and
    "1:48 PM - 2:18 PM"). `search` only ever saw the first, so the second half of the
    class was silently dropped.
    """
    return [parsed for match in TIME_RANGE.finditer(raw or "")
            if (parsed := _range_from_match(match))[0]]


def _range_from_match(match: re.Match) -> tuple[str, str, list[str]]:
    sh, sm, smer, eh, em, emer = match.groups()
    warnings: list[str] = []

    # Minutes and meridiem are both optional, which made any hyphenated pair of numbers a
    # time: "Homework Problems 1-3" became 01:00-03:00 and "P1-04-1" became 01:00-04:00.
    # Reading a homework calendar with OCR produced seven phantom classes that way.
    # A time needs to look like one — minutes on either side, or an am/pm marker.
    if not (sm or em or smer or emer):
        return "", "", []

    def to_minutes(hour: str, minute: str | None, meridiem: str | None) -> int | None:
        h, m = int(hour), int(minute or 0)
        if h > 23 or m > 59:
            return None
        if meridiem:
            token = meridiem.lower().replace(".", "")
            if token.startswith("p") and h != 12:
                h += 12
            if token.startswith("a") and h == 12:
                h = 0
        return h * 60 + m

    end_meridiem = emer or smer
    start_meridiem = smer or emer
    start = to_minutes(sh, sm, start_meridiem)
    end = to_minutes(eh, em, end_meridiem)
    if start is None or end is None:
        return "", "", ["unreadable time"]

    if start >= end and not smer and end_meridiem:
        flipped = to_minutes(sh, sm, "am" if end_meridiem.lower().startswith("p") else "pm")
        if flipped is not None and flipped < end:
            start = flipped
    if start >= end:
        warnings.append("end time is not after start time")

    return f"{start // 60:02d}:{start % 60:02d}", f"{end // 60:02d}:{end % 60:02d}", warnings


def _parse_date(month: str | None, day: str, year: str | None, fallback_year: int) -> date | None:
    if not month:
        return None
    key = month.strip().lower()[:4]
    number = MONTHS.get(key) or MONTHS.get(key[:3])
    if not number:
        return None
    try:
        return date(int(year) if year else fallback_year, number, int(day))
    except ValueError:
        return None


def find_term_range(rows: Iterable[str], today: date | None = None) -> tuple[str, str]:
    """Pull 'Term: Aug 24, 2026 - Dec 18, 2026' out of the page text."""
    today = today or date.today()
    for text in rows:
        if not re.search(r"\b(term|semester|quarter|session|dates?)\b", text, re.I):
            continue
        numeric = NUMERIC_DATE_RANGE.search(text)
        if numeric:
            mo1, dy1, yr1, mo2, dy2, yr2 = (int(g) for g in numeric.groups())
            try:
                start = date(yr1 + 2000 if yr1 < 100 else yr1, mo1, dy1)
                end = date(yr2 + 2000 if yr2 < 100 else yr2, mo2, dy2)
            except ValueError:
                continue
            if end < start:
                end = date(end.year + 1, end.month, end.day)
            return start.isoformat(), end.isoformat()

        match = DATE_RANGE.search(text)
        if not match:
            continue
        m1, d1, y1, m2, d2, y2 = match.groups()
        start = _parse_date(m1, d1, y1 or y2, today.year)
        end = _parse_date(m2 or m1, d2, y2 or y1, today.year)
        if start and end:
            if end < start:                      # range crossed a year boundary
                end = date(end.year + 1, end.month, end.day)
            return start.isoformat(), end.isoformat()
    return "", ""


def _looks_like_header(cells: list[str]) -> bool:
    joined = " ".join(cells)
    # A row carrying an actual time is data, never a header. Some portals label each row
    # inline ("Period 1 ... Days A ... Room 101") rather than using a separate header
    # row, so counting these words alone discarded every single class.
    if TIME_RANGE.search(joined):
        return False
    hits = sum(word in joined.upper() for word in ("PERIOD", "COURSE", "DAYS", "TIME", "ROOM", "TEACHER", "CLASS", "SUBJECT"))
    return hits >= 3


def parse_rows(rows: list[list[str]], today: date | None = None) -> list[ClassEvent]:
    """Turn reconstructed table rows into class candidates."""
    flat = [" ".join(cells) for cells in rows]
    term_start, term_end = find_term_range(flat, today)
    events: list[ClassEvent] = []

    for cells in rows:
        if _looks_like_header(cells) or not cells:
            continue
        joined = " ".join(cells)
        blocks = _parse_time_ranges(joined)
        if not blocks:
            continue                       # a class row must carry a time
        start_time, end_time, time_warnings = blocks[0]
        # A class split around a lunch shift meets twice on the same day; keep the later
        # blocks so the gap stays free instead of collapsing into one long class.
        extra_blocks = [{"start_time": s, "end_time": e} for s, e, _ in blocks[1:]]

        # Block schedules name their meeting days by cycle letter, not weekday.
        cycle_day = ""
        cycle_cell_index = -1
        for index, cell in enumerate(cells):
            found = CYCLE_DAY.search(cell)
            if found:
                cycle_day, cycle_cell_index = found.group(1).upper(), index
                break

        days: list[str] = []
        day_cell_index = -1
        if not cycle_day:
            for index, cell in enumerate(cells):
                if TIME_RANGE.search(cell):
                    continue
                candidate = _normalize_days(cell)
                if candidate and len(candidate) >= len(days):
                    days, day_cell_index = candidate, index

        period = ""
        period_match = re.match(r"^period\s+(\d{1,2}[A-Z]?)\b", " ".join(cells).strip(), re.I)
        if cells and re.fullmatch(r"\d{1,2}", cells[0].strip()):
            period = cells[0].strip()
        elif period_match:
            period = period_match.group(1)

        # Title: the widest remaining text cell that is not a day/time/room/period.
        title, room, teacher = "", "", ""
        leftovers: list[str] = []
        for index, cell in enumerate(cells):
            text = cell.strip()
            if not text or index == day_cell_index:
                continue
            if text == period or TIME_RANGE.search(text):
                continue
            if re.fullmatch(r"period\s+\d{1,2}[A-Z]?", text, re.I):
                continue
            # One cell often carries several things at once ("Days A   Room 101").
            # Strip what has already been consumed instead of discarding the whole cell,
            # which is how every room went missing.
            text = CYCLE_DAY.sub(" ", text).strip()
            room_match = re.search(r"\broom\s*([A-Z]{0,3}\s?\d{1,4}[A-Z]?)\b", text, re.I)
            if room_match:
                room = room or room_match.group(1).strip()
                text = (text[:room_match.start()] + " " + text[room_match.end():]).strip()
            if not text:
                continue
            if ROOM_HINT.fullmatch(text):
                room = room or text
                continue
            leftovers.append(text)

        if len(leftovers) == 1:
            title = leftovers[0]
        elif leftovers:
            # "Longest string wins" put the teacher in the title whenever the name ran
            # longer than the course ("TEACHER THREE" beats "CLASS 3 A"). Word
            # count separates them far more reliably: a course name carries more words
            # than a person's name in every portal layout seen so far. Length only breaks
            # ties, which is what distinguishes "CLASSNUMBER4 A" from "TEACHER FOUR".
            ranked = sorted(leftovers, key=lambda text: (len(text.split()), len(text)))
            teacher = ranked[0]
            title = ranked[-1]

        warnings = list(time_warnings)
        if not days and not cycle_day:
            warnings.append("no meeting days found")
        if not title:
            warnings.append("course name unclear")

        confidence = 1.0
        if warnings:
            confidence -= 0.25 * len(warnings)

        events.append(ClassEvent(
            title=title or "Untitled class",
            days=days,
            start_time=start_time,
            end_time=end_time,
            room=room,
            teacher=teacher,
            period=period,
            term_start=term_start,
            term_end=term_end,
            source_row=joined,
            confidence=max(0.0, round(confidence, 2)),
            warnings=warnings,
            cycle_day=cycle_day,
            extra_blocks=extra_blocks,
        ))
    return events


def first_occurrence(event: ClassEvent) -> date | None:
    """Earliest term day matching one of the event's weekdays."""
    if not event.term_start:
        return None
    try:
        start = date.fromisoformat(event.term_start)
    except ValueError:
        return None
    if not event.days:
        return start
    wanted = {ICAL_WEEKDAY[d] for d in event.days if d in ICAL_WEEKDAY}
    for offset in range(7):
        day = start + timedelta(days=offset)
        if day.weekday() in wanted:
            return day
    return start


def _ics_escape(value: str) -> str:
    return (value.replace("\\", "\\\\").replace(";", r"\;")
                 .replace(",", r"\,").replace("\n", r"\n"))


def _fold(line: str) -> str:
    """RFC 5545 caps lines at 75 octets; continuations start with a space."""
    raw = line.encode("utf-8")
    if len(raw) <= 75:
        return line
    chunks, start = [], 0
    while start < len(raw):
        end = min(start + (75 if not chunks else 74), len(raw))
        while end > start and (raw[end - 1] & 0xC0) == 0x80:   # don't split a codepoint
            end -= 1
        chunks.append(raw[start:end].decode("utf-8"))
        start = end
    return "\r\n ".join(chunks)


def _ics_header(calendar_name: str) -> list[str]:
    return [
        "BEGIN:VCALENDAR", "VERSION:2.0",
        "PRODID:-//AATA//Schedule Ingest//EN",
        "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
        f"X-WR-CALNAME:{_ics_escape(calendar_name)}",
    ]


def _vevent(uid: str, stamp: str, start: datetime, end: datetime, summary: str,
            *, rdates: list[date] | None = None, rrule: str = "", location: str = "",
            description: str = "", alarm_minutes: int | None = 10) -> list[str]:
    lines = [
        "BEGIN:VEVENT",
        f"UID:{uid}",
        f"DTSTAMP:{stamp}",
        f"DTSTART:{start.strftime('%Y%m%dT%H%M%S')}",
        f"DTEND:{end.strftime('%Y%m%dT%H%M%S')}",
        _fold(f"SUMMARY:{_ics_escape(summary)}"),
    ]
    if rrule:
        lines.append(rrule)
    if rdates:
        # An A/B cycle cannot be written as an RRULE — it advances per school day, so it
        # drifts across weekdays and past holidays. RDATE lists the real meetings instead
        # of approximating them with a weekly rule that would be wrong within a fortnight.
        stamps = [f"{day.strftime('%Y%m%d')}T{start.strftime('%H%M%S')}" for day in rdates]
        lines.append(_fold(f"RDATE:{','.join(stamps)}"))
    if location:
        lines.append(_fold(f"LOCATION:{_ics_escape(location)}"))
    if description:
        lines.append(_fold(f"DESCRIPTION:{_ics_escape(description)}"))
    if alarm_minutes is not None:
        lines += [
            "BEGIN:VALARM", "ACTION:DISPLAY",
            _fold(f"DESCRIPTION:{_ics_escape(summary)} starts in {alarm_minutes} minutes"),
            f"TRIGGER:-PT{alarm_minutes}M", "END:VALARM",
        ]
    lines.append("END:VEVENT")
    return lines


def _as_datetime(day: date, hhmm: str) -> datetime:
    hour, minute = hhmm.split(":")
    return datetime(day.year, day.month, day.day, int(hour), int(minute))


def events_to_ics(events: list[ClassEvent], calendar_name: str = "Class Schedule",
                  school_calendar: dict[str, Any] | None = None) -> str:
    """Build an .ics Apple Calendar imports.

    Weekday classes ("MWF") get a normal weekly RRULE. Block classes ("Days A") get
    explicit RDATEs computed from the academic calendar, because no recurrence rule can
    express a cycle that advances per school day. Passing no school_calendar leaves a
    block class as a single occurrence rather than inventing a weekly pattern for it.
    """
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = _ics_header(calendar_name)

    for index, event in enumerate(events):
        if not event.start_time or not event.end_time:
            continue

        meetings: list[date] = []
        if event.cycle_day and school_calendar and event.term_start and event.term_end:
            import school_calendar as _sc
            meetings = _sc.meeting_dates(
                event.cycle_day,
                date.fromisoformat(event.term_start),
                date.fromisoformat(event.term_end),
                school_calendar,
            )
            if not meetings:
                continue
            begin = meetings[0]
        else:
            begin = first_occurrence(event)
            if not begin:
                continue

        details = " • ".join(d for d in (
            f"Period {event.period}" if event.period else "",
            f"Teacher: {event.teacher}" if event.teacher else "",
            f"{event.cycle_day} day" if event.cycle_day else "",
        ) if d)
        rrule = ""
        if event.days and event.term_end:
            until = date.fromisoformat(event.term_end).strftime("%Y%m%d")
            rrule = f"RRULE:FREQ=WEEKLY;BYDAY={','.join(event.days)};UNTIL={until}T235959Z"

        # A class split around a lunch shift is two meetings, not one long block, so each
        # half becomes its own event and the lunch gap stays free.
        blocks = [(event.start_time, event.end_time)] + [
            (b["start_time"], b["end_time"]) for b in event.extra_blocks
        ]
        for part, (start_time, end_time) in enumerate(blocks):
            uid = f"aata-class-{index}-{part}-{begin.strftime('%Y%m%d')}-{abs(hash(event.title)) % 10**8}@aata.local"
            lines += _vevent(
                uid, stamp,
                _as_datetime(begin, start_time), _as_datetime(begin, end_time),
                event.title,
                rdates=meetings[1:] if meetings else None,
                rrule=rrule, location=event.room, description=details,
            )

    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def plan_items_to_ics(items: list[dict[str, Any]], calendar_name: str = "Class Deadlines") -> str:
    """Deadlines as all-day events, so they sit at the top of the day in Apple Calendar."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = _ics_header(calendar_name)
    for index, item in enumerate(items):
        try:
            when = date.fromisoformat(str(item.get("date", "")))
        except ValueError:
            continue
        title = str(item.get("title", "")).strip()
        if not title:
            continue
        course = str(item.get("course", ""))
        kind = str(item.get("kind", ""))
        summary = f"{course}: {title}" if course else title
        notes = [f"Type: {kind}"] if kind else []
        # Warnings ride along so an inferred date is visible in the calendar itself, not
        # just in the app that generated it.
        notes += [f"Note: {w}" for w in (item.get("warnings") or [])]
        lines += [
            "BEGIN:VEVENT",
            f"UID:aata-plan-{index}-{when.strftime('%Y%m%d')}-{abs(hash(title)) % 10**8}@aata.local",
            f"DTSTAMP:{stamp}",
            f"DTSTART;VALUE=DATE:{when.strftime('%Y%m%d')}",
            f"DTEND;VALUE=DATE:{(when + timedelta(days=1)).strftime('%Y%m%d')}",
            _fold(f"SUMMARY:{_ics_escape(summary)}"),
        ]
        if notes:
            lines.append(_fold(f"DESCRIPTION:{_ics_escape(chr(10).join(notes))}"))
        lines += [
            "BEGIN:VALARM", "ACTION:DISPLAY",
            _fold(f"DESCRIPTION:{_ics_escape(summary)}"),
            "TRIGGER:-P1D", "END:VALARM",     # remind the evening before
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def to_calendar_records(events: list[ClassEvent]) -> list[dict[str, Any]]:
    """Shape approved classes for Flagship's calendar.json store."""
    records = []
    for index, event in enumerate(events):
        begin = first_occurrence(event)
        records.append({
            "id": f"class-{index}-{event.title.lower().replace(' ', '-')[:32]}",
            "title": event.title,
            "type": "class",
            "date": begin.isoformat() if begin else event.term_start,
            "startTime": event.start_time,
            "endTime": event.end_time,
            "location": event.room,
            "recurrence": {
                "frequency": "weekly",
                "byDay": event.days,
                "until": event.term_end,
            } if event.days else None,
            "notes": " • ".join(d for d in (
                f"Period {event.period}" if event.period else "",
                f"Teacher: {event.teacher}" if event.teacher else "",
            ) if d),
            "source": "schedule_screenshot",
        })
    return records
