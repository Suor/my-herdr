"""The scrollbar: ../FEATURES.md 50."""
import json

import pytest

from records import *
from tale_find import FAR
from tale_scroll import at_end, long
from tale_settings import choose

SIZES = [(700, 900), (500, 700), (1400, 900)]


def thumb(c):
    """The top and bottom of the thumb as drawn, in window pixels."""
    img = c.shot().convert("L")
    x, bg = img.width - 14, img.getpixel((img.width - 14, img.height - 6))
    ys = [y // 2 for y in range(0, img.height) if abs(img.getpixel((x, y)) - bg) > 20]
    return (ys[0], ys[-1]) if ys else None


def bar(c):
    """The bar's height, and its thumb's top and size, in window pixels."""
    z = json.loads((c.home / "settings.json").read_text()).get("zoom", 1)
    b = c.probe()["bar"]
    return b and {k: v * z for k, v in b.items()}


def share(b): return b["top"] / (b["h"] - b["size"])


def grab(c, y):
    """Drags the thumb by its middle to a height of the window."""
    b = bar(c)
    x = c.shot().width / 2 - 7
    c.drag((x, b["top"] + b["size"] / 2), (x, y))
    c.wait(600)


@pytest.mark.parametrize("size", SIZES)
def test_the_bar_is_at_the_bottom_at_the_end_and_at_the_top_at_the_start(chat, size):
    c = chat(session(*FAR, done()), size=size)
    c.wait(500)
    h = bar(c)["h"]
    low = thumb(c)
    grab(c, 0)
    high, p = thumb(c), c.probe()
    assert (abs(low[1] - h) <= 2, high[0], p["first"], p["scroll"]["y"]) == (True, 0, 0, 0)


def test_the_bar_tells_where_in_the_whole_session_one_is(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    seen = []
    for at in (0.5, 0.25, 0.75):
        b = bar(c)
        grab(c, at * (b["h"] - b["size"]) + b["size"] / 2)
        p = c.probe()
        # All the rows are alike: a share of those drawn is that share of their count.
        row = p["first"] + p["scroll"]["y"] / p["scroll"]["c"] * ((p["until"] or p["rows"]) - p["first"])
        seen.append((abs(row / 600 - at) < 0.05, abs(share(bar(c)) - at) < 0.05))
    assert seen == [(True, True)] * 3


def test_dragged_to_the_very_bottom_it_is_at_the_end_again(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    grab(c, 0)
    grab(c, 890)
    p = c.probe()
    assert (p["stick"], p["until"], at_end(p)) == (True, None, True)


def test_the_bar_follows_the_wheel(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    tops = [thumb(c)[0]]
    for _ in range(3):
        c.wheel(300, 300, 1500)
        c.wait(100)
        tops.append(thumb(c)[0])
    assert tops == sorted(set(tops), reverse=True)


def test_a_press_beside_the_thumb_goes_there(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    c.click(693, 300)
    c.wait(600)
    b = bar(c)
    assert (abs(b["top"] + b["size"] / 2 - 300) < 25, c.probe()["until"] is None) == (True, False)


def test_a_chat_that_fits_has_no_bar(chat):
    c = chat(session(say("hello"), done()))
    assert (thumb(c), bar(c)) == (None, None)


def test_a_session_of_many_lines_starts_at_its_first_message(chat):
    c = chat(session(say("the very start"), *[say(f"line {i}") for i in range(4000)], done()))
    c.wait(800)
    rows = c.probe()["rows"]
    grab(c, 0)
    p = c.probe()
    assert (rows, p["first"], p["scroll"]["y"]) == (4001, 0, 0)


def test_after_the_bar_the_wheel_brings_the_rows_around(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    grab(c, 400)
    first = c.probe()["first"]
    for _ in range(40):
        c.wheel(300, 300, 3000)
        c.wait(200)
        if c.probe()["first"] < first: break
    assert c.probe()["first"] < first


def test_a_setting_changed_after_the_bar_keeps_the_place(chat):
    c = chat(session(*FAR, done()))
    c.wait(500)
    grab(c, 600)
    top = c.probe()["bar"]["top"]
    choose(c, "write", "hide")
    assert abs(c.probe()["bar"]["top"] - top) < 5
