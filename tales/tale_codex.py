"""Codex's pane as a chat, read from its app server: ../FEATURES.md 52."""
import asyncio
import itertools
import json
import os
import threading
from pathlib import Path

import pytest
import websockets

from conftest import reddish

PANE = {"pane": "p1", "tab": "a", "terminal": "t1", "view": "chat", "app": "codex", "program": {"key": "codex"}, "status": "idle"}
PIDS = itertools.count(os.getpid() * 1000)
ids = itertools.count(1)


def item(type, **more): return {"type": type, "id": f"i{next(ids)}", "completedAtMs": 1, **more}
def user(text): return item("userMessage", content=[{"type": "text", "text": text}])
def say(text): return item("agentMessage", text=text)
def shell(*kinds): return item("commandExecution", source="agent", command="x", status="completed", commandActions=[{"type": k} for k in kinds])
def edit(*changes): return item("fileChange", status="completed", changes=[{"path": p, "kind": {"type": k}, "diff": d} for p, k, d in changes])


class Server:
    """What `codex app-server` answers, over a real WebSocket on a real socket."""

    def __init__(self, *items, thread="A"):
        self.pid = next(PIDS)
        self.sock = Path(f"/run/user/{os.getuid()}/codex-panes/{self.pid}.sock")
        self.sock.parent.mkdir(mode=0o700, exist_ok=True)
        self.threads = {thread: list(items)}
        self.info = {}
        self.got, self.ws, self.replies = [], None, {}
        self.loop = asyncio.new_event_loop()
        up = threading.Event()

        async def serve():
            self.stop = asyncio.Event()
            async with websockets.unix_serve(self.talk, str(self.sock)):
                up.set()
                await self.stop.wait()
        self.t = threading.Thread(target=self.loop.run_until_complete, args=(serve(),))
        self.t.start()
        assert up.wait(5)

    def close(self):
        self.loop.call_soon_threadsafe(self.stop.set)
        self.t.join(5)
        self.sock.unlink(missing_ok=True)

    async def talk(self, ws):
        self.ws = ws
        async for raw in ws:
            o = json.loads(raw)
            self.got.append(o)
            if "method" in o and "id" in o:
                await ws.send(json.dumps({"id": o["id"], **self.answer(o["method"], o["params"])}))

    def answer(self, method, p):
        if method in self.replies: return self.replies[method]
        th = p.get("threadId")
        turns = [{"id": f"turn-{th}", "status": "completed", "error": None, "items": self.threads.get(th, [])}]
        return {"result": {
            "thread/loaded/list": lambda: {"data": list(self.threads)},
            "thread/read": lambda: {"thread": {"id": th, "ephemeral": False, "parentThreadId": None, "name": th, "turns": turns, **self.info.get(th, {})}},
            "thread/turns/list": lambda: {"data": turns},
            "thread/resume": lambda: {"cwd": "/home/someone/proj"},
        }.get(method, dict)()}

    def tell(self, method, id=None, thread=None, **params):
        o = {"method": method, "params": {"threadId": thread or next(iter(self.threads)), **params}, **({} if id is None else {"id": id})}
        self.send(o)

    def send(self, o):
        asyncio.run_coroutine_threadsafe(self.ws.send(json.dumps(o)), self.loop).result(5)

    def done(self, i):
        self.tell("item/completed", item=i)

    def calls(self, method): return [o["params"] for o in self.got if o.get("method") == method]
    def replied(self): return [(o["id"], o["result"]) for o in self.got if "method" not in o]


def until(c, met, what):
    for _ in range(100):
        got = met()
        if got: return got
        c.wait(50)
    raise TimeoutError(f"{what}: {c.probe()}")


@pytest.fixture
def codex(chat):
    servers = []

    def make(*items, title="A", pane={}, info={}):
        s = Server(*items)
        s.info = info
        servers.append(s)
        c = chat([], transcript=None, terminal="t1", pane="p1")
        c.server = s
        c.step("state", "panes", [{**PANE, **pane}])
        c.step("state", "focused", {"pane": "p1", "tab": "a"})
        launch(c, s, title)
        until(c, lambda: s.calls("thread/resume"), "not joined")
        c.wait(300)
        return c
    yield make
    for s in servers: s.close()


def launch(c, server, title="A"):
    bin = c.dir / "bin"
    got = json.dumps({"title": title, "foreground": {"name": "codex", "pid": server.pid}})
    (bin / "codex").write_text('#!/bin/sh\nexec python3 -c \'\nimport os, socket, sys, threading\ns = socket.socket(socket.AF_UNIX); s.connect(sys.argv[1])\n'
                               'def up():\n  while b := os.read(0, 65536): s.sendall(b)\n  os._exit(0)\nthreading.Thread(target=up, daemon=True).start()\n'
                               'while b := s.recv(65536):\n  while b: b = b[os.write(1, b):]\n\' "$4"\n')
    (bin / "codex").chmod(0o755)
    (bin / "hc").write_text(f'#!/bin/sh\necho "$@" >> {c.dir}/hc.log\ncase $1 in get) echo \'{got}\';; esac\n')


def rows(c, n): until(c, lambda: c.probe()["rows"] == n, f"not {n} rows")


def test_shows_the_session_and_what_comes(codex):
    c = codex(user("fix it"), shell("read", "search"), shell("unknown"), say("Looking."),
              edit(("/home/someone/proj/a.py", "update", "@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n"), ("/home/someone/proj/b.py", "add", "x = 1\n")))
    rows(c, 5)  # the tools make one line, each changed file its own
    c.server.done(say("Done."))
    rows(c, 6)


def test_what_is_told_twice_shows_once(codex):
    a = say("Hello")
    c = codex(user("hi"), a)
    rows(c, 2)
    c.server.done(a)
    c.server.done(say("More"))
    rows(c, 3)


def test_a_message_goes_to_the_server_and_lands_once(codex):
    c = codex(user("hi"), say("Hello"))
    c.type("next")
    c.keys("enter")
    sent = until(c, lambda: c.server.calls("turn/start"), "not sent")
    assert (sent[0]["threadId"], sent[0]["input"]) == ("A", [{"type": "text", "text": "next", "text_elements": []}])
    waiting = c.probe()["pending"]
    c.server.done(user("next"))
    rows(c, 3)
    assert (waiting, c.probe()["pending"], c.probe()["input"]) == (["next"], [], "")


def test_a_message_sent_while_it_works_joins_the_turn(codex):
    c = codex(user("hi"))
    c.server.tell("turn/started", turn={"id": "T"})
    c.wait(200)
    c.type("also")
    c.keys("enter")
    sent = until(c, lambda: c.server.calls("turn/steer"), "not steered")
    assert (sent[0]["expectedTurnId"], c.server.calls("turn/start")) == ("T", [])


def test_escape_stops_the_turn_and_nothing_else(codex):
    c = codex(user("hi"))
    c.keys("escape")
    idle = c.server.calls("turn/interrupt")
    c.server.tell("turn/started", turn={"id": "T"})
    c.wait(200)
    c.keys("escape")
    stopped = until(c, lambda: c.server.calls("turn/interrupt"), "not stopped")
    assert (idle, stopped, [a for n, a in c.ran if n == "terminal.send_key"]) == ([], [{"threadId": "A", "turnId": "T"}], [])


def approval(c, id):
    c.server.tell("item/commandExecution/requestApproval", id=id, itemId="x", command="rm -r build", reason="Clean up")
    until(c, lambda: c.probe()["ask"], "no card")


def test_a_permission_is_answered_from_the_card(codex):
    c = codex(user("hi"))
    approval(c, 7)
    c.keys("down enter")
    answered = until(c, c.server.replied, "not answered")
    until(c, lambda: not c.probe()["ask"], "card stays")
    assert (answered, c.probe()["inputFocused"]) == ([(7, {"decision": "acceptForSession"})], True)


def test_a_second_enter_does_not_answer_the_next_question(codex):
    c = codex(user("hi"))
    approval(c, 7)
    c.server.tell("item/commandExecution/requestApproval", id=8, itemId="y", command="rm -rf /", reason=None)
    c.wait(300)
    c.step("keys", "enter enter")
    until(c, c.server.replied, "not answered")
    assert c.server.replied() == [(7, {"decision": "accept"})]


def test_a_permission_answered_in_the_terminal_takes_the_card_away(codex):
    c = codex(user("hi"))
    approval(c, 7)
    c.server.tell("serverRequest/resolved", requestId=7)
    until(c, lambda: not c.probe()["ask"], "card stays")
    assert c.server.replied() == []


def test_its_questions_take_an_option_or_a_text(codex):
    c = codex(user("hi"))
    q = lambda id: {"id": id, "header": "", "question": id, "isOther": True, "isSecret": False, "options": [{"label": "Red", "description": ""}]}
    c.server.tell("item/tool/requestUserInput", id=9, itemId="x", questions=[q("color"), q("name")], isBlocking=True)
    until(c, lambda: c.probe()["ask"], "no card")
    c.keys("enter")
    c.wait(300)
    c.keys("down")
    c.wait(300)
    c.type("mine")
    c.keys("enter")
    assert until(c, c.server.replied, "not answered") == [(9, {"answers": {"color": {"answers": ["Red"]}, "name": {"answers": ["mine"]}}})]


def test_follows_a_new_session(codex):
    c = codex(user("hi"), say("Hello"))
    rows(c, 2)
    c.server.threads["B"] = [user("other")]
    c.server.send({"method": "thread/started", "params": {"thread": {"id": "B", "ephemeral": False, "parentThreadId": None}}})
    rows(c, 1)


def test_a_title_being_made_up_is_not_a_session(codex):
    c = codex(user("hi"), say("Hello"))
    c.server.threads["T"] = [user("make a title")]
    c.server.info = {"T": {"ephemeral": True}}
    c.server.tell("thread/status/changed", thread="T", status={"type": "active"})
    c.wait(500)
    c.server.done(say("Still here"))
    rows(c, 3)


def test_goes_with_the_terminal_to_a_resumed_session(codex):
    c = codex(user("hi"), say("Hello"))
    c.server.threads["B"] = [user("old")]
    c.server.tell("thread/goal/cleared", thread="B")
    rows(c, 1)
    c.type("go")
    c.keys("enter")
    assert until(c, lambda: c.server.calls("turn/start"), "not sent")[0]["threadId"] == "B"


def test_a_session_with_no_messages_yet_shows_its_first(codex):
    c = codex()
    c.server.replies["thread/resume"] = {"error": {"code": 1, "message": "no rollout found for thread id A"}}
    c.restart()
    until(c, lambda: c.probe()["note"] == "No messages yet", "not told")
    c.type("first")
    c.keys("enter")
    until(c, lambda: c.server.calls("turn/start"), "not sent")
    del c.server.replies["thread/resume"]
    c.server.threads["A"] = [user("first")]
    c.server.tell("thread/status/changed", status={"type": "active"})
    rows(c, 1)
    assert c.probe()["pending"] == []


def test_a_command_is_its_terminals(codex):
    c = codex(user("hi"))
    c.type("/model")
    c.keys("enter")
    until(c, lambda: [n for n, _ in c.ran if n == "pane.view"], "terminal not shown")
    assert (c.server.calls("turn/start"), (c.dir / "hc.log").read_text().splitlines()[-1], c.probe()["pending"]) == ([], "send t1 /model", [])


def test_a_dropped_image_goes_as_its_file(codex, tmp_path):
    from PIL import Image
    f = tmp_path / "pink.png"
    Image.new("RGB", (60, 60), "pink").save(f)
    c = codex(user("hi"))
    c.type("see")
    c.drop(350, 100, f)
    c.keys("enter")
    sent = until(c, lambda: c.server.calls("turn/start"), "not sent")
    assert sent[0]["input"] == [{"type": "localImage", "path": str(f)}, {"type": "text", "text": "see [Image 1]", "text_elements": []}]


def test_a_lost_connection_comes_back_with_what_was_missed(codex):
    c = codex(user("hi"), say("Hello"))
    rows(c, 2)
    c.server.threads["A"].append(say("Meanwhile"))
    asyncio.run_coroutine_threadsafe(c.server.ws.close(), c.server.loop).result(5)
    rows(c, 3)


def test_a_server_out_of_reach_is_asked_ever_less_often(codex):
    c = codex(user("hi"))
    rows(c, 1)
    (c.dir / "bin/codex").write_text("#!/bin/sh\nexit 1\n")
    (c.dir / "hc.log").write_text("")
    asyncio.run_coroutine_threadsafe(c.server.ws.close(), c.server.loop).result(5)
    # A second after it is lost, then two more, then four.
    c.wait(11000)
    assert (c.dir / "hc.log").read_text().splitlines() == ["get t1 --json"] * 3


def test_a_failed_turn_tells_why(codex):
    c = codex(user("hi"))
    rows(c, 1)
    c.server.tell("turn/completed", turn={"id": "T", "status": "failed", "error": {"message": "Usage limit reached"}, "items": []})
    rows(c, 2)
    assert reddish(c.shot()) == True


def test_without_a_server_it_tells_how_to_get_one(chat):
    c = chat([], transcript=None, terminal="t1", pane="p1")
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    (c.dir / "bin/hc").write_text('#!/bin/sh\necho \'{"title":"","foreground":{"name":"codex","pid":999999999}}\'\n')
    until(c, lambda: c.probe()["ask"], "no card")
    assert c.probe()["note"] == "Not connected"
    c.keys("enter")
    assert until(c, lambda: [a for n, a in c.ran if n == "pane.view"], "terminal not shown") == [{"pane": "p1", "mod": "chat"}]


FOOT = ["", "  GPT-6.2 Sol medium · ~/proj", "  ← for agents · ? for shortcuts"]


def shown_again(c, *screen):
    c.step("state", "panes", [{**PANE, "view": "terminal"}])
    c.wait(400)
    c.ran.clear()
    c.step("screen", "t1", list(screen))
    c.step("state", "panes", [PANE])
    c.wait(800)
    return c.probe()["input"], [a["keys"] for n, a in c.ran if n == "terminal.send_key"]


def test_the_terminals_draft_comes_into_the_input(codex):
    c = codex(user("hi"))
    # The harness has no cursor there, so the draft is taken from its end.
    text, keys = shown_again(c, "› hi", "", "• Hello", "", "› one two", "  three", *FOOT)
    assert (text, keys) == ("one two\nthree", ["delete"] * 2 + ["backspace"] * 15)


def test_a_hint_in_the_prompt_is_no_draft(codex):
    c = codex(user("hi"))
    assert shown_again(c, "", "› \2Ask Codex to do anything\3", *FOOT)[0] == ""


def test_a_dialog_in_the_terminal_gets_no_keys(codex):
    c = codex(user("hi"))
    assert shown_again(c, "  Hooks need review", "", "› 1. Review hooks", "  2. Trust all", "", "  Press enter to confirm or esc to go back") == ("", [])
    assert shown_again(c, "  Resume a session", "", "› 246d ago    what do we do here?", "", " enter resume   esc exit") == ("", [])
