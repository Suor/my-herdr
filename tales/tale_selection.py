"""Selection and keyboard: ../FEATURES.md 21–23."""
from PIL import Image

from conftest import CODE_BOXES, boxes, count, ink
from records import *

SEL = "#3a5a8c"
EDIT = session(
    say("alpha beta gamma"),
    edit("/home/someone/proj/a.py", [" def f(x):", "-    return x", "+    return x + 1", " # end"], old_start=10),
    done(),
)


def code(c):
    img = c.shot()
    [box] = boxes(img, CODE_BOXES)
    return img, box


def prose_line(img, box):
    """The text line above the edit's header."""
    lines = ink(img, (0, 0, img.size[0] // 2, box[1]))
    return lines[0]


def test_edit_selection_is_copied_and_stays(chat):
    c = chat(EDIT)
    img, box = code(c)
    x0, y0, x1, y1 = box
    # From the start of the second line to past the end of the third.
    row = (y1 - y0) / 4
    c.drag((x0 + 50, y0 + row * 1.5), (x1 - 10, y0 + row * 2.5))
    assert c.clipboard == "    return x\n    return x + 1"
    img, _ = code(c)
    assert count(img, SEL, box) > 500
    assert c.probe()["inputFocused"] is True


def test_typing_after_an_edit_selection_goes_to_the_input(chat):
    c = chat(EDIT)
    img, (x0, y0, x1, y1) = code(c)
    c.drag((x0 + 72, y0 + 10), (x1 - 10, y0 + 30))
    c.type("hi")
    assert c.probe()["input"] == "hi"


def test_prose_selection_is_copied_with_an_edit_on_screen(chat):
    c = chat(EDIT)
    img, box = code(c)
    lx0, ly0, lx1, ly1 = prose_line(img, box)
    c.click(lx0 + 3, (ly0 + ly1) // 2, clicks=2)
    assert c.clipboard == "alpha"
    assert c.probe()["inputFocused"] is True


def test_a_new_selection_drops_the_old(chat):
    c = chat(EDIT)
    img, box = code(c)
    x0, y0, x1, y1 = box
    c.drag((x0 + 72, y0 + 10), (x1 - 10, y0 + 30))
    lx0, ly0, lx1, ly1 = prose_line(img, box)
    c.click(lx0 + 3, (ly0 + ly1) // 2, clicks=2)
    assert c.clipboard == "alpha"
    img, _ = code(c)
    assert count(img, SEL, box) == 0
    assert [e["sel"]["start"] == e["sel"]["end"] for e in c.probe()["edits"]] == [True]


def test_a_click_gives_the_keyboard_to_the_input(chat):
    c = chat(EDIT)
    img, (x0, y0, x1, y1) = code(c)
    c.click(x0 + 100, y0 + 10)
    assert c.probe()["inputFocused"] is True
    c.type("ok")
    assert c.probe()["input"] == "ok"


def test_a_selection_stays_on_its_text_in_every_frame_of_a_scroll(chat):
    c = chat(session(user("go"), say("\n\n".join(f"part {i} " + "of the text " * 30 for i in range(30))), done()))
    c.wait(500)
    c.drag((60, 263), (200, 263))
    c.wait(500)

    def selected(img):
        rows = [y for y in range(img.height) if any(p[2] - p[0] > 30 for p in (img.getpixel((x, y)) for x in range(60, 900, 20)))]
        return min(rows), max(rows)

    first, settled = [], []
    for dy in [18] * 3 + [-18] * 3:
        c.step("wheel", 300, 300, dy, str(c.dir / "frame.png"))
        first.append(selected(Image.open(c.dir / "frame.png").convert("RGB")))
        settled.append(selected(c.shot()))
    assert first == settled
