#!/usr/bin/env python3
"""extract_json reads what the local models write for quiz grading, research plans and code drafts."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "App"))

import AATA_Backend as backend  # noqa: E402


class LatexJsonRepairTests(unittest.TestCase):
    """LaTeX in model output made valid answers unusable.

    Models write maths as LaTeX and put it in JSON strings with one backslash. `\\cdot`
    is not a legal JSON escape, so json.loads rejected the whole object. extract_json then
    scanned for any parsable object and returned a nested one, so the caller rejected an
    answer the model had produced correctly.
    """

    LATEX_PAYLOAD = (
        '{"title":"Rectangle","problem":"area 24 perimeter 20","subject":"math",'
        '"summary":"solve","steps":[{"kind":"note","text":"area is $A = l \\cdot w$"},'
        '{"kind":"box","text":"l = 4, w = 6"}],'
        '"finalAnswer":"\\boxed{l = 4, w = 6}","confidence":1.0,'
        '"verification":{"method":"check","result":"pass","details":"ok"}}'
    )

    def test_latex_escapes_no_longer_break_extraction(self):
        parsed = backend.extract_json(self.LATEX_PAYLOAD)
        self.assertEqual(len(parsed["steps"]), 2)
        self.assertIn("finalAnswer", parsed)
        self.assertIn("boxed", parsed["finalAnswer"])

    def test_a_nested_step_is_never_returned_as_the_whole_answer(self):
        parsed = backend.extract_json(self.LATEX_PAYLOAD)
        self.assertNotEqual(sorted(parsed.keys()), ["expression", "explanation", "kind", "text"])
        self.assertIn("steps", parsed)

    def test_the_repaired_payload_keeps_its_content(self):
        parsed = backend.extract_json(self.LATEX_PAYLOAD)
        self.assertEqual(parsed["steps"][0]["text"], "area is $A = l \\cdot w$")
        self.assertIn("l = 4", parsed["finalAnswer"])

    def test_valid_json_is_untouched(self):
        clean = '{"steps":[{"kind":"write","text":"a"}],"finalAnswer":"4","confidence":0.5}'
        self.assertEqual(backend.extract_json(clean)["finalAnswer"], "4")
        # a genuine backslash escape must survive intact
        self.assertEqual(backend.extract_json('{"a":"line\\nbreak","steps":[]}')["a"], "line\nbreak")

    def test_truncated_json_recovery_still_works(self):
        truncated = '{"title":"x","steps":[{"kind":"write","text":"half a li'
        self.assertIsInstance(backend.extract_json(truncated), dict)


class LatexRoundTripTests(unittest.TestCase):
    """LaTeX must survive extraction, and real control characters must not be invented."""

    def _model_style(self, value):
        # Models emit LaTeX with a single backslash inside JSON strings.
        return json.dumps({"a": value, "steps": []}).replace("\\\\", "\\")

    def test_latex_commands_survive(self):
        for value in ("\\boxed{4}", "\\frac{1}{2}", "\\times \\theta", "\\cdot", "\\sqrt{39}"):
            self.assertEqual(backend.extract_json(self._model_style(value))["a"], value, value)

    def test_real_control_characters_are_not_mistaken_for_latex(self):
        for value in ("line\nbreak", "tab\there", "\note that", "form\ffeed"):
            self.assertEqual(backend.extract_json(json.dumps({"a": value, "steps": []}))["a"], value, repr(value))

    def test_unicode_escapes_keep_their_meaning(self):
        self.assertEqual(backend.extract_json('{"a":"\\u00c5","steps":[]}')["a"], "Å")


if __name__ == "__main__":
    unittest.main(verbosity=2)
