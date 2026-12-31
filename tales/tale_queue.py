"""Taking queued messages back: ../FEATURES.md 51."""
import json
import shutil

import pytest
from PIL import Image
from conftest import MOD
from records import *
from tale_input import PANE
from tale_scroll import at_end, new_badge

LONG = "\n".join(f"line {i}" for i in range(14))


def working(chat, **props):
    c = chat(session(user("go"), say("on it")), pane="p1", terminal="t1", **props)
    c.step("state", "panes", [{**PANE, "status": "working"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    return c


def send(c, *texts):
    for text in texts:
        c.type(text)
        c.keys("enter")
        c.wait(200)
        c.append(queue("enqueue", text))
        c.wait(500)
    c.ran.clear()


def keys(c): return [a["keys"] for name, a in c.ran if name == "terminal.send_key"]


def ends(c, act):
    """How far below the view the chat ends, each time it was on another place or height since `act`."""
    logs = c.home / "cache/chat/moves"
    def views(): return [e[2] for f in sorted(logs.glob("*.jsonl")) for e in map(json.loads, f.read_text().splitlines()) if e[1] == "view"]
    c.wait(1500)
    n = len(views())
    act()
    c.wait(2500)
    return [(round(v["c"] - v["y"] - v["h"]), v["rows"], v["pending"]) for v in views()[n:]]


@pytest.mark.parametrize("over", [False, True], ids=["same", "taken over"])
def test_a_waiting_message_stays_where_it_is_as_the_answer_grows_over_it(chat, over):
    c = working(chat)
    c.append([r for i in range(20) for r in say(f"text {i} " * 60)])
    c.wait(500)
    c.keys("ctrl-end")
    sent = ends(c, lambda: send(c, "is it usable by others?"))
    if over: c.step("copy")
    came = ends(c, lambda: c.append(say("Before that I check what a stranger sees. " * 4) + tools("Bash", "Bash", "Bash")))
    assert ({v[0] for v in sent}, {v[0] for v in came}, came[-1][1:]) == ({0}, {0}, (24, 1))


@pytest.mark.parametrize("back", [False, True], ids=["at the end", "come back to it"])
@pytest.mark.parametrize("together", [False, True], ids=["waiting", "landing"])
def test_an_answer_is_followed_until_a_message_that_waited_under_other_rows_is_at_the_top(chat, together, back):
    c = working(chat)
    c.append([r for i in range(20) for r in say(f"text {i} " * 60)])
    c.wait(500)
    c.keys("ctrl-end")
    send(c, "is it usable by others?")
    over, landed = say("Before that I check what a stranger sees. " * 30) + tools("Bash", "Read"), queued("is it usable by others?")
    if together: c.append(over + landed)
    else:
        c.append(over)
        c.wait(500)
        c.append(landed)
    c.wait(500)
    mine = c.probe()["rows"] - 1
    if back:
        c.wheel(300, 300, 100)
        c.wheel(300, 300, -2000)
        c.wait(500)
    c.append(say("a short start"))
    c.wait(500)
    short = at_end(c.probe())
    c.append(say("a long answer " * 400))
    c.wait(1000)
    p = c.probe()
    assert (short, p["first"] + p["place"][1][0], p["place"][1][1] < 0.05) == (True, mine, True)


def test_up_takes_all_queued_messages_back(chat):
    c = working(chat)
    send(c, "one", "two words")
    c.keys("up")
    asked = keys(c)
    c.append(queue("popAll", "one", "two words"))
    c.wait(500)
    p = c.probe()
    # Claude's own prompt, which got them, is emptied.
    assert (asked, p["input"], p["sel"], p["pending"], set(keys(c)[1:])) == (["up"], "one\ntwo words", {"start": 13, "end": 13}, [], {"ctrl-u"})


def test_what_is_typed_stays_after_the_messages_with_its_cursor(chat):
    c = working(chat)
    send(c, "one")
    c.type("mine")
    c.keys("left up")
    c.append(queue("popAll", "one"))
    c.wait(500)
    p = c.probe()
    assert (p["input"], p["sel"]) == ("one\nmine", {"start": 7, "end": 7})


def test_up_below_the_first_line_only_moves_the_cursor(chat):
    c = working(chat)
    send(c, "one")
    c.type("a")
    c.keys("shift-enter")
    c.type("b")
    c.keys("up")
    moved = keys(c), c.probe()["sel"]
    c.keys("up")
    assert (moved, keys(c)) == (([], {"start": 1, "end": 1}), ["up"])


def test_up_with_nothing_queued_is_not_claudes(chat):
    c = working(chat)
    c.type("/model")  # Claude runs it at once and keeps no record
    c.keys("enter")
    c.wait(500)
    c.ran.clear()
    c.keys("up")
    assert (keys(c), c.probe()["pending"]) == ([], ["/model"])


def test_a_message_taken_in_before_up_got_there_leaves_claudes_prompt_empty(chat):
    c = working(chat)
    send(c, "one")
    c.keys("up")
    c.append(queued("one"))
    c.wait(3500)
    p = c.probe()
    assert (keys(c), p["input"], p["pending"]) == (["up", "down"], "", [])


def test_a_message_sent_again_is_not_taken_for_a_queued_one(chat):
    c = working(chat)
    send(c, "one")
    c.append(queued("one"))
    c.wait(500)
    c.type("one")
    c.keys("enter")
    c.wait(300)
    c.ran.clear()
    c.keys("up")
    assert (keys(c), c.probe()["pending"]) == ([], ["one"])


def test_the_messages_are_back_as_soon_as_claudes_prompt_shows_them(chat):
    c = working(chat)
    send(c, "one", "two words")
    rule = "─" * 60
    c.step("screen", "t1", [rule, "❯ one", "  two words", rule])
    c.keys("up")
    c.wait(100)
    p = c.probe()
    # The transcript tells of it later, when the same words may be on their way again.
    c.keys("enter")
    c.append(queue("popAll", "one", "two words"))
    c.wait(500)
    q = c.probe()
    assert (p["input"], p["pending"], q["input"], q["pending"]) == ("one\ntwo words", [], "", ["one\ntwo words"])


def test_a_long_message_folded_in_claudes_prompt_comes_back_whole(chat):
    c = working(chat)
    c.type("a (b) [c]")
    c.keys("shift-enter")
    c.type("d")
    c.keys("enter")
    c.wait(300)
    c.append(queue("enqueue", "a (b) [c]\nd"))
    send(c, "two")
    rule = "─" * 60
    c.step("screen", "t1", [rule, "❯ [Pasted text #1 +1 lines]", "  two", rule])
    c.keys("up")
    c.wait(100)
    assert c.probe()["input"] == "a (b) [c]\nd\ntwo"


def test_up_and_down_move_the_cursor_with_nothing_queued(chat):
    c = working(chat)
    c.type("ab")
    c.keys("shift-enter")
    c.type("cd")
    c.ran.clear()
    c.keys("up")
    up = c.probe()["sel"]
    c.keys("up down")
    assert (up, c.probe()["sel"], c.ran) == ({"start": 2, "end": 2}, {"start": 5, "end": 5}, [])


def test_enter_waits_for_the_messages_to_be_back(chat):
    c = working(chat)
    send(c, "one")
    c.type("mine")
    c.keys("up enter")
    kept = c.probe()["input"]
    c.append(queue("popAll", "one"))
    c.wait(500)
    c.keys("enter")
    assert (kept, c.probe()["pending"]) == ("mine", ["one\nmine"])


def unreachable(c):
    """The terminal takes nothing till the returned file is there; then what is sent is in the returned list."""
    route, log = c.dir / "route", c.dir / "taken"
    (c.dir / "bin/hc").write_text(f"""#!/bin/sh
[ -e {route} ] || {{ echo '{{"error":{{"message":"no route"}}}}' >&2; exit 1; }}
[ "$1" != send ] || echo "$*" >> {log}
""")
    return route, lambda: log.read_text().splitlines() if log.exists() else []


def test_a_message_waits_as_long_as_it_takes_to_be_sent_and_what_is_typed_stays(chat):
    c = working(chat)
    route, taken = unreachable(c)
    c.type("one")
    c.keys("enter")
    c.type("two")
    c.keys("enter")
    c.type("a new thought")
    c.wait(4000)
    was = c.probe()
    route.touch()
    c.wait(4000)
    p = c.probe()
    assert (was["input"], was["pending"], p["input"], p["pending"], taken()) == \
        ("a new thought", ["one", "two"], "a new thought", ["one", "two"], ["send t1 one", "send t1 two"])


def test_up_takes_back_a_message_not_sent_yet(chat):
    c = working(chat)
    route, taken = unreachable(c)
    c.type("one more thing")
    c.keys("enter")
    c.type("a new thought")
    c.ran.clear()
    c.keys("up")
    c.wait(300)
    p = c.probe()
    route.touch()
    c.wait(4000)
    assert (p["input"], p["pending"], keys(c), taken()) == ("one more thing\na new thought", [], [], [])


def test_a_message_not_sent_yet_goes_on_being_sent_after_a_restart(chat):
    c = working(chat)
    route, taken = unreachable(c)
    c.type("one more thing")
    c.keys("enter")
    c.restart()
    was = c.probe()
    route.touch()
    c.wait(4000)
    c.restart()
    c.wait(4000)
    assert (was["input"], was["pending"], taken()) == ("", ["one more thing"], ["send t1 one more thing"])


def test_a_message_that_went_though_the_answer_was_lost_is_not_sent_again(chat):
    c = working(chat)
    route, taken = unreachable(c)
    route.touch()
    (c.dir / "bin/hc").write_text((c.dir / "bin/hc").read_text() + "exit 1\n")
    c.type("one more thing")
    c.keys("enter")
    c.append(queue("enqueue", "one more thing"))
    c.wait(7000)
    assert (taken(), c.probe()["pending"], c.probe()["input"]) == (["send t1 one more thing"], ["one more thing"], "")


def test_a_message_that_went_holds_no_other_though_its_sending_never_ends(chat, tmp_path):
    hung = tmp_path / "hung"
    shutil.copytree(MOD, hung, symlinks=True)
    # The harness waits for a command to end.
    before, after = (hung / "main.js").read_text().split("  sendText(t, m) {")
    (hung / "main.js").write_text(before + "  sendText(t, m) { if (m.text === 'one') return new Promise(() => {});" + after)
    c = working(chat, mod=hung)
    route, sent = unreachable(c)
    route.touch()
    for text in "one", "two":
        c.type(text)
        c.keys("enter")
    c.wait(1000)
    before = sent(), c.probe()["pending"]
    c.append(queue("enqueue", "one"))
    c.wait(1500)
    assert (before, sent(), c.probe()["pending"]) == (([], ["one", "two"]), ["send t1 two"], ["one", "two"])


def test_a_message_goes_only_once_claude_has_its_prompt_back(chat):
    c = working(chat)
    route, sent = unreachable(c)
    route.touch()
    rule = "─" * 40
    c.step("screen", "t1", ["an answer", rule, "  Showing detailed transcript · ctrl+o to toggle · ? for shortcuts"])
    c.ran.clear()
    c.type("one")
    c.keys("enter")
    c.wait(500)
    before = keys(c), sent(), c.probe()["pending"]
    c.step("screen", "t1", ["an answer", rule, "❯ ", rule])
    c.wait(500)
    assert (before, keys(c), sent()) == ((["ctrl-o"], [], ["one"]), ["ctrl-o"], ["send t1 one"])


def test_a_message_waiting_out_of_view_is_told_of(chat):
    c = working(chat)
    c.append([r for i in range(20) for r in say(f"text {i} " * 60)])
    c.wait(500)
    c.keys("ctrl-end")
    c.type("one")
    c.keys("enter")
    c.wait(500)
    seen = [new_badge(c) is not None]
    c.wheel(300, 300, 1500)
    c.wait(500)
    seen.append((new_badge(c) is not None, c.probe()["nexts"]))
    c.wheel(300, 300, -5000)
    c.wait(500)
    seen.append(new_badge(c) is not None)
    assert seen == [False, (True, "1 pending"), False]


def test_a_long_message_comes_back_as_it_was_typed(chat):
    c = working(chat)
    for i, line in enumerate(LONG.split("\n")):
        if i: c.keys("shift-enter")
        c.type(line)
    c.keys("enter")
    c.wait(300)
    c.append(queue("enqueue", f'<pasted_content id="4b47">\n{LONG}\n</pasted_content id="4b47">'))
    c.wait(500)
    c.keys("up")
    c.append(queue("popAll", f'<pasted_content id="4b47">\n{LONG}\n</pasted_content id="4b47">'))
    c.wait(500)
    assert c.probe()["input"] == LONG


def test_images_come_back_with_their_messages_and_are_sent_again(chat, tmp_path):
    c = working(chat)
    files = []
    for name in "pink", "blue":
        files.append(tmp_path / f"{name}.png")
        Image.new("RGB", (60, 60), name).save(files[-1])
        c.type(name[0])
        c.drop(350, 100, files[-1])
        c.keys("enter")
        c.wait(1000)
        c.append(queue("enqueue", f"{name[0]} [Image #1]"))
        c.wait(500)
    c.keys("up")
    c.append(queue("popAll", "p [Image #1]", "b [Image #2]"))
    c.wait(500)
    p = c.probe()
    c.ran.clear()
    c.keys("enter")
    c.wait(1500)
    sent = [a["text"] for name, a in c.ran if name == "terminal.paste"]
    assert (p["input"], p["labels"], [t.strip() for t in sent if t.strip()]) == (
        "p [Image 1] \nb [Image 2] ", ["pink.png", "blue.png"], ["p", str(files[0]), "b", str(files[1])])


def test_the_messages_are_not_given_back_twice(chat):
    c = working(chat)
    send(c, "one")
    c.keys("up")
    c.append(queue("popAll", "one"))
    c.wait(500)
    c.keys("ctrl-a backspace")
    c.wait(300)
    c.restart()
    assert c.probe()["input"] == ""


def test_a_message_sent_scrolled_up_counts_at_once(chat):
    c = working(chat)
    c.append([r for i in range(20) for r in say(f"text {i} " * 60)])
    c.wait(500)
    c.wheel(300, 300, 1000)
    c.wait(300)
    seen = [c.probe()["nexts"]]
    c.type("one")
    c.step("keys", "enter")
    seen.append(c.probe()["nexts"])
    c.append(queue("enqueue", "one"))
    c.wait(500)
    seen.append(c.probe()["nexts"])
    c.append(user("one"))
    c.wait(500)
    seen.append(c.probe()["nexts"])
    assert seen == ["", "1 pending", "1 pending", "1 mine"]


def test_a_message_sent_at_the_end_never_shakes_the_chat(chat):
    c = chat(session([r for i in range(20) for r in user(f"question {i}") + say(f"text {i} " * 60)], done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    ys = [c.probe()["scroll"]["y"]]

    def watch(frames):
        for _ in range(frames):
            c.wait(16)
            ys.append(c.probe()["scroll"]["y"])

    c.type("hello")
    c.step("keys", "enter")
    watch(8)
    c.append(user("hello"))
    watch(20)
    c.step("state", "panes", [{**PANE, "status": "working"}])
    watch(10)
    assert ys == sorted(ys)


@pytest.mark.parametrize("prompt, pressed", [("", 1), ("a draft", 0)])
def test_a_message_isnt_held_for_a_draft_taken_from_claudes_prompt(chat, prompt, pressed):
    c = working(chat)
    rule = "─" * 60
    c.step("screen", "t1", [rule, f"❯ {prompt}", rule])
    c.type("hi")
    c.ran.clear()
    c.keys("enter")
    c.wait(200)
    # Keys emptied the prompt, but hc may still count a draft there; a real one is left alone.
    assert (keys(c).count("ctrl-u"), c.probe()["pending"]) == (pressed, ["hi"])
