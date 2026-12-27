"""Edits: ../FEATURES.md 17–20."""
from conftest import CODE_BOXES, boxes, count, ink
from records import *

F = "/home/someone/proj/src/a.py"


def code_boxes(c):
    img = c.shot()
    return img, boxes(img, CODE_BOXES)


def test_bands_words_and_wraps(chat):
    long = "+    return " + " + ".join(f"value_{i}" for i in range(30))
    c = chat(session(edit(F, [" def f(x):", "-    return x", "+    return x + 1", long, " # end"]), done()), size=(600, 700))
    img, [box] = code_boxes(c)
    assert count(img, "#022800", box) > 2000
    assert count(img, "#3d0100", box) > 1000
    # The changed word, a step brighter.
    assert count(img, "#0f5a0a", box) > 50
    # Five lines, the long one wrapped onto more rows: each row is 19–20px.
    rows = (box[3] - box[1] - 12) / 19.5
    assert round(rows) > 5


def test_every_added_line_is_green_the_first_too(chat):
    c = chat(session(edit(F, [f"+line {i}" for i in range(4)]), done()), size=(600, 700))
    img, [box] = code_boxes(c)
    px = img.load()
    green = [y for y in range(box[1] * 2, box[3] * 2) if px[box[2] * 2 - 40, y] == (2, 40, 0)]
    # Six pixels of the block's own padding above and below.
    assert (green[0] - box[1] * 2, box[3] * 2 - green[-1] - 1) == (round(12 * c.zoom),) * 2


def test_header(chat):
    c = chat(session(edit(F, [" a", "-b", "+c", "+d"]), write("/home/someone/proj/new.txt", "x\ny"), done()))
    img, [e, w] = code_boxes(c)
    # Each block has its header line right above it.
    for box in (e, w):
        above = ink(img, (box[0], box[1] - 30, box[2], box[1] - 2))
        assert len(above) == 1


def test_no_scroll_inside_wheel_scrolls_the_chat(chat):
    c = chat(session(*[say(f"text {i} " * 30) for i in range(10)],
                     edit(F, [f" line {i}" for i in range(15)]), say("last"), done()))
    img, [box] = code_boxes(c)
    c.wheel((box[0] + box[2]) // 2, (box[1] + box[3]) // 2, 120)
    c.wait(500)  # it glides
    img2, [box2] = code_boxes(c)
    # The block moved with the chat, its lines with it.
    assert box2[1] - box[1] == 120
    h = min(box[3] - box[1], box2[3] - box2[1])  # the part on screen both times
    assert img2.crop((box2[0] * 2, box2[1] * 2, box2[2] * 2, (box2[1] + h) * 2)).tobytes() == \
        img.crop((box[0] * 2, box[1] * 2, box[2] * 2, (box[1] + h) * 2)).tobytes()


def test_fold_opens_and_closes_in_place(chat):
    c = chat(session(say("intro"), edit(F, [f"+line {i}" for i in range(25)]), say("after " * 200), done()))
    img, [box] = code_boxes(c)
    c.wheel(300, 300, 3000)  # to the top
    img, [box] = code_boxes(c)
    more = ink(img, (box[0], box[3] - 26, box[2], box[3]))[-1]
    c.click(more[0] + 5, (more[1] + more[3]) // 2)
    p = c.probe()
    assert [e["full"] for e in p["edits"]] == [True]
    img, [opened] = code_boxes(c)
    assert opened[1] == box[1]
    # Five more lines; "… fewer lines" takes the place of "… +5 lines".
    assert round((opened[3] - opened[1] - (box[3] - box[1])) / 19.5 / c.zoom) == 5
    fewer = ink(img, (opened[0], opened[3] - 26, opened[2], opened[3]))[-1]
    c.click(fewer[0] + 5, (fewer[1] + fewer[3]) // 2)
    img, [closed] = code_boxes(c)
    assert closed == box
    assert [e["full"] for e in c.probe()["edits"]] == [False]


def test_a_diff_opened_from_its_middle_keeps_what_is_read(chat):
    c = chat(session(say("intro " * 200), edit(F, [f"+line {i}" for i in range(90)]), say("after " * 2000), done()))
    c.wait(500)
    c.wheel(300, 300, 9000)
    img, [box] = code_boxes(c)
    c.wheel(300, 300, -box[1] - 100)
    # Long after the scroll: it is the click that opens it.
    c.wait(1800)
    was = c.probe()["scroll"]
    img, [box] = code_boxes(c)
    more = ink(img, (box[0], box[3] - 26, box[2], box[3]))[-1]
    c.click(more[0] + 5, (more[1] + more[3]) // 2)
    c.wait(500)
    p = c.probe()
    assert ([e["full"] for e in p["edits"]], p["scroll"]["y"], p["scroll"]["c"] > was["c"] + 1000) == ([True], was["y"], True)


def test_the_file_in_a_header_looks_as_the_rest_of_it(chat):
    # It opens on a click, but nothing marks it out.
    c = chat(session(edit(F, [" a", "-b", "+c"]), done()))
    img, [box] = code_boxes(c)
    x0, y0, x1, y1 = ink(img, (box[0], box[1] - 30, box[2], box[1] - 2))[0]
    name = img.crop((x0 * 2, y0 * 2, (x0 + 100) * 2, y1 * 2))
    assert {p for p in name.get_flattened_data() if max(p) - min(p) > 40} == set()
