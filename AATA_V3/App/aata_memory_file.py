"""AATA's long-term memory: one Markdown file, Memory.md, in the Data folder.

The student owns the file. They can change it in the app or in any text editor, so nothing here
assumes AATA wrote it: headings are optional, line endings and unknown text are kept as they are,
and a change only touches the lines it is about.

    ## Section            About me, School, Goals, Preferences, Routines, Notes, Archive, or any other
    ### Heading           a group inside a section, for example one note
    - one memory          a list item, with indented lines below it, or a plain paragraph

AATA_Backend.py decides who may write. This file only reads, changes and saves text.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

MAX_BYTES = 2_000_000          # A bigger file is still read, but AATA will not write to it.
PIECE_CHARS = 600              # Long paragraphs reach the AI in pieces of about this size.
SECTIONS = ("About me", "School", "Goals", "Preferences", "Routines", "Notes")
ARCHIVE = "Archive"
OLD_ENTRIES = "From tasks and calendar"
INTRO = "> AATA reads this file to help you. You can change anything here, in AATA or in any text editor."

TYPE_SECTIONS = {
    "goal": "Goals", "project": "Goals", "preference": "Preferences", "routine": "Routines",
    "focus_pattern": "Routines", "deadline": "School", "event": "School", "task": "School", "note": "Notes",
}
SECTION_TYPES = {"goals": "goal", "preferences": "preference", "routines": "routine", "notes": "note"}

HEADING = re.compile(r"^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$")
BULLET = re.compile(r"^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+(.*)$")
FENCE = re.compile(r"^ {0,3}(```+|~~~+)")
RULE = re.compile(r"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$")

LOCK = threading.RLock()


class MemoryFileError(ValueError):
    """The change could not be made. The message is written for the student."""


def template() -> str:
    return "\n".join(["# Memory", "", INTRO, ""] + [line for name in SECTIONS for line in (f"## {name}", "")])


# ---- Reading ------------------------------------------------------------------------------

def decode(raw: bytes) -> Tuple[str, bool]:
    """The text, and whether every character could be read."""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16"), True
        except UnicodeDecodeError:
            pass
    try:
        text = raw.decode("utf-8-sig")
        return text.replace("\x00", ""), "\x00" not in text
    except UnicodeDecodeError:
        return raw.decode("utf-8-sig", errors="replace").replace("\x00", ""), False


def newline_of(text: str) -> str:
    return "\r\n" if text.count("\r\n") * 2 > text.count("\n") else "\n"


def lines_of(text: str) -> List[str]:
    return text.replace("\r\n", "\n").replace("\r", "\n").split("\n")


def plain(text: str) -> str:
    """Comparable text: one space between words, no Markdown marks, no capitals."""
    return re.sub(r"\s+", " ", re.sub(r"[*_`]+", "", str(text or ""))).strip().rstrip(".").casefold()


def states(lines: List[str]) -> Tuple[List[str], str]:
    """What each line is ("text", "code" or "comment"), and what is still open at the end."""
    found, fence, comment = [], "", False
    for line in lines:
        opened = FENCE.match(line)
        if fence:
            found.append("code")
            if line.strip().startswith(fence) and not line.strip().strip(fence[0]):
                fence = ""
        elif comment or line.lstrip().startswith("<!--"):
            found.append("comment")
            comment = "-->" not in line
        elif opened:
            found.append("code")
            fence = opened.group(1)
        else:
            found.append("text")
    return found, fence or ("-->" if comment else "")


def safe_rows(text: str, after: int = 0) -> List[str]:
    """Memory text as lines that cannot hide the rest of the file."""
    rows = [re.sub(r"^(\s*)<!--", r"\1\\<!--", row.rstrip()) for row in lines_of(str(text).strip("\n"))]
    still_open = states([row.strip() for row in rows[after:]])[1]
    return rows + ([still_open] if still_open else [])


def parse(text: str) -> List[Dict[str, Any]]:
    """Every memory in the file, in order, with the lines it is on."""
    lines = lines_of(text)
    entries: List[Dict[str, Any]] = []
    seen: Dict[str, int] = {}
    section = heading = ""
    current: Optional[Dict[str, Any]] = None
    kinds = states(lines)[0]

    def close() -> None:
        nonlocal current
        if current:
            body = "\n".join(current.pop("parts")).strip()
            if body and body != INTRO.lstrip("> ") and plain(body):
                key = hashlib.sha1(f"{section}\0{heading}\0{plain(body)}".encode("utf-8", "replace")).hexdigest()[:12]
                seen[key] = seen.get(key, 0) + 1
                current.update(id=f"mem_{key}" + (f"_{seen[key]}" if seen[key] > 1 else ""), text=body, section=section, heading=heading)
                entries.append(current)
        current = None

    def begin(index: int, kind: str, part: str, indent: int = 0) -> None:
        nonlocal current
        close()
        current = {"kind": kind, "start": index, "end": index, "indent": indent, "parts": [part]}

    for index, line in enumerate(lines):
        if kinds[index] == "comment":
            close()
            continue
        if kinds[index] == "code":
            if current and not current.get("gap"):
                current["parts"].append(line)
                current["end"] = index
            else:
                begin(index, "paragraph", line)
            continue
        title = HEADING.match(line)
        if title:
            close()
            level, name = len(title.group(1)), title.group(2).strip()
            if level == 1 and not section and plain(name) == "memory":
                continue
            if level <= 2:
                section, heading = name, ""
            else:
                heading = name
            continue
        if not line.strip():
            if current and current["kind"] == "paragraph":
                close()
            elif current:
                current["gap"] = True
            continue
        if RULE.match(line):
            close()
            continue
        bullet = BULLET.match(line)
        depth = len(line.expandtabs(4)) - len(line.expandtabs(4).lstrip())
        inside = current and current["kind"] == "item" and depth > current["indent"]
        if bullet and not inside:
            begin(index, "item", bullet.group(2), depth)
            continue
        if inside:
            if current.pop("gap", False):
                current["parts"].append("")
            current["parts"].append(line.strip() if not bullet else f"- {bullet.group(2)}")
            current["end"] = index
            continue
        if current and not current.get("gap"):
            current["parts"].append(re.sub(r"^\s*>\s?", "", line).strip())
            current["end"] = index
            continue
        begin(index, "paragraph", re.sub(r"^\s*>\s?", "", line).strip())
    close()
    for entry in entries:
        entry.pop("gap", None)
        entry["archived"] = plain(entry["section"]) in {"archive", "archived"}
    return entries


def pieces(text: str) -> List[str]:
    """Splits long text at sentence ends, so a relevant sentence is never cut off and lost."""
    if len(text) <= PIECE_CHARS * 1.5:
        return [text]
    found, piece = [], ""
    for part in re.split(r"(?<=[.!?])\s+|\n+", text):
        while len(part) > PIECE_CHARS * 1.5:
            found += [piece] if piece else []
            piece, part = part[:PIECE_CHARS], part[PIECE_CHARS:]
        if piece and len(piece) + len(part) > PIECE_CHARS:
            found.append(piece)
            piece = ""
        piece = f"{piece} {part}".strip()
    return [item for item in found + [piece] if item]


def nodes_of(entries: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The entries as the records the rest of AATA works with."""
    nodes = []
    for entry in entries:
        shown = re.sub(r"[*_`]+", "", entry["text"].split("\n")[0]).strip() or entry["text"][:120]
        for number, piece in enumerate(pieces(entry["text"]), start=1):
            nodes.append({
                "id": entry["id"] if number == 1 else f"{entry['id']}-{number}",
                "title": (f"{entry['heading']}: {shown}" if entry["heading"] else shown)[:160],
                "summary": piece,
                "type": SECTION_TYPES.get(plain(entry["section"]), "context"),
                "section": entry["section"], "heading": entry["heading"],
                "status": "archived" if entry["archived"] else "active",
                "importance": "medium", "source": "memory_file", "verified": True, "tags": [],
                **({"part": number} if number > 1 else {"line": entry["start"], "endLine": entry["end"]}),
            })
    return nodes


STOP_WORDS = set(
    "the and for with that this about from have has had was were are you your what when where which who whom why how "
    "does did can could should would will tell know remember memory saved please give show anything something everything "
    "need want like just not".split()
)


def words_of(value: Any) -> set:
    found = set()
    for word in re.findall(r"[^\W_][^\W_'’-]+", str(value or "").casefold()):
        if len(word) < 3 or word in STOP_WORDS:
            continue
        found.add(re.sub(r"(?:ies|ing|ed|es|s)$", "", word) if len(word) > 4 else word.rstrip("s") if len(word) > 3 else word)
    return found


HOW_TO_HELP = re.compile(
    r"\b(?:explain|explanations?|examples?|answers?|steps?|short|simple|simpler|detail(?:ed|s)?|pictures?|diagrams?|visual|bullet|learns?|learner|learning|stud(?:y|ies|ying)|reads?|reading|teach|slow(?:ly)?|"
    r"dyslexi\w*|adhd|esl|english is|\d+(?:st|nd|rd|th) grade|grade \d+|freshman|sophomore|junior|senior|years? old|name is|call(?:ed)? me|hints?|help)\b", re.I)


def relevant(nodes: List[Dict[str, Any]], query: str, limit: int = 16) -> List[Dict[str, Any]]:
    """The memories that bear on the question, best first, then how the student likes to be helped."""
    active = [node for node in nodes if node.get("status") == "active"]
    asked = words_of(query)
    whole = bool(re.search(r"\babout me\b|\bmy (?:memory|memories|profile)\b|\bknow me\b|\bremember(?:ed)?\b.*\b(?:me|everything|anything)\b", str(query or ""), re.I))
    scored = []
    for index, node in enumerate(active):
        hits = len(asked & words_of(f"{node.get('title')} {node.get('summary')} {node.get('section')} {node.get('heading')}"))
        if hits or (whole and node.get("type") != "note"):
            scored.append((-hits, index, node))
    scored.sort(key=lambda item: item[:2])
    chosen = [node for _hits, _index, node in scored[:limit]]
    # Only what says how to help this student. A grade in Spanish has nothing to do with a biology question.
    basics = [node for node in active if plain(node.get("section")) in {"about me", "preferences", "goals"} and node not in chosen
              and HOW_TO_HELP.search(f"{node.get('title')} {node.get('summary')}")]
    return (chosen + basics[:4])[:limit]


# ---- Changing text ------------------------------------------------------------------------

def section_for(kind: str = "", text: str = "") -> str:
    if TYPE_SECTIONS.get(kind):
        return TYPE_SECTIONS[kind]
    value = str(text or "").casefold()
    if re.search(r"\b(prefer|favou?rite|likes?|loves?|hates?|dislikes?|style)\b", value):
        return "Preferences"
    if re.search(r"\b(goal|aim|dream|want to (?:be|become|get into)|hope to)\b", value):
        return "Goals"
    if re.search(r"\b(every (?:day|week|morning|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|usually|routine)\b", value):
        return "Routines"
    if re.search(r"\b(class|teacher|school|period|grade|gpa|homework|locker|counsell?or|course|exam|sat|act)\b", value):
        return "School"
    return "About me"


def clean_name(value: Any, fallback: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().strip("#").strip()[:80] or fallback


def dedent(rows: List[str]) -> List[str]:
    """Takes away only the indent all rows share, so points below a point stay below it."""
    shared = os.path.commonprefix([row[:len(row) - len(row.lstrip())] for row in rows if row.strip()])
    return [row[len(shared):].rstrip() for row in rows]


def as_item(text: str) -> List[str]:
    rows = safe_rows(str(text).strip(), 1)  # "- ```" does not open a code block
    first = re.sub(r"^(?:[-*+]|\d+[.)])\s+", "", rows[0].strip())
    return [f"- {first}"] + [f"  {row}" if row else "" for row in dedent(rows[1:])]


def source_of(lines: List[str], entry: Dict[str, Any]) -> str:
    """The memory as it is written in the file, with its layers and without its list mark."""
    rows = lines[entry["start"]:entry["end"] + 1]
    if entry["kind"] != "item":
        return "\n".join(rows)
    return "\n".join([BULLET.match(rows[0]).group(2)] + dedent(rows[1:]))


def bounds(lines: List[str], name: str, level: int = 2, within: Optional[Tuple[int, int]] = None) -> Optional[Tuple[int, int]]:
    """(heading line, line after the last one) of a section."""
    start, stop = within or (0, len(lines))
    found, kinds = -1, states(lines)[0]
    for index in range(start, stop):
        title = HEADING.match(lines[index]) if kinds[index] == "text" else None
        if not title:
            continue
        depth = len(title.group(1))
        if found >= 0 and depth <= level:
            return found, index
        if found < 0 and (depth == level or level == 2 and depth == 1) and plain(title.group(2)) == plain(name):
            found = index
    return (found, stop) if found >= 0 else None


def ensure_section(lines: List[str], name: str) -> Tuple[int, int]:
    still_open = states(lines)[1]
    if still_open:  # A code block or comment nobody closed would hide everything added below it.
        lines.append(still_open)
    place = bounds(lines, name)
    if place:
        return place
    archive = bounds(lines, ARCHIVE) if plain(name) != "archive" else None
    at = archive[0] if archive else len(lines)
    while at > 0 and not lines[at - 1].strip():
        at -= 1
        lines.pop(at)
    block = ([""] if at else []) + [f"## {name}", ""]
    lines[at:at] = block + ([""] if archive else [])
    return bounds(lines, name)  # type: ignore[return-value]


def insert(lines: List[str], place: Tuple[int, int], new: List[str], before_groups: bool) -> None:
    start, stop = place
    if before_groups:
        kinds = states(lines)[0]  # A "#" line inside code is not a heading.
        stop = next((index for index in range(start + 1, stop) if kinds[index] == "text" and HEADING.match(lines[index])), stop)
    at = stop
    while at > start + 1 and not lines[at - 1].strip():
        at -= 1
    follows_item = at > start + 1 and (BULLET.match(lines[at - 1]) or lines[at - 1].startswith((" ", "\t"))) and new[0].startswith("- ")
    lead = [] if follows_item else [""]
    tail = [] if at < len(lines) and not lines[at].strip() else [""]
    lines[at:at] = lead + new + tail


def rejoin(lines: List[str], original: str) -> str:
    text = "\n".join(lines).rstrip("\n") + "\n"
    return text.replace("\n", newline_of(original)) if newline_of(original) == "\r\n" else text


def add(text: str, memory: str, section: str = "", heading: str = "") -> Tuple[str, str]:
    """(new text, "added" or "exists"). The same memory is never added twice."""
    memory = str(memory or "").strip()
    if not plain(memory):
        raise MemoryFileError("There is nothing to save.")
    section = clean_name(section, section_for(text=memory))
    entries = parse(text)
    if any(plain(entry["text"]) == plain(memory) and not entry["archived"] for entry in entries) and plain(section) != "archive":
        return text, "exists"
    return place_items(text, section, heading, as_item(memory)), "added"


def place_items(text: str, section: str, heading: str, items: List[str]) -> str:
    """Puts list items at the end of a section, or of a group inside it."""
    lines = lines_of(text)
    place = ensure_section(lines, section)
    if heading:
        group = bounds(lines, heading, 3, place)
        if not group:
            insert(lines, place, [f"### {clean_name(heading, 'Note')}"], False)
            place = ensure_section(lines, section)
            group = bounds(lines, clean_name(heading, "Note"), 3, place)
        insert(lines, group, items, False)
    else:
        insert(lines, place, items, True)
    return rejoin(lines, text)


def find(text: str, entry_id: str) -> Dict[str, Any]:
    wanted = re.sub(r"-\d+$", "", str(entry_id or ""))
    entry = next((item for item in parse(text) if item["id"] == wanted), None)
    if not entry:
        raise MemoryFileError("That memory is not in the file any more. It may have been changed outside AATA.")
    return entry


def remove(text: str, entry_id: str) -> Tuple[str, Dict[str, Any]]:
    entry = find(text, entry_id)
    lines = lines_of(text)
    start, stop = entry["start"], entry["end"] + 1
    del lines[start:stop]
    if start < len(lines) and 0 < start and not lines[start].strip() and not lines[start - 1].strip():
        del lines[start]
    return rejoin(lines, text), entry


def edit(text: str, entry_id: str, memory: str) -> str:
    if not plain(memory):
        raise MemoryFileError("Write something, or remove the memory instead.")
    entry = find(text, entry_id)
    lines = lines_of(text)
    if entry["kind"] == "item":
        marker = re.match(r"^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+", lines[entry["start"]]).group(0)
        new = as_item(memory)
        new[0] = marker + new[0][2:]
        new[1:] = [" " * len(marker) + row[2:] if row else "" for row in new[1:]]
    else:
        new = [re.sub(r"^#+(?=\s)", r"\\\g<0>", row) for row in safe_rows(memory.strip())]
    lines[entry["start"]:entry["end"] + 1] = new
    return rejoin(lines, text)


def archive(text: str, entry_id: str) -> str:
    """The archive keeps the old place as its heading ("School / Classes"), so it can go back there."""
    rest, entry = remove(text, entry_id)
    return add(rest, source_of(lines_of(text), entry), ARCHIVE, " / ".join(name for name in (entry["section"], entry["heading"]) if name))[0]


def restore(text: str, entry_id: str) -> str:
    rest, entry = remove(text, entry_id)
    section, heading = old_place(rest, entry)
    return add(rest, source_of(lines_of(text), entry), section, heading)[0]


def old_place(text: str, entry: Dict[str, Any]) -> Tuple[str, str]:
    """(section, heading) an archived memory came from."""
    names = entry["heading"].split(" / ")
    if entry["heading"] and entry["heading"] != OLD_ENTRIES:
        lines = lines_of(text)
        known = {plain(name) for name in SECTIONS}
        for count in range(len(names), 0, -1):
            section = " / ".join(names[:count])
            if plain(section) != "archive" and (plain(section) in known or bounds(lines, section)):
                return section, " / ".join(names[count:])
        if len(names) > 1:
            return names[0], " / ".join(names[1:])
    return section_for(text=entry["text"]), ""


def add_note(text: str, title: str, body: str) -> Tuple[str, str]:
    """A whole note under Notes, kept as written. Its own headings become smaller ones."""
    body = "\n".join(safe_rows(str(body or ""))).strip("\n")
    if not body.strip():
        return text, "empty"
    lines = lines_of(text)
    place = ensure_section(lines, "Notes")
    kept = "\n".join(re.sub(r"^( {0,3})#{1,3}(?=\s)", r"\1####", row) for row in body.split("\n"))
    same = lambda rows: [row.rstrip() for row in "\n".join(rows).strip("\n").split("\n")]
    name, number = clean_name(title, "Note"), 2
    while group := bounds(lines, name, 3, place):
        # Only the same words under the same title are the same note.
        if same(lines[group[0] + 1:group[1]]) == same(kept.split("\n")):
            return text, "exists"
        name, number = f"{clean_name(title, 'Note')} ({number})", number + 1
    insert(lines, place, [f"### {name}", ""] + kept.split("\n"), False)
    return rejoin(lines, text), "added"


def memory_text(node: Dict[str, Any]) -> str:
    """One old JSON memory as text, with nothing dropped."""
    strip = lambda value: re.sub(r"^(?:please\s+)?(?:remember that|remember|save to memory:?)\s+", "", str(value or "").strip(), flags=re.I)
    title, summary = strip(node.get("title")), strip(node.get("summary"))
    title = "" if title == "Untitled Memory" else title
    if not summary or plain(summary) in plain(title):
        return title
    if not title or plain(title) in plain(summary):
        return summary[:1].upper() + summary[1:]
    return f"{title}: {summary}"


def import_old(text: str, nodes: List[Dict[str, Any]], notes: List[Dict[str, Any]]) -> Tuple[str, Dict[str, int]]:
    """Moves old JSON memories and notes in. Doing it twice adds nothing the second time."""
    counts = {"memories": 0, "notes": 0}
    entries = parse(text)
    used, known = {plain(entry["text"]) for entry in entries if not entry["archived"]}, {plain(entry["text"]) for entry in entries}
    groups: Dict[Tuple[str, str], List[str]] = {}
    for node in nodes:
        if not isinstance(node, dict):
            continue
        value = memory_text(node)
        if not plain(value):
            continue
        # These copied a task or an event. Those still exist, so the copy is kept but no longer read.
        copied = str(node.get("source") or "") in {"task", "calendar", "focus"}
        archived = copied or node.get("status") == "archived"
        if plain(value) in (known if archived else used):
            continue
        known.add(plain(value))
        if not archived:
            used.add(plain(value))
        place = (ARCHIVE if archived else section_for(str(node.get("type") or ""), value), OLD_ENTRIES if copied else "")
        groups.setdefault(place, []).extend(as_item(value))
        counts["memories"] += 1
    for (section, heading), items in groups.items():
        text = place_items(text, section, heading, items)
    for note in notes:
        if isinstance(note, dict):
            text, result = add_note(text, str(note.get("title") or "Note"), str(note.get("text") or ""))
            counts["notes"] += result == "added"
    return text, counts


# ---- The file -----------------------------------------------------------------------------

def revision_of(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()[:20]


def read(path: Path) -> Dict[str, Any]:
    """The file as it is on disk right now. Creates it when there is none."""
    with LOCK:
        missing = not path.exists()
        if missing:
            last = path.with_name(path.name + ".bak")
            if last.exists() and parse(decode(last.read_bytes())[0]):
                # The next save replaces the .bak file, so its text gets a name of its own first.
                copy = keep(last, "last-copy", path.name)
                add_notice(path, f"{path.name} was missing, so AATA made a new one. Your last copy is safe in {copy.name}. It may miss your very last change.", copy.name)
            write(path, template())
        raw = path.read_bytes()
        text, readable = decode(raw[:MAX_BYTES])
        too_long = len(raw) > MAX_BYTES
        warning = ""
        if too_long:
            text = text[:text.rfind("\n") + 1] or text
            warning = "This file is very long. AATA reads the first part and will not change it. Make it shorter in a text editor to change it here."
        elif not readable:
            warning = "Some characters in this file could not be read. AATA keeps a copy of the file before it changes anything."
        notice = (notices(path) or [None])[-1]
        return {"text": text, "revision": revision_of(raw), "readOnly": too_long, "readable": readable, "warning": warning, "notice": notice}


# Something the student has to know about, kept in a small file until they have answered it.

def notice_file(path: Path) -> Path:
    return path.with_name(f".{path.name}.notices.json")


def notices(path: Path) -> List[Dict[str, str]]:
    try:
        found = json.loads(notice_file(path).read_text(encoding="utf-8"))
        return [{"message": str(item["message"]), "copy": str(item.get("copy") or "")} for item in found]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []


def add_notice(path: Path, message: str, copy: str = "") -> None:
    save_notices(path, notices(path) + [{"message": message, "copy": copy}])


def save_notices(path: Path, items: List[Dict[str, str]]) -> None:
    if items:
        notice_file(path).write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
    else:
        notice_file(path).unlink(missing_ok=True)


def answer_notice(path: Path, bring_back: bool) -> None:
    """Puts the last copy back, with anything saved since then added to it. The copy itself stays in the folder."""
    with LOCK:
        waiting = notices(path)
        if not waiting:
            return
        copy = path.with_name(Path(waiting[-1]["copy"]).name) if waiting[-1]["copy"] else None
        if bring_back:
            if not copy or not copy.exists():
                raise MemoryFileError("AATA could not find that copy in the Data folder any more.")
            now = read(path)["text"]
            text = decode(copy.read_bytes())[0]
            for entry in parse(now):
                text = add(text, source_of(lines_of(now), entry), entry["section"], entry["heading"])[0]
            write(path, text)
        save_notices(path, waiting[:-1])


def write(path: Path, text: str) -> None:
    """Saves in one step: a crash leaves the old file or the new one, never half of one."""
    with LOCK:
        target = path.resolve() if path.is_symlink() else path
        target.parent.mkdir(parents=True, exist_ok=True)
        raw = text.encode("utf-8", "replace")
        if len(raw) > MAX_BYTES:
            raise MemoryFileError("That is too long to save. Memory.md can hold about 2 million characters.")
        handle, name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
        try:
            with os.fdopen(handle, "wb") as out:
                out.write(raw)
                out.flush()
                os.fsync(out.fileno())
            if target.exists():
                old = target.read_bytes()
                if not decode(old)[1]:
                    keep(target, "damaged")
                if old.strip():
                    shutil.copy2(target, target.with_name(target.name + ".bak"))
                shutil.copymode(target, name)
            os.replace(name, target)
        finally:
            if os.path.exists(name):
                os.unlink(name)


def keep(path: Path, label: str, name: str = "") -> Path:
    """Copies a file to a name that is not used yet."""
    stamp, number, named = time.strftime("%Y-%m-%d"), 1, Path(name or path.name)
    while True:
        copy = path.with_name(f"{named.stem}.{label}-{stamp}{f'-{number}' if number > 1 else ''}{named.suffix}")
        if not copy.exists():
            shutil.copy2(path, copy)
            return copy
        number += 1
