"""The window's title, set by the pane's header."""
import pytest

from conftest import MOD

PANE = {"pane": "p1", "tab": "a", "terminal": "t1", "view": "chat", "status": "idle", "app": "claude-code"}


@pytest.mark.parametrize("pane, title", [
    ({"title": "✳ Fix the parser", "program": {"key": "claude", "name": "Claude Code", "agent": True}}, "Fix the parser - claude"),
    ({"title": "x", "name": "mine", "program": {"key": "claude", "name": "Claude Code", "agent": True}}, "mine"),
], ids=["title", "name"])
def test_the_window_is_titled_by_the_session_in_focus(chat, pane, title):
    c = chat([], mod=MOD.parent / "chat-pane", size=(700, 60), pane="p1")
    c.ran.clear()
    def titles(): return [t for name, t in c.ran if name == "setWindowTitle"]
    def show(**now):
        c.step("state", "panes", [{**PANE, **pane, **now}])
        # The window draws its mods anew after a change; here the scale does.
        c.step("zoom", 1)
        c.wait(100)
        return titles()
    assert (show(focused=False), show(focused=True), show(focused=True, status="working")) == ([], [title], [title])
