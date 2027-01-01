"""The input: ../FEATURES.md 24, 25, 28, 41."""
import json

import pytest

from conftest import ink
from records import *

TALK = session(say("hello"), done())


def test_shift_and_alt_enter_break_the_line(chat):
    c = chat(TALK)
    c.type("a")
    c.keys("shift-enter")
    c.type("b")
    c.keys("alt-enter")
    c.type("c")
    assert c.probe()["input"] == "a\nb\nc"


def test_ctrl_c_copies_the_input_selection(chat):
    c = chat(TALK)
    c.type("hello world")
    c.keys("shift-left shift-left shift-left shift-left shift-left")
    c.keys("ctrl-c")
    assert c.clipboard == "world"


def test_ctrl_c_with_nothing_selected_does_nothing(chat):
    c = chat(TALK)
    c.type("kept")
    c.keys("ctrl-c")
    p = c.probe()
    assert (p["input"], c.clipboard) == ("kept", None)


def test_a_message_sent_never_comes_back_as_a_draft(chat):
    c = chat(TALK, pane="p1", terminal="t1")
    seen = []
    for text in ("once", "again", "more"):
        c.type(text)
        c.wait(400)
        # Another copy the moment it is sent.
        c.step("keys", "enter")
        c.restart()
        seen.append(c.probe()["input"])
    assert seen == [""] * 3


def test_the_draft_and_its_cursor_survive_a_restart(chat):
    c = chat(TALK, terminal="t1")
    c.type("my draft")
    c.keys("left left")
    c.wait(300)  # saved on the chat's tick
    c.restart()
    p = c.probe()
    assert (p["input"], p["sel"]) == ("my draft", {"start": 6, "end": 6})


def test_the_input_box_pads_its_text_evenly(chat):
    c = chat(TALK)
    img = c.shot()
    w, h = img.size
    px = img.load()
    # The box's border: the rows near the bottom whose middle pixel differs from the page.
    page = px[4, h - 4]
    mid = w // 2
    rows = [y for y in range(h - 300, h) if px[mid, y] != page]
    top, bottom = rows[0], rows[-1]
    inside = px[mid, top + 6]
    text = [y for y in range(top + 4, bottom - 4) if any(sum(abs(a - b) for a, b in zip(px[x, y], inside)) > 120 for x in range(60, mid))]
    assert abs((text[0] - top) - (bottom - text[-1])) <= 2


def test_the_input_keeps_its_text_through_terminal_and_back(chat):
    pane = {"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "idle"}
    c = chat(session(user("hi"), say("hello"), done()), pane="p1", terminal="t1")
    c.step("state", "panes", [pane])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.type("half a thought")
    c.step("command", "leave")
    seen = [c.probe()["input"]]
    c.step("state", "panes", [{**pane, "view": None}])
    c.wait(300)
    seen.append(c.probe()["input"])
    c.step("state", "panes", [pane])
    for _ in range(5):
        seen.append(c.probe()["input"])
    assert seen == ["half a thought"] * 7


RULE = "─" * 60
LINES = "one\n\ntwo words\nthree"


def paste(c, text):
    for i, line in enumerate(text.split("\n")):
        if i: c.keys("shift-enter")
        if line: c.type(line)


@pytest.mark.parametrize("top", [RULE, "─" * 40 + " workshop: Конструктор модов ─", "─ a name as wide as the terminal ─"], ids=["plain", "named", "narrow"])
@pytest.mark.parametrize("text, shown", [("say", "say"), (LINES, "[Pasted text #4 +3 lines]"), ("> said\nso\n\nit is\nright", "[Pasted text #4 +4 lines]")],
                         ids=["short", "folded", "quote"])
def test_an_interrupted_message_comes_back_before_what_is_typed(chat, top, text, shown):
    c = chat(TALK, pane="p1", terminal="t1")
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("screen", "t1", [top, "❯ ", RULE])
    paste(c, text)
    c.keys("enter")
    c.append(user(f'<pasted_content id="cb48">\n{text}\n</pasted_content id="cb48">'))
    c.wait(500)
    c.type("more")
    c.ran.clear()
    c.keys("escape")
    c.step("screen", "t1", ["Interrupted", top, f"❯ {shown}", RULE])
    c.wait(600)
    keys = [a["keys"] for name, a in c.ran if name == "terminal.send_key"]
    assert (c.probe()["input"], keys[0], keys.count("backspace") >= len(shown)) == (f"{text}\nmore", "escape", True)


@pytest.mark.parametrize("way", ["sent here, another copy", "sent in the terminal"])
def test_a_folded_message_interrupted_in_the_terminal_is_whole_in_the_chat(chat, way):
    c = chat(TALK, pane="p1", terminal="t1")
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    if way == "sent here, another copy":
        paste(c, LINES)
        c.keys("enter")
    c.append(user(f'<pasted_content id="cb48">\n{LINES}\n</pasted_content id="cb48">'))
    c.wait(500)
    c.step("screen", "t1", ["Interrupted", RULE, "❯ [Pasted text #4 +3 lines]", RULE])
    c.step("copy")
    c.wait(300)
    assert c.probe()["input"] == LINES


def test_a_long_draft_folded_in_claudes_prompt_is_whole_back_in_the_chat(chat):
    c = chat(TALK, pane="p1", terminal="t1")
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    seen = []
    paste(c, LINES)
    for shown in "[Pasted text #1 +3 lines]", "[Pasted text #1 +3 lines] and on":
        c.step("command", "leave")
        c.step("state", "panes", [{**PANE, "view": None}])
        c.step("screen", "t1", [RULE, f"❯ {shown}", RULE])
        c.wait(300)
        c.step("state", "panes", [PANE])
        c.wait(300)
        seen.append(c.probe()["input"])
    assert seen == [LINES, f"{LINES} and on"]


@pytest.mark.parametrize("sent, draft, shown", [
    ("", "", "[Pasted text #1 +30 lines]"),
    (LINES, "", "[Pasted text #1 +3 lines]"),
    ("yes", "", "[Pasted text #1]"),
    ("", "hi", "hi[Pasted text #1]"),
], ids=["unknown", "as many lines as the last message", "a line", "after a draft"])
def test_a_paste_only_claude_knows_stays_in_its_prompt(chat, sent, draft, shown):
    c = chat(TALK, pane="p1", terminal="t1")
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    if sent:
        paste(c, sent)
        c.keys("enter")
        c.append(user(sent) + say("an answer"))
        c.wait(500)
    if draft: c.type(draft)
    c.step("command", "leave")
    c.step("state", "panes", [{**PANE, "view": None}])
    c.step("screen", "t1", [RULE, f"❯ {shown}", RULE])
    c.wait(300)
    c.ran.clear()
    c.step("state", "panes", [PANE])
    c.wait(500)
    assert (c.probe()["input"], [a for name, a in c.ran if name == "terminal.send_key"]) == (draft, [])


def test_tab_completes_a_slash_command_as_a_chip(chat):
    c = chat(TALK)
    c.type("/compa")
    c.keys("tab")
    c.type("now")
    p = c.probe()
    assert (p["input"], p["tokens"]) == ("/compact now", ["/compact"])


@pytest.mark.parametrize("typed, tokens", [("/ren", ["/rename"]), ("/nam", ["/rename"]), ("/review", ["/code-review"]), ("/resu", ["/resume"])])
def test_tab_completes_what_the_agent_lists_by_name_alias_or_word(chat, typed, tokens):
    c = chat(TALK)
    c.type(typed)
    c.wait(500)
    c.keys("tab")
    assert c.probe()["tokens"] == tokens


def test_slash_suggestions_tell_what_a_command_does_on_one_line(chat):
    c = chat(TALK, size=(700, 500))
    c.type("/ren")
    c.wait(500)
    # Past the names' column.
    short = len(ink(c.shot(), (270, 200, 640, 430)))
    c.keys("backspace backspace backspace")
    c.type("code-r")
    c.wait(500)
    assert (short, len(ink(c.shot(), (270, 200, 640, 430)))) == (1, 1)


def test_a_typed_out_command_becomes_a_chip(chat):
    c = chat(TALK)
    c.type("/clear ")
    c.wait(500)
    c.type("x")
    p = c.probe()
    assert (p["input"], p["tokens"]) == ("/clear x", ["/clear"])


@pytest.mark.parametrize("before, after", [("look ", ""), ("глянь ", ""), ("one\n", ""), ("look ", " and tell")])
def test_tab_completes_a_command_anywhere_in_a_message(chat, before, after):
    c = chat(TALK)
    for k, line in enumerate(before.split("\n")):
        if k: c.keys("shift-enter")
        c.type(line)
    c.type(after)
    c.keys(" ".join(["left"] * len(after)) or "end")
    c.type("/compa")
    c.keys("tab")
    c.type("x")
    p = c.probe()
    assert (p["input"], p["tokens"]) == (f"{before}/compact x{after.strip() and after[1:]}", ["/compact"])


def test_a_second_command_keeps_the_first(chat):
    c = chat(TALK)
    c.type("/compa")
    c.keys("tab")
    c.type("then /ren")
    c.keys("tab")
    c.type("x")
    p = c.probe()
    assert (p["input"], p["tokens"]) == ("/compact then /rename x", ["/compact", "/rename"])


def test_a_command_typed_out_inside_a_message_becomes_a_chip(chat):
    c = chat(TALK)
    c.type("first /clear ")
    c.wait(500)
    c.type("x")
    p = c.probe()
    assert (p["input"], p["tokens"]) == ("first /clear x", ["/clear"])


def test_a_path_is_no_command(chat):
    c = chat(TALK)
    c.type("see /tmp/clear src/clear /tmp x")
    c.keys("tab")
    p = c.probe()
    assert (p["input"], p["tokens"]) == ("see /tmp/clear src/clear /tmp x", [])


def test_slash_suggestions_show_inside_a_message(chat):
    c = chat(TALK, size=(700, 500))
    c.type("look ")
    before = len(ink(c.shot(), (0, 0, 700, 430)))
    c.type("/ren")
    c.wait(500)
    shown = len(ink(c.shot(), (0, 0, 700, 430)))
    c.type("zzz")
    c.wait(300)
    assert (shown > before, len(ink(c.shot(), (0, 0, 700, 430)))) == (True, before)


def test_the_gear_is_as_far_from_the_side_as_from_the_top_and_bottom(chat):
    c = chat(TALK, size=(700, 500))
    img = c.shot()
    px = img.load()
    fill = px[700, 940]
    # Inside the box's border; the gear is looked for short of the rounded corners.
    bottom = next(y for y in range(999, 0, -1) if px[700, y] == px[700, y - 1] == fill)
    top = next(y for y in range(bottom, 0, -1) if px[700, y] != fill) + 1
    right = next(x for x in range(1390, 0, -1) if px[x, (top + bottom) // 2] == fill)
    gear = [(x, y) for x in range(right - 80, right - 24) for y in range(top + 4, bottom - 4) if sum(abs(a - b) for a, b in zip(px[x, y], fill)) > 90]
    xs, ys = zip(*gear)
    gaps = [right - max(xs), min(ys) - top, bottom - max(ys)]
    assert max(gaps) - min(gaps) <= 3, gaps


def test_slash_suggestions_narrow_as_typed(chat):
    c = chat(TALK, size=(700, 500))
    c.type("/c")
    c.wait(300)
    wide = len(ink(c.shot(), (0, 0, 700, 430)))
    c.type("ompa")
    c.wait(300)
    assert len(ink(c.shot(), (0, 0, 700, 430))) < wide


def test_the_agents_commands_are_kept_for_the_next_time(chat):
    c = chat(session(user("hi"), say("hello"), done()), pane="p1", terminal="t1")
    c.type("/re")
    kept = lambda: [json.loads(f.read_text() or "[]") for f in (c.home / "cache/chat").glob("commands-*.json")]
    for _ in range(40):
        if any(kept()): break
        c.wait(50)
    assert [[k["name"] for k in list] for list in kept()] == [["compact", "clear", "rename", "code-review"]]


def test_slash_suggestions_float_over_the_chat(chat):
    c = chat(session(*[user(f"q {i}") + say(f"answer {i} " * 30) for i in range(10)], done()), size=(700, 600))
    before = c.probe()["scroll"]
    c.type("/c")
    c.wait(300)
    after = c.probe()["scroll"]
    lines = ink(c.shot(), (0, 0, 700, 480))
    assert (round(after["h"]), round(after["y"])) == (round(before["h"]), round(before["y"]))
    # The list shows over the rows above the input.
    assert len([l for l in lines if l[1] > 250]) > 4


def test_shift_insert_pastes_into_the_input(chat):
    c = chat(session(user("hi"), say("pineapple"), done()))
    top = ink(c.shot(), (0, 0, 700, 300))[-1]
    c.click(top[0] + 10, (top[1] + top[3]) // 2, clicks=2)
    assert c.clipboard == "pineapple"
    c.keys("shift-insert")
    assert c.probe()["input"] == "pineapple"


def test_ctrl_shift_v_pastes_into_the_input_not_into_claude(chat):
    # Voice input pastes with Ctrl+Shift+V.
    c = chat(session(user("hi"), say("pineapple"), done()), terminal="t1")
    top = ink(c.shot(), (0, 0, 700, 300))[-1]
    c.click(top[0] + 10, (top[1] + top[3]) // 2, clicks=2)
    c.ran.clear()
    c.keys("ctrl-shift-v")
    assert (c.probe()["input"], c.ran) == ("pineapple", [])


PANE = {"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "program": {"key": "claude", "name": "Claude Code"}, "status": "idle"}


def quitting(chat):
    c = chat(TALK, pane="p1", terminal="t1")
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.ran.clear()
    return c


def test_ctrl_d_twice_quits_claude_and_shows_the_terminal_at_once(chat):
    c = quitting(chat)
    c.keys("ctrl-d ctrl-d")
    assert [r[0] for r in c.ran] == ["terminal.send_key", "terminal.send_key", "pane.view"]


def test_ctrl_c_once_only_tells_of_quitting(chat):
    c = quitting(chat)
    quiet = len(ink(c.shot(), (0, 0, 700, 838)))
    h = c.probe()["scroll"]["h"]
    c.keys("ctrl-c")
    # The notice shows over the chat, which keeps its height.
    assert (c.ran, len(ink(c.shot(), (0, 0, 700, 838))) > quiet, c.probe()["scroll"]["h"]) == ([], True, h)


def test_ctrl_c_twice_quits_claude_and_shows_the_terminal_at_once(chat):
    c = quitting(chat)
    c.keys("ctrl-c ctrl-c")
    assert c.ran == [["terminal.send_key", {"terminal": "t1", "keys": "ctrl-c"}]] * 2 + [["pane.view", {"pane": "p1", "mod": "chat"}]]


def test_ctrl_c_on_a_selection_only_copies(chat):
    c = quitting(chat)
    c.type("keep me")
    c.keys("ctrl-a ctrl-c ctrl-c")
    assert (c.ran, c.clipboard) == ([], "keep me")


def test_a_message_shows_once_after_one_claude_never_recorded(chat):
    c = quitting(chat)
    seen = []
    for text in ["/model", "first > one", "second"]:
        c.type(text)
        c.keys("enter")
        c.wait(300)
        if text != "/model": c.append(user(text))
        c.wait(500)
        seen.append(c.probe()["pending"])
    assert seen == [["/model"], [], []]


def test_messages_still_waiting_stay_when_another_lands(chat):
    c = quitting(chat)
    for text in ["one", "two", "three"]:
        c.type(text)
        c.keys("enter")
        c.wait(200)
    c.append(queued("one"))
    c.wait(500)
    assert c.probe()["pending"] == ["two", "three"]


def test_enter_amid_the_text_sends_it_unbroken(chat):
    c = quitting(chat)
    c.type("hello")
    c.keys("left left enter")
    p = c.probe()
    assert (p["pending"], p["input"]) == (["hello"], "")
