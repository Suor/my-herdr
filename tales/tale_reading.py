"""Working, showing again, size and speed: ../FEATURES.md 15, 33, 39, 40."""
import json
import shutil
import time

import pytest
from PIL import Image

from conftest import CODE_BOXES, MOD, boxes, far, ink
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


@pytest.mark.parametrize("new", [0, 30])
def test_a_long_session_restarted_in_a_hidden_tab_opens_where_it_was_read(chat, new):
    # Longer than is read at once: what is read comes in parts.
    c = chat(session([r for i in range(400) for r in tools("Bash") + say(f"answer {i} " + "word " * 2500)], done()), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(1500)
    c.wheel(300, 300, 9000)
    c.wait(800)
    before = read(c)
    away(c)
    if new: c.append([r for i in range(new) for r in think(f"new {i}")])
    c.step("restart")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p9", "tab": "b"})
    c.step("hide")
    c.wait(2500)
    back(c)
    assert read(c) == before


def test_a_place_among_rows_of_other_heights_is_returned_to_by_its_row(chat):
    of = lambda long: session(*[tools("Bash") + say(f"answer {i} " + "word " * (long if i < 30 else 60)) for i in range(80)], done())
    c = chat(of(60), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 1500)
    c.wait(800)
    before = read(c)
    # Hidden, the chat no longer saves its place.
    away(c)
    c.transcript.write_text("")
    c.append(of(300))
    c.restart()
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(1500)
    assert (before[0] > 60, read(c)) == (True, before)


@pytest.mark.parametrize("up", [3000, 30000])
@pytest.mark.parametrize("frame", [0, 17])
def test_a_tab_opened_but_not_drawn_yet_keeps_the_place(chat, up, frame):
    c = chat(of_long_answers(600), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, up)
    c.wait(800)
    before = read(c)
    # Reloaded in a tab behind, with more to read since.
    c.step("state", "focused", {"pane": "p9", "tab": "b"})
    c.append(say("one more") + done())
    c.step("restart")
    c.step("hide")
    c.wait(1500)
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    # A frame, then a while of none: a long chat takes its time to lay out.
    c.step("show")
    if frame: c.wait(frame)
    c.step("hide")
    c.wait(1500)
    c.step("show")
    c.wait(1500)
    assert read(c) == before


def test_a_place_saved_squeezed_is_returned_to_by_its_row(chat, tmp_path):
    c = chat(of_long_answers(600), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 9000)
    c.wait(800)
    before = read(c)
    away(c)
    [store] = [f for f in c.home.glob("**/store-*.json") if "positions" in f.read_text()]
    kept = json.loads(store.read_text())
    places = json.loads(kept["positions"])
    # Only what is under the place had room: the rows over it hung above the top, out of reach.
    [at] = places.values()
    full = at["c"]
    at.update(y=0, c=at["c"] - at["y"])
    seeded = tmp_path / "c1/home" / store.relative_to(c.home)
    seeded.parent.mkdir(parents=True)
    seeded.write_text(json.dumps({**kept, "positions": json.dumps({str(c.transcript): at})}))
    whole = c.transcript.rename(tmp_path / "whole")
    c.transcript.write_text("")
    d = chat([], pane="p1", transcript=str(c.transcript))
    d.step("state", "panes", [{**PANE, "status": "idle"}])
    # Laid out before the tab is looked at.
    d.step("state", "focused", {"pane": "p9", "tab": "b"})
    whole.replace(c.transcript)
    d.wait(3000)
    # All the rows can be reached, however little room was saved.
    assert d.probe()["scroll"]["c"] > full * 0.9
    d.step("state", "focused", {"pane": "p1", "tab": "a"})
    d.wait(1500)
    assert read(d) == before


def of_long_answers(n=400):
    return session([r for i in range(n) for r in tools("Bash") + say("\n\n".join(f"part {i} {k} " + "word " * 50 for k in range(20)) if i % 4 == 0 else f"answer {i}")], done())


def away(c):
    c.step("state", "focused", {"pane": "p9", "tab": "b"})
    c.step("hide")
    c.wait(300)


def back(c, *anew):
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("show", *anew)
    c.wait(1500)


def read(c):
    """The row at the top, by its number in the session, and how far down it the view begins."""
    p = c.probe()
    return p["first"] + p["place"][1][0], round(p["place"][1][1], 2)


@pytest.mark.parametrize("up", [0, 3000])
@pytest.mark.parametrize("new", [0, 3, 200])
def test_another_tab_and_back_with_texts_forgotten_keeps_the_place(chat, up, new):
    c = chat(of_long_answers(), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    if up: c.wheel(300, 300, up)
    c.wait(500)
    before, img = read(c), c.shot()
    away(c)
    if new: c.append([r for i in range(new) for r in think(f"new {i}")])
    c.wait(1500)
    back(c, "anew")
    assert read(c) == before
    assert c.shot().crop((0, 0, 1300, 1000)).tobytes() == img.crop((0, 0, 1300, 1000)).tobytes()


@pytest.mark.parametrize("up", [0, 3000])
@pytest.mark.parametrize("late", [False, True])
def test_what_is_still_to_be_read_is_told_after_a_restart(chat, up, late):
    c = chat(of_long_answers(40), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    if up: c.wheel(300, 300, up)
    c.wait(500)
    before = read(c)
    # Late, it comes where nobody looks: the chat is in another tab.
    if late: c.step("state", "focused", {"pane": "p9", "tab": "b"})
    c.append(say("a new answer " * 300) + done())
    c.wait(1000)
    c.step("restart")
    c.wait(500)
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(2000)
    p = c.probe()
    assert (read(c), p["unseen"], p["nexts"]) == (before, True, "2 replies" if up else "1 reply")


@pytest.mark.parametrize("sent", [False, True])
@pytest.mark.parametrize("size", [1, 60])
def test_an_answer_followed_is_followed_through_a_restart_not_on_screen(chat, size, sent):
    c = chat(of_long_answers(), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    mine = c.probe()["rows"]
    if sent:
        c.type("go")
        c.keys("enter")
    else: c.append(user("go"))
    c.wait(700)
    away(c)
    c.append((user("go") if sent else []) + [r for i in range(size) for r in say(f"a step {i}")])
    c.wait(500)
    c.step("restart")
    c.wait(500)
    back(c)
    s = c.probe()["scroll"]
    seen = [read(c) == (mine, 0) if size > 1 else abs(s["c"] - s["h"] - s["y"]) < 2]
    # And on, until the message is at the top.
    c.append(say("more " * 900))
    c.wait(1000)
    assert (seen, read(c)) == ([True], (mine, 0))


def test_what_came_out_of_sight_is_still_to_be_read(chat):
    c = chat(of_long_answers(40), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    before = read(c)
    away(c)
    c.append(say("a new answer " * 300) + done())
    c.wait(1500)
    back(c)
    p = c.probe()
    assert (read(c), p["unseen"], p["nexts"]) == (before, True, "1 reply")


def test_scrolled_past_a_message_while_its_answer_lands_one_is_not_taken_back_to_it(chat):
    c = chat(of_long_answers(40)[:-1] + user("\n\n".join(f"line {i}" for i in range(14))) + say("a step\n\n" * 4), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    mine = c.probe()["rows"] - 2
    # Its top still in view, then above it, by a wheel going down all the while.
    seen = [read(c)[0] < mine]
    c.append(say("one more step\n\n" * 8))
    for _ in range(60): c.step("wheel", 300, 300, -500)
    c.wait(300)
    before = read(c)
    seen.append(before[0] == mine and before[1] > 0.05)
    away(c)
    c.append(say("more " * 900))
    c.wait(500)
    c.step("restart")
    c.wait(500)
    back(c)
    assert (seen, read(c)) == ([True, True], before)


@pytest.mark.parametrize("how", ["copy", "restart"])
@pytest.mark.parametrize("size", [1, 900])
def test_opened_after_a_message_and_its_answer_it_is_there_from_the_first_frame(chat, how, size):
    c = chat(session(long(), done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    away(c)
    c.step(how, "hide")
    c.wait(500)
    mine = c.probe()["rows"]
    c.append(user("go") + say("a step"))
    c.wait(500)
    c.append(say("more " * size) + done())
    c.wait(500)
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("show")
    seen = []
    for _ in range(80):
        c.step("wait", 16)
        p = c.probe()
        if p["place"] and not p["restoring"]: seen.append(read(c) if size > 1 else round(p["scroll"]["c"] - p["scroll"]["y"] - p["scroll"]["h"]))
    assert (len(seen) > 40, set(seen)) == (True, {(mine, 0) if size > 1 else 0})


def test_rows_above_growing_after_an_update_do_not_move_what_is_read(chat, tmp_path):
    files = [tmp_path / f"shot{k}.png" for k in range(4)]
    for f in files: Image.new("RGB", (800, 600), "#336699").save(f)
    c = chat(session(long(12) + say("Look:\n\n" + "\n\n".join(f"The shot is `{f}`." for f in files)) + user("go") + say("a long line\n\n" * 60), done()), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(1500)
    c.wheel(300, 300, 900)
    c.wait(500)
    before, tall = read(c), c.probe()["scroll"]["c"]
    # Now taller, and slow to come, as from another machine.
    for f in files: Image.new("RGB", (600, 800), "#336699").save(f)
    (c.dir / "bin/identify").write_text('#!/bin/sh\nsleep 1\nexec /usr/bin/identify "$@"\n')
    (c.dir / "bin/identify").chmod(0o755)
    c.step("restart")
    seen = set()
    for _ in range(150):
        c.step("wait", 16)
        p = c.probe()
        if p["place"] and p["scroll"]["y"] > 0: seen.add(read(c))
    assert (seen, c.probe()["scroll"]["c"] > tall + 20) == ({before}, True)


def test_images_slow_to_come_to_rows_above_do_not_move_what_is_read(chat, tmp_path):
    files = [tmp_path / f"shot{k}.png" for k in range(60)]
    for f in files: Image.new("RGB", (600, 800), "#336699").save(f)
    c = chat(session([r for f in files for r in user("and?") + say(f"The shot is `{f}`.")] + long(180), done()))
    c.wait(1500)
    drawn = c.probe()["first"]
    # Longer than herdr-app itself holds a place after a jump.
    (c.dir / "bin/identify").write_text(f'#!/bin/sh\nmkdir {tmp_path}/slow 2>/dev/null && sleep 3.2\nexec /usr/bin/identify "$@"\n')
    (c.dir / "bin/identify").chmod(0o755)
    # Up to where the rows above are drawn, and their images are looked for.
    for _ in range(60):
        c.step("wheel", 300, 300, 2500 * c.zoom)
        c.step("wait", 32)
        if c.probe()["first"] < drawn: break
    seen, tall = set(), []
    for _ in range(60):
        c.step("wait", 16)
        seen.add(read(c))
        tall.append(c.probe()["scroll"]["c"])
    assert (len(seen), tall[-1] > tall[0] + 500) == (1, True)
    c.wait(4000)
    views = [e for f in (c.home / "cache/chat/moves").glob("*.jsonl") for _t, what, *rest in map(json.loads, f.read_text().splitlines()) if what == "view" for e in rest]
    assert views[-1]["moving"] is False


@pytest.mark.parametrize("new", [0, 40])
def test_a_mod_reload_of_a_chat_not_on_screen_keeps_its_place(chat, new):
    c = chat(of_long_answers(), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 3000)
    c.wait(500)
    before = read(c)
    for _ in range(2):
        away(c)
        if new: c.append([r for i in range(new) for r in think(f"new {i}")])
        c.wait(500)
        c.step("copy")
        c.step("hide")
        if new: c.append([r for i in range(new) for r in think(f"newer {i}")])
        c.wait(500)
        back(c)
        assert read(c) == before


@pytest.mark.parametrize("new", [2, 60])
@pytest.mark.parametrize("how", ["copy", "restart"])
def test_answers_coming_to_a_chat_started_anew_not_on_screen_leave_the_end_last_seen(chat, how, new):
    c = chat(of_long_answers(), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    before = read(c)
    away(c)
    c.step(how, "hide")
    c.wait(500)
    for part in (0, 1):
        c.append([r for i in range(new) for r in tools("Bash") + say(f"new {part} {i}")])
        c.wait(500)
    back(c)
    assert (read(c), c.probe()["unseen"]) == (before, True)


@pytest.mark.parametrize("together", [True, False])
@pytest.mark.parametrize("up", [0, 3000, 10**6])
def test_a_message_landing_after_a_mod_reload_not_on_screen_is_followed_only_from_the_end(chat, up, together):
    c = chat(of_long_answers(40), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    if up: c.wheel(300, 300, up)
    c.wait(500)
    before, mine = read(c), c.probe()["rows"]
    away(c)
    c.step("copy", "hide")
    c.wait(500)
    answer = say("more " * 900) + done()
    for part in [user("go") + answer] if together else [user("go"), answer]:
        c.append(part)
        c.wait(700)
    back(c)
    assert (read(c), c.probe()["unseen"]) == (before if up else (mine, 0), True)


@pytest.mark.parametrize("reloads", [1, 2])
def test_a_chat_not_seen_since_a_restart_keeps_its_place_through_a_mod_reload(chat, reloads):
    c = chat(of_long_answers(40), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 3000)
    c.wait(500)
    before = read(c)
    c.step("state", "focused", {"pane": "p9", "tab": "b"})
    c.step("restart")
    c.wait(1000)
    for _ in range(reloads):
        c.step("copy")
        c.wait(500)
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(1500)
    assert read(c) == before


@pytest.mark.parametrize("edits", [100, 400])
def test_a_chat_opened_at_its_start_and_grown_long_since_keeps_its_place_through_a_restart(chat, edits):
    turn = lambda i: say(f"answer {i} " * 40) + edit("/home/someone/proj/a.py", [f"+line {i} {k}" for k in range(15)])
    c = chat(session(*[turn(i) for i in range(5)], done()), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 300)
    c.wait(500)
    c.restart()
    for at in range(5, edits, 20):
        c.append([r for i in range(at, at + 20) for r in turn(i)])
        c.wait(200)
    c.wait(500)
    for _ in range(6): c.wheel(300, 300, -1500)
    c.wait(800)
    before, p = read(c), c.probe()
    # Only so many are drawn as a script has time for, or it is cut short halfway.
    assert (p["until"] or p["rows"]) - p["first"] < 80
    c.step("restart")
    c.wait(3000)
    assert (before[0] > 10, read(c)) == (True, before)


def test_a_chat_opened_on_a_busy_machine_keeps_its_place_and_goes_on(chat, tmp_path):
    slow = tmp_path / "slow"
    shutil.copytree(MOD, slow, symlinks=True)
    # A script is cut short past half a second, as making the rows of a long chat is while others take the processor.
    rows = "  syncViews(cx, changed = Infinity) {\n"
    before, after = (slow / "main.js").read_text().split(rows)
    (slow / "main.js").write_text("let cut = false;\n" + before + rows + "if (localStorage.getItem('positions') && !cut) { cut = true; for (const t = Date.now(); Date.now() - t < 5000;); }\n" + after)
    c = chat(of_long_answers(), mod=slow, pane="p1")
    c.wait(500)
    c.wheel(300, 300, 3000)
    c.wait(500)
    was = read(c)
    c.step("restart")
    c.wait(2000)
    now = read(c)
    c.append(say("more"))
    c.wait(1000)
    assert (was[0] > 0, now, c.probe()["rows"]) == (True, was, 801)


def test_a_chat_opened_on_a_busy_machine_has_all_its_messages(chat, tmp_path):
    slow = tmp_path / "slow"
    shutil.copytree(MOD, slow, symlinks=True)
    # Reading them all takes over a second, twice what a script is let to.
    row = "export function addKeyed(rows, o) {\n"
    before, after = (slow / "core.js").read_text().split(row)
    (slow / "core.js").write_text(before + row + "  for (const t = Date.now(); Date.now() - t < 2;);\n" + after)
    c = chat(of_long_answers(), mod=slow, pane="p1")
    c.wait(3000)
    c.append(say("more"))
    c.wait(1000)
    assert c.probe()["rows"] == 801


@pytest.mark.parametrize("soon", [0, 20, 60, 120])
def test_a_mod_reload_while_a_chat_still_returns_to_its_place_keeps_it(chat, soon):
    c = chat(of_long_answers(), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 9000)
    c.wait(800)
    before = read(c)
    c.append(say("one more") + done())
    c.step("restart")
    for _ in range(3):
        if soon: c.wait(soon)
        c.step("copy")
    c.wait(1500)
    assert read(c) == before


@pytest.mark.parametrize("key, way", [("pagedown", 1), ("pageup", -1)])
def test_a_page_right_after_coming_back_or_new_rows_stays(chat, key, way):
    c = chat(of_long_answers(), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 5000)
    c.wait(500)
    at = c.probe()["scroll"]
    away(c)
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("show")
    c.wait(300)
    c.keys(key)
    c.wait(1000)
    assert abs(c.probe()["scroll"]["y"] - at["y"] - way * at["h"] * 0.9) < 1
    # Rows above go as new ones come: the place is held anew.
    c.append([r for i in range(40) for r in think(f"new {i}")])
    c.wait(500)
    at = c.probe()["scroll"]
    c.keys(key)
    c.wait(1000)
    assert abs(c.probe()["scroll"]["y"] - at["y"] - way * at["h"] * 0.9) < 1


def test_a_message_landing_in_a_chat_hidden_soon_after_it_was_opened_anew_never_brings_its_top(chat):
    c = chat(of_long_answers(), size=(500, 700), pane="p1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.append(user("one"))
    c.wait(100)
    c.resize(1000, 700)
    c.step("copy")
    c.wait(700)
    away(c)
    c.append(think("two"))
    back(c)
    c.step("copy")
    c.wait(700)
    c.step("hide")
    c.append(user("three") + say("four " * 900))
    c.wait(200)
    c.step("show")
    c.wait(1000)
    p = c.probe()
    assert (p["until"], p["scroll"]["y"] > p["scroll"]["c"] / 2) == (None, True)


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
    assert (common == page, c.probe()["ask"]["question"]) == (False, "Where to put the fixed zip?")


COMMAND = "cat > notes.sh <<'EOF'\n" + "\n".join(f"{i}. line" for i in range(1, 40)) + "\nEOF\nwc -l notes.sh; touch made"
FAR = "/home/someone/" + "a-very-long-folder/" * 3 + "proj"
# Taller than the terminal: its top, with what it is about, is out of the screen.
TALL = [f" │ {line}" for line in COMMAND.split("\n")[-20:]] + ["╌" * 110, "", " Do you want to proceed?", " ❯ 1. Yes",
        "   2. Yes, and don't ask again for cat and touch made * commands in", f"      {FAR}",
        "   3. Yes, and switch to auto mode · auto mode handles these prompts for you", "   4. No", " ↑ 25 more lines", "",
        " Claude Code will automatically block this request in 1m 43s, to avoid holding up an unattended session", "",
        " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel"]
TRUST = ["● earlier", "", "─" * 110, " Trust this folder?", "", " /home/someone/proj", "", " Files here can run code without asking.", "",
         " ❯ No, exit", "   Yes, I trust this folder", "", " enter to confirm · esc to cancel"]
STRANGE = ["● earlier", "", "─" * 110, " Pick a color with the arrows", "", "   ◀ red ▶"]


def asked(chat, screen, status="blocked", **kw):
    call = {"type": "tool_use", "id": "tuX", "name": "Bash", "input": {"command": COMMAND, "description": "Count the notes"}}
    c = chat(session(user("hi"), say("hello"), [{"type": "assistant", "message": {"content": [call]}}]), pane="p1", terminal="t1", **kw)
    c.step("screen", "t1", screen)
    c.step("state", "panes", [{**PANE, "terminal": "t1", "status": status}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(1000)
    return c


def test_a_question_taller_than_the_terminal_shows_whole(chat):
    c = asked(chat, TALL)
    ask = c.probe()["ask"]
    assert (ask["call"], ask["question"], ask["blocks"], ask["tail"]) == (COMMAND, "Do you want to proceed?", "1m 43s", ["tab to amend · esc to cancel"])
    assert [(o["label"], o["more"]) for o in ask["options"]] == [("Yes", []), (f"Yes, and don't ask again for cat and touch made * commands in {FAR}", []),
        ("Yes, and switch to auto mode", ["auto mode handles these prompts for you"]), ("No", [])]
    # Its end leaves no card behind.
    c.step("screen", "t1", ["● done", "", "─" * 110, "❯ ", "─" * 110])
    c.step("state", "panes", [{**PANE, "terminal": "t1", "status": "working"}])
    c.wait(500)
    assert c.probe()["ask"] is None


def test_a_question_with_no_numbers_is_answered_by_a_click(chat):
    c = asked(chat, TRUST)
    ask = c.probe()["ask"]
    assert (ask["question"], ask["more"], [o["label"] for o in ask["options"]], ask["current"]) == \
        ("Trust this folder?", "/home/someone/proj\n\nFiles here can run code without asking.", ["No, exit", "Yes, I trust this folder"], 0)
    c.ran.clear()
    # The last option is over the line of keys.
    c.click(300, 900 - 78 * c.zoom)
    assert [args["keys"] for name, args in c.ran if name == "terminal.send_key"] == ["down", "enter"]


@pytest.mark.parametrize("status", ["blocked", "working"])
def test_a_question_not_understood_shows_as_it_is_while_claude_waits(chat, status):
    ask = asked(chat, STRANGE, status).probe()["ask"]
    assert (ask and ask["raw"]) == ("Pick a color with the arrows\n\n  ◀ red ▶" if status == "blocked" else None)


@pytest.mark.parametrize("up", [0, 20, 1500])
def test_claude_stopping_and_going_on_never_moves_the_chat(chat, up):
    c = chat(session(long()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    if up:
        c.wheel(300, 300, up)
        c.wait(300)
    ys = [c.probe()["scroll"]]
    for status in ("blocked", "working", "idle", "working"):
        c.step("state", "panes", [{**PANE, "status": status}])
        c.wait(300)
        ys.append(c.probe()["scroll"])
    assert ys == ys[:1] * 5


def test_a_mod_about_to_be_replaced_says_so_and_moves_nothing(chat):
    c = chat(session(long(), done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    flag, seen = c.home / "cache/chat/updating", []
    for act in (flag.touch, flag.unlink):
        act()
        c.wait(500)
        p = c.probe()
        seen.append((p["updating"], p["scroll"]))
    assert seen == [(True, seen[0][1]), (False, seen[0][1])]


@pytest.mark.parametrize("up", [40, 900])
def test_what_comes_after_a_restart_never_pushes_what_is_read(chat, up):
    c = chat(of_long_answers(40), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, up)
    c.wait(500)
    c.restart()
    c.wait(1000)
    seen = [read(c)]
    c.type("hello")
    c.step("keys", "enter")
    for came in ([], user("hello"), think("on it " * 40), say("an answer " * 60) + done()):
        c.append(came)
        c.wait(500)
        seen.append(read(c))
    assert seen == seen[:1] * 5


def until_rows(c, n):
    for _ in range(100):
        if c.probe()["rows"] == n: return
        c.wait(100)
    raise TimeoutError(f"not {n} rows but {c.probe()['rows']}")


def test_what_comes_on_another_machine_shows_whatever_becomes_of_the_wait(chat):
    c = far(chat)
    c.append(user("one") + say("1") + done())
    until_rows(c, 2)
    # Another copy took over, as after a look at the terminal.
    c.restart()
    c.append(user("two") + say("2") + done())
    until_rows(c, 4)
    # No room for one more command there.
    (c.dir / "full").touch()
    c.append(user("three") + say("3") + done())
    c.wait(1500)
    (c.dir / "full").unlink()
    until_rows(c, 6)


def test_other_sessions_of_a_folder_on_another_machine_are_nothing_to_a_chat(chat):
    c = far(chat)
    c.append(user("one") + say("1") + done())
    until_rows(c, 2)
    c.wait(1500)
    reads = (c.dir / "reads").read_text()
    for i in range(5):
        (c.dir / f"other{i}.jsonl").write_text("{}\n")
        c.wait(400)
    assert (c.dir / "reads").read_text() == reads


def test_back_to_a_tab_where_much_came_there_is_no_void_below(chat):
    edits = lambda n: [r for i in range(n) for r in edit(f"/x/{i}.py", [f"+line {k}" for k in range(12)])]
    c = chat(session(*[tools("Bash") + say(f"answer {i} " * 40) for i in range(60)], edits(20), done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    # Opened at a place remembered, it holds the rows from there on.
    c.wheel(300, 300, 1500)
    c.wait(500)
    c.restart()
    c.keys("ctrl-end")
    c.wait(500)
    c.type("do this")
    c.step("keys", "enter")
    c.append(user("do this") + tools("Bash"))
    c.wait(500)
    away(c)
    c.append(edits(20))
    c.wait(1500)
    # Back just as more comes: rows far above go, and the chat is as tall as those left.
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("show")
    seen = []
    for i in range(12):
        c.append(say(f"so {i}"))
        seen.append(c.probe())
    c.wait(4000)
    end = c.probe()
    tall = [p["scroll"]["c"] for p in seen if (p["first"], p["until"]) == (end["first"], end["until"])]
    assert (len(tall) > 0, max(tall) <= end["scroll"]["c"]) == (True, True)
