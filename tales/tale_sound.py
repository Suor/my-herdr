"""A player under the answer naming a sound file: ../FEATURES.md."""
import time
import wave

import pytest

from conftest import ink
from records import *

# Plays nothing aloud: tells how it was called, and that it was stopped.
PLAYER = """#!/bin/sh
echo "play $(basename "$7") from $6" >> {log}
trap 'echo stopped >> {log}; kill $!; exit 123' TERM
sleep 30 &
wait
"""


def sound(path, long=60):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1); f.setsampwidth(1); f.setframerate(1000)
        f.writeframes(b"\x80" * 1000 * long)
    return path


@pytest.fixture
def player(chat):
    def make(text, **props):
        c = chat(session(say(text), done()), **props)
        c.log = c.dir / "played"
        c.log.write_text("")
        (c.dir / "bin/ffplay").write_text(PLAYER.format(log=c.log))
        (c.dir / "bin/ffplay").chmod(0o755)
        until(c, lambda: c.probe()["players"])
        c.wait(300)
        return c
    return make


def until(c, met):
    for _ in range(200):
        if met(): return
        c.wait(50)
    raise TimeoutError(f"{c.probe()['players']} {c.log.read_text()}")


def played(c): return c.log.read_text().splitlines()

def slider(c, k=0):
    """Its left, right and middle line: the thumb stands at its start while nothing has been played."""
    x, y, x1, y1 = players(c)[k]
    return x + 126 * c.zoom, x1 - 17 * c.zoom, (y + y1) / 2


def players(c):
    img = c.shot()
    return [b for b in ink(img, (0, 0, img.width // 2, 800), min_dark=3) if abs(b[3] - b[1] - 36 * c.zoom) < 3]


def press(c, k=0):
    x, y, _, y1 = players(c)[k]
    c.click(x + (y1 - y) / 2, (y + y1) / 2)


@pytest.mark.parametrize("said", ["Listen: file://{}, with 02 and 03 by it.", "Listen: `{}`", "[drum]({})", "`{}`\n\nand once more `{}`"])
def test_a_sound_file_named_has_a_player(player, tmp_path, said):
    c = player(said.replace("{}", str(sound(tmp_path / "s/drum.wav"))))
    assert [(p["name"], p["time"]) for p in c.probe()["players"]] == [("drum.wav", "0:00 / 1:00")]


@pytest.mark.parametrize("said", ["`/nowhere/drum.wav`", "https://example.com/a/drum.wav", "a drum.wav"])
def test_no_player_without_a_file(chat, said):
    c = chat(session(say(said), done()))
    c.wait(500)
    assert c.probe()["players"] == []


def test_it_plays_stops_and_goes_on(player, tmp_path):
    c = player(f"`{sound(tmp_path / 's/drum.wav')}`")
    press(c)
    until(c, lambda: c.probe()["players"][0]["time"] == "0:01 / 1:00")
    press(c)
    until(c, lambda: len(played(c)) == 2)
    at = c.probe()["players"][0]
    c.wait(500)
    assert (at["on"], c.probe()["players"][0]) == (False, at)
    press(c)
    until(c, lambda: len(played(c)) == 3)
    first, stopped, again = played(c)
    assert (first, stopped, f"0:{int(float(again.split()[-1])):02} / 1:00", c.probe()["players"][0]["on"]) == ("play drum.wav from 0", "stopped", at["time"], True)


def test_played_to_the_end_it_starts_anew(player, tmp_path):
    c = player(f"`{sound(tmp_path / 's/drum.wav', 2)}`")
    press(c)
    until(c, lambda: not c.probe()["players"][0]["on"])
    assert c.probe()["players"][0]["time"] == "0:02 / 0:02"
    press(c)
    until(c, lambda: len(played(c)) == 3)
    assert (played(c)[-1], c.probe()["players"][0]["on"]) == ("play drum.wav from 0", True)


def test_the_slider_goes_to_a_place(player, tmp_path):
    c = player(f"`{sound(tmp_path / 's/drum.wav')}`")
    left, right, y = slider(c)
    # Stopped, it only goes there; playing, it plays from there.
    c.click((left + right) / 2, y)
    there = c.probe()["players"][0]
    press(c)
    until(c, lambda: len(played(c)) == 1)
    c.drag(((left + right) / 2, y), (right + 50, y))
    until(c, lambda: len(played(c)) == 3)
    minute, second = there["time"].split(" / ")[0].split(":")
    assert (there["on"], minute, 28 <= int(second) <= 31, int(float(played(c)[0].split()[-1])) == int(second), played(c)[1:]) == \
        (False, "0", True, True, ["stopped", "play drum.wav from 60"])


def test_another_one_stops_the_first(player, tmp_path):
    files = [sound(tmp_path / f"s/drum_{i}.wav") for i in range(3)]
    c = player("\n".join(f"{i}. `{f}`" for i, f in enumerate(files)))
    press(c, 0)
    until(c, lambda: len(played(c)) == 1)
    press(c, 2)
    until(c, lambda: len(played(c)) == 3)
    assert (sorted(played(c)[1:]), [p["on"] for p in c.probe()["players"]]) == (["play drum_2.wav from 0", "stopped"], [False, False, True])


def test_it_goes_on_through_the_terminal_and_back(player, tmp_path):
    c = player(f"`{sound(tmp_path / 's/drum.wav')}`", pane="p1", terminal="t1")
    press(c)
    until(c, lambda: c.probe()["players"][0]["time"] == "0:01 / 1:00")
    c.step("copy")
    c.wait(500)
    until(c, lambda: c.probe()["players"][:1] and c.probe()["players"][0]["long"])
    assert (played(c), c.probe()["players"][0]["on"]) == (["play drum.wav from 0"], True)
    press(c)
    until(c, lambda: len(played(c)) == 2)
    assert played(c)[1] == "stopped"




def test_played_before_a_mod_reload_it_stops_as_another_starts(player, tmp_path):
    c = player(f"`{sound(tmp_path / 's/drum.wav')}`")
    press(c)
    until(c, lambda: len(played(c)) == 1)
    c.restart()
    until(c, lambda: c.probe()["players"])
    c.wait(300)
    press(c)
    until(c, lambda: len(played(c)) == 3)
    assert sorted(played(c)[1:]) == ["play drum.wav from 0", "stopped"]


def test_the_thumb_is_in_the_middle_of_its_player_and_the_button_too(player, tmp_path):
    c = player(f"`{sound(tmp_path / 's/drum.wav')}`")
    img = c.shot()
    x, y, x1, y1 = players(c)[0]
    m = round(2 * c.zoom)
    [thumb] = ink(img, (x + int(112 * c.zoom), y + m, x + int(140 * c.zoom), y1 - m))
    [button] = ink(img, (x + m, y + m, x + int(30 * c.zoom), y1 - m))
    assert [abs((b[1] + b[3]) - (y + y1)) <= 2 for b in (thumb, button)] == [True, True]
