"""Scrolling and showing again: ../FEATURES.md 30, 32–35."""
import pytest
from conftest import ink
from records import *


def long(n=30, word="text"):
    return [r for i in range(n) for r in user(f"question {i}") + say(f"{word} {i} " * 60)]


def at_end(p):
    return p["scroll"]["y"] + p["scroll"]["h"] >= p["scroll"]["c"] - 1


def new_badge(c):
    """The box of the accent-colored "new" badge over the input, if shown."""
    img = c.shot()
    pts = [(x // 2, y // 2) for y in range(0, img.height, 4) for x in range(0, img.width, 4)
           if (lambda p: p[2] > 150 and p[0] < 90)(img.getpixel((x, y)))]
    return (min(x for x, _ in pts), min(y for _, y in pts), max(x for x, _ in pts), max(y for _, y in pts)) if pts else None


def test_new_rows_at_the_end_leave_what_is_read_in_place(chat):
    # Reading the last answer, the next one doesn't push it away: a badge says it came.
    c = chat(session(long(), done()))
    c.wait(500)
    y = round(c.probe()["scroll"]["y"])
    assert new_badge(c) is None
    c.append(say("a new answer " * 40))
    c.wait(1000)
    p = c.probe()
    b = new_badge(c)
    assert (p["rows"], round(p["scroll"]["y"]), b is not None) == (61, y, True)
    c.click((b[0] + b[2]) // 2, (b[1] + b[3]) // 2)
    c.wait(500)
    assert (at_end(c.probe()), new_badge(c)) == (True, None)


def test_a_sent_message_scrolls_to_the_end(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    c.append(user("my next question"))
    c.wait(1000)
    assert at_end(c.probe())


def test_after_a_message_of_ones_own_the_answer_is_followed_until_the_message_is_at_the_top(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    top = c.probe()["scroll"]["c"]
    c.append(user("my next question"))
    c.wait(500)
    assert at_end(c.probe())
    c.append(say("a short start"))
    c.wait(500)
    assert (at_end(c.probe()), new_badge(c)) == (True, None)
    c.append(say("a long answer " * 400))
    c.wait(1000)
    y = c.probe()["scroll"]["y"]
    assert (0 <= y - top <= 12, new_badge(c) is not None) == (True, True)


def test_back_at_the_end_the_answer_is_followed_again_until_the_message_is_at_the_top(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    top = c.probe()["scroll"]["c"]
    c.append(user("my next question"))
    c.append(say("a short start"))
    c.wait(800)
    c.wheel(300, 300, 400)
    c.wheel(300, 300, -2000)
    c.wait(500)
    c.append(say("a long answer " * 400))
    c.wait(1000)
    y = c.probe()["scroll"]["y"]
    assert (0 <= y - top <= 12, new_badge(c) is not None) == (True, True)


def test_no_badge_when_what_came_fits_at_the_end(chat):
    # Another tool call joins the tool row at the end: nothing is below, so nothing to point at.
    c = chat(session(long(), tools("Bash")))
    c.wait(500)
    c.append(tools("Bash"))
    c.wait(1000)
    assert (at_end(c.probe()), new_badge(c)) == (True, None)


def test_the_badge_goes_once_what_came_is_on_screen(chat):
    # A taller view, as when the working line goes, shows what came: the reader is at the end.
    c = chat(session(long(), done()))
    c.wait(500)
    c.append(say("a short one"))
    c.wait(800)
    assert new_badge(c) is not None
    c.resize(700, 1000)
    c.wait(800)
    assert (at_end(c.probe()), new_badge(c)) == (True, None)


def test_scrolled_up_it_stays(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 400)
    c.wait(500)
    before = c.probe()
    c.append(say("a new answer " * 40))
    c.wait(1000)
    after = c.probe()
    assert after["rows"] == 61
    assert (after["stick"], round(after["scroll"]["y"])) == (False, round(before["scroll"]["y"]))


def test_paging(chat):
    c = chat(session(long(), done()))
    end = c.probe()["scroll"]
    c.keys("pageup")
    c.wait(400)
    up = c.probe()["scroll"]
    assert round(end["y"] - up["y"]) == round(end["h"] * 0.9)
    c.keys("pagedown")
    c.wait(400)
    assert round(c.probe()["scroll"]["y"]) == round(end["y"])
    c.keys("pageup pageup pageup")
    c.wait(400)
    c.keys("ctrl-end")
    c.wait(400)
    assert at_end(c.probe())


def test_a_narrower_pane_stays_at_the_end_at_once(chat):
    c = chat(session(long(), done()))
    c.step("resize", 450, 900)  # one frame drawn
    assert at_end(c.probe())


def test_a_narrower_pane_keeps_a_scrolled_up_place(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 1500)
    c.wait(500)
    img = c.shot()
    top = ink(img, (0, 0, 700, 840))[0]
    c.click(top[0] + 3, (top[1] + top[3]) // 2, clicks=2)
    word = c.clipboard
    c.resize(450, 900)
    c.resize(700, 900)
    top = ink(c.shot(), (0, 0, 700, 840))[0]
    c.click(top[0] + 3, (top[1] + top[3]) // 2, clicks=2)
    assert c.clipboard == word


def test_bubbles_take_the_new_width_both_ways(chat):
    c = chat(session(user("a fairly long message from the person " * 6), done()))
    wide = ink(c.shot(), (0, 0, 700, 400))
    c.resize(400, 900)
    c.resize(700, 900)
    assert ink(c.shot(), (0, 0, 700, 400)) == wide


def test_the_place_survives_a_restart(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 900)
    c.wait(800)
    before = c.probe()["scroll"]
    c.restart()
    c.wait(500)
    after = c.probe()["scroll"]
    assert (round(after["y"]), round(after["c"] - after["y"])) == (round(before["y"]), round(before["c"] - before["y"]))


def test_a_taller_or_wider_pane_still_shows_the_chat(chat):
    for w, h in ((700, 1400), (1200, 1400)):
        c = chat(session(long(), done()), size=(700, 500))
        c.resize(w, h)
        p = c.probe()
        assert (at_end(p), len(ink(c.shot(), (0, 0, w, h - 120))) > 10) == (True, True)


def test_a_taller_pane_scrolled_up_still_shows_the_chat(chat):
    c = chat(session(long(), done()), size=(700, 500))
    c.wheel(300, 200, 600)
    c.wait(500)
    c.resize(700, 1400)
    assert len(ink(c.shot(), (0, 0, 700, 1280))) > 10


@pytest.mark.parametrize("scale", [1.25, 0.8])
@pytest.mark.parametrize("up", [0, 1500])
def test_zooming_still_shows_the_chat(chat, scale, up):
    c = chat(session(long(), done()), pane="p1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "program": {"key": "claude"}, "status": "idle"}])
    c.wait(500)
    if up: c.wheel(300, 300, up)
    for k in range(1, 4):
        c.step("zoom", 1 + (scale - 1) * k)
        c.step("wait", 60)
    c.wait(500)
    rows = [b for b in ink(c.shot(), (0, 0, 700, 780))]
    assert len(rows) > 5
