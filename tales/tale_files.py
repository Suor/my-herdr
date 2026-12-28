"""Files dropped on the chat and named in messages: ../FEATURES.md 10, 45, 46."""
import pytest
from PIL import Image

from conftest import count, ink
from records import *
from tale_rows import colors_of

PINK = "#ff00ff"
PANE = {"pane": "p1", "tab": "a", "view": "chat", "app": "claude-code", "program": {"key": "claude", "name": "Claude Code"}, "status": "idle"}


@pytest.fixture
def pink(tmp_path):
    f = tmp_path / "pink cat.png"
    Image.new("RGB", (400, 300), PINK).save(f)
    return f


@pytest.fixture
def log(tmp_path):
    f = tmp_path / "log-combat-crash.html"
    f.write_text("<p>boom")
    return f


def live(chat, *parts, **kw):
    c = chat(session(*parts, say("hello"), done()), pane="p1", terminal="t1", **kw)
    c.step("state", "panes", [PANE])
    c.step("state", "focused", {"pane": "p1", "tab": "a"})
    c.ran.clear()
    return c


def height(chat, text):
    """Of a chat with that message, longer than its window: a shorter one is as high as the window."""
    return live(chat, user(text), say("filler\n\n" * 40)).probe()["scroll"]["c"]


def opened_by_link(c):
    """What a click on the only link runs."""
    opened = c.dir / "opened"
    for name in ("subl", "notify-send", "xclip", "xsel", "ssh"):
        (c.dir / "bin" / name).write_text(f'#!/bin/sh\necho "{name} $*" >> {opened}\n')
        (c.dir / "bin" / name).chmod(0o755)
    img = c.shot().convert("RGB")
    blue = [(x // 2, y // 2) for y in range(0, 200, 2) for x in range(0, img.width, 2) if (lambda p: p[2] > 170 and p[0] < 90)(img.getpixel((x, y)))]
    c.click(*blue[len(blue) // 2])
    for _ in range(100):
        if opened.exists(): break
        c.wait(50)
    return opened.read_text()


def pasted(c): return [a["text"] for name, a in c.ran if name == "terminal.paste"]


@pytest.mark.parametrize("y", [100, 400, 870])
def test_a_file_dropped_anywhere_goes_into_the_input_as_its_path(chat, log, y):
    c = live(chat)
    c.type("see")
    c.drop(350, y, log)
    c.type("now")
    p = c.probe()
    assert (p["input"], p["tokens"], p["labels"]) == (f"see {log} now", [str(log)], ["log-combat-crash.html"])


def test_a_dropped_image_shows_its_thumbnail_and_name(chat, pink):
    c = live(chat)
    c.drop(350, 100, pink)
    c.wait(1000)
    p = c.probe()
    # 85x64 window pixels, twice that in the shot.
    assert (p["tokens"], p["labels"], count(c.shot(), PINK) > 15000) == (["[Image 1]"], ["pink cat.png"], True)


def test_several_files_drop_together_and_one_deleted_goes(chat, pink, log):
    c = live(chat)
    c.drop(350, 100, pink, log)
    assert c.probe()["labels"] == ["pink cat.png", "log-combat-crash.html"]
    c.keys("backspace backspace")
    assert c.probe()["labels"] == ["pink cat.png"]


def test_the_agent_gets_paths(chat, tmp_path, pink, log):
    spaced = tmp_path / "my notes.txt"
    spaced.write_text("x")
    c = live(chat)
    c.type("a")
    c.drop(350, 100, pink, log, spaced)
    c.keys("enter")
    c.wait(1500)
    assert [t for t in pasted(c) if t.strip()] == ["a ", str(pink), str(log), f"'{spaced}'"]


def test_a_sent_image_keeps_its_name_past_a_restart(chat, pink):
    c = live(chat)
    c.drop(350, 100, pink)
    c.keys("enter")
    c.wait(1000)
    c.append(user_with_image("[Image #7]", pink))
    c.wait(1000)
    names = [c.probe()["pics"]]
    c.restart()
    names.append(c.probe()["pics"])
    assert names == [["pink cat.png"]] * 2


def test_a_message_with_an_image_sent_while_claude_works_shows(chat, pink):
    c = live(chat)
    c.type("look")
    c.drop(350, 100, pink)
    c.keys("enter")
    c.wait(1000)
    c.append(queued("look [Image #1]", pink))
    c.wait(1000)
    c.restart()
    c.wait(1000)
    p = c.probe()
    # The image comes out of the transcript: its file is only known to the chat that sent it.
    assert (p["pending"], p["rows"], p["pics"], count(c.shot(), PINK) > 15000) == ([], 2, ["pink cat.png"], True)


def test_a_path_in_a_message_is_a_chip_with_a_card(chat, log):
    text = " look into this. the guy says"
    assert height(chat, f"{log}{text}") - height(chat, f"log{text}") > 64


def test_a_chip_of_a_hyphened_name_never_wraps(chat):
    img = live(chat, user("[Image #1]")).shot()
    page = img.getpixel((4, 4))
    # Past the page, the bubble's own color is the commonest there, the chip's next.
    chip = [c for c in colors_of(img, (350, 0, 700, 100)) if c != page][1]
    # Some of these end their line inside the chip, unless it holds together.
    c = live(chat, *[user("word " * 4 + "x" * n + " see /a-b-c-d.txt") for n in range(0, 24, 3)], size=(500, 1900))
    img = c.shot()
    px = img.load()
    rows = sorted({y for x in range(0, 1000) for y in range(0, 3700) if px[x, y] == chip})
    runs = [[rows[0]]]  # over the gap a link's underline leaves
    for y in rows[1:]:
        if y - runs[-1][-1] > 6: runs.append([])
        runs[-1].append(y)
    assert (len(runs), [r[-1] - r[0] for r in runs if r[-1] - r[0] > 70]) == (8, [])


def test_a_name_copied_from_its_chip_is_as_the_file_is_called(chat, log):
    c = live(chat, user(f"{log} fell"))
    c.wait(300)
    x0, y0, x1, y1 = ink(c.shot(), (200, 0, 690, 180))[-1]
    c.drag((x0 - 1, (y0 + y1) / 2), (x1 + 8, (y0 + y1) / 2))
    assert c.clipboard.strip("\u2060\u00a0 ").replace("\u00a0\u2060", "") == "log-combat-crash.html fell"


def test_an_image_path_in_a_message_shows_the_image(chat, pink):
    c = live(chat, user(f"see '{pink}' here"))
    c.wait(1000)
    assert count(c.shot(), PINK) > 15000


@pytest.mark.parametrize("text", ["GET /api/users and/or /model", "code `/home/someone/a.log` stays", "\n".join(f"/usr/lib/a{n}.py" for n in range(9))])
def test_not_every_slash_is_a_file(chat, text):
    # The same words with no slash in them take the same room.
    assert height(chat, text) == height(chat, text.replace("/", "|"))


@pytest.mark.parametrize("said, folder", [("See `{}`.", "the_(first)"), ("See {}.", "_gen_/_x_"), ("See ({})", "_gen_"), ("**{}**", "gen")])
def test_an_address_of_a_file_opens(chat, tmp_path, said, folder):
    far = tmp_path / folder / "rosetta_ru.nut"
    far.parent.mkdir(parents=True)
    far.write_text("x <- 1\n")
    assert opened_by_link(chat(session(say(said.format(f"file://{far}")), done()))) == f"subl {far}\n"


@pytest.mark.parametrize("name", ["bard/bard/rosetta_ru.nut", "bard/~bard/rosetta_ru.nut", "~bard/rosetta_ru.nut"])
def test_a_path_from_a_folder_below_the_chats_opens(chat, tmp_path, name):
    # Whatever pane is focused in Herdr, the chat's own folder is searched.
    far = tmp_path / "proj/mods" / name
    far.parent.mkdir(parents=True)
    far.write_text("x <- 1\n")
    c = chat(session(say(f"See `{name}`"), done()), cwd=str(tmp_path / "proj"))
    assert opened_by_link(c) == f"subl {far}\n"


def test_an_image_still_loading_when_the_chat_is_shown_anew_loads(chat, tmp_path):
    seen = []
    for held in None, "cp":
        f = tmp_path / f"held-{held}.png"
        Image.new("RGB", (400, 300), PINK).save(f)
        c = live(chat)
        c.step("hold", held)
        c.append(say(f"See:\n\n![]({f})"))
        c.wait(1000)
        seen.append(count(c.shot(), PINK) > 15000)
        c.step("hold", None)
        c.step("copy")
        c.wait(2000)
        seen.append(count(c.shot(), PINK) > 15000)
    assert seen == [True, True, False, True]
