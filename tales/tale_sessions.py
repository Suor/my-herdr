"""The list of sessions, open and closed: `mods/sessions`."""
import base64
import json
import os
import subprocess

import pytest

from conftest import MOD, Chat, ink

SPACE = {"id": "s1", "index": 1, "name": "proj", "named": True, "folder": "/work/proj", "machine": None, "branch": None, "active": True, "status": "idle", "tabs": []}
AGENT = {"address": "t7", "pane": "p7", "space": "s1", "space_name": "proj", "tab": "a", "tab_index": 1, "tab_name": "1", "status": "idle", "since": 0, "app": "claude-code",
         "program": {"name": "Claude Code", "key": "claude", "agent": True}, "title": "✳ Fix the parser", "pane_name": None, "seq": 1, "pinned": False, "focused": False}


@pytest.fixture
def sessions(harness, tmp_path, monkeypatch):
    home, made = tmp_path / "person", []
    (home / ".claude/sessions").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))

    def write(id, title, *said, cwd="/work/proj", entrypoint="cli", prompt=""):
        f = home / ".claude/projects/x" / f"{id}.jsonl"
        f.parent.mkdir(parents=True, exist_ok=True)
        lines = [{"type": "user", "entrypoint": entrypoint, "cwd": cwd, "message": {"content": s}} for s in said] + [{"type": "ai-title", "aiTitle": title}, {"type": "last-prompt", "lastPrompt": prompt}]
        f.write_text("".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in lines))

    def run(id, terminal):
        p = subprocess.Popen(["sleep", "300"], env={**({"HC_TERMINAL_ID": terminal} if terminal else {}), "PATH": os.environ["PATH"]})
        made.append(p.kill)
        (home / f".claude/sessions/{p.pid}.json").write_text(json.dumps({"pid": p.pid, "sessionId": id}))

    def open(*agents):
        c = Chat(harness, tmp_path / "c", [], (760, 500), {"overlay": "o1"}, MOD.parent / "sessions")
        made.append(c.close)
        (c.home / "mods/sessions").symlink_to(MOD.parent / "sessions")
        c.step("state", "machines", [{"name": None, "layout": "ready"}])
        c.step("state", "spaces", [SPACE])
        c.step("state", "agents", list(agents))
        c.restart()
        c.ran.clear()
        return c
    open.write, open.run = write, run
    yield open
    for end in made: end()


def test_an_open_session_is_gone_to(sessions):
    sessions.write("aa", "Fix the parser", "please")
    sessions.run("aa", "t7")
    c = sessions(AGENT)
    c.type("parser"); c.keys("enter")
    assert c.ran == [["agent.focus", {"terminal": "t7"}]]


def test_an_open_session_is_found_by_the_name_given_to_its_tab(sessions):
    sessions.write("aa", "Fix the parser", "please")
    sessions.run("aa", "t7")
    c = sessions(AGENT)
    c.step("state", "spaces", [{**SPACE, "tabs": [{"id": "a", "index": 1, "name": "dispatcher", "named": True}]}])
    c.restart()
    c.type("dispatch"); c.keys("enter")
    assert c.ran[-1:] == [["agent.focus", {"terminal": "t7"}]]


def test_a_closed_session_is_resumed_by_its_project(sessions):
    sessions.write("aa", "Fix the parser", "please")
    sessions.write("bb", "Draw a map", "please", cwd="/work/proj/maps")
    c = sessions()
    c.type("map"); c.keys("enter")
    assert c.ran[-1] == ["tab.new", {"space": "s1", "folder": "/work/proj/maps", "argv": ["claude", "--resume", "bb"]}]


def test_a_session_of_another_project_gets_a_space(sessions):
    sessions.write("aa", "Write a letter", "please", cwd="/letters")
    c = sessions()
    c.type("letter"); c.keys("enter")
    assert c.ran[-1] == ["space.new", {"machine": "", "folder": "/letters", "argv": ["claude", "--resume", "aa"]}]


def test_a_session_is_found_by_what_was_said(sessions):
    sessions.write("aa", "Fix the parser", "Paint the Fence", "thanks")
    sessions.write("bb", "Draw a map", "please")
    c = sessions()
    c.type("the fence"); c.wait(1500); c.keys("enter")
    assert c.ran[-1][1]["argv"] == ["claude", "--resume", "aa"]


def test_what_was_said_is_found_with_no_wait(sessions):
    sessions.write("aa", "Fix the parser", "Paint the Fence", "thanks")
    sessions.write("bb", "Draw a map", "please")
    c = sessions()
    c.type("the fence"); c.keys("enter")
    assert [args["argv"][-1] for _, args in c.ran] == ["aa"]


def test_the_list_changes_once_when_all_is_found(sessions):
    sessions.write("aa", "The fence", "please")
    sessions.write("bb", "Garden", "paint the fence")
    sessions.write("cc", "A feud", "please")
    c = sessions()
    c.type("fe")
    rows = lambda: c.shot().crop((0, 120, 1520, 1000))
    whole = rows()
    c.step("hold", "rg")
    c.type("nce")
    held = rows()
    c.step("hold", None)
    c.keys("backspace e")
    # The group's name, a title found, another one and the words said under it.
    assert (held.tobytes() == whole.tobytes(), len(ink(c.shot(), (30, 60, 700, 490)))) == (True, 4)
    c.keys("down enter")
    assert c.ran[-1][1]["argv"] == ["claude", "--resume", "bb"]


def test_what_was_said_on_another_computer_is_found(sessions, tmp_path):
    # Older ones, more together than `hc exec` lets through.
    for id in "x1", "x2":
        sessions.write(id, "Long", os.urandom(6 << 20).hex())
        os.utime(tmp_path / f"person/.claude/projects/x/{id}.jsonl", (1e9, 1e9 + int(id[1])))
    sessions.write("aa", "Fix the parser", "paint the fence")
    there = tmp_path / "there"
    there.mkdir()
    (tmp_path / "person/.claude").rename(there / ".claude")
    c = sessions()
    listed = {"sessions": [{"id": "aa", "cwd": "/far/away", "title": "Fix the parser", "prompt": "", "at": 1e12}], "running": {}}
    answer = {"code": 0, "stdout": base64.b64encode(json.dumps(listed).encode()).decode(), "stderr": ""}
    (c.dir / "bin/hc").write_text(f"""#!/bin/bash
[ "${{@: -2:1}}" = texts ] || {{ echo '{json.dumps(answer)}'; exit; }}
shift 3; HOME={there} "$@" | head -c 8388608; exit ${{PIPESTATUS[0]}}
""")
    c.step("state", "machines", [{"name": None, "layout": "ready"}, {"name": "p1", "layout": "ready"}])
    c.restart()
    c.type("fence"); c.keys("enter")
    assert c.ran[-1:] == [["space.new", {"machine": "p1", "folder": "/far/away", "argv": ["claude", "--resume", "aa"]}]]


def test_nothing_is_gone_to_when_nothing_is_found(sessions):
    sessions.write("aa", "Fix the parser", "please")
    c = sessions()
    c.type("fence"); c.wait(1500); c.keys("enter")
    assert c.ran == []


def test_a_session_open_in_another_terminal_is_not_started_twice(sessions):
    sessions.write("aa", "Fix the parser", "please")
    sessions.run("aa", None)
    c = sessions()
    c.type("parser"); c.keys("enter")
    assert [name for name, _ in c.ran if name != "notify"] == []


def test_runs_by_programs_are_not_listed(sessions):
    sessions.write("aa", "Fix the parser", "please", entrypoint="sdk-cli")
    c = sessions()
    c.type("parser"); c.wait(1000); c.keys("enter")
    assert c.ran == []


def test_a_title_goes_before_a_later_message(sessions):
    sessions.write("aa", "Paint the fence", "please")
    os.utime(os.path.expanduser("~/.claude/projects/x/aa.jsonl"), (1e9, 1e9))
    sessions.write("bb", "Garden", "please", prompt="then the fence")
    c = sessions()
    c.type("fence"); c.keys("enter")
    assert c.ran[-1][1]["argv"] == ["claude", "--resume", "aa"]


def test_an_open_session_goes_before_a_closed_one_with_a_better_match(sessions):
    sessions.write("aa", "Fix the parser", "paint the fence")
    sessions.run("aa", "t7")
    sessions.write("cc", "Letters", "the fence again")
    os.utime(os.path.expanduser("~/.claude/projects/x/cc.jsonl"), (1e9, 1e9))
    sessions.write("bb", "The fence", "please")
    c = sessions(AGENT)
    c.type("fence"); c.wait(1500)
    # Found later, it comes above the row Enter goes to, which stays the same.
    c.keys("up"); c.keys("enter")
    assert c.ran[-1] == ["agent.focus", {"terminal": "t7"}]


def test_enter_goes_to_the_row_seen_first_whatever_is_found_later(sessions):
    sessions.write("aa", "Fix the parser", "paint the fence")
    sessions.run("aa", "t7")
    sessions.write("bb", "The fence", "please")
    c = sessions(AGENT)
    c.type("fence"); c.wait(1500); c.keys("enter")
    assert c.ran[-1][1]["argv"] == ["claude", "--resume", "bb"]


def test_sessions_of_another_computer_are_there_at_once_after_a_restart(sessions):
    c = sessions()
    hc = c.dir / "bin/hc"
    there = {"sessions": [{"id": "zz", "cwd": "/far/away", "title": "Paint the fence", "prompt": "", "at": 1e12}], "running": {}}
    answer = {"code": 0, "stdout": base64.b64encode(json.dumps(there).encode()).decode(), "stderr": ""}
    hc.write_text("#!/bin/sh\necho '%s'\n" % json.dumps(answer))
    c.step("state", "machines", [{"name": None, "layout": "ready"}, {"name": "p1", "layout": "ready"}])
    c.restart()
    # It answers no more.
    hc.write_text("#!/bin/sh\nexit 1\n")
    c.restart()
    c.type("fence"); c.keys("enter")
    assert c.ran[-1:] == [["space.new", {"machine": "p1", "folder": "/far/away", "argv": ["claude", "--resume", "zz"]}]]
