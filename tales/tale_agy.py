"""Antigravity's pane as a chat, read from its journal, and what an empty chat says: ../FEATURES.md 15, 58, 59."""
import itertools
import json
import subprocess
import sys

import pytest
from PIL import Image

from conftest import count, ink
from records import say as claude_says, user as claude_user
from tale_codex import until, rows

PANE = {"pane": "p1", "tab": "a", "terminal": "t1", "view": "chat", "app": "antigravity", "program": {"key": "antigravity"}, "status": "idle"}
HOLD = "import sys\nfor line in sys.stdin: lock = open(line.strip(), 'w'); print('ok', flush=True)"
RULE = "─" * 100
FOOT = "esc to cancel" + " " * 60 + "auto · Gemini Neon · high"
PERMISSION = ["● Ran (touch x)", "Command", RULE, "Requesting permission for:", "   touch *x*", "", "Run this command?", "> 1. Yes, run command",
              "  2. Yes, and always allow in this conversation for commands that start with", "     'touch'", "  3. No, cancel", "",
              "  ↑/↓ Navigate · tab Amend", FOOT]
FRUITS = ["Question", RULE, "Question 1/2: Which fruits?", "> 1. [x] apple", "  2. [ ] pear", "  3. Write-in...", "", "  ↑/↓ Navigate · space Toggle · enter Submit", FOOT]
SIZE = ["Question", RULE, "Question 1/1: Size?", "  1. small", "> 2. Write-in...", "", "  ↑/↓ Navigate · enter Write-in · esc Skip", FOOT]


class Agy:
    """An agy process: it holds the lock of the conversation it is at, and writes its journal."""

    def __init__(self, root):
        self.root = root / ".gemini/antigravity-cli"
        (self.root / "presence").mkdir(parents=True)
        self.p = subprocess.Popen([sys.executable, "-c", HOLD], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.steps = itertools.count()

    def go(self, id, *steps):
        """To this conversation; one with no steps has no journal yet."""
        self.journal = self.root / f"brain/{id}/.system_generated/logs/transcript_full.jsonl"
        if steps: self.write(*steps)
        self.p.stdin.write(f"{self.root}/presence/{id}.lock\n")
        self.p.stdin.flush()
        self.p.stdout.readline()

    def write(self, *steps):
        self.journal.parent.mkdir(parents=True, exist_ok=True)
        with self.journal.open("a") as f:
            for s in steps: f.write(json.dumps({"step_index": next(self.steps), "status": "DONE", **s}) + "\n")

    def close(self):
        self.p.stdin.close()
        self.p.wait(5)
        self.p.stdout.close()


def user(text): return {"type": "USER_INPUT", "content": f"<USER_REQUEST>\n{text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe time\n</ADDITIONAL_METADATA>"}
def plan(text="", thinking="", *calls): return {"type": "PLANNER_RESPONSE", "content": text, "thinking": thinking, "tool_calls": [{"name": n, "args": a} for n, a in calls]}
def say(text): return plan(text)
def got(content="ok", **more): return {"type": "GENERIC", "content": f"Created At: x\n{content}", **more}


@pytest.fixture
def agy(chat, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    made = []

    def make(*steps, id="A", pane={}):
        a = Agy(tmp_path)
        made.append(a)
        if id: a.go(id, *steps)
        c = chat([], transcript=None, terminal="t1", pane="p1")
        c.agy = a
        (c.dir / "hc.log").write_text("")
        (c.dir / "bin/hc").write_text(f'#!/bin/sh\necho "$@" >> {c.dir}/hc.log\ncase $1 in get) echo \'{{"foreground":{{"name":"agy","pid":{a.p.pid},"cwd":"/home/someone/proj"}}}}\';; esac\n')
        status(c, "idle", **pane)
        c.step("state", "focused", {"pane": "p1", "tab": "a"})
        until(c, lambda: c.probe()["note"] == "No messages yet", "not read")
        return c
    yield make
    for a in made: a.close()


def status(c, status, **pane): c.step("state", "panes", [{**PANE, "status": status, **pane}])
def sent(c): return [l for l in (c.dir / "hc.log").read_text().splitlines() if l.startswith("send ")]
def pressed(c): return [a["keys"] for n, a in c.ran if n == "terminal.send_key"]


def ask(c, screen):
    c.step("screen", "t1", screen)
    status(c, "blocked")
    return until(c, lambda: c.probe()["ask"], "no card")


def test_shows_the_session_and_what_comes(agy, tmp_path):
    f = tmp_path / "a.py"
    f.write_text("one\nTWO\n")
    c = agy(user("fix it"), {"type": "SYSTEM_MESSAGE", "content": "rules"}, plan("Looking.", "Hm", ("read_file", {"Path": str(f)}), ("run_command", {"CommandLine": "ls"})), got(), got(),
            plan("", "", ("edit_file", {"Path": str(f), "Target": "two", "Replacement": "TWO"}), ("write_file", {"Path": "/b.py", "Content": "x = 1\n"})),
            got("Made 1 replacement in a.py starting at line 2 (+1/-1 lines)."), got("Created file."))
    # The message, the thought, the text, the tools in one line, each changed file its own.
    rows(c, 6)
    c.agy.write(say("Done."))
    rows(c, 7)


def test_a_result_read_later_than_its_call_is_its_edit(agy):
    c = agy(user("fix it"), plan("", "", ("write_file", {"Path": "/b.py", "Content": "x = 1\n"})))
    rows(c, 1)
    c.agy.write(got("Created file."))
    rows(c, 2)


def test_an_edit_refused_is_not_shown(agy):
    c = agy(user("fix it"), plan("", "", ("write_file", {"Path": "/b.py", "Content": "x"})), got("denied", status="ERROR"), say("No."))
    rows(c, 2)


def test_a_message_waits_pale_until_the_journal_has_it(agy):
    c = agy(user("hi"), say("Hello"))
    c.type("next")
    c.keys("enter")
    until(c, lambda: sent(c), "not sent")
    waiting = c.probe()["pending"]
    c.agy.write(user("next"))
    rows(c, 3)
    assert (sent(c), waiting, c.probe()["pending"], c.probe()["input"]) == (["send t1 next"], ["next"], [], "")


def test_the_first_message_shows_at_once(agy):
    c = agy(id=None)
    empty = c.shot()
    c.type("hi")
    c.keys("enter")
    until(c, lambda: c.probe()["pending"] == ["hi"], "not waiting")
    pale = c.shot()
    top = lambda img: img.crop((0, 0, img.width, img.height // 3)).tobytes()
    assert (top(empty) == top(pale), c.probe()["rows"]) == (False, 0)
    c.agy.go("A", user("hi"), say("Hello"))
    rows(c, 2)
    assert (c.probe()["pending"], top(c.shot()) == top(pale)) == ([], False)


def test_follows_to_a_new_conversation_and_back(agy):
    c = agy(user("hi"), say("Hello"))
    rows(c, 2)
    c.agy.go("B")
    status(c, "idle", title="Antigravity CLI")
    rows(c, 0)
    until(c, lambda: c.probe()["note"] == "No messages yet", "not told")
    c.agy.write(user("other"))
    rows(c, 1)
    c.agy.go("A")
    status(c, "idle", title="hi · Antigravity CLI")
    rows(c, 2)


def test_follows_though_the_first_look_fails(agy):
    c = agy(user("hi"), say("Hello"))
    rows(c, 2)
    hc = c.dir / "bin/hc"
    works = hc.read_text()
    hc.write_text(f"#!/bin/sh\necho x >> {c.dir}/refused; exit 5\n")
    c.agy.go("B", user("other"))
    status(c, "idle", title="other")
    until(c, lambda: (c.dir / "refused").exists(), "not looked")
    hc.write_text(works)
    rows(c, 1)


def test_a_permission_is_answered_from_the_card(agy):
    c = agy(user("hi"))
    a = ask(c, PERMISSION)
    c.ran.clear()
    c.click(200, 700)  # nothing there: only the option takes a press
    c.keys("down enter")
    keys = pressed(c)
    status(c, "working")
    until(c, lambda: not c.probe()["ask"], "card stays")
    assert (a["title"], a["body"], a["question"], a["current"], [o["label"] for o in a["options"]], keys) == (
        "Command", "touch *x*", "Run this command?", 0, ["Yes, run command", "Yes, and always allow in this conversation for commands that start with 'touch'", "No, cancel"], ["down", "enter"])


def test_a_question_takes_a_text_of_ones_own(agy):
    c = agy(user("hi"))
    a = ask(c, SIZE)
    c.wait(200)
    c.ran.clear()
    c.type("huge")
    c.keys("enter")
    assert (a["question"], [(n, x.get("keys") or x.get("text")) for n, x in c.ran if n in ("terminal.send_key", "terminal.paste")]) == (
        "Size?", [("terminal.send_key", "enter"), ("terminal.paste", "huge"), ("terminal.send_key", "enter")])


def test_one_of_several_is_marked_not_sent(agy):
    c = agy(user("hi"))
    ask(c, FRUITS)
    c.wait(200)
    c.ran.clear()
    # Each option of the card, from the last one up.
    presses = []
    for y in range(880, 500, -12):
        c.click(200, y)
        if pressed(c) and pressed(c) != presses[-1:]: presses.append(pressed(c))
        c.ran.clear()
    assert [k for k, _ in itertools.groupby(presses)] == [["down", "down", "enter"], ["down", "space"], ["space"]]


def test_a_command_is_its_terminals_a_skill_a_message(agy, tmp_path):
    skill = tmp_path / ".gemini/config/skills/tidy/SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text("---\nname: tidy\ndescription: Tidy up\n---\n")
    c = agy(user("hi"))
    c.type("/tidy now")
    c.keys("enter")
    until(c, lambda: len(sent(c)) == 1, "not sent")
    c.wait(300)
    skilled = [n for n, _ in c.ran if n == "pane.view"], c.probe()["pending"]
    c.type("/model")
    c.keys("enter")
    until(c, lambda: [n for n, _ in c.ran if n == "pane.view"], "terminal not shown")
    assert (skilled, sent(c)) == (([], ["/tidy now"]), ["send t1 /tidy now", "send t1 /model"])


def test_a_dropped_image_is_taken_in_and_shown_once(agy, tmp_path):
    f = tmp_path / "pink.png"
    Image.new("RGB", (60, 60), "#ff00c8").save(f)
    c = agy(user("hi"))
    c.type("see")
    c.drop(350, 100, f)
    c.keys("enter")
    until(c, lambda: sent(c), "not sent")
    c.agy.write(user(f"see @{f}"))
    rows(c, 2)
    c.wait(500)
    assert (sent(c), c.probe()["pending"], count(c.shot(), "#ff00c8") > 0) == ([f"send t1 see @{f}"], [], True)


def test_a_message_waits_till_the_terminal_takes_it(agy, tmp_path):
    c = agy(user("go"), say("done"))
    hc = c.dir / "bin/hc"
    works = hc.read_text()
    hc.write_text(works.replace("get)", "send) echo no route >&2; exit 1;; get)"))
    Image.new("RGB", (40, 30), (200, 30, 30)).save(tmp_path / "red.png")
    c.type("see")
    c.drop(350, 100, tmp_path / "red.png")
    c.keys("enter")
    c.type("a new thought")
    c.wait(500)
    (c.dir / "hc.log").write_text("")
    hc.write_text(works)
    until(c, lambda: sent(c), "not sent")
    c.wait(3500)
    p = c.probe()
    assert (sent(c), p["input"], p["pending"]) == ([f"send t1 see @{tmp_path / 'red.png'}"], "a new thought", ["see [Image 1]"])


def test_a_picture_made_shows(agy, tmp_path):
    f = tmp_path / "made.png"
    Image.new("RGB", (60, 60), "#ff00c8").save(f)
    c = agy(user("draw"), plan("", "", ("generate_image", {"ImageName": "made"})), got("saved", media=[{"mime_type": "image/png", "uri": f"file://{f}"}]))
    rows(c, 3)
    c.wait(500)
    assert count(c.shot(), "#ff00c8") > 0


def shown_again(c, *screen):
    c.step("state", "panes", [{**PANE, "view": "terminal"}])
    c.wait(400)
    c.ran.clear()
    c.step("screen", "t1", list(screen))
    status(c, "idle")
    c.wait(800)
    return c.probe()["input"], len(pressed(c)) > 0


def test_a_draft_moves_from_the_terminal(agy):
    c = agy(user("hi"))
    assert shown_again(c, "> hi", RULE, "> fix", "  this", RULE, "? for shortcuts") == ("fix\nthis", True)


@pytest.mark.parametrize("screen", [
    [RULE, "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)", RULE, "? for shortcuts"],
    ["─" * 60, "> said before", "● Ran (touch x)", *PERMISSION[1:]],
], ids=["hint", "dialog"])
def test_what_is_no_draft_stays(agy, screen):
    assert shown_again(agy(user("hi")), *screen) == ("", False)


def failing(chat, hc):
    c = chat([], transcript=None, terminal="t1", pane="p1")
    (c.dir / "bin/hc").write_text(f"#!/bin/sh\n{hc}\n")
    (c.dir / "bin/hc").chmod(0o755)
    c.step("state", "panes", [PANE])
    return c


def test_a_session_out_of_reach_tells_why(chat):
    c = failing(chat, """echo '{"error":{"kind":"offline","message":"p1 is offline"}}' >&2; exit 1""")
    until(c, lambda: c.probe()["note"] == "The session can't be reached: p1 is offline", "not told")


def test_loading_is_told_until_there_is_an_answer(chat):
    c = failing(chat, """echo '{"foreground":{"name":"claude","pid":1}}'""")
    c.step("hold", "sh")
    c.restart()
    (x, _, right, _), = ink(c.shot(), (0, 200, 700, 700))
    # The spinner and the word, not just three dots.
    assert (c.probe()["note"], right - x > 60) == (None, True)


def test_a_new_claude_shows_its_first_message_at_once(chat):
    c = chat([])
    until(c, lambda: c.probe()["note"] == "No messages yet", "not told")
    c.append(claude_user("hi") + claude_says("Hello"))
    rows(c, 2)
