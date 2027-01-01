"""Scrolling and showing again: ../FEATURES.md 30, 32–35."""
import time

import pytest
from PIL import Image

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


def test_a_message_sent_scrolled_up_moves_nothing(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 1500)
    c.wait(500)
    y = round(c.probe()["scroll"]["y"])
    c.append(user("my next question"))
    c.wait(1000)
    assert (round(c.probe()["scroll"]["y"]), new_badge(c) is not None) == (y, True)
    c.append(say("a long answer " * 400) + done())
    c.wait(1000)
    assert round(c.probe()["scroll"]["y"]) == y


def test_the_badge_counts_messages_and_final_answers_below(chat):
    turn = lambda k: user(f"ask {k}") + think("on it " * 40) + say("in the middle " * 100) + tools("Bash") + say(f"final {k} " * 200) + done()
    c = chat(session(long(), done()))
    c.wheel(300, 300, 600)
    c.wait(500)
    c.append(turn(1) + turn(2) + user("ask 3") + say("not final yet " * 100))
    c.wait(1000)
    # With what was already below: two questions and the last answer.
    assert c.probe()["nexts"] == "5 mine · 3 replies"
    c.append(done())
    c.wait(1000)
    assert c.probe()["nexts"] == "5 mine · 4 replies"
    c.keys("ctrl-end")
    c.wait(500)
    c.wheel(300, 300, 100)
    c.append(say("more " * 300) + done())
    c.wait(1000)
    assert c.probe()["nexts"] == "1 reply"


def test_far_from_the_end_next_counts_and_scrolls_a_page_too(chat):
    # So far up that the last rows aren't drawn.
    c = chat(session(*[user(f"ask {i}") + say(f"answer {i} " * 60) + done() for i in range(400)]), pane="p1", terminal="t1")
    c.wait(500)
    c.drag((693, 800), (693, 300))
    for _ in range(100):
        if (p := c.probe())["until"] is not None and p["nexts"]: break
        c.wait(50)
    assert (p["until"] is None, p["unseen"]) == (False, False)
    mine, replies = [int(n.split()[0]) for n in p["nexts"].split(" · ")]
    assert (mine > 100, abs(mine - replies) <= 1) == (True, True)
    c.type("one more")
    c.keys("enter")
    c.wait(500)
    assert c.probe()["nexts"].split(" · ")[:2] == [f"{mine} mine", "1 pending"]
    b = new_badge(c)
    # All the turns are of one height: the place in them tells how far it went.
    at = lambda p: (p["first"] + p["place"][1][0] + p["place"][1][1])
    ys, before = [], c.probe()
    c.step("click", (b[0] + b[2]) // 2, (b[1] + b[3]) // 2, 1)
    for _ in range(12): ys.append(at(c.probe()))
    c.wait(500)
    after = c.probe()
    assert (ys == sorted(ys), len(set(ys)) > 3) == (True, True)
    turn = after["scroll"]["c"] / ((after["until"] or after["rows"]) - after["first"]) * 2
    assert abs((at(after) - at(before)) / 2 * turn - before["scroll"]["h"] * 0.9) < turn / 2


def test_going_up_the_message_answered_shows_at_the_top_in_one_line(chat):
    c = chat(session(long(2), user("a long question\nof several lines " + "and words " * 60), say("\n\n".join(f"part {i}" for i in range(80))), done()))
    c.wait(500)
    assert c.probe()["asked"] is None
    for up, down in ((lambda: c.wheel(300, 300, 100), lambda: c.wheel(300, 300, -50)), (lambda: c.keys("pageup"), lambda: c.keys("pagedown"))):
        up()
        c.wait(300)
        assert c.probe()["asked"][:15] == "a long question"
        down()
        c.wait(300)
        assert c.probe()["asked"] is None
    c.wheel(300, 300, 100)
    c.wait(300)
    # Of one line over the rows, which stay where they are.
    top = ink(c.shot(), (0, 0, 680, 30))
    assert len(top) == 1
    c.click(300, 12)
    c.wait(500)
    p = c.probe()
    # Read from its start the message is on screen itself.
    assert (p["asked"], p["first"] + p["place"][1][0]) == (None, 4)


def test_the_message_answered_comes_in_and_goes_out_as_far_as_is_scrolled(chat):
    c = chat(session(user("a question"), say("\n\n".join(f"part {i}" for i in range(80))), done()))
    c.wait(500)

    def out():
        """How much of the line is seen, in unzoomed pixels: right of its text and that of the answer."""
        img = c.shot()
        x = round(350 * c.zoom) * 2
        run = [y for y in range(0, 100) if img.getpixel((x, y)) != (255, 255, 255)]
        return round(len(run) / 2 / c.zoom)
    seen = [out()]
    for by in (12, 8, 40, -10, -10, -40, 5):
        c.wheel(300, 300, by * c.zoom)
        c.wait(100)
        seen.append(out())
    assert seen == [pytest.approx(v, abs=1) for v in (0, 12, 20, 31, 21, 11, 0, 5)]


def test_the_message_answered_never_covers_itself(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 1500)
    seen = []
    for by in [600, -300, 40, 40, 700, -90, 250, 250, 33, 33, 33, 33, 33, 33] * 2:
        c.wheel(300, 300, by * c.zoom)
        p = c.probe()
        # The odd rows are answers.
        seen.append(p["asked"] is None or (p["first"] + p["place"][1][0]) % 2 == 1)
    assert seen == [True] * 28


def test_the_message_answered_moves_in_the_same_frame_as_the_text(chat):
    c = chat(session(user("a question"), say("\n\n".join(f"part {i}" for i in range(80))), done()))
    c.wait(500)
    c.wheel(300, 300, 400)
    c.wheel(300, 300, -200)
    path = c.dir / "frame.png"

    def look(img):
        """Where the line ends and the tops of the texts below it, in shot pixels."""
        img = img.convert("RGB")
        edge = next(y for y in range(200) if img.getpixel((round(350 * c.zoom) * 2, y)) == (255, 255, 255))
        ink = {y for y in range(150, 1000) if any(img.getpixel((x, y)) != (255, 255, 255) for x in range(round(24 * c.zoom) * 2, round(40 * c.zoom) * 2))}
        return edge, [y for y in ink if y - 1 not in ink]
    was, moved = look(c.shot()), []
    for by in (5, 7.3, 6.4, 9, -5, -7.3, -6.4):
        c.step("wheel", 300, 300, by * c.zoom, str(path))
        now = look(Image.open(path))
        # As much as the edge moved, or a pixel off by rounding, the texts did.
        moved.append(any({y + now[0] - was[0] + off for y in was[1] if 300 < y < 800} <= set(now[1]) for off in (-1, 0, 1)) and now[0] != was[0])
        was = now
        c.wait(100)
    assert moved == [True] * 7


def test_after_a_message_of_ones_own_the_answer_is_followed_until_the_message_is_at_the_top(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    mine = c.probe()["rows"]
    c.append(user("my next question"))
    c.wait(500)
    assert at_end(c.probe())
    c.append(say("a short start"))
    c.wait(500)
    assert (at_end(c.probe()), new_badge(c)) == (True, None)
    c.append(say("a long answer " * 400))
    c.wait(1000)
    p = c.probe()
    assert (p["first"] + p["place"][1][0], p["place"][1][1] < 0.05, new_badge(c) is not None) == (mine, True, True)


@pytest.mark.parametrize("how", ["sent", "opened", "landed"])
def test_an_answer_isnt_followed_with_the_message_it_is_to_out_of_view(chat, how):
    start = [r for i in range(30) for r in say(f"text {i} " * 60)]
    c = chat(session(start, done(), user("go") + say("on it " * 900) if how == "opened" else []), pane="p1", terminal="t1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    if how == "sent":
        c.type("go")
        c.keys("enter")
        c.wait(200)
    if how != "opened": c.append(user("go") + say("on it " * 900))
    c.wait(600)
    seen = []
    # Out above, from the very end and a little over it, then out below.
    for dy in (-9000, 30, 5000):
        c.wheel(300, 300, dy)
        c.wait(500)
        was = c.probe()["scroll"]["y"]
        for i in range(3):
            c.append(tools("Bash") + say(f"a step {i} " * 60))
            c.wait(300)
        seen.append(round(c.probe()["scroll"]["y"] - was))
    assert seen == [0, 0, 0]


@pytest.mark.parametrize("before", [0, 60])
def test_a_message_there_as_the_chat_opens_is_followed_to_the_top_too(chat, before):
    # Claude started with a task: the chat opens on it.
    old = [r for i in range(before) for r in say(f"text {i} " * 60)] + (done() if before else [])
    c = chat(session(old, user("claude"), say("What to do?"), done(), user("my task")), pane="p1", terminal="t1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    mine = c.probe()["rows"] - 1
    seen = []
    for i in range(24):
        c.append(tools("Bash") + say(f"a step {i}"))
        c.wait(200)
        p = c.probe()
        seen.append((at_end(p), p["first"] + p["place"][1][0]))
    # At the end until the message is at the top, and there it stays.
    ends = [end for end, _row in seen]
    assert (ends, ends[0], p["first"] + p["place"][1][0], p["place"][1][1] < 0.05, new_badge(c) is not None) == (sorted(ends, reverse=True), True, mine, True, True)


@pytest.mark.parametrize("behind", [False, True])
def test_an_answer_come_whole_with_the_end_of_its_turn_is_followed(chat, behind):
    old = [r for i in range(20) for r in say(f"text {i} " * 60)] + done()
    c = chat(session(old, user("my task"), tools("Bash"), say("on it")), pane="p1", terminal="t1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    mine = c.probe()["rows"] - 3
    if behind:
        c.step("state", "focused", {"pane": "p2", "tab": "b"})
        c.step("hide")
    c.append(tools("Bash") + say("the answer " * 900) + done())
    c.wait(700)
    if behind:
        c.step("state", "focused", {"pane": "p1", "tab": "a"})
        c.step("show")
    c.wait(700)
    p = c.probe()
    assert (p["first"] + p["place"][1][0], p["place"][1][1] < 0.05, new_badge(c) is not None) == (mine, True, True)


@pytest.mark.parametrize("scale", [1, 1.2])
def test_the_message_stops_at_the_top_in_a_long_session_too(chat, scale):
    # Each new row takes one off the top of those drawn.
    c = chat(session(*[say(f"answer {i} " * 60) for i in range(500)], done()))
    c.wait(500)
    c.step("zoom", scale)
    c.wait(500)
    c.append(user("my next question"))
    c.wait(500)
    for i in range(40):
        c.append(say(f"a short line {i}"))
        c.wait(150)
    c.wait(500)
    p = c.probe()
    row, share = p["place"][1][:2]
    assert (p["first"] + row, share < 0.05) == (500, True)


def test_back_at_the_end_the_answer_is_followed_again_until_the_message_is_at_the_top(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    mine = c.probe()["rows"]
    c.append(user("my next question"))
    c.append(say("a short start"))
    c.wait(800)
    c.wheel(300, 300, 400)
    c.wheel(300, 300, -2000)
    c.wait(500)
    c.append(say("a long answer " * 400))
    c.wait(1000)
    p = c.probe()
    assert (p["first"] + p["place"][1][0], p["place"][1][1] < 0.05, new_badge(c) is not None) == (mine, True, True)


@pytest.mark.parametrize("way, left", [("down", 0), ("up", 3)])
def test_a_hair_off_the_end_the_answer_is_followed_only_if_scrolled_down_to_there(chat, way, left):
    c = chat(session(long(), done()))
    c.wait(500)
    c.append(user("my next question") + say("a short start"))
    c.wait(800)
    off = lambda p: round(p["c"] - p["y"] - p["h"])
    if way == "down": c.wheel(300, 300, 400)
    c.wait(500)
    c.wheel(300, 300, 3 * c.zoom if way == "up" else -(off(c.probe()["scroll"]) - 3) * c.zoom)
    c.wait(500)
    was = c.probe()["scroll"]
    assert off(was) == left
    c.append(say("two\n\nmore\n\nlines"))
    c.wait(1000)
    now = c.probe()["scroll"]
    assert (now["c"] > was["c"] + 20, off(now) == 0) == (True, way == "down")


@pytest.mark.parametrize("last", ["| a | b |\n|---|---|\n" + "| x | y |\n" * 40, "```\n" + "code line\n" * 50 + "```"])
def test_an_answer_right_under_the_view_counts(chat, last):
    c = chat(session(long(), user("q"), say(last), done()))
    c.wait(800)
    c.append(say("a new answer " * 300) + done())
    c.wait(500)
    assert c.probe()["nexts"] == "1 reply"


def test_next_scrolls_through_a_page_and_follows_from_the_end(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    at = c.probe()["scroll"]
    c.append(say("a new answer " * 600))
    c.wait(1000)
    b = new_badge(c)
    c.step("click", (b[0] + b[2]) // 2, (b[1] + b[3]) // 2, 1)
    ys = [c.probe()["scroll"]["y"] for _ in range(8)]
    c.wait(500)
    end = c.probe()["scroll"]["y"]
    assert (round(end - at["y"]), ys, len({y for y in ys if at["y"] < y < end}) > 2) == (round(at["h"] * 0.9), sorted(ys), True)
    # The wheel takes over.
    c.step("click", (b[0] + b[2]) // 2, (b[1] + b[3]) // 2, 1)
    c.wheel(300, 300, 50)
    y = c.probe()["scroll"]["y"]
    c.wait(500)
    assert c.probe()["scroll"]["y"] == y
    for _ in range(4):
        c.click((b[0] + b[2]) // 2, (b[1] + b[3]) // 2)
    c.wait(700)
    assert (at_end(c.probe()), c.probe()["stick"], new_badge(c)) == (True, True, None)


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
    assert abs(end["y"] - up["y"] - end["h"] * 0.9) < 1
    c.keys("pagedown")
    c.wait(400)
    assert round(c.probe()["scroll"]["y"]) == round(end["y"])
    c.keys("pageup pageup pageup")
    c.wait(400)
    c.keys("ctrl-end")
    c.wait(400)
    assert at_end(c.probe())


@pytest.mark.parametrize("key, way", [("pageup", -1), ("pagedown", 1)])
def test_a_page_passes_by_as_it_is_turned(chat, key, way):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 3000)
    c.wait(500)
    was = c.probe()["scroll"]
    c.step("keys", key)
    ys = [c.probe()["scroll"]["y"] for _ in range(8)]
    c.wait(500)
    y = c.probe()["scroll"]["y"]
    between = {at for at in ys if min(was["y"], y) < at < max(was["y"], y)}
    assert (abs(y - was["y"] - way * was["h"] * 0.9) < 1, ys[::way], len(between) > 2) == (True, sorted(ys), True)


def test_a_page_up_from_the_end_is_never_taken_back(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    end = c.probe()["scroll"]
    # At any moment of the check whether the reader has come to the end.
    for i in range(6):
        c.wheel(300, 300, -50)
        c.wait(25 * i + 1)
        c.step("keys", "pageup")
        c.wait(900)
        up = c.probe()
        assert (up["stick"], abs(end["y"] - up["scroll"]["y"] - end["h"] * 0.9) < 1) == (False, True)
        c.step("keys", "pagedown")
        c.wait(900)
        assert (c.probe()["stick"], at_end(c.probe())) == (True, True)
    # There already, it goes on following.
    c.step("keys", "pagedown")
    c.append(say("more " * 300))
    c.wait(800)
    assert (c.probe()["unseen"], round(c.probe()["scroll"]["y"])) == (True, round(end["y"]))


def test_a_page_down_to_the_end_keeps_to_it_however_busy_the_app(chat):
    c = chat(session(long(), done()))
    c.wait(500)
    c.step("keys", "pageup")
    c.wait(900)
    c.stall(0.8, "keys", "pagedown")
    c.wait(900)
    assert (c.probe()["stick"], at_end(c.probe())) == (True, True)


def test_pages_turned_one_after_another_far_up_a_long_chat_add_up(chat):
    c = chat(session(*[user(f"ask {i}") + say(f"answer {i} " * 60) + done() for i in range(400)]))
    c.wait(500)
    # Close to where the rows drawn begin.
    while c.probe()["scroll"]["y"] > 9000: c.wheel(300, 300, 3000)
    c.wait(800)
    before = c.probe()
    for _ in range(24):
        c.step("keys", "pageup")
        c.wait(100)
    c.wait(900)
    after = c.probe()
    # All the turns are of one height.
    at = lambda p: p["first"] + p["place"][1][0] + p["place"][1][1]
    turn = after["scroll"]["c"] / ((after["until"] or after["rows"]) - after["first"]) * 2
    assert (after["first"] < before["first"], abs((at(before) - at(after)) / 2 * turn - 24 * 0.9 * before["scroll"]["h"]) < turn) == (True, True)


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


@pytest.mark.parametrize("anew", [[], [1]], ids=["", "anew"])
@pytest.mark.parametrize("frames", [None, 0, 1, 2, 4, 8])
def test_a_long_message_of_ones_own_stops_at_the_top_when_the_window_draws_nothing_for_a_while(chat, frames, anew):
    c = chat(session(*[say(f"answer {i} " * 60) for i in range(500)], done()), pane="p1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(800)
    if frames is not None: c.step("hide")
    c.append(user("my long question\n" * 60))
    for _ in range(200):
        if c.probe()["rows"] == 501: break
    if frames:
        c.step("show")
        for _ in range(frames - 1): c.wait(16)
        c.step("hide")
    # With nothing to draw the harness runs ahead of the clock the mod reads.
    shown = time.time() + 0.8
    while time.time() < shown: c.wait(16)
    c.step("show", *anew)
    c.wait(1000)
    p = c.probe()
    assert (p["first"] + p["place"][1][0], round(p["place"][1][1], 1)) == (500, 0)


@pytest.mark.parametrize("key, way", [("pageup", -1), ("pagedown", 1)])
def test_a_page_is_turned_when_the_window_draws_nothing_for_a_while(chat, key, way):
    c = chat(session(*[say(f"answer {i} " * 60) for i in range(500)], done()), pane="p1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 5000)
    c.wait(500)
    was = c.probe()["scroll"]
    c.step("keys", key, "hide")
    shown = time.time() + 0.8
    while time.time() < shown: c.wait(16)
    c.step("show")
    c.wait(800)
    assert abs(c.probe()["scroll"]["y"] - was["y"] - way * was["h"] * 0.9) < 1


@pytest.mark.parametrize("by", ["chat", "terminal"])
def test_a_message_sent_a_little_over_the_end_is_followed_once_scrolled_to(chat, by):
    c = chat(session([r for i in range(30) for r in say(f"text {i} " * 60)], done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 60)
    if by == "chat":
        c.type("go")
        c.keys("enter")
        c.wait(200)
    mine = c.probe()["rows"]
    c.append(user("go"))
    c.wait(500)
    c.wheel(300, 300, -500)
    c.wait(500)
    c.append(say("first"))
    c.wait(500)
    p = c.probe()["scroll"]
    assert round(p["c"] - p["y"] - p["h"]) == 0
    for i in range(12):
        c.append(say(f"answer {i} " * 60))
        c.wait(200)
    c.wait(500)
    p = c.probe()
    assert (p["first"] + p["place"][1][0], p["place"][1][1] < 0.05, new_badge(c) is not None) == (mine, True, True)


def shown(c):
    """Text lines on screen over the input."""
    img = c.shot()
    return len(ink(img, (0, 0, img.width // 2, img.height // 2 - 120)))


@pytest.mark.parametrize("w", [1400, 500])
def test_opened_at_another_width_it_is_where_it_was_read(chat, tmp_path, w):
    c = reading_at_pink(chat, tmp_path, (700, 900))
    c.restart(w, 900)
    y = pink(c)
    assert (y is not None and abs(y - 20) <= 12, shown(c) > 5) == (True, True), y


def test_no_void_over_the_rows_after_a_wider_window(chat, tmp_path):
    c = reading_at_pink(chat, tmp_path, (600, 900))
    c.restart()
    c.resize(1400, 900)
    kept = pink(c)
    c.wheel(300, 300, 100000)
    assert (kept is not None and abs(kept - 20) <= 12, shown(c) > 5) == (True, True), kept


PINK = (255, 0, 255)


def pink(c):
    """Where the pink image shows: its top, or None."""
    img = c.shot()
    px = img.load()
    return next((y // 2 for y in range(0, img.height, 2) if sum(px[x, y] == PINK for x in range(0, img.width, 8)) > 8), None)


def reading_at_pink(chat, tmp_path, size, edits=False):
    """A long chat scrolled up to a pink image a little under the top of the window."""
    code = lambda i: edit("/home/someone/proj/a.py", [f"+    line {k} " + "wraps at one width and not at another " * 3 for k in range(8)]) if edits else []
    f = tmp_path / "pink.png"
    Image.new("RGB", (400, 100), PINK).save(f)
    # No message of one's own above, which would lie over the image.
    talk = [say(f"question {i} " * 12) + say(f"text {i} " * 150 + (f"\n\n![]({f})\n\n" + "after " * 200 if i == 20 else "")) + code(i) for i in range(40)]
    c = chat(session(*talk, done()), size=size)
    c.wait(1000)
    for _ in range(200):
        y = pink(c)
        if y: break  # 0 is an image cut by the top
        c.wheel(300, 300, 400)
    c.wheel(300, 300, 20 - y)
    c.wait(400)
    return c


@pytest.mark.parametrize("size", [(700, 900), (1300, 900)])
def test_zooming_keeps_what_is_read_in_place(chat, tmp_path, size):
    c = reading_at_pink(chat, tmp_path, size)
    seen = [pink(c)]
    for scale in (1.1, 1.2, 1.3, 1.2, 1.1, 1, 0.9, 1):
        # The very next frame, then once all has settled.
        c.step("zoom", scale)
        seen.append(pink(c))
        c.wait(400)
        seen.append(pink(c))
    assert [y for y in seen if y is None or abs(y - 20) > 12] == [], seen


@pytest.mark.parametrize("size", [(700, 900), (1000, 900)])
def test_zooming_among_edits_keeps_what_is_read_in_place(chat, tmp_path, size):
    c = reading_at_pink(chat, tmp_path, size, edits=True)
    c.step("zoom", 1)
    c.wait(400)
    at, seen = c.probe()["scroll"]["y"], [pink(c)]
    for scale in (1.1, 1, 0.9, 1, 1.3, 1):
        c.step("zoom", scale)
        seen.append(pink(c))
        c.wait(400)
        seen.append(pink(c))
    assert ([y for y in seen if y is None or abs(y - 20) > 12], abs(c.probe()["scroll"]["y"] - at) <= 1) == ([], True), seen


@pytest.mark.parametrize("scale", [1.3, 1.1, 0.9])
def test_zooming_after_a_message_of_ones_own_still_follows_the_answer(chat, scale):
    c = chat(session(long(), done()))
    c.wait(500)
    c.append(user("my next question"))
    c.wait(500)
    c.append(say("a short start"))
    c.wait(500)
    c.step("zoom", scale)
    c.wait(500)
    c.append(say("a bit more"))
    c.wait(500)
    p = c.probe()
    assert (at_end(p), p["unseen"]) == (True, False), p["scroll"]


def test_a_window_frozen_as_an_answer_comes_never_drops_to_the_top(chat):
    c = chat(session(*[say(f"text {i} " * 60) for i in range(60)], done()))
    c.wait(500)
    c.append(user("my next question"))
    c.wait(500)
    c.append(say("a short start"))
    c.wait(500)
    c.step("freeze", True)
    c.append(say("a long answer " * 500) + done())
    c.wait(1000)
    c.step("freeze", False)
    c.wait(500)
    p = c.probe()
    assert (p["place"][1][0], p["place"][1][1] < 0.05) == (60, True)


def test_a_new_width_still_follows_the_answer_over_tall_edits(chat):
    tall = [r for i in range(12) for r in edit(f"/home/someone/proj/f{i}.py", [f"+{'some long words of code ' * 9}"] * 30) + say(f"text {i} " * 60)]
    c = chat(session(tall, done()), size=(1000, 700))
    c.wait(500)
    c.append(user("my next question"))
    c.wait(500)
    c.append(say("a short start"))
    c.wait(500)
    seen = []
    # Dragged at several paces: the chat looks where its end is between any two frames.
    for by in (60, 45, 52, 7):
        for widths in (range(1000, 470, -by), range(480, 1010, by)):
            for w in widths: c.step("resize", w, 700)
            c.wait(600)
            p = c.probe()
            seen.append((at_end(p), p["unseen"]))
    assert seen == [(True, False)] * 8


def test_a_new_width_keeps_what_is_read_in_place(chat, tmp_path):
    c = reading_at_pink(chat, tmp_path, (1000, 900))
    seen = [pink(c)]
    for w in (800, 600, 500, 700, 1000):
        c.resize(w, 900)
        seen.append(pink(c))
    assert [y for y in seen if y is None or abs(y - 20) > 12] == [], seen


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


def test_a_swipe_sideways_leaves_the_chat_where_it_is(chat):
    c = chat(session(long(), done()))
    c.wheel(300, 300, 600)
    c.wait(500)
    y = c.probe()["scroll"]["y"]
    for dx in (80, -80):
        c.step("swipe", 300, 300, dx)
        c.wait(300)
        assert c.probe()["scroll"]["y"] == y


@pytest.mark.parametrize("turns", [30, 400])
@pytest.mark.parametrize("typed", ["", "a draft"])
def test_ctrl_home_goes_to_the_very_top_and_ctrl_end_back(chat, turns, typed):
    c = chat(session(long(turns), done()))
    c.wait(500)
    if typed: c.type(typed)
    c.keys("ctrl-home")
    c.wait(800)
    top = c.probe()
    c.append(say("more"))
    c.wait(500)
    stays = c.probe()
    c.keys("ctrl-end")
    c.wait(800)
    assert [(p["first"], p["scroll"]["y"]) for p in (top, stays)] == [(0, 0)] * 2
    p = c.probe()
    assert (at_end(p), p["input"]) == (True, typed)
