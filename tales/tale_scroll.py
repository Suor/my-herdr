"""Scrolling and showing again: ../FEATURES.md 30, 32–35."""
from conftest import ink
from records import *


def long(n=30, word="text"):
    return [r for i in range(n) for r in user(f"question {i}") + say(f"{word} {i} " * 60)]


def at_end(p):
    return p["scroll"]["y"] + p["scroll"]["h"] >= p["scroll"]["c"] - 1


def test_follows_new_rows_at_the_end(chat):
    c = chat(session(long(), done()))
    c.append(say("a new answer " * 40))
    c.wait(1000)
    p = c.probe()
    assert (p["rows"], at_end(p), p["stick"]) == (61, True, True)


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


def test_scrolling_back_to_the_end_follows_again(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 400)
    c.wait(500)
    c.wheel(300, 300, -2000)
    c.wait(500)
    c.append(say("a new answer " * 40))
    c.wait(1000)
    p = c.probe()
    assert (at_end(p), p["stick"]) == (True, True)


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
