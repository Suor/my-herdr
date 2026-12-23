"""Working, showing again, size and speed: ../FEATURES.md 15, 33, 39, 40."""
import time

from conftest import CODE_BOXES, boxes, ink
from records import *

PANE = {"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "program": {"key": "claude", "name": "Claude Code", "agent": True}}


def test_working_shows_while_claude_works(chat):
    c = chat(session(user("do it"), say("on it")), pane="p1")
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.wait(400)
    idle = ink(c.shot(), (0, 0, 700, 800))
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.wait(400)
    working = ink(c.shot(), (0, 0, 700, 800))
    assert len(working) == len(idle) + 1
    # The turn's end: background shells may keep the status, nothing more is coming.
    c.append(done())
    c.wait(1000)
    assert len(ink(c.shot(), (0, 0, 700, 800))) == len(idle)


def long(n=30):
    return [r for i in range(n) for r in user(f"question {i}") + say(f"text {i} " * 60)]


def test_another_tab_and_back_keeps_the_place(chat):
    c = chat(session(long(), done()), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wheel(300, 300, 700)
    c.wait(500)
    before, img = c.probe()["scroll"], c.shot()
    c.step("state", "focused", {"pane": "p9", "tab": "b"})
    c.wait(500)
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    assert round(c.probe()["scroll"]["y"]) == round(before["y"])
    assert c.shot().crop((0, 0, 1400, 1600)).tobytes() == img.crop((0, 0, 1400, 1600)).tobytes()


def big():
    out = []
    for i in range(150):
        out += user(f"question {i}") if i % 4 else edit(f"/home/someone/proj/m{i}.py", [f" ctx {i}"] + [f"-old {i} {k}" for k in range(6)] + [f"+new {i} {k}" for k in range(8)])
        out += say(f"answer {i} " * 30)
    return session(out, done())


def keystroke_ms(c, n=12):
    took = []
    for ch in "abcdefghijkl"[:n]:
        t = time.monotonic()
        c.step("keys", ch)
        took.append((time.monotonic() - t) * 1000)
    return sorted(took)[n // 2]


def test_a_big_session_opens_and_typing_stays_fast(chat):
    small = chat(session(say("hi"), done()))
    base = keystroke_ms(small)
    c = chat(big(), size=(700, 1000))
    p = c.probe()
    assert p["rows"] == 338
    assert len(boxes(c.shot(), CODE_BOXES)) >= 1
    ms = keystroke_ms(c)
    print(f"keystroke median: small {base:.0f} ms, big {ms:.0f} ms")
    # Rough bound: a keystroke step is one 16 ms frame plus the draw; rows above must not redraw.
    assert ms - base < 25
    assert c.probe()["input"] == "abcdefghijkl"


def test_background_agents_are_not_shown(chat):
    side = [{**r, "isSidechain": True} for r in say("an agent's own talk") + edit("/home/someone/proj/x.py", ["-a", "+b"])]
    c = chat(session(say("main"), side, edit("/home/someone/proj/y.py", ["-c", "+d"]), done()))
    assert c.probe()["rows"] == 3  # main, ⚙ Edit, the main session's edit
    assert len(boxes(c.shot(), CODE_BOXES)) == 1


def test_an_empty_session_waits_without_blinking(chat):
    c = chat([])
    first = c.shot()
    c.wait(1500)
    # The chat above the input, whose caret blinks.
    assert c.shot().crop((0, 0, 1400, 1550)).tobytes() == first.crop((0, 0, 1400, 1550)).tobytes()
    c.append(say("now something"))
    c.wait(1000)
    assert c.probe()["rows"] == 1


def test_claude_gone_gives_the_pane_back_to_the_terminal(chat):
    c = chat(session(user("hi"), say("hello"), done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    # Two Ctrl-D: Claude quits, the shell is the pane's program again; Herdr keeps the app it last heard of.
    c.step("state", "panes", [{**PANE, "program": {"key": "shell", "name": "zsh"}, "status": None}])
    c.wait(2000)
    assert [r for r in c.ran if r[0] == "pane.view"] == [["pane.view", {"pane": "p1", "mod": "chat"}]]


def restored(chat):
    c = chat([], pane="p1", terminal="t1")
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("state", "panes", [{**PANE, "program": {"key": "shell", "name": "zsh"}, "status": None}])
    return c


def test_a_chat_restored_over_a_bare_shell_gives_way_to_the_terminal(chat):
    c = restored(chat)
    c.wait(4000)
    assert [r for r in c.ran if r[0] == "pane.view"] == [["pane.view", {"pane": "p1", "mod": "chat"}]]


def test_a_chat_restored_while_claude_is_starting_stays(chat):
    c = restored(chat)
    c.wait(1500)
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.wait(4000)
    assert [r for r in c.ran if r[0] == "pane.view"] == []


DIALOG = ["> earlier output", "─" * 60, " Ask  Zip ✔  Where  Submit", "", " Where to put the fixed zip?", "",
          "❯ 1. p1 now, x1 later", "     Put it on p1 now, on x1 when the game is closed.", "  2. Only p1", "     Leave x1 alone.", "",
          "Enter to select · Esc to cancel"]


def test_a_dialog_stands_apart_from_the_chat(chat):
    c = chat(session(user("hi"), say("hello"), done()), pane="p1", terminal="t1")
    c.step("screen", "t1", DIALOG)
    c.step("state", "panes", [{**PANE, "terminal": "t1", "status": "blocked"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(600)
    img = c.shot()
    px = img.load()
    page = px[4, 4]
    # The card's first block below the chat: on the page, a line of text; on its own panel, the panel.
    q = ink(img, (0, 300, 700, 900))[0]
    from collections import Counter
    [(common, _)] = Counter(img.crop(tuple(v * 2 for v in q)).get_flattened_data()).most_common(1)
    assert (common == page, c.probe()["ask"]) == (False, True)
