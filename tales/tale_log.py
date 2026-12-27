"""What a chat logs for moves.py: ../CLAUDE.md."""
import json

from records import *


def test_all_done_to_a_chat_and_its_terminal_is_logged(chat):
    c = chat(session(*[say(f"text {i} " * 60) for i in range(3)], done()), pane="p1", terminal="t1")
    c.step("state", "panes", [{"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "status": "idle"}])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    rule = "─" * 60
    c.step("screen", "t1", ["hello", rule, "❯ ", rule])
    c.wait(700)

    def logged(act):
        read = lambda: [json.loads(l) for f in sorted((c.home / "cache/chat/moves").glob("*.jsonl")) for l in f.read_text().splitlines()]
        n = len(read())
        act()
        c.wait(900)
        return [[what, *rest[:1]] for _t, what, *rest in read()[n:] if what != "view"]
    # What is typed isn't told, only that a key was pressed.
    assert logged(lambda: c.type("h")) == [["press", "a character"], ["input", 1], ["cursor", "1-1"]]
    assert logged(lambda: c.keys("ctrl-o")) == [["press", "ctrl-o"], ["key", "ctrl-o"]]
    assert logged(lambda: c.rightclick(200, 500)) == [["mouse", "right down 200,500"], ["mouse", "right up 200,500"]]
    rows, sizes = logged(lambda: c.append(say("new")))
    assert (rows, sizes[0], [*sizes[1]]) == (["rows", {"from": 3, "kinds": "text"}], "sizes", ["3"])
    assert logged(lambda: c.step("screen", "t1", ["hello", "more", rule, "❯ ", rule])) == [["terminal", {"total": 5, "changed": 4, "draft": 0}]]
