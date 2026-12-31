"""Messages of other sessions: `hc send` types them at Claude's prompt, Claude's own SendMessage has them recorded."""
import json

import pytest

from conftest import boxes, far
from records import done, queued, say, tools, user

PANE = {"pane": "p1", "tab": "a", "terminal": "t1", "view": "chat", "status": "idle", "app": "claude-code"}
SPEED = {"pane": "p2", "tab": "b", "terminal": "t67", "view": "chat", "status": "idle", "app": "claude-code", "title": "✳ Autopilot: cheaper battles"}


GREY, BLUE = (243, 243, 243), (228, 236, 249)


def hc(text, sender="t67"): return f'<hc from="{sender}">{text}</hc>'
def pasted(text): return f'\n\n<pasted_content id="3809">\n{text}\n</pasted_content id="3809">'
def peer(text, name=' from-name="Fix the parser"', tag="cross-session-message"):
    return [{"type": "user", "isMeta": True, "origin": {"kind": "peer"}, "message": {"role": "user", "content":
             f'Another Claude session sent a message:\n<{tag} from="uds:/run/1.sock"{name} from-mode="prompting">\n{text}\n</{tag}>\n\nThis came from another Claude session.'}}]
def taken(text): return [{"type": "attachment", "attachment": {"type": "queued_command", "prompt": text, "origin": {"kind": "peer"}}}]


def spaces(c, name, named=True):
    c.step("state", "spaces", [{"id": "s", "name": "proj", "tabs": [{"id": "a", "name": "1", "named": False}, {"id": "b", "name": name, "named": named}]}])


@pytest.mark.parametrize("sent, name", [
    (user(hc("the engine is merged")), "t67"),
    (user(pasted(hc("the engine is merged"))), "t67"),
    (queued(hc("the engine is merged")), "t67"),
    (user(hc("the engine is merged", "t5 review")), "review"),
    (peer("the engine is merged"), "Fix the parser"),
    (peer("the engine is merged", ""), "another session"),
    (taken('<cross-session-message from="uds:/run/1.sock" from-name="Fix the parser">\nthe engine is merged\n</cross-session-message>'), "Fix the parser"),
], ids=["typed", "pasted", "queued", "named", "recorded", "nameless", "taken"])
def test_a_message_of_another_session_is_told_by_its_sender(chat, sent, name):
    c = chat(user("go on") + say("going") + sent + say("good"))
    p = c.probe()
    assert (p["senders"], p["rows"]) == ([name], 4)
    # On the left, in grey: one's own are on the right, bluish.
    img = c.shot()
    [theirs], [mine] = [boxes(img, [color], share=0.05, tol=1) for color in (GREY, BLUE)]
    assert (theirs[0] < 100, mine[2] > 600) == (True, True)


def test_one_quoting_another_session_says_it_oneself(chat):
    c = chat(user("look what came: " + hc("the engine is merged")) + say("I see"))
    assert (c.probe()["senders"], c.probe()["rows"]) == ([], 2)


def test_reports_of_background_agents_are_not_shown(chat):
    c = chat(user("go on") + say("going") + peer("[Subagent hand-back] done", "", "agent-message") + taken('<agent-message from="a1">\ndone\n</agent-message>') + say("good"))
    assert (c.probe()["senders"], c.probe()["rows"]) == ([], 3)


def test_next_counts_messages_of_sessions_apart_from_mine(chat):
    c = chat(user("start") + say("word " * 4000) + done())
    c.wheel(300, 300, 1500)
    c.append(user("mine") + say("yes") + done() + user(hc("one")) + say("yes") + done() + peer("two") + say("yes") + done())
    c.wait(1000)
    assert c.probe()["nexts"] == "1 mine · 2 from sessions · 3 replies"


def test_a_message_of_another_session_leaves_the_reader_in_place(chat):
    c = chat(user("start") + say("word " * 4000) + done())
    c.keys("ctrl-end")
    c.wait(500)
    def read(p): return p["first"] + p["place"][1][0], p["place"][1][1]
    was = c.probe()
    c.append(user(hc("one " * 200)) + say("word " * 2000) + done())
    c.wait(1000)
    p = c.probe()
    assert (read(p), p["nexts"]) == (read(was), "1 from sessions · 1 reply")


def test_the_sender_goes_by_its_tab_then_its_title(chat):
    c = chat(user(hc("one")) + say("yes"), terminal="t1", pane="p1")
    seen = []
    def look(): c.wait(1500); seen.append(c.probe()["senders"])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    look()
    c.step("state", "panes", [PANE, SPEED])
    look()
    spaces(c, "ai-speed")
    look()
    spaces(c, "speed")
    look()
    c.step("state", "panes", [PANE])
    look()
    assert seen == [["t67"], ["Autopilot: cheaper battles"], ["ai-speed"], ["speed"], ["speed"]]


def test_the_sender_is_on_the_same_machine(chat):
    c = far(chat, user(hc("one")) + say("yes"))
    c.step("state", "panes", [{**PANE, "terminal": "p1/t1"}, {**SPEED, "terminal": "p1/t67"}, {**SPEED, "pane": "p3", "terminal": "t67", "title": "here"}])
    c.append(user(hc("two")) + say("yes"))
    c.wait(2500)
    assert c.probe()["senders"] == ["Autopilot: cheaper battles"] * 2


def test_the_message_of_a_session_stands_over_its_answer(chat):
    c = chat(user("start") + say("yes") + done() + user(hc("merge the engine")) + say("word " * 4000) + done())
    c.keys("ctrl-end")
    c.wait(300)
    for _ in range(3): c.wheel(300, 300, 200)
    assert c.probe()["asked"] == "merge the engine"


def test_a_place_kept_before_such_messages_were_rows_stays(chat, tmp_path):
    turns = [r for i in range(120) for r in user(f"question {i}") + tools("Bash") + (peer(f"news {i}") if i % 5 == 0 else []) + tools("Bash") + say(f"text {i} " * 60)]
    c = chat(turns + done(), pane="p1")
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.wait(500)
    c.wheel(300, 300, 5000)
    c.wait(1000)
    p = c.probe()
    def read(p): return p["first"] + p["place"][1][0], p["place"][1][1]
    [store] = [f for f in c.home.glob("**/store-*.json") if "positions" in f.read_text()]
    kept = json.loads(store.read_text())
    [at] = json.loads(kept["positions"]).values()
    # The row of each message, and that of the tools after it: one row with those before then.
    late, row = [], 0
    for i in range(120):
        if i % 5 == 0: late += [row + 2, row + 3]
        row += 5 if i % 5 == 0 else 3
    for k in ("row", "first", "until", "n", "own"):
        if at.get(k) is not None: at[k] -= sum(r < at[k] for r in late)
    del at["peers"]
    there = tmp_path / "c1/home" / store.relative_to(c.home)
    there.parent.mkdir(parents=True)
    there.write_text(json.dumps({**kept, "positions": json.dumps({str(c.transcript): at})}))
    d = chat([], pane="p1", transcript=str(c.transcript))
    d.step("state", "focused", {"pane": "p1", "tab": "a"})
    d.wait(2500)
    assert (row, read(d.probe()), read(d.probe())[0] > 100) == (p["rows"], read(p), True)
