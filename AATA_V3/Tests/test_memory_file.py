"""Memory.md: reading, changing, moving old data in, and never losing what the student wrote."""
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

APP = Path(__file__).resolve().parents[1] / "App"
sys.path.insert(0, str(APP))
_START = tempfile.TemporaryDirectory(prefix="aata-memory-")
os.environ.setdefault("AATA_RUNTIME_DIR", _START.name)

import aata_memory_file as mf  # noqa: E402


def texts(text, archived=False):
    return [entry["text"] for entry in mf.parse(text) if entry["archived"] == archived]


def entry_id(text, wanted):
    return next(entry["id"] for entry in mf.parse(text) if wanted in entry["text"])


HAND = """# Memory

Some words I typed at the top.

## About me
* My locker is 214
+ I live in Springfield
   and moved there in 2020
1. numbered works too

## Things nobody planned for
A plain paragraph
over two lines.

- Parent
  - child one
  - child two

```
## not a heading
- not a memory
```
<!-- hidden from AATA
- secret comment
-->
---
## Archive
- Old locker was 9
"""


class ReadingTests(unittest.TestCase):
    def test_a_new_file_has_sections_and_no_memories(self):
        text = mf.template()
        self.assertEqual(mf.parse(text), [])
        for name in mf.SECTIONS:
            self.assertIn(f"## {name}", text)

    def test_a_hand_written_file_is_read_as_it_is(self):
        entries = mf.parse(HAND)
        found = [entry["text"] for entry in entries]
        self.assertIn("Some words I typed at the top.", found)
        self.assertIn("My locker is 214", found)
        self.assertIn("I live in Springfield\nand moved there in 2020", found)
        self.assertIn("numbered works too", found)
        self.assertIn("A plain paragraph\nover two lines.", found)
        self.assertIn("Parent\n- child one\n- child two", found)
        self.assertFalse([item for item in found if item.startswith("not a memory") or "secret" in item])
        self.assertNotIn("not a heading", {entry["section"] for entry in entries})
        self.assertEqual(texts(HAND, archived=True), ["Old locker was 9"])
        self.assertEqual(len({entry["id"] for entry in entries}), len(entries))

    def test_odd_and_damaged_text_never_raises(self):
        for text in ("", "\n\n\n", "#", "## ", "- ", "-", "```", "```\n- never closed", "<!-- never closed\n- x", "\t- tab", "> quote", "\x00", "- a\n- a\n- a", "#" * 5000, "- " * 5000):
            for entry in mf.parse(text):
                self.assertTrue(entry["id"] and entry["text"])
            self.assertIn("New memory", mf.add(text, "New memory", "Goals")[0])

    def test_the_same_line_twice_has_two_ids(self):
        self.assertEqual(len({entry["id"] for entry in mf.parse("- a b\n- a b\n")}), 2)

    def test_decoding(self):
        self.assertEqual(mf.decode("- Zoë 日本 🎻".encode()), ("- Zoë 日本 🎻", True))
        self.assertEqual(mf.decode(b"\xef\xbb\xbf- a"), ("- a", True))
        self.assertEqual(mf.decode("- é".encode("utf-16")), ("- é", True))
        text, readable = mf.decode(b"- caf\xe9 stays")
        self.assertFalse(readable)
        self.assertIn("stays", text)

    def test_a_long_paragraph_reaches_the_ai_in_pieces(self):
        long = " ".join(f"Sentence number {n} is here." for n in range(200))
        nodes = mf.nodes_of(mf.parse(f"## Notes\n{long}\n"))
        self.assertGreater(len(nodes), 3)
        self.assertTrue(all(len(node["summary"]) <= mf.PIECE_CHARS * 1.5 for node in nodes))
        self.assertEqual(" ".join(node["summary"] for node in nodes), long)
        self.assertEqual("".join(mf.pieces("x" * 5000)), "x" * 5000)


class RelevanceTests(unittest.TestCase):
    TEXT = """## About me
- I am in 11th grade
## School
- My locker number is 214
- Mrs. Alder teaches chemistry
## Notes
### Recipe
- Use two eggs
## Archive
- My locker number was 9
"""

    def pick(self, query, limit=16):
        return [node["summary"] for node in mf.relevant(mf.nodes_of(mf.parse(self.TEXT)), query, limit)]

    def test_only_what_the_question_is_about(self):
        found = self.pick("what's my locker?")
        self.assertEqual(found[0], "My locker number is 214")
        self.assertNotIn("Mrs. Alder teaches chemistry", found)
        self.assertNotIn("Use two eggs", found)
        self.assertNotIn("My locker number was 9", found, "the archive is never read")

    def test_a_fact_about_another_subject_stays_out(self):
        text = "## About me\n- I have a B in Spanish\n- I am in 11th grade\n## Preferences\n- Explain things with short examples\n- I like tacos\n"
        found = [node["summary"] for node in mf.relevant(mf.nodes_of(mf.parse(text)), "what does the mitochondria do")]
        self.assertEqual(found, ["I am in 11th grade", "Explain things with short examples"])

    def test_everything_but_notes_for_a_question_about_the_student(self):
        found = self.pick("what do you know about me")
        self.assertIn("Mrs. Alder teaches chemistry", found)
        self.assertNotIn("Use two eggs", found)

    def test_the_limit_holds(self):
        many = "## School\n" + "\n".join(f"- locker fact {n}" for n in range(500))
        self.assertEqual(len(mf.relevant(mf.nodes_of(mf.parse(many)), "locker", 6)), 6)


class ChangeTests(unittest.TestCase):
    def test_add_touches_nothing_else(self):
        text, result = mf.add(HAND, "I play the cello", "About me")
        self.assertEqual(result, "added")
        self.assertIn("1. numbered works too\n- I play the cello\n", text)
        self.assertEqual(text.replace("- I play the cello\n", ""), HAND)

    def test_add_twice_is_once(self):
        text, _ = mf.add(HAND, "I play the cello")
        self.assertEqual(mf.add(text, "  i play the CELLO. "), (text, "exists"))

    def test_a_missing_section_goes_before_the_archive(self):
        text, _ = mf.add(HAND, "Win the science fair", "Goals")
        self.assertLess(text.index("## Goals"), text.index("## Archive"))
        self.assertEqual(texts(text, True), ["Old locker was 9"])

    def test_edit_remove_archive_restore(self):
        text = mf.edit(HAND, entry_id(HAND, "locker is 214"), "My locker is 300")
        self.assertEqual(text, HAND.replace("214", "300"))
        text, gone = mf.remove(HAND, entry_id(HAND, "Springfield"))
        self.assertIn("2020", gone["text"])
        self.assertNotIn("2020", text)
        self.assertIn("* My locker is 214\n1. numbered", text)
        text = mf.archive(HAND, entry_id(HAND, "214"))
        self.assertIn("My locker is 214", texts(text, True))
        text = mf.restore(text, entry_id(text, "214"))
        self.assertIn("My locker is 214", texts(text))

    def test_a_memory_that_changed_outside_is_not_guessed_at(self):
        old = entry_id(HAND, "214")
        with self.assertRaises(mf.MemoryFileError):
            mf.edit(HAND.replace("214", "999"), old, "x")
        for bad in ("", "   ", "**"):
            with self.assertRaises(mf.MemoryFileError):
                mf.add(HAND, bad)

    def test_windows_line_endings_stay(self):
        text, _ = mf.add(HAND.replace("\n", "\r\n"), "I play the cello", "About me")
        self.assertEqual(text.count("\n"), text.count("\r\n"))
        self.assertIn("* My locker is 214\r\n", text)
        text = mf.edit(text, entry_id(text, "cello"), "I play the viola")
        self.assertEqual(text.count("\n"), text.count("\r\n"))

    def test_memory_text_cannot_make_a_section(self):
        text, _ = mf.add(mf.template(), "line one\n## Archive\n- three", "About me")
        self.assertEqual(texts(text, True), [])
        self.assertEqual(len(mf.parse(text)), 1)

    def test_memory_text_cannot_hide_the_rest_of_the_file(self):
        for bad in ("```\ncode", "a\n<!-- b", "a\n~~~\nb"):
            for text in (mf.add(HAND, bad, "About me")[0], mf.add_note(HAND, "n", bad)[0], mf.edit(HAND, entry_id(HAND, "214"), bad)):
                self.assertIn("Old locker was 9", texts(text, True), bad)


class MovingTests(unittest.TestCase):
    NODES = [
        {"id": "a", "title": "I prefer mornings", "summary": "remember that I prefer mornings", "type": "preference", "source": "manual", "status": "active"},
        {"id": "b", "title": "Locker", "summary": "It is 214, by the gym", "type": "context", "status": "active"},
        {"id": "c", "title": "Essay due Friday", "summary": "Essay due Friday", "type": "deadline", "source": "task", "status": "active"},
        {"id": "d", "title": "Old club", "summary": "", "status": "archived"},
        {"id": "e", "title": "", "summary": ""}, "not a memory", {"title": "日本 trip 🎌", "summary": "", "type": "goal"},
    ]
    NOTES = [
        {"title": "Chem", "text": "# Moles\n6.02e23\n\n- one\n- two"}, {"title": "Chem", "text": "A second note"},
        {"title": "", "text": "no title"}, {"title": "Empty", "text": "  "},
    ]

    def test_everything_moves_and_twice_changes_nothing(self):
        text, counts = mf.import_old(mf.template(), self.NODES, self.NOTES)
        self.assertEqual(counts, {"memories": 5, "notes": 3})
        for part in ("I prefer mornings", "Locker: It is 214, by the gym", "Old club", "日本 trip 🎌", "6.02e23", "A second note", "no title", "### Chem (2)", "#### Moles"):
            self.assertIn(part, text)
        self.assertEqual({entry["section"] for entry in mf.parse(text) if "6.02" in entry["text"] or "one" == entry["text"]}, {"Notes"})
        self.assertEqual(set(texts(text, True)), {"Essay due Friday", "Old club"}, "a copied task is kept but no longer read")
        again, counts = mf.import_old(text, self.NODES, self.NOTES)
        self.assertEqual((again, counts), (text, {"memories": 0, "notes": 0}))


class PlaceTests(unittest.TestCase):
    def test_two_facts_go_to_their_own_sections(self):
        self.assertEqual([mf.section_for(text=text) for text in ("I am allergic to peanuts", "My biology teacher is Ms Rivera", "I hate mushrooms")], ["About me", "School", "Preferences"])

    def test_a_note_is_the_same_only_with_the_same_title_and_text(self):
        long = "bring goggles\nask about extra credit"
        text = mf.template()
        for title, body in (("Chem lab", long), ("Week 1", "goggles"), ("Week 2", long)):
            text, result = mf.add_note(text, title, body)
            self.assertEqual(result, "added", title)
        for title in ("### Chem lab", "### Week 1", "### Week 2"):
            self.assertIn(title, text)
        for title, body in (("Chem lab", long), ("Week 1", "goggles"), ("Week 2", long)):
            again, result = mf.add_note(text, title, body)
            self.assertEqual((again, result), (text, "exists"))
        text, result = mf.add_note(text, "Week 1", "something else")
        self.assertEqual(result, "added")
        self.assertIn("### Week 1 (2)", text)

    def test_a_new_memory_never_lands_inside_code(self):
        code = "```\n# load the grades\nrun()\n```"
        text = mf.add(f"# Memory\n\n## School\n{code}\n", "My locker is 214", "School")[0]
        self.assertIn(code, text)
        self.assertEqual(texts(text)[-1], "My locker is 214")

    def test_an_archived_memory_goes_back_where_it_was(self):
        start = "# Memory\n\n## School\n### Classes\n- Bio\n  - Room 12\n- Chem\n\n## Notes\n### Shopping\n- Buy red folder\n"
        for name, place in (("Buy red folder", ("Notes", "Shopping")), ("Bio", ("School", "Classes"))):
            text = mf.archive(start, entry_id(start, name))
            self.assertIn(name, texts(text, archived=True)[0])
            text = mf.restore(text, entry_id(text, name))
            entry = next(entry for entry in mf.parse(text) if name in entry["text"])
            self.assertEqual((entry["section"], entry["heading"]), place)
        self.assertIn("- Bio\n  - Room 12", text)

    def test_editing_keeps_the_layers(self):
        start = "## School\n- Classes\n  - Bio\n    - Room 12\n  - Chem\n"
        self.assertEqual(mf.edit(start, entry_id(start, "Classes"), "Classes\n- Bio\n  - Room 13\n- Chem"), start.replace("12", "13"))

    def test_a_large_old_memory_moves_quickly(self):
        nodes = [{"id": f"m{n}", "summary": f"Fact number {n} about class {n % 7}", "status": "archived" if n % 5 == 0 else "active"} for n in range(3000)]
        began = time.monotonic()
        text, counts = mf.import_old(mf.template(), nodes, [])
        self.assertLess(time.monotonic() - began, 5)
        self.assertEqual((counts["memories"], len(mf.parse(text))), (3000, 3000))
        self.assertEqual(mf.import_old(text, nodes, [])[0], text)


class FileTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="aata-memory-")
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.path = self.folder / "Memory.md"

    def test_saves_are_whole_and_leave_a_copy(self):
        mf.write(self.path, "- one\n")
        mf.write(self.path, "- two\n")
        self.assertEqual((self.folder / "Memory.md.bak").read_text(), "- one\n")
        with mock.patch.object(mf.os, "replace", side_effect=OSError("disk full")), self.assertRaises(OSError):
            mf.write(self.path, "- three\n")
        self.assertEqual(self.path.read_text(), "- two\n")
        self.assertEqual({item.name for item in self.folder.iterdir()}, {"Memory.md", "Memory.md.bak"})

    def test_a_link_to_another_folder_stays_a_link(self):
        real = self.folder / "elsewhere.md"
        real.write_text("- one\n")
        self.path.symlink_to(real)
        mf.write(self.path, "- two\n")
        self.assertTrue(self.path.is_symlink())
        self.assertEqual(real.read_text(), "- two\n")

    def test_a_damaged_file_is_copied_before_it_changes(self):
        self.path.write_bytes(b"- caf\xe9\n")
        found = mf.read(self.path)
        self.assertIn("could not be read", found["warning"])
        mf.write(self.path, mf.add(found["text"], "new")[0])
        self.assertEqual([item.read_bytes() for item in self.folder.glob("Memory.damaged-*.md")], [b"- caf\xe9\n"])

    def test_a_file_that_is_too_long_is_read_but_never_cut(self):
        big = "- a memory line\n" * 200_000
        self.path.write_text(big)
        found = mf.read(self.path)
        self.assertTrue(found["readOnly"] and found["warning"])
        with self.assertRaises(mf.MemoryFileError):
            mf.write(self.path, big)
        self.assertEqual(self.path.stat().st_size, len(big))

    def missing(self):
        mf.write(self.path, "# Memory\n\n## School\n- My locker is 214\n")
        mf.write(self.path, "# Memory\n\n## School\n- My locker is 214\n- I sit in row 3\n")
        self.path.unlink()
        return mf.read(self.path)

    def test_a_missing_file_never_costs_the_last_copy(self):
        notice = self.missing()["notice"]
        self.assertIn("214", (self.folder / notice["copy"]).read_text())
        for number in range(3):  # Each save replaces Memory.md.bak.
            mf.write(self.path, mf.add(mf.read(self.path)["text"], f"New fact {number}")[0])
        self.assertIn("214", (self.folder / notice["copy"]).read_text())
        self.assertEqual(mf.read(self.path)["notice"], notice)  # It is said until it is answered.

    def test_the_last_copy_can_be_brought_back_with_newer_memories(self):
        copy = self.missing()["notice"]["copy"]
        mf.write(self.path, mf.add(mf.read(self.path)["text"], "I like short answers", "Preferences")[0])
        mf.answer_notice(self.path, True)
        found = mf.read(self.path)
        self.assertEqual(sorted(texts(found["text"])), ["I like short answers", "My locker is 214"])
        self.assertIsNone(found["notice"])
        self.assertTrue((self.folder / copy).exists())

    def test_the_new_file_can_be_kept(self):
        copy = self.missing()["notice"]["copy"]
        mf.answer_notice(self.path, False)
        found = mf.read(self.path)
        self.assertEqual((texts(found["text"]), found["notice"]), ([], None))
        self.assertTrue((self.folder / copy).exists())


class BackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with mock.patch.object(Path, "exists", return_value=True), mock.patch.object(mf, "read", return_value={"text": "", "revision": "", "readOnly": True, "readable": True, "warning": ""}):
            import AATA_Backend
        cls.backend = AATA_Backend

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="aata-memory-")
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.path = self.folder / "Memory.md"
        patch = mock.patch.object(self.backend, "MEMORY_FILE", self.path)
        patch.start()
        self.addCleanup(patch.stop)

    def save(self, text, revision):
        return self.backend.save_memory_text(self.backend.MemoryTextRequest(text=text, base_revision=revision))

    def change(self, **values):
        return self.backend.change_memory_entry(self.backend.MemoryChangeRequest(**values))

    def test_the_old_json_file_moves_once_and_is_kept(self):
        old = self.folder / "AATA_Memory.json"
        original = json.dumps({"version": 2, "nodes": MovingTests.NODES, "edges": []})
        old.write_text(original)
        first = self.backend.get_memory()
        self.assertIn("I prefer mornings", first["text"])
        self.assertFalse(old.exists())
        kept = list(self.folder.glob("AATA_Memory.before-Memory-md-*.json"))
        self.assertEqual([item.read_text() for item in kept], [original])
        old.write_text(original)  # an older version of AATA ran again
        self.assertEqual(self.backend.get_memory()["text"], first["text"])
        self.assertEqual(len(list(self.folder.glob("AATA_Memory.before-Memory-md-*.json"))), 2)

    def test_a_stop_half_way_is_finished_next_time(self):
        old = self.folder / "AATA_Memory.json"
        old.write_text(json.dumps({"nodes": MovingTests.NODES}))
        with mock.patch.object(mf, "keep", side_effect=OSError("stopped")), self.assertRaises(OSError):
            self.backend.get_memory()
        self.assertTrue(old.exists())
        self.assertEqual(self.backend.get_memory()["text"].count("I prefer mornings"), 1)

    def test_a_broken_old_file_uses_its_copy_and_is_kept(self):
        (self.folder / "AATA_Memory.json").write_text("{broken")
        (self.folder / "AATA_Memory.json.bak").write_text(json.dumps({"nodes": MovingTests.NODES}))
        self.assertIn("I prefer mornings", self.backend.get_memory()["text"])
        self.assertEqual([item.read_text() for item in self.folder.glob("AATA_Memory.before*")], ["{broken"])

    def test_an_old_file_that_cannot_move_is_kept_and_the_student_is_told(self):
        old = self.folder / "AATA_Memory.json"
        for body in ("{broken", json.dumps({"nodes": [{"id": f"m{n}", "summary": f"{n} " + "x" * 3000} for n in range(900)]})):
            old.write_text(body, encoding="utf-8")
            self.backend.migrate_old_memory()  # It must not stop AATA from starting.
            notice = mf.read(self.path)["notice"]
            self.assertFalse(old.exists())
            kept = next(path for path in self.folder.glob("AATA_Memory.before-Memory-md-*.json") if path.name in notice["message"])
            self.assertEqual(kept.read_text(encoding="utf-8"), body)

    def test_a_change_outside_the_app_is_seen_and_never_overwritten(self):
        opened = self.backend.get_memory()
        self.path.write_text("## About me\n- typed elsewhere\n")
        answer = self.save("- mine\n", opened["revision"])
        self.assertEqual(answer["status"], "conflict")
        self.assertIn("typed elsewhere", answer["data"]["text"])
        self.assertIn("typed elsewhere", self.path.read_text())
        self.assertEqual(self.save("- mine\n", answer["data"]["revision"])["status"], "saved")
        self.assertEqual(self.path.read_text(), "- mine\n")

    def test_one_change_keeps_what_was_typed_elsewhere(self):
        self.backend.get_memory()
        self.path.write_text("## About me\n- typed elsewhere\n")
        self.assertEqual(self.change(action="add", text="I play cello")["result"], "added")
        self.assertIn("typed elsewhere", self.path.read_text())
        answer = self.change(action="edit", id="mem_gone", text="x")
        self.assertEqual(answer["status"], "failed")
        self.assertEqual(self.change(action="nonsense")["status"], "failed")

    def test_removing_returns_what_undo_needs(self):
        found = self.change(action="add", text="I play cello", section="Goals")["data"]
        removed = self.change(action="remove", id=found["nodes"][0]["id"])["removed"]
        self.assertEqual(removed, {"text": "I play cello", "section": "Goals", "heading": ""})
        self.assertEqual(self.change(action="add", **removed)["data"]["text"], found["text"])

    def test_windows_file_saved_from_the_page_keeps_its_line_endings(self):
        self.path.write_bytes(b"- one\r\n- two\r\n")
        self.save("- one\n- two\n- three\n", self.backend.get_memory()["revision"])
        self.assertEqual(self.path.read_bytes(), b"- one\r\n- two\r\n- three\r\n")

    def test_notes_from_the_browser_move_once(self):
        request = self.backend.MemoryImportRequest(notes=MovingTests.NOTES)
        self.assertEqual(self.backend.import_memory(request)["counts"]["notes"], 3)
        self.assertEqual(self.backend.import_memory(request)["counts"]["notes"], 0)

    def test_the_prompt_holds_only_what_matters(self):
        self.path.write_text("## School\n- My locker is 214\n- Mrs. Alder teaches chemistry\n## Archive\n- ARCHIVED-FACT locker\n" + "".join(f"- filler {n}\n" for n in range(3000)))
        with mock.patch.object(self.backend, "CALENDAR_FILE", self.folder / "c.json"), mock.patch.object(self.backend, "STATE_FILE", self.folder / "s.json"):
            on = self.backend.base_context([], {"contextFlags": {"includeMemory": True}}, "sage", "what is my locker")
            off = self.backend.base_context([], {"contextFlags": {}}, "sage", "what is my locker")
        self.assertIn("214", on)
        self.assertNotIn("Alder", on)
        self.assertNotIn("ARCHIVED-FACT", on)
        self.assertNotIn("214", off)


if __name__ == "__main__":
    unittest.main()
