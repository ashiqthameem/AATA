"""A/B block-cycle arithmetic over the district academic calendar.

The cycle letter advances one step per school day, so a holiday shifts every following
day. Getting this wrong is not a cosmetic bug: it silently puts the wrong classes on the
wrong days for the rest of the year.
"""

from __future__ import annotations

import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "App"))

import school_calendar as sc  # noqa: E402

CAL = sc.load_calendar(str(Path(__file__).resolve().parent / "fixtures" / "school_calendar.json"))


class CalendarDataTests(unittest.TestCase):
    def test_school_day_counts_match_the_district(self) -> None:
        """The sample calendar states how many days each semester has. Reproducing those exactly
        is an independent check on the holiday list — one missed or extra date shifts the
        count, and would shift the whole A/B cycle with it."""
        for semester in CAL["semesters"]:
            counted = sc.count_school_days(
                date.fromisoformat(semester["start"]),
                date.fromisoformat(semester["end"]),
                CAL,
            )
            self.assertEqual(counted, semester["expectedSchoolDays"], semester["name"])

    def test_weekends_and_holidays_are_not_school_days(self) -> None:
        self.assertFalse(sc.is_school_day(date(2028, 9, 9), CAL))    # Saturday
        self.assertFalse(sc.is_school_day(date(2028, 9, 22), CAL))   # Staff Day
        self.assertFalse(sc.is_school_day(date(2028, 10, 17), CAL))  # Autumn Break
        self.assertFalse(sc.is_school_day(date(2029, 4, 11), CAL))   # Spring Break

    def test_dates_outside_the_school_year_are_not_school_days(self) -> None:
        self.assertFalse(sc.is_school_day(date(2028, 9, 5), CAL))    # day before first day
        self.assertFalse(sc.is_school_day(date(2029, 6, 18), CAL))   # after the last day
        self.assertFalse(sc.is_school_day(date(2028, 7, 3), CAL))    # summer


class CycleTests(unittest.TestCase):
    def letters(self, *days: str) -> str:
        return "".join(sc.cycle_letter(date.fromisoformat(day), CAL) for day in days)

    def test_anchor_day_has_the_anchor_letter(self) -> None:
        self.assertEqual(self.letters("2028-09-12"), "B")

    def test_cycle_alternates_on_consecutive_school_days(self) -> None:
        self.assertEqual(self.letters("2028-09-12", "2028-09-13", "2028-09-14"), "BAB")

    def test_cycle_drifts_across_weeks(self) -> None:
        """The whole reason this cannot be a weekly recurrence: the same weekday changes
        letter from one week to the next."""
        self.assertEqual(self.letters("2028-10-02", "2028-10-09", "2028-10-23", "2028-10-30"), "ABAB")  # Mondays

    def test_holidays_shift_the_cycle_rather_than_being_skipped(self) -> None:
        """Sep 22 is a day off. The next school day continues the cycle from the last one;
        it does not resume as if that day had been used up."""
        self.assertEqual(self.letters("2028-09-21", "2028-09-25", "2028-09-26"), "ABA")

    def test_cycle_survives_a_long_break(self) -> None:
        """Winter break is ten weekdays; the cycle must continue, not restart."""
        self.assertEqual(self.letters("2028-12-22", "2029-01-08"), "BA")

    def test_non_school_days_have_no_letter(self) -> None:
        self.assertEqual(self.letters("2028-09-22", "2028-09-09"), "")

    def test_letters_before_the_anchor_are_projected_backwards(self) -> None:
        """The anchor is in the second week, so counting has to work in both directions."""
        self.assertEqual(self.letters("2028-09-06", "2028-09-07", "2028-09-08", "2028-09-11"), "BABA")


class SpecialScheduleTests(unittest.TestCase):
    """An exam day is a school day that does not advance the A/B rotation.

    Counting it as an ordinary cycle day puts every later date on the wrong letter, the
    kind of error that stays invisible until a test is missed months later.
    """

    def test_an_exam_day_is_a_school_day_but_has_no_cycle_letter(self) -> None:
        self.assertTrue(sc.is_school_day(date(2028, 11, 14), CAL))
        self.assertFalse(sc.is_cycle_day(date(2028, 11, 14), CAL))
        self.assertEqual(sc.cycle_letter(date(2028, 11, 14), CAL), "")

    def test_the_cycle_resumes_after_the_exam_day_instead_of_advancing(self) -> None:
        self.assertEqual(sc.cycle_letter(date(2028, 11, 13), CAL), "B")
        self.assertEqual(sc.cycle_letter(date(2028, 11, 15), CAL), "A")

    def test_known_dates_have_the_right_letter(self) -> None:
        """Worked out by hand from the sample calendar, as a check from outside the code."""
        for iso, letter in [("2028-09-06", "B"), ("2028-09-15", "A"), ("2028-09-29", "B"),
                            ("2028-10-13", "B"), ("2028-10-19", "A"), ("2028-11-10", "A"),
                            ("2028-11-16", "B"), ("2028-11-27", "A")]:
            self.assertEqual(sc.cycle_letter(date.fromisoformat(iso), CAL), letter, iso)

    def test_a_no_cycle_day_still_counts_as_an_instructional_day(self) -> None:
        """Exam week is still a week of school; only the rotation pauses."""
        weeks = sc.instructional_weeks(date(2028, 11, 13), date(2028, 11, 16), CAL)
        self.assertEqual(weeks, [(date(2028, 11, 13), date(2028, 11, 16))])


class MeetingDateTests(unittest.TestCase):
    def test_meeting_dates_only_return_matching_letters(self) -> None:
        days = sc.meeting_dates("A", date(2028, 9, 6), date(2028, 10, 31), CAL)
        self.assertTrue(days)
        for day in days:
            self.assertEqual(sc.cycle_letter(day, CAL), "A")

    def test_a_and_b_days_partition_the_school_days(self) -> None:
        start, end = date(2028, 9, 6), date(2028, 11, 17)
        a = sc.meeting_dates("A", start, end, CAL)
        b = sc.meeting_dates("B", start, end, CAL)
        # The exam day is a school day with no letter, so compare against cycle days.
        self.assertEqual(len(a) + len(b), sc.count_cycle_days(start, end, CAL))
        self.assertFalse(set(a) & set(b))

    def test_meeting_dates_exclude_holidays(self) -> None:
        days = {day for letter in "AB" for day in sc.meeting_dates(letter, date(2028, 10, 1), date(2028, 12, 1), CAL)}
        self.assertFalse(days & {date(2028, 10, 16), date(2028, 11, 23)})

    def test_an_unknown_letter_yields_nothing_rather_than_everything(self) -> None:
        self.assertEqual(sc.meeting_dates("", date(2028, 9, 6), date(2028, 10, 1), CAL), [])
        self.assertEqual(sc.meeting_dates("Z", date(2028, 9, 6), date(2028, 10, 1), CAL), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
