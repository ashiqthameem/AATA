"""Course syllabi and unit calendars -> dated calendar items.

Two failure modes matter more than the rest: inventing a deadline that does not exist
(a "Test Review" lesson becoming a test), and dropping one that does (a bare "Exam"
falling through to a topic). Both are covered below.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "App"))

import course_plan as cp  # noqa: E402
import school_calendar as sc  # noqa: E402

CAL = sc.load_calendar(str(Path(__file__).resolve().parent / "fixtures" / "school_calendar.json"))
PLANS = cp.load_plans(str(Path(__file__).resolve().parent / "fixtures" / "course_plans.json"))
ITEMS = cp.build_items(PLANS, CAL)


class ClassificationTests(unittest.TestCase):
    def test_assessments_are_recognised(self) -> None:
        for text in ["Unit 2 Test", "Argument Semester Exam", "Final Exam Week",
                     "Mock AP Exam", "AP Testing", "Multiple Choice Question Review and Exam",
                     "Synthesis FRQ Practice & Summative Assessment"]:
            self.assertEqual(cp.classify(text), "exam", text)

    def test_a_bare_exam_is_not_missed(self) -> None:
        """Only specific phrasings were listed once, so this real exam became a topic."""
        self.assertEqual(cp.classify("Multiple Choice Question Review and Exam"), "exam")

    def test_quizzes_and_checks(self) -> None:
        for text in ["READING CHECK (3.1-3.4)", "Homework & Notes Quiz",
                     "Key Features Concept Check over 1.1"]:
            self.assertEqual(cp.classify(text), "quiz", text)

    def test_due_dates(self) -> None:
        for text in ["Turn in Lab Notebook", "Binder Check 1.1-1.5",
                     "Full draft of paper due", "Homework: Polynomial Inequalities (Due next Class)"]:
            self.assertEqual(cp.classify(text), "due", text)

    def test_lessons_about_assessments_are_not_assessments(self) -> None:
        """Putting a test on the calendar that does not exist is worse than missing a
        lesson title, so these must stay topics."""
        for text in ["Test Review", "Unit 1 Practice Test MC & FRQ", "Prepare for Socratic Seminar",
                     "Mock AP Exam Score Review & Remediations", "Unit 2 Retest Remediation",
                     "Review of Rhetorical Analysis, Argument, and MCQs"]:
            self.assertEqual(cp.classify(text), "topic", text)

    def test_ordinary_topics(self) -> None:
        for text in ["Graphing Rationals", "Introduction to Argument", "Motion Maps"]:
            self.assertEqual(cp.classify(text), "topic", text)


class SplitTests(unittest.TestCase):
    def test_a_cell_listing_several_things_becomes_several_items(self) -> None:
        parts = cp.split_lines("Binder Check 1.1-1.5; Test Review")
        self.assertEqual(parts, ["Binder Check 1.1-1.5", "Test Review"])

    def test_splitting_separates_a_deadline_from_a_lesson(self) -> None:
        kinds = [cp.classify(p) for p in cp.split_lines(
            "Chapter 4: Rivers and Early Cities (4.1-4.2); READING CHECK (3.1-3.4)")]
        self.assertIn("quiz", kinds)
        self.assertIn("topic", kinds)


class BuildTests(unittest.TestCase):
    def test_every_item_lands_on_a_school_day(self) -> None:
        offenders = [i for i in ITEMS if any("non-school day" in w for w in i.warnings)]
        self.assertEqual(offenders, [], f"{len(offenders)} items fall on non-school days")

    def test_items_are_dated_and_sorted(self) -> None:
        self.assertTrue(ITEMS)
        self.assertEqual([i.date for i in ITEMS], sorted(i.date for i in ITEMS))

    def test_week_derived_dates_say_they_were_inferred(self) -> None:
        """A syllabus that only says "Week 8" gives no weekday. The resulting date is a
        best guess and must be labelled as one rather than presented as fact."""
        inferred = [i for i in ITEMS if any("inferred" in w for w in i.warnings)]
        self.assertTrue(inferred)
        for item in inferred:
            self.assertTrue(any("inferred" in w for w in item.warnings))

    def test_dated_plans_are_not_marked_inferred(self) -> None:
        dated = [i for i in ITEMS if i.course == "CLASS 3"]
        self.assertTrue(dated)
        for item in dated:
            self.assertFalse(any("inferred" in w for w in item.warnings), item.title)

    def test_cohort_dates_match_the_class_cycle_day(self) -> None:
        """Teachers publish both cohorts' dates. An A-day class must land on A days and a
        B-day class on B days, or the whole plan is shifted by one class meeting.

        A date-stated deadline is the exception: "final version due by March 21" is a due
        date, not a class session, and March 21 is an A day while that class meets on B
        days. Such an item keeps the date the teacher gave and carries a warning instead
        of being silently moved."""
        from datetime import date as _date
        for item in ITEMS:
            if not item.cycle_day or any("inferred" in w for w in item.warnings):
                continue
            letter = sc.cycle_letter(_date.fromisoformat(item.date), CAL)
            if letter == item.cycle_day:
                continue
            self.assertTrue(
                any("not a" in w and "class meeting" in w for w in item.warnings),
                f"{item.course} on {item.date} is a {letter} day but claims no mismatch",
            )

    def test_week_derived_items_land_on_a_day_the_class_meets(self) -> None:
        """Anchoring to the week's last school day regardless of cycle put A-day classes
        on B days roughly half the time, because the cycle drifts through the week."""
        from datetime import date as _date
        for item in ITEMS:
            if not item.cycle_day or not any("inferred" in w for w in item.warnings):
                continue
            self.assertEqual(
                sc.cycle_letter(_date.fromisoformat(item.date), CAL), item.cycle_day,
                f"{item.course} week item on {item.date} is not a {item.cycle_day} day",
            )

    def test_a_stated_deadline_keeps_its_date_and_is_flagged(self) -> None:
        draft = next(i for i in ITEMS if i.title == "Final version of project due")
        self.assertEqual(draft.date, "2029-03-21", "a stated deadline must not be moved")
        self.assertTrue(any("class meeting" in w for w in draft.warnings))

    def test_known_deadlines_are_present(self) -> None:
        found = {(i.date, i.title) for i in cp.deadlines(ITEMS)}
        self.assertIn(("2028-10-04", "Unit 2 Test"), found)
        self.assertIn(("2028-10-27", "Test Chapter 3 Part 2"), found)
        self.assertIn(("2029-03-21", "Final version of project due"), found)
        self.assertIn(("2028-09-25", "READING CHECK (3.1-3.4)"), found)

    def test_deadlines_are_a_subset_of_items(self) -> None:
        deadlines = cp.deadlines(ITEMS)
        self.assertTrue(0 < len(deadlines) < len(ITEMS))
        for item in deadlines:
            self.assertTrue(item.is_deadline)


if __name__ == "__main__":
    unittest.main(verbosity=2)
