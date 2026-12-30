"""Ctrl+F: ../FEATURES.md 48."""
import pytest

from conftest import boxes, count, ink
from records import *
from tale_input import PANE

HERE = "/home/someone/proj/src/a.py"
ALSO = "#ffeaa4"  # As it looks over the white.


def orange(c):
    """Where the current match is painted over the chat, top and bottom in shot pixels."""
    img = c.shot().convert("RGB")
    ys = [y for y in range(0, img.height, 2) if sum(1 for x in range(0, img.width, 2) if (lambda p: p[0] > 235 and 130 < p[1] < 190 and p[2] < 110)(img.getpixel((x, y)))) > 5]
    return (ys[0], ys[-1]) if ys else None


def find(c, text):
    c.keys("ctrl-f")
    c.type(text)
    c.wait(500)


def on_screen(c):
    at = orange(c)
    return at is not None and 0 <= at[0] and at[1] < c.shot().height - 140


FAR = [say(f"answer {i} " * 60 + (f"\n\nsome needle{i} here" if i % 100 == 7 else "")) for i in range(600)]


def test_enter_goes_up_from_the_end_and_shift_enter_back(chat):
    c = chat(session(say("needle one"), say("Needle two, needle three"), say("four needles"), done()))
    find(c, "needle")
    seen = [c.probe()["hit"]]
    for key in ("enter", "enter", "enter", "shift-enter"):
        c.keys(key)
        seen.append(c.probe()["hit"])
    assert (seen, c.probe()["input"], c.ran) == ([[2, 5], [1, 12], [1, 0], [0, 0], [1, 0]], "", [])


def test_past_the_first_match_it_starts_from_the_end(chat):
    c = chat(session(say("needle one"), say("needle two"), done()))
    find(c, "needle")
    seen = []
    for _ in range(3):
        c.keys("enter")
        seen.append(c.probe()["hit"])
    assert seen == [[0, 0], None, [1, 0]]


def test_shift_enter_goes_down_also_where_one_has_not_been(chat):
    c = chat(session(say("needle one"), say("needle two"), say("needle three"), done()))
    find(c, "needle")
    seen = []
    # Up to the first, over it, then down from the start to the last and over it.
    for key in ["enter"] * 3 + ["shift-enter"] * 5:
        c.keys(key)
        seen.append((c.probe()["hit"], c.probe()["none"]))
    assert seen == [([1, 0], None), ([0, 0], None), (None, "above"), ([0, 0], None), ([1, 0], None), ([2, 0], None), (None, "below"), ([0, 0], None)]


def test_opened_again_it_goes_on_with_the_same_words(chat):
    c = chat(session(say("needle one"), say("needle two"), say("needle three"), done()))
    find(c, "needle")
    c.keys("enter")
    c.keys("escape")
    c.keys("ctrl-f")
    c.wait(300)
    seen = [c.probe()["hit"], count(c.shot(), ALSO, tol=2) > 100]
    # Other words begin anew.
    c.type("one")
    c.wait(300)
    assert (seen, c.probe()["hit"]) == ([[1, 0], True], [0, 7])


@pytest.mark.parametrize("key, to", [("enter", [0, 0]), ("shift-enter", [2, 0])])
def test_its_keys_work_once_opened_again(chat, key, to):
    c = chat(session(say("needle one"), say("needle two"), say("needle three"), done()))
    find(c, "needle")
    c.keys("enter")
    c.keys("escape")
    c.keys("ctrl-f")
    c.keys(key)
    assert c.probe()["hit"] == to


@pytest.mark.parametrize("size", [(700, 900), (500, 700), (1400, 900)])
def test_a_match_far_above_the_rows_drawn_comes_on_screen(chat, size):
    c = chat(session(*FAR, done()), size=size)
    c.wait(500)
    find(c, "needle")
    seen = [(c.probe()["hit"][0], on_screen(c))]
    for _ in range(5):
        c.keys("enter")
        c.wait(500)
        seen.append((c.probe()["hit"][0], on_screen(c)))
    assert seen == [(i, True) for i in (507, 407, 307, 207, 107, 7)]


@pytest.mark.parametrize("size", [(700, 900), (500, 700), (1400, 900)])
def test_a_match_deep_in_a_long_answer_comes_on_screen(chat, size):
    long = "\n\n".join(f"Paragraph {i}, " + "words that wrap at some width " * (i % 9) + ("- needle" if i in (5, 60, 110) else "") for i in range(120))
    c = chat(session(say("start"), say(long), say("end"), done()), size=size)
    c.wait(500)
    find(c, "needle")
    seen = [on_screen(c)]
    for _ in range(2):
        c.keys("enter")
        c.wait(400)
        seen.append(on_screen(c))
    assert seen == [True] * 3


def test_a_match_in_the_folded_part_of_a_diff_unfolds_it(chat):
    c = chat(session(say("start"), edit(HERE, [f"+line {k}" + (" needle" if k == 50 else "") for k in range(80)]), say("end"), done()))
    c.wait(400)
    find(c, "needle")
    assert ([e["full"] for e in c.probe()["edits"]], count(c.shot(), "#c25700") > 100) == ([True], True)


def test_marks_between_the_words_and_addresses_are_not_in_the_way(chat):
    c = chat(session(say("see [the page](https://needle.example/word)"), say("some **bold** words"), done()))
    find(c, "bold words")
    bold = c.probe()["hit"]
    c.keys("escape")
    find(c, "needle")
    assert (bold, c.probe()["hit"]) == ([1, 7], None)


def test_escape_closes_it_and_the_keyboard_is_the_inputs(chat):
    c = chat(session(say("needle"), done()), pane="p1", terminal="t1")
    before = c.shot().crop((0, 0, 1400, 1600)).tobytes()
    find(c, "needle")
    c.keys("escape")
    c.wait(300)
    after = c.shot().crop((0, 0, 1400, 1600)).tobytes()
    c.type("hi")
    p = c.probe()
    assert (after == before, p["find"], p["input"], [r for r in c.ran if r[0].startswith("terminal")]) == (True, None, "hi", [])


def test_from_an_old_place_one_reads_down_to_the_end(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    find(c, "needle7")
    old = c.probe()
    c.keys("escape")
    c.wait(200)
    for _ in range(60):
        c.wheel(300, 300, -3000)
        c.wait(200)
        if c.probe()["until"] is None: break
    slid = c.probe()["until"]
    find(c, "needle7")
    c.keys("escape")
    c.keys("ctrl-end")
    c.wait(500)
    s = c.probe()["scroll"]
    assert (old["until"] < 100, slid, c.probe()["until"], s["y"] + s["h"] >= s["c"] - 1) == (True, None, None, True)


def test_the_last_rows_coming_below_an_old_place_do_not_take_one_to_the_end(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    find(c, "needle7")
    c.keys("escape")
    c.wait(200)
    for _ in range(60):
        c.wheel(300, 300, -3000)
        c.wait(200)
        if c.probe()["until"] is None: break
    p = c.probe()
    assert (p["until"], p["scroll"]["y"] + p["scroll"]["h"] >= p["scroll"]["c"] - 1) == (None, False)


def test_rows_coming_below_do_not_move_what_is_read(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    find(c, "needle7")
    c.keys("escape")
    until = c.probe()["until"]
    for _ in range(60):
        c.step("wheel", 300, 300, -500)
        c.step("wait", 16)
        img = c.shot().crop((0, 0, 1300, 1500)).tobytes()
        c.wait(400)
        if c.probe()["until"] != until: break
    assert (c.probe()["until"] > until, c.shot().crop((0, 0, 1300, 1500)).tobytes() == img) == (True, True)


def test_scrolling_up_reaches_the_first_message(chat):
    c = chat(session(say("the very start"), *FAR, done()))
    c.wait(500)
    low = c.probe()["first"]
    for _ in range(150):
        c.wheel(300, 300, 3000)
        c.wait(170)
        p = c.probe()
        if p["first"] == 0 and p["scroll"]["y"] == 0: break
    assert (low > 100, p["first"], p["scroll"]["y"]) == (True, 0, 0)


def test_rows_coming_above_do_not_move_what_is_read(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    first = c.probe()["first"]
    for _ in range(60):
        c.step("wheel", 300, 300, 3000)
        c.step("wait", 16)
        img = c.shot().crop((0, 0, 1300, 1500)).tobytes()
        c.wait(400)
        if c.probe()["first"] != first: break
    assert (c.probe()["first"] < first, c.shot().crop((0, 0, 1300, 1500)).tobytes() == img) == (True, True)


def test_a_hidden_chat_does_not_bring_rows(chat):
    c = chat(session(*FAR, done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.wait(500)
    find(c, "needle307")
    c.keys("escape")
    # Behind its terminal right as it is scrolled near the first row drawn.
    before = c.probe()
    c.step("wheel", 300, 300, before["scroll"]["y"] - 100)
    c.step("state", "panes", [{**PANE, "status": "idle", "view": "terminal"}])
    c.wait(300)
    soon = c.probe()["first"]
    c.wait(2000)
    assert (soon > 0, c.probe()["first"]) == (True, soon)


def test_enter_in_the_search_goes_up_and_is_no_command_of_herdrs(chat):
    c = chat(session(*FAR, done()))
    c.keys("ctrl-f")
    c.type("needle")
    c.ran.clear()
    first = c.probe()["hit"]
    c.keys("enter")
    assert (c.probe()["hit"][0] < first[0], c.ran) == (True, [])
