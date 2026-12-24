"""Schedule screenshot -> calendar events.

The OCR step needs macOS Vision and a real image, so it is exercised separately; these
tests cover the deterministic parsing that turns recognised table rows into events,
which is where the ambiguity actually lives.
"""

from __future__ import annotations

import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "App"))

from schedule_ingest import (  # noqa: E402
    ClassEvent, _normalize_days, _parse_time_range, events_to_ics,
    find_term_range, first_occurrence, parse_rows, to_calendar_records,
)

# The exact rows macOS Vision produces for a school-portal screenshot, including the
# two mistakes it actually makes: a dropped period number and "III" read as "I!!".
OCR_ROWS = [
    ["Westfield High School • Student Portal", "Fall Term 2026"],
    ["My Class Schedule"],
    ["Term: Aug 24, 2026 - Dec 18, 2026"],
    ["PERIOD", "COURSE", "DAYS", "TIME", "ROOM", "TEACHER"],
    ["1", "AP Calculus BC", "M, W, F", "8:00 - 9:15 AM", "204", "Nguyen"],
    ["2", "AP Physics C", "T, Th", "9:25 - 10:55 AM", "311", "Alvarez"],
    ["English IV Honors", "M, T, W, Th", "11:05 - 11:50 AM", "128", "Whitfield"],
    ["4", "US Government", "M, W, F", "12:40 - 1:30 PM", "217", "Brooks"],
    ["5", "Computer Science III", "T, Th", "1:40 - 3:10 PM", "Lab B", "Okafor"],
    ["6", "Spanish I!!", "M, W", "3:20 - 4:05 PM", "142", "Delgado"],
    ["Note: No class Nov 23 - Nov 27 (Thanksgiving Break)."],
    ["Final exams begin Dec 14, 2026."],
]


class DayParsingTests(unittest.TestCase):
    def test_separated_forms(self) -> None:
        self.assertEqual(_normalize_days("M, W, F"), ["MO", "WE", "FR"])
        self.assertEqual(_normalize_days("T, Th"), ["TU", "TH"])
        self.assertEqual(_normalize_days("Tue & Thu"), ["TU", "TH"])
        self.assertEqual(_normalize_days("M/W/F"), ["MO", "WE", "FR"])

    def test_run_together_forms(self) -> None:
        self.assertEqual(_normalize_days("MWF"), ["MO", "WE", "FR"])
        self.assertEqual(_normalize_days("TTh"), ["TU", "TH"])
        self.assertEqual(_normalize_days("MTWThF"), ["MO", "TU", "WE", "TH", "FR"])

    def test_ordinary_words_are_never_days(self) -> None:
        """Course names are full of day letters; they must not parse as a day list.

        "US Government" yields U->SU, R->TH, M->MO, T->TU under a permissive scan,
        which outscored the real day column and stole the course name.
        """
        for phrase in ("US Government", "Computer Science III", "English IV Honors",
                       "AP Calculus BC", "Spanish", "Okafor", "Whitfield"):
            self.assertEqual(_normalize_days(phrase), [], f"{phrase!r} parsed as weekdays")

    def test_duplicates_collapse(self) -> None:
        self.assertEqual(_normalize_days("M, M, W"), ["MO", "WE"])


class TimeParsingTests(unittest.TestCase):
    def test_single_meridiem_applies_to_both_ends(self) -> None:
        self.assertEqual(_parse_time_range("8:00 - 9:15 AM")[:2], ("08:00", "09:15"))
        self.assertEqual(_parse_time_range("1:40 - 3:10 PM")[:2], ("13:40", "15:10"))

    def test_noon_crossing_flips_the_start(self) -> None:
        """'12:40 - 1:30 PM' is after lunch; '11:00 - 1:00 PM' starts in the morning."""
        self.assertEqual(_parse_time_range("12:40 - 1:30 PM")[:2], ("12:40", "13:30"))
        self.assertEqual(_parse_time_range("11:00 - 1:00 PM")[:2], ("11:00", "13:00"))

    def test_midnight_and_noon_edges(self) -> None:
        self.assertEqual(_parse_time_range("12:00 AM - 1:00 AM")[:2], ("00:00", "01:00"))
        self.assertEqual(_parse_time_range("12:00 PM - 12:45 PM")[:2], ("12:00", "12:45"))

    def test_unreadable_time_is_reported_not_guessed(self) -> None:
        self.assertEqual(_parse_time_range("sometime later")[:2], ("", ""))
        self.assertEqual(_parse_time_range("25:00 - 26:00")[:2], ("", ""))

    def test_en_dash_and_to_separators(self) -> None:
        self.assertEqual(_parse_time_range("8:00 – 9:15 AM")[:2], ("08:00", "09:15"))
        self.assertEqual(_parse_time_range("8:00 to 9:15 AM")[:2], ("08:00", "09:15"))


class TimeFalsePositiveTests(unittest.TestCase):
    """Minutes and meridiem are both optional in the time pattern, so any hyphenated pair
    of numbers used to parse as a time. Reading a unit calendar (homework, not
    classes) with macOS Vision turned "Homework Problems 1-3" into 01:00-03:00 and produced seven
    phantom classes from a document that contains no class schedule at all."""

    def test_bare_number_ranges_are_not_times(self) -> None:
        for text in ["Homework Problems 1-3", "P1-04-1", "chapters 2-7", "8-10",
                     "Read Chapters 8-18", "sections 1-6"]:
            self.assertEqual(_parse_time_range(text)[:2], ("", ""), text)

    def test_real_times_still_parse(self) -> None:
        for text, expected in [
            ("9:10 AM - 10:30 AM", ("09:10", "10:30")),
            ("12:40 - 1:30 PM", ("12:40", "13:30")),
            ("8 - 9 AM", ("08:00", "09:00")),          # no minutes, but a meridiem
            ("1:12 PM - 1:52 PM", ("13:12", "13:52")),
            ("11:00 - 1:00 PM", ("11:00", "13:00")),
        ]:
            self.assertEqual(_parse_time_range(text)[:2], expected, text)


# A made-up homework calendar with the mistakes macOS Vision makes on such a page: a table border
# read as "|", commas read as periods, and bullet noise.
VISION_NOISE_ROWS = [
    ["Unit 1 Homework Calendar"],
    ["9/14 A", "|9/15 B", "9/16 A", "9/17 B - Assembly"],
    ["START OF UNIT", ":", "Chapter 1 notes"],
    ["Intro", "Graphing"],
    ["•..", "Pendulum Lab"],
    ["HW:", "HW:"],
    ["Read Book 1A. 1B. 3C", "•", "Read Book 2A-2D, 4A-4D"],
    ["Watch V1-02-1 and take notes", "Watch V1-02-2 & take notes"],
    ["Homework Problems 1-3"],
]


class OcrNoiseTests(unittest.TestCase):
    def test_a_document_without_a_class_schedule_yields_no_classes(self) -> None:
        """Feeding the wrong document must produce nothing, not a list of junk candidates
        that buries the real ones."""
        self.assertEqual(parse_rows(VISION_NOISE_ROWS), [])


class TermRangeTests(unittest.TestCase):
    def test_reads_term_dates(self) -> None:
        self.assertEqual(
            find_term_range(["Term: Aug 24, 2026 - Dec 18, 2026"]),
            ("2026-08-24", "2026-12-18"),
        )

    def test_year_carried_from_the_far_end(self) -> None:
        self.assertEqual(
            find_term_range(["Term: Aug 24 - Dec 18, 2026"]),
            ("2026-08-24", "2026-12-18"),
        )

    def test_range_crossing_new_year_advances(self) -> None:
        start, end = find_term_range(["Semester dates: Sep 2, 2026 - Jan 15"])
        self.assertEqual(start, "2026-09-02")
        self.assertEqual(end, "2027-01-15")

    def test_absent_term_is_blank_not_invented(self) -> None:
        self.assertEqual(find_term_range(["My Class Schedule"]), ("", ""))


class RowParsingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.events = parse_rows(OCR_ROWS)

    def test_finds_every_class_and_skips_chrome(self) -> None:
        self.assertEqual(len(self.events), 6)
        self.assertEqual(
            [e.title for e in self.events],
            ["AP Calculus BC", "AP Physics C", "English IV Honors",
             "US Government", "Computer Science III", "Spanish I!!"],
        )

    def test_fields_land_in_the_right_columns(self) -> None:
        gov = next(e for e in self.events if e.title == "US Government")
        self.assertEqual(gov.days, ["MO", "WE", "FR"])
        self.assertEqual((gov.start_time, gov.end_time), ("12:40", "13:30"))
        self.assertEqual(gov.room, "217")
        self.assertEqual(gov.teacher, "Brooks")
        self.assertEqual(gov.period, "4")

    def test_non_numeric_room_is_still_a_room(self) -> None:
        cs = next(e for e in self.events if e.title == "Computer Science III")
        self.assertEqual(cs.room, "Lab B")
        self.assertEqual(cs.teacher, "Okafor")

    def test_term_applies_to_every_class(self) -> None:
        for event in self.events:
            self.assertEqual(event.term_start, "2026-08-24")
            self.assertEqual(event.term_end, "2026-12-18")

    def test_rows_without_a_time_are_not_classes(self) -> None:
        """Header, title and footnote rows must not become events."""
        titles = [e.title for e in self.events]
        self.assertNotIn("My Class Schedule", titles)
        self.assertFalse(any("Thanksgiving" in t for t in titles))
        self.assertFalse(any("Final exams" in t for t in titles))


# A made-up A/B block schedule in a common portal layout, which breaks a parser in four
# separate ways the synthetic fixture above never exercised: cycle letters instead of
# weekdays, a class split around a lunch shift, slash-formatted term dates, and per-row
# labels ("Period 1 ... Days A ... Room 101") that tripped the header heuristic.
BLOCK_ROWS = [
    ["USER  (SCHOOL)"],
    ["2028 - 2029", "Print Schedule", "Term 1", "(09/06/28 - 11/03/28)"],
    ["Period 1", "(9:10 AM - 10:30 AM)", "CLASS 1 A", "TEACHER ONE", "Days A   Room 101"],
    ["Period 2", "(10:36 AM - 11:56 AM)", "CLASS 2 A", "TEACHER TWO", "Days A   Room 102"],
    ["Period 3C", "(12:02 PM - 12:42 PM)", "(1:12 PM - 1:52 PM)", "CLASS 3 A", "TEACHER THREE", "Days A   Room 103"],
    ["Period 4", "(2:20 PM - 3:40 PM)", "CLASSNUMBER4 A", "TEACHER FOUR", "Days A   Room 104"],
    ["Period 5", "(9:10 AM - 10:30 AM)", "CLASS 5 A", "TEACHER FIVE", "Days B   Room 105"],
    ["Period 6", "(10:36 AM - 11:56 AM)", "CLASS 6 A", "TEACHER SIX", "Days B   Room 106"],
    ["Period 7C", "(12:02 PM - 12:42 PM)", "(1:12 PM - 1:52 PM)", "CLASS 7 A", "TEACHER ONE", "Days B   Room 101"],
    ["Period 8", "(2:20 PM - 3:40 PM)", "CLASS 8 A", "TEACHER SEVEN", "Days B   Room 107"],
]


class BlockScheduleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.events = parse_rows(BLOCK_ROWS)

    def test_every_class_is_found(self) -> None:
        """Per-row labels used to trip the header heuristic, which discarded all eight."""
        self.assertEqual(len(self.events), 8)
        self.assertEqual([e.period for e in self.events],
                         ["1", "2", "3C", "4", "5", "6", "7C", "8"])

    def test_cycle_letters_replace_weekdays(self) -> None:
        self.assertEqual([e.cycle_day for e in self.events], list("AAAABBBB"))
        for event in self.events:
            self.assertEqual(event.days, [], "a block class has no fixed weekday")

    def test_course_and_teacher_are_not_swapped(self) -> None:
        """'Longest wins' put TEACHER THREE in the title over CLASS 3 A."""
        by_period = {e.period: e for e in self.events}
        self.assertEqual(by_period["3C"].title, "CLASS 3 A")
        self.assertEqual(by_period["3C"].teacher, "TEACHER THREE")
        self.assertEqual(by_period["5"].title, "CLASS 5 A")
        self.assertEqual(by_period["5"].teacher, "TEACHER FIVE")
        # A two-word course must still beat a two-word teacher name.
        self.assertEqual(by_period["4"].title, "CLASSNUMBER4 A")
        self.assertEqual(by_period["4"].teacher, "TEACHER FOUR")

    def test_rooms_survive_sharing_a_cell_with_the_cycle_letter(self) -> None:
        self.assertEqual([e.room for e in self.events],
                         ["101", "102", "103", "104", "105", "106", "101", "107"])

    def test_lunch_split_keeps_both_blocks(self) -> None:
        """Period 3C meets 12:02-12:42, breaks for C lunch, then resumes 1:12-1:52.
        Only the first block used to survive."""
        third = next(e for e in self.events if e.period == "3C")
        self.assertEqual((third.start_time, third.end_time), ("12:02", "12:42"))
        self.assertEqual(third.extra_blocks, [{"start_time": "13:12", "end_time": "13:52"}])

    def test_unsplit_classes_carry_no_extra_blocks(self) -> None:
        first = next(e for e in self.events if e.period == "1")
        self.assertEqual((first.start_time, first.end_time), ("09:10", "10:30"))
        self.assertEqual(first.extra_blocks, [])

    def test_slash_formatted_term_dates_are_read(self) -> None:
        """(09/06/28 - 11/03/28) matched no month name, so the term came back empty and
        every class would have recurred forever."""
        for event in self.events:
            self.assertEqual(event.term_start, "2028-09-06")
            self.assertEqual(event.term_end, "2028-11-03")

    def test_no_warnings_on_a_clean_parse(self) -> None:
        for event in self.events:
            self.assertEqual(event.warnings, [], f"period {event.period}")
            self.assertEqual(event.confidence, 1.0)

    def test_student_name_and_chrome_do_not_become_classes(self) -> None:
        titles = [e.title for e in self.events]
        self.assertNotIn("USER", titles)
        self.assertFalse(any("SCHOOL" in t for t in titles))
        self.assertFalse(any("Print Schedule" in t for t in titles))


class BlockScheduleIcsTests(unittest.TestCase):
    """An A/B cycle cannot be written as an RRULE.

    FREQ=WEEKLY;BYDAY assumes the same weekdays every week, which a block schedule stops
    obeying after the first holiday. Worse, a block class carries no weekday at all, so
    the old code emitted no recurrence whatsoever — one lonely event and nothing else.
    """

    def setUp(self) -> None:
        import school_calendar as sc
        self.sc = sc
        self.cal = sc.load_calendar(str(Path(__file__).resolve().parent / "fixtures" / "school_calendar.json"))
        self.events = parse_rows(BLOCK_ROWS)
        self.ics = events_to_ics(self.events, "Fall Classes", self.cal)

    def _unfolded(self) -> str:
        return self.ics.replace("\r\n ", "")

    def test_block_classes_use_rdate_not_rrule(self) -> None:
        self.assertIn("RDATE", self.ics)
        self.assertNotIn("RRULE", self.ics)

    def test_every_occurrence_falls_on_the_class_cycle_day(self) -> None:
        import re
        from datetime import date as _date
        body = self._unfolded()
        for block in body.split("BEGIN:VEVENT")[1:]:
            summary = re.search(r"SUMMARY:(.*?)\r\n", block).group(1)
            event = next(e for e in self.events if e.title == summary)
            # Only real occurrences: DTSTAMP is the file's creation time, not a meeting.
            stamps = re.findall(r"(?:DTSTART|DTEND|RDATE)[^:]*:([^\r\n]+)", block)
            stamps = re.findall(r"(\d{8})T\d{6}", " ".join(stamps))
            for stamp in stamps:
                day = _date(int(stamp[:4]), int(stamp[4:6]), int(stamp[6:8]))
                self.assertEqual(self.sc.cycle_letter(day, self.cal), event.cycle_day,
                                 f"{summary} on {day}")

    def test_no_occurrence_lands_on_a_holiday_or_exam_day(self) -> None:
        import re
        from datetime import date as _date
        occurrences = re.findall(r"(?:DTSTART|DTEND|RDATE)[^:]*:([^\r\n]+)", self._unfolded())
        for stamp in set(re.findall(r"(\d{8})T\d{6}", " ".join(occurrences))):
            day = _date(int(stamp[:4]), int(stamp[4:6]), int(stamp[6:8]))
            self.assertTrue(self.sc.is_cycle_day(day, self.cal), f"{day} is not a class day")

    def test_a_lunch_split_class_becomes_two_events(self) -> None:
        """Period 3C meets either side of C lunch; one long event would show the user in
        class during lunch."""
        self.assertEqual(self._unfolded().count("SUMMARY:CLASS 3 A"), 2)

    def test_without_a_school_calendar_no_recurrence_is_invented(self) -> None:
        bare = events_to_ics(self.events, "Fall Classes")
        self.assertNotIn("RDATE", bare)
        self.assertNotIn("RRULE", bare)

    def test_times_carry_no_time_zone_of_one_place(self) -> None:
        """A student anywhere gets the class at that hour on their own clock."""
        self.assertNotIn("TZID", self.ics)

    def test_line_folding_and_endings_survive_long_rdate_lists(self) -> None:
        for line in self.ics.split("\r\n"):
            self.assertLessEqual(len(line.encode("utf-8")), 75)
        self.assertEqual(self.ics.count("\n") - self.ics.count("\r\n"), 0)


class DeadlineIcsTests(unittest.TestCase):
    def setUp(self) -> None:
        from schedule_ingest import plan_items_to_ics
        self.items = [
            {"date": "2028-10-04", "title": "Unit 2 Test", "course": "CLASS 3", "kind": "exam", "warnings": []},
            {"date": "2029-03-21", "title": "Final version of project due", "course": "CLASS 8",
             "kind": "due", "warnings": ["not a B-day class meeting (A day)"]},
        ]
        self.ics = plan_items_to_ics(self.items)

    def test_deadlines_are_all_day_events(self) -> None:
        self.assertEqual(self.ics.count("DTSTART;VALUE=DATE:"), 2)

    def test_warnings_travel_into_the_calendar(self) -> None:
        """An inferred or off-day date must stay visible in Apple Calendar, not only in
        the app that produced the file."""
        self.assertIn("class meeting", self.ics.replace("\r\n ", ""))

    def test_undated_or_untitled_items_are_skipped(self) -> None:
        from schedule_ingest import plan_items_to_ics
        junk = plan_items_to_ics([{"date": "nonsense", "title": "x"}, {"date": "2026-09-01", "title": ""}])
        self.assertEqual(junk.count("BEGIN:VEVENT"), 0)


class OccurrenceTests(unittest.TestCase):
    def test_first_occurrence_matches_the_first_meeting_day(self) -> None:
        mwf = ClassEvent(title="x", days=["MO", "WE", "FR"], term_start="2026-08-24")
        tuth = ClassEvent(title="x", days=["TU", "TH"], term_start="2026-08-24")
        self.assertEqual(first_occurrence(mwf), date(2026, 8, 24))   # Monday
        self.assertEqual(first_occurrence(tuth), date(2026, 8, 25))  # Tuesday

    def test_missing_term_yields_no_date_rather_than_today(self) -> None:
        self.assertIsNone(first_occurrence(ClassEvent(title="x", days=["MO"])))


class IcsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.ics = events_to_ics(parse_rows(OCR_ROWS), "Fall 2026 Classes")

    def test_structure_is_complete(self) -> None:
        self.assertTrue(self.ics.startswith("BEGIN:VCALENDAR"))
        self.assertTrue(self.ics.rstrip().endswith("END:VCALENDAR"))
        self.assertEqual(self.ics.count("BEGIN:VEVENT"), self.ics.count("END:VEVENT"))
        self.assertEqual(self.ics.count("BEGIN:VEVENT"), 6)

    def test_weekly_recurrence_is_bounded_by_the_term(self) -> None:
        self.assertIn("RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261218T235959Z", self.ics)
        self.assertEqual(self.ics.count("RRULE"), 6)

    def test_every_event_carries_a_reminder(self) -> None:
        self.assertEqual(self.ics.count("TRIGGER:-PT10M"), 6)

    def test_line_endings_and_folding_follow_rfc5545(self) -> None:
        self.assertIn("\r\n", self.ics)
        for line in self.ics.split("\r\n"):
            self.assertLessEqual(len(line.encode("utf-8")), 75, f"unfolded line: {line!r}")

    def test_uids_are_unique(self) -> None:
        uids = [l for l in self.ics.split("\r\n") if l.startswith("UID:")]
        self.assertEqual(len(uids), len(set(uids)))

    def test_separators_in_text_are_escaped(self) -> None:
        ics = events_to_ics([ClassEvent(
            title="Algebra; Section 2, Honors", days=["MO"],
            start_time="09:00", end_time="10:00",
            term_start="2026-08-24", term_end="2026-12-18",
        )])
        self.assertIn(r"Algebra\; Section 2\, Honors", ics)


class CalendarRecordTests(unittest.TestCase):
    def test_records_carry_recurrence_and_provenance(self) -> None:
        record = to_calendar_records(parse_rows(OCR_ROWS))[0]
        self.assertEqual(record["type"], "class")
        self.assertEqual(record["source"], "schedule_screenshot")
        self.assertEqual(record["recurrence"]["byDay"], ["MO", "WE", "FR"])
        self.assertEqual(record["recurrence"]["until"], "2026-12-18")
        self.assertEqual(record["date"], "2026-08-24")


if __name__ == "__main__":
    unittest.main(verbosity=2)
