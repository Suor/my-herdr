"""One place of a session on every device: ../FEATURES.md 58."""
import json
import time

from records import *
from tale_reading import PANE
from tale_scroll import at_end, long, new_badge


def named(records):
    """As Claude writes them, each with an id of its own."""
    return [{**r, "uuid": f"id-{i}"} for i, r in enumerate(records)]


def shown(chat):
    c = chat(named(long()) + session(done()), pane="p1")
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.wait(600)
    return c


def place(c):
    f = c.dir / "state/herdr-chat/session.json"
    return json.loads(f.read_text()) if f.exists() else None


def from_phone(c, **at):
    f = c.dir / "state/herdr-chat/session.json"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps({"share": 0, "end": False, "last": "id-59:0", "time": 1000 * time.time(), "by": "phone", **at}))


def looked(c):
    """Away and back: the place is looked up as the chat is shown."""
    c.step("state", "panes", [{**PANE, "status": "idle", "view": "terminal"}])
    c.wait(400)
    c.step("state", "panes", [{**PANE, "status": "idle"}])
    c.wait(800)


def test_the_place_the_reader_scrolled_to_is_kept_for_other_devices(chat):
    c = shown(chat)
    c.append(named(user("one more") + say("answer")))
    c.wait(1500)
    # Nobody has scrolled yet.
    assert place(c) is None
    c.wheel(300, 300, 900)
    c.wait(2000)
    p = c.probe()
    at = place(c)
    row = p["first"] + p["place"][1][0]
    assert (at["key"], abs(at["share"] - p["place"][1][1]) < 0.01, at["end"], at["by"]) == (f"id-{row}:0", True, False, "desktop")


def test_a_place_read_later_on_the_phone_is_offered_and_the_chat_stays(chat):
    c = shown(chat)
    from_phone(c, key="id-21:0", share=0.5)
    y = c.probe()["scroll"]["y"]
    looked(c)
    b = new_badge(c)
    assert (abs(c.probe()["scroll"]["y"] - y) < 1, b is not None) == (True, True)
    c.click((b[0] + b[2]) // 2, (b[1] + b[3]) // 2)
    c.wait(800)
    p = c.probe()
    assert (p["first"] + p["place"][1][0], abs(p["place"][1][1] - 0.5) < 0.02, new_badge(c)) == (21, True, None)


def test_the_phone_at_the_end_brings_the_chat_to_its_end(chat):
    c = shown(chat)
    c.wheel(300, 300, 3000)
    # The desktop's own reading is over by then.
    c.wait(4000)
    from_phone(c, key="id-58:0", end=True)
    looked(c)
    b = new_badge(c)
    c.click((b[0] + b[2]) // 2, (b[1] + b[3]) // 2)
    c.wait(800)
    assert at_end(c.probe())
