"""Which diffs and images show: ../FEATURES.md 47."""
import json

import pytest
from PIL import Image

from conftest import CODE_BOXES, boxes, count, ink
from records import *

HERE, AWAY = "/home/someone/proj/src/a.py", "/tmp/scratch/b.py"
KINDS, LOOKS = ["edit", "write", "shell", "outside"], ["diff", "head", "hide"]


def shell(path):
    hunk = {"oldStart": 1, "newStart": 1, "oldLines": 1, "newLines": 1, "lines": ["-a", "+b"]}
    return [{"type": "user", "message": {"content": []}, "toolUseResult": {"bashEditDiff": {"files": [{"filePath": path, "hunks": [hunk]}]}}}]


def at(c, right, up):
    """Clicks so far from the input box's right bottom corner, in unzoomed pixels."""
    z = json.loads((c.home / "settings.json").read_text()).get("zoom", 1)
    w, h = [v / 2 for v in c.shot().size]
    c.click(w / 2 + min(w / 2 - 24 * z, 450 * z) - right * z, h - (14 + up) * z)


def gear(c): at(c, 22, 22)


def pick(c, kind, look):
    # Rows of 26px, 6 apart, over the input; choices 58px wide.
    at(c, 13 + 58 * (2 - LOOKS.index(look)) + 29, 50 + 13 + 32 * (3 - KINDS.index(kind)) + 13)


def choose(c, kind, look):
    """Opens the settings, picks, closes them."""
    gear(c)
    pick(c, kind, look)
    c.keys("escape")
    c.wait(400)


def blocks(c): return len(boxes(c.shot(), CODE_BOXES))


ONE_EACH = session(edit(HERE, ["-a", "+b"]), say("one"), write("/home/someone/proj/new.txt", "x\ny"), say("two"), shell(HERE), say("three"), edit(AWAY, ["-a", "+b"]), done())


@pytest.mark.parametrize("kind, left", [("edit", 2), ("write", 3), ("shell", 3), ("outside", 3)])
def test_a_kind_shows_as_header_or_not_at_all(chat, kind, left):
    c = chat(ONE_EACH, size=(700, 900))
    before, lines = blocks(c), len(ink(c.shot(), (0, 0, 700, 800)))
    choose(c, kind, "head")
    heads = blocks(c)
    choose(c, kind, "hide")
    gone = blocks(c)
    choose(c, kind, "diff")
    assert (before, heads, gone, blocks(c), len(ink(c.shot(), (0, 0, 700, 800)))) == (4, left, left, 4, lines)


def test_settings_stay_open_for_several_choices(chat):
    # Rows under the whole panel, as in a real chat.
    c = chat(session(say("text " * 900)) + ONE_EACH, size=(700, 900))
    gear(c)
    for kind in KINDS: pick(c, kind, "hide")
    c.wait(400)
    assert blocks(c) == 0


@pytest.mark.parametrize("outside", [lambda c: c.click(60, 100), lambda c: c.click(200, 860), gear], ids=["chat", "input", "gear"])
def test_a_click_outside_closes_the_settings(chat, outside):
    c = chat(ONE_EACH, size=(700, 900))
    shut = c.shot().crop((700, 1000, 1330, 1600)).tobytes()
    gear(c)
    opened = c.shot().crop((700, 1000, 1330, 1600)).tobytes()
    outside(c)
    assert (opened == shut, c.shot().crop((700, 1000, 1330, 1600)).tobytes() == shut) == (False, True)


def test_a_header_opens_its_diff(chat):
    c = chat(session(edit(HERE, ["-a", "+b"]), done()))
    choose(c, "edit", "head")
    [_tool, head] = ink(c.shot(), (0, 0, 700, 300))
    c.click(head[2] - 5, (head[1] + head[3]) // 2)
    c.wait(300)
    opened = blocks(c)
    [_tool, head, *_] = ink(c.shot(), (0, 0, 700, 80))
    c.click(head[2] - 5, (head[1] + head[3]) // 2)
    c.wait(300)
    shut = blocks(c)
    c.click(head[2] - 5, (head[1] + head[3]) // 2)
    choose(c, "edit", "hide")
    choose(c, "edit", "head")
    assert (opened, shut, blocks(c)) == (1, 0, 0)


def test_hidden_diffs_leave_no_gap_and_tool_lines_join(chat):
    c = chat(session(say("intro"), *[edit(HERE, [f"+{k}"]) for k in range(6)], say("end"), done()))
    choose(c, "edit", "hide")
    top = ink(c.shot(), (0, 0, 700, 300))
    d = chat(session(say("intro"), tools(*["Edit"] * 6), say("end"), done()))
    c.append(tools("Bash"))
    c.append(edit(HERE, ["+x"]) + tools("Bash"))
    c.wait(500)
    e = chat(session(say("intro"), tools(*["Edit"] * 6), say("end"), tools("Bash", "Bash", "Edit"), done()))
    assert (top, ink(c.shot(), (0, 0, 700, 300))) == (ink(d.shot(), (0, 0, 700, 300)), ink(e.shot(), (0, 0, 700, 300)))


def test_it_holds_after_a_restart_and_is_on_disk(chat):
    c = chat(ONE_EACH, size=(700, 900))
    choose(c, "edit", "hide")
    c.restart()
    c.wait(500)
    assert (blocks(c), json.loads((c.home / "shared.json").read_text())["chat.diffs"]["edit"]) == (2, "hide")


@pytest.mark.parametrize("size", [(700, 900), (500, 900)])
def test_what_is_read_stays_in_place(chat, size):
    talk = [say(f"answer {i} " * 60) + edit(HERE, [f"+line {k}" for k in range(12)]) for i in range(16)]
    c = chat(session(*talk, done()), size=size)
    c.wait(500)
    c.wheel(300, 300, 2200)
    c.wait(400)
    # An answer's text at the top, not an edit.
    for _ in range(40):
        if len(ink(c.shot(), (0, 0, 450, round(60 * c.zoom)))) == 3 and count(c.shot(), "#022800", (0, 0, 450, round(80 * c.zoom))) == 0: break
        c.wheel(300, 300, 23)
        c.wait(100)
    img, seen = c.shot().crop((0, 0, 900, 120)).tobytes(), []
    for look in ("hide", "head", "diff"):
        choose(c, "edit", look)
        c.wait(600)
        seen.append(c.shot().crop((0, 0, 900, 120)).tobytes() == img)
    assert seen == [True] * 3


def test_escape_closes_the_settings_and_does_not_reach_claude(chat):
    c = chat(ONE_EACH, size=(700, 900), pane="p1", terminal="t1")
    rows = lambda: c.shot().crop((0, 0, 1400, 1600)).tobytes()
    shut = rows()
    gear(c)
    opened = rows()
    c.keys("escape")
    c.wait(300)
    assert (opened == shut, rows() == shut, [r for r in c.ran if r[0].startswith("terminal")]) == (False, True, [])


def test_the_gear_is_level_with_the_first_line(chat):
    c = chat(session(say("one"), done()), size=(700, 900))

    def spot():
        """How far the gear, lit under the pointer, is from the input box's top and bottom."""
        img = c.shot().convert("RGB")
        box = [y for y in range(1200, 1800) if img.getpixel((700, y)) != (255, 255, 255)]
        c.click(700 - 24 - 13 - 10, box[0] / 2 + 27)
        img = c.shot().convert("RGB")
        c.keys("escape")
        # Beside the icon, inside its box; next to it is the input's own color, under the panel's shadow alike.
        x = 1290
        lit = [y for y in range(box[0] + 6, box[-1] - 6) if abs(img.getpixel((x, y))[0] - img.getpixel((x + 32, y))[0]) > 5]
        return lit[0] - box[0], box[-1] - lit[-1]
    above, below = spot()
    c.type("a")
    c.keys("shift-enter shift-enter shift-enter")
    c.wait(300)
    grown = spot()
    assert (abs(above - below) <= 3, grown[0], grown[1] > below + 100) == (True, above, True), (above, below, grown)


def images(c, look):
    """Opens the settings, shows the images read or not, closes them."""
    gear(c)
    at(c, 13 + 58 * (look == "show") + 29, 50 + 13 + 32 * 4 + 27 + 13)
    c.keys("escape")
    c.wait(400)


RED, BLUE = "#ff0000", "#0000ff"


def test_images_read_hide_but_those_mentioned_show(chat):
    c = chat(session(user("look"), read_image("/x/a.png", RED), tools("Bash"), read_image("/x/b.png", BLUE), say("See `b.png`."), done()))
    c.wait(1500)
    seen = lambda: [count(c.shot(), color, tol=10) > 9000 for color in (RED, BLUE)]
    before = seen()
    images(c, "hide")
    hidden = seen()
    images(c, "show")
    assert (before, hidden, seen()) == ([True, True], [False, True], [True, True])


def test_hidden_images_join_the_tool_lines_around_and_hold_after_a_restart(chat):
    c = chat(session(say("intro"), read_image("/x/a.png", RED), tools("Bash"), read_image("/x/b.png", RED), say("end"), done()))
    c.wait(1500)
    images(c, "hide")
    c.restart()
    c.wait(500)
    d = chat(session(say("intro"), tools("Read", "Bash", "Read"), say("end"), done()))
    assert ink(c.shot(), (0, 0, 700, 300)) == ink(d.shot(), (0, 0, 700, 300))


def test_the_persons_own_images_never_hide(chat, tmp_path):
    f = tmp_path / "mine.png"
    Image.new("RGB", (400, 300), RED).save(f)
    c = chat(session(user_with_image("look at [Image #1]", f), say("ok"), done()))
    c.wait(1500)
    images(c, "hide")
    assert count(c.shot(), RED, tol=10) > 9000


def test_what_is_read_stays_in_place_as_images_hide(chat):
    c = chat(session(*[say(f"answer {i} " * 60) + read_image(f"/x/{i}.png", RED) for i in range(16)], say("last " * 600), done()))
    c.wait(1500)
    c.wheel(300, 300, 1500 * c.zoom)
    for _ in range(40):
        if len(ink(c.shot(), (0, 0, 450, round(60 * c.zoom)))) == 3 and count(c.shot(), RED, (0, 0, 450, round(80 * c.zoom))) == 0: break
        c.wheel(300, 300, 23)
    img, seen = c.shot().crop((0, 0, 900, 120)).tobytes(), []
    for look in ("hide", "show"):
        images(c, look)
        c.wait(600)
        seen.append(c.shot().crop((0, 0, 900, 120)).tobytes() == img)
    assert seen == [True, True]
