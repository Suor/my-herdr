"""Showing the session: ../FEATURES.md 8–16."""
import os

import pytest
from PIL import Image

from conftest import CODE_BOXES, boxes, count, far, ink, reddish
from records import *


def test_a_message_is_a_bubble_on_the_right_with_its_line_breaks(chat):
    c = chat(session(user("first line\nsecond line"), done()))
    img = c.shot()
    lines = ink(img, (0, 0, 700, 300))
    assert len(lines) == 2
    assert [l[0] > 350 for l in lines] == [True, True]
    c.click(lines[1][2] - 10, (lines[1][1] + lines[1][3]) // 2, clicks=2)
    assert c.clipboard == "line"


@pytest.mark.parametrize("size", [(1000, 700), (520, 700)])
def test_a_wide_image_fits_its_message(chat, tmp_path, size):
    f = tmp_path / "wide.png"
    Image.new("RGB", (4000, 300), "#ff00ff").save(f)
    c = chat(session(user_with_image("[Image #1] and words that take the whole width of the message, " * 3, f), done()), size=size)
    c.wait(1500)
    img = c.shot()
    [pic] = boxes(img, [(255, 0, 255)], share=0.05, tol=10)
    # Along the line right under it, the bubble is seen from side to side.
    y = pic[3] * 2 + 2
    line = [x for x in range(img.width) if img.getpixel((x, y)) == img.getpixel((pic[0] * 2, y)) != img.getpixel((2, y))]
    assert abs((pic[0] - line[0] / 2) - (line[-1] / 2 - pic[2])) <= 3
    assert abs((pic[2] - pic[0]) / (pic[3] - pic[1]) - 4000 / 300) < 0.5


def test_a_quote_keeps_its_own_line(chat):
    c = chat(session(user("> quoted words\nmy reply"), done()))
    lines = ink(c.shot(), (0, 0, 700, 300))
    assert len(lines) == 2


def test_tool_calls_fold_into_one_line(chat):
    c = chat(session(tools("Read"), tools("Grep", "Grep"), say("ok"), done()))
    lines = ink(c.shot(), (0, 0, 700, 300))
    assert len(lines) == 2


def test_shell_output_is_a_colored_block(chat):
    c = chat(session(bash("cat Makefile", "all: build\n\tcc -o app main.c\n"), done()))
    img = c.shot()
    [box] = boxes(img, [(0x17, 0x19, 0x1d)])
    colors = {p for p in img.crop(tuple(v * 2 for v in box)).get_flattened_data()}
    # Highlighted: more than its background and one text color, antialiasing aside.
    assert len({p for p in colors if count(img, p, box, tol=0) > 30}) > 3


def test_images_follow_their_paragraph_in_one_row(chat, tmp_path):
    files = []
    for k, color in enumerate(["#ff0000", "#00ff00", "#0000ff"]):
        f = tmp_path / f"shot{k}.png"
        Image.new("RGB", (400, 300), color).save(f)
        files.append(f)
    c = chat(session(say("Before the images.\n\n" + " ".join(f"![]({f})" for f in files) + "\n\nAfter them."), done()))
    c.wait(1500)
    img = c.shot()
    found = [boxes(img, [hex], share=0.05, tol=10) for hex in [(255, 0, 0), (0, 255, 0), (0, 0, 255)]]
    assert [len(f) for f in found] == [1, 1, 1]
    tops = {f[0][1] for f in found}
    heights = {f[0][3] - f[0][1] for f in found}
    assert len(tops) == 1 and len(heights) == 1
    # After the paragraph naming them, before the next.
    lines = ink(img, (0, 0, 60, 900))
    assert lines[0][3] < found[0][0][1]
    # A narrower pane: still one row, smaller, with no redraw of the row asked for.
    c.resize(450, 900)
    img = c.shot()
    narrow = [boxes(img, [hex], share=0.05, tol=10) for hex in [(255, 0, 0), (0, 255, 0), (0, 0, 255)]]
    assert len({f[0][1] for f in narrow}) == 1
    assert narrow[0][0][3] - narrow[0][0][1] < found[0][0][3] - found[0][0][1]


RED, BLUE = (255, 0, 0), (0, 0, 255)


def spots(img, color): return boxes(img, [color], share=0.05, tol=10)


def text_tops(img):
    """Where the lines on the left start, images apart: they are taller than any line."""
    tops = [l[1] for l in ink(img, (0, 60, 60, 800)) if l[3] - l[1] < 40]
    # The dot of an i is no line.
    return [y for k, y in enumerate(tops) if not k or y - tops[k - 1] > 12]


def test_an_image_read_shows_where_it_was_read(chat):
    c = chat(session(user("look"), read_image("/x/a.png", "#ff0000"), tools("Bash"), say("It is red."), done()))
    c.wait(1500)
    img = c.shot()
    [box] = spots(img, RED)
    # Read, the image, Bash and the answer.
    lines = text_tops(img)
    assert [y < box[1] for y in lines] == [True, False, False]


def test_an_image_the_answer_names_shows_there_only(chat):
    c = chat(session(user("look"), read_image("/x/a.png", "#ff0000"), tools("Bash"), say("See `a.png`."), done()))
    c.wait(1500)
    img = c.shot()
    [box] = spots(img, RED)
    # The tool calls are one line again.
    lines = text_tops(img)
    assert [y < box[1] for y in lines] == [True, True]


def test_an_image_on_another_machine_comes_whatever_its_size(chat, tmp_path):
    (tmp_path / "there").mkdir()
    # Past 8 MB in base64, as noise doesn't shrink.
    Image.frombytes("RGB", (1600, 1500), os.urandom(1600 * 1500 * 3)).save(tmp_path / "there/noise.png")
    c = far(chat, session(say("Look at `/far/noise.png`."), done()), tmp_path / "there")
    for _ in range(100):
        if len(set(c.shot().crop((200, 200, 500, 500)).get_flattened_data())) > 1000: break
        c.wait(100)
    else: raise TimeoutError("no image")


def test_a_small_image_is_not_stretched(chat):
    c = chat(session(user("look"), read_image("/x/a.png", "#ff0000", (80, 60)), say("ok"), done()))
    c.wait(1500)
    [box] = spots(c.shot(), RED)
    # A pixel of it is one of the screen's own, two to a window pixel here.
    assert (box[2] - box[0], box[3] - box[1]) == (pytest.approx(40, abs=2), pytest.approx(30, abs=1))


@pytest.mark.parametrize("format", ["PNG", "JPEG", "GIF", "WEBP"])
def test_an_image_has_its_room_before_it_is_loaded(chat, format):
    tall = []
    for held in "identify", None:
        c = chat(session(user("look"), say("ok"), done()))
        c.step("hold", held)
        c.append(read_image("/x/a", "#ff0000", (80, 60), format) + [r for i in range(40) for r in say(f"part {i}")] + done())
        c.wait(1500)
        tall.append((c.probe()["scroll"]["c"],))
        c.keys("pageup pageup pageup"); c.wait(600)
        tall[-1] += (count(c.shot(), RED, tol=40) > 0,)
    assert (tall[0][0], [t[1] for t in tall]) == (tall[1][0], [False, True])


def test_a_small_image_leaves_the_others_as_they_were(chat, tmp_path):
    def widths(last):
        files = []
        for k, (color, size) in enumerate([("#ff0000", (1600, 1200)), ("#0000ff", (1600, 1200)), ("#00ff00", last)]):
            files.append(tmp_path / f"s{k}-{last[0]}.png")
            Image.new("RGB", size, color).save(files[-1])
        c = chat(session(say(" ".join(f"![]({f})" for f in files)), done()))
        c.wait(1500)
        img = c.shot()
        return [spots(img, color)[0] for color in (RED, BLUE, (0, 255, 0))]
    big, mixed = widths((1600, 1200)), widths((80, 60))
    assert [(b[0], b[2]) for b in mixed[:2]] == [(b[0], b[2]) for b in big[:2]]
    assert (mixed[2][0], mixed[2][2]) == (big[2][0], pytest.approx(big[2][0] + 40, abs=2))


def test_an_image_read_again_shows_as_last_read_in_the_answer(chat):
    c = chat(session(user("look"), read_image("/x/a.png", "#ff0000"), say("Next one."), read_image("/x/a.png", "#0000ff"), say("Now `a.png` is right."), done()))
    c.wait(1500)
    img = c.shot()
    [red], [blue] = spots(img, RED), spots(img, BLUE)
    lines = text_tops(img)
    # Read, the first image, Next one, Read, the answer, the second.
    assert ([y < red[1] for y in lines], [y < blue[1] for y in lines]) == ([True, False, False, False], [True] * 4)


def test_an_image_in_sight_stays_there_until_scrolled_away(chat):
    c = chat(session(user("look"), *[say(f"before {i}") for i in range(20)], read_image("/x/a.png", "#ff0000"), done()), size=(700, 700))
    c.wait(1500)
    c.wheel(300, 300, 30)
    c.wait(500)
    was = c.shot().crop((0, 0, 1300, 1000))
    c.append(say("See `a.png`. " + "And more. " * 400) + done())
    c.wait(1500)
    assert c.shot().crop((0, 0, 1300, 1000)).tobytes() == was.tobytes()
    c.wheel(300, 300, -900)
    c.wait(1000)
    seen = c.shot().crop((0, 0, 1300, 1000))
    c.wait(500)
    assert c.shot().crop((0, 0, 1300, 1000)).tobytes() == seen.tobytes()
    c.wheel(300, 300, 5000)
    c.wait(800)
    red = []
    for _ in range(14):
        c.wait(200)
        s = c.probe()["scroll"]
        red += [round(s["y"] + b[1] / c.zoom) for b in spots(c.shot(), RED) if b[3] - b[1] > 145]
        c.wheel(300, 300, -240 * c.zoom)
    # The one place left, whichever part of the chat is on screen.
    assert len({y // 20 for y in red}) == 1


def test_a_fourth_image_wraps(chat, tmp_path):
    files = []
    for k in range(4):
        f = tmp_path / f"s{k}.png"
        Image.new("RGB", (400, 300), "#ff00ff").save(f)
        files.append(f)
    c = chat(session(say(" ".join(f"![]({f})" for f in files)), done()))
    c.wait(1500)
    rows = boxes(c.shot(), [(255, 0, 255)], share=0.05, tol=10)
    assert len(rows) == 2
    assert rows[0][3] - rows[0][1] == rows[1][3] - rows[1][1]


def test_mermaid_is_drawn(chat):
    c = chat(session(say("```mermaid\ngraph TD\n  Start --> Finish\n```"), done()))
    c.wait(4000)
    img = c.shot()
    # A diagram, not the code: no dark code block.
    assert boxes(img, CODE_BOXES) == []
    assert len(ink(img, (0, 0, 700, 600))) >= 2


def test_every_edit_of_the_main_session_shows(chat):
    edits = [edit(f"/home/someone/proj/f{k}.py", [f"-a{k}", f"+b{k}"]) for k in range(5)]
    c = chat(session(*edits, done()), size=(700, 1400))
    assert len(boxes(c.shot(), CODE_BOXES)) == 5


def colors_of(img, box):
    """Colors in a window-pixel box, most common first."""
    from collections import Counter
    return [c for c, _ in Counter(img.crop(tuple(v * 2 for v in box)).get_flattened_data()).most_common()]


def test_a_chip_is_a_rounded_padded_pill(chat):
    c = chat(session(user("see [Image #1] here"), done()))
    img = c.shot()
    px = img.load()
    page = px[4, 4]
    # Past the page, the bubble's own color is the commonest there, the chip's next.
    bubble, chip = [c for c in colors_of(img, (350, 0, 700, 100)) if c != page][:2]
    spots = [(x, y) for x in range(700, 1400) for y in range(0, 200) if px[x, y] == chip]
    x0, x1 = min(x for x, _ in spots), max(x for x, _ in spots)
    y0, y1 = min(y for _, y in spots), max(y for _, y in spots)
    # Rounded: its corners are the bubble's color.
    assert [px[x0, y0], px[x1, y0], px[x0, y1], px[x1, y1]] == [bubble] * 4
    # Padded: the chip's text keeps clear of its edges on both sides.
    text = [x for x in range(x0, x1) for y in range(y0, y1) if sum(px[x, y]) < sum(chip) - 150]
    assert (min(text) - x0 >= 8, x1 - max(text) >= 8) == (True, True)


def test_a_slash_command_is_a_chip(chat):
    c = chat(session(user("<command-message>commit</command-message>\n<command-name>/commit</command-name>\n<command-args>out thing</command-args>"), done()))
    img = c.shot()
    px = img.load()
    page = px[4, 4]
    found = [c for c in colors_of(img, (350, 0, 700, 100)) if c != page]
    assert len(found) >= 2
    bubble, chip = found[:2]
    spots = [x for x in range(700, 1400) for y in range(0, 200) if px[x, y] == chip]
    # Only the command: the chip ends before the bubble's text does.
    text = [x for x in range(700, 1400) for y in range(0, 200) if sum(px[x, y]) < sum(bubble) - 150]
    assert (max(spots) < max(text) - 60, min(spots) <= min(text)) == (True, True)


def test_a_chip_never_wraps(chat):
    # One of these ends its line inside the chip, unless the chip holds together.
    c = chat(session(*[user("word " * 4 + "x" * n + " see [Image #1]") + say("ok") for n in range(30)], done()), size=(500, 3000))
    img = c.shot()
    px = img.load()
    page = px[4, 4]
    bubble, chip = [c for c in colors_of(img, (0, 0, 500, 2800)) if c != page][:2]
    rows = sorted({y // 2 for x in range(0, 1000) for y in range(0, 6000) if px[x, y] == chip})
    runs = [[rows[0]]]
    for y in rows[1:]:
        if y - runs[-1][-1] > 1: runs.append([])
        runs[-1].append(y)
    # Each chip is one line tall: a wrapped one would leave a second, lower run in the same bubble.
    assert {len(r) < 30 * c.zoom for r in runs} == {True}
    assert len(runs) > 15  # the earliest scroll out of the window


CODE = 'One pair:\n\n```\n{\n    mode = "pattern"\n    en = "To Goal: <rest>"\n    ru = "Цель: <rest>"\n}\n```\n\nThat is all.'


def test_an_unlabeled_code_block_is_colored_when_it_reads_as_code(chat):
    c = chat(session(user("hi"), say(CODE), done()))
    img = c.shot()
    x0, y0, x1, y1 = boxes(img, CODE_BOXES)[0]
    # Text and strings in different colors: more than the background and one ink.
    hues = {p for p in img.crop((x0 * 2, y0 * 2, x1 * 2, y1 * 2)).get_flattened_data() if max(p[:3]) - min(p[:3]) > 30}
    assert len(hues) > 20


def test_a_selection_on_a_code_block_keeps_it_dark(chat):
    c = chat(session(user("hi"), say(CODE), done()))
    before = c.shot()
    x0, y0, x1, y1 = box = boxes(before, CODE_BOXES)[0]
    light = lambda img: sum(1 for p in img.crop(tuple(v * 2 for v in box)).get_flattened_data() if sum(p[:3]) > 3 * 170)
    c.drag((x0 + 60, y0 + 30), (x1 - 40, y1 - 20))
    # Light text keeps reading on a selection: the block doesn't turn light under it.
    assert (c.clipboard[:4], light(c.shot()) < light(before) * 1.5) == ("mode", True)


def test_a_code_block_in_a_language_without_a_grammar_is_colored(chat):
    c = chat(session(user("hi"), say('An example:\n\n```squirrel\nlocal rosetta = {\n    mod = {id = "mod_swifter", version = "1.3.2"}\n};\n::Rosetta.add(rosetta, pairs);  // the pairs\n```\n'), done()))
    img = c.shot()
    x0, y0, x1, y1 = boxes(img, CODE_BOXES)[0]
    hues = {p for p in img.crop((x0 * 2, y0 * 2, x1 * 2, y1 * 2)).get_flattened_data() if max(p[:3]) - min(p[:3]) > 30}
    assert len(hues) > 20


def test_a_quoted_line_of_code_in_a_message_is_colored(chat):
    text = '>         if (b.getName().find("Attack.") != 0 && id != ID.AP_StepNHit && id != ID.AP_AttackAlternate) continue\nwhy do we need special handling for these?'
    c = chat(session(user(text), say("ok"), done()))
    img = c.shot()
    x0, y0, x1, y1 = boxes(img, CODE_BOXES)[0]
    hues = {p for p in img.crop((x0 * 2, y0 * 2, x1 * 2, y1 * 2)).get_flattened_data() if max(p[:3]) - min(p[:3]) > 30}
    assert len(hues) > 20


def test_a_stray_fence_after_a_nested_block_leaves_the_rest_as_text(chat):
    # Claude nests ```bash in ```markdown and closes both: the second closer opens nothing.
    text = 'Like this:\n\n```markdown\nTake the original and run:\n\n```bash\nrosetta -lru --old <a> <b>\n```\n```\n\nApply it?'
    c = chat(session(user("hi"), say(text), done()))
    img = c.shot()
    assert len(boxes(img, CODE_BOXES)) == 1


def test_code_pasted_after_a_quote_mark_stays_one_quoted_block_and_is_colored(chat):
    # "> " typed, then the code pasted: only its first line carries the mark.
    text = '>     kept = []\n    for f, inner in files:\n        if not FILES_SKIP_RE.search(inner):\n            kept.append((f, inner))\n        elif not OPTS["quiet"]:\n            print(yellow("SKIPPING: %s" % f), file=sys.stderr)\n\n\nwhy separate cycle for this?'
    c = chat(session(user(text), say("ok"), done()))
    img = c.shot()
    blocks = boxes(img, CODE_BOXES)
    x0, y0, x1, y1 = blocks[0]
    hues = {p for p in img.crop((x0 * 2, y0 * 2, x1 * 2, y1 * 2)).get_flattened_data() if max(p[:3]) - min(p[:3]) > 30}
    assert (len(blocks), len(hues) > 20) == (1, True)


def test_paragraphs_pasted_after_a_quote_mark_stay_one_quote(chat):
    # Pasted paragraphs keep single blank lines between them; the message goes on after a wider gap.
    text = '> First pasted paragraph.\n\nSecond pasted paragraph.\n\n\nmy question?'
    c = chat(session(user(text), say("ok"), done()))
    img = c.shot()
    lines = ink(img, (0, 0, 700, 400))[:3]
    # Quoted lines stand in from the bubble's edge: both pasted paragraphs do, the question doesn't.
    # An F starts a pixel further from its line than an S.
    assert (abs(lines[1][0] - lines[0][0]) <= 1, lines[2][0] < lines[0][0] - 5) == (True, True)


def test_prose_is_set_in_noto_sans_as_chatgpt_shows_it_here(chat):
    # ChatGPT asks for the system sans, which is Noto Sans on this desktop.
    from PIL import ImageFont
    c = chat(session(user("hi"), say("Hamburgefonstiv"), done()))
    word = ink(c.shot(), (0, 60, 700, 300))[-1]
    # As wide as the font itself sets it at this size: other fonts are wider or narrower.
    x0, _, x1, _ = ImageFont.truetype("/usr/share/fonts/noto/NotoSans-Regular.ttf", 15 * c.zoom).getbbox("Hamburgefonstiv")
    assert abs(word[2] - word[0] - (x1 - x0)) <= 2.5 * c.zoom


def test_an_error_is_told_from_an_answer(chat):
    said = "API Error: No response from API, raise API_TIMEOUT_MS to wait longer."
    assert [reddish(chat(session(user("hi"), what(said))).shot()) for what in (say, error)] == [False, True]


@pytest.mark.parametrize("what", ["", " for tool use"])
def test_a_turn_stopped_is_not_told_as_a_message_of_ones_own(chat, what):
    c = chat(session(say("Looking."), tools("Bash"), stopped(what)))
    shot = c.shot()
    # One's own messages stand at the right.
    assert (c.probe()["rows"], ink(shot, (350, 0, 690, 600)), len(ink(shot, (20, 0, 340, 600)))) == (3, [], 3)
