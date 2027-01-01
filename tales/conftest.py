"""Tales drive a mod headless, as a person would, through herdr-app's `mods::shot` harness: see ../CLAUDE.md."""
import json
import os
import shutil
import signal
import subprocess
import time
from pathlib import Path

import pytest
from PIL import Image

import moves

HERDR = Path(os.environ.get("TALES_HERDR", "~/projects/herdr-app")).expanduser()
MOD = Path(os.environ.get("TALES_MOD", Path(__file__).parent.parent / "mods/chat")).resolve()
VIEWER = Path(os.environ.get("TALES_VIEWER", Path(__file__).parent.parent / "mods/chat-image")).resolve()
# The person's settings and themes, so it draws as their window does.
LOOK = Path(os.environ.get("TALES_LOOK", "~/.config/herdr-app")).expanduser()
CWD = "/home/someone/proj"
# Where a place is kept to the pixel, a scale other than 1 rounds them otherwise.
SCALED = {"tale_sound", "tale_scroll", "tale_reading", "tale_bar", "tale_find", "tale_edits", "tale_rows", "tale_settings", "tale_log"}


@pytest.fixture(scope="session")
def harness():
    out = subprocess.run(["cargo", "test", "--release", "--bin", "herdr-app", "--no-run", "--message-format=json"],
                         cwd=HERDR, capture_output=True, text=True, check=True).stdout
    return next(m["executable"] for m in map(json.loads, out.splitlines())
                if m.get("reason") == "compiler-artifact" and m.get("executable") and m["target"]["name"] == "herdr-app")


class Chat:
    """One chat showing a transcript the tale writes. Coordinates are window pixels; shots are twice that."""

    def __init__(self, harness, dir, records, size, props, mod=MOD, images={}, zoom=1):
        self.zoom = zoom
        self.ran = []  # [command, args] the mod ran, in order
        self.dir, self.n = dir, 0
        self.home = dir / "home"
        (self.home / "cache/chat").mkdir(parents=True)
        for name, img in images.items(): img.save(self.home / "cache/chat" / name)
        for f in ["settings.json", "themes"]:
            src = LOOK / f
            if src.is_dir(): shutil.copytree(src, self.home / f)
            elif src.exists(): shutil.copy(src, self.home / f)
        # The scale is the tale's, whatever the person has zoomed to.
        look = self.home / "settings.json"
        look.write_text(json.dumps({**(json.loads(look.read_text()) if look.exists() else {}), "zoom": zoom}))
        # The mod finds its own files (mermaid.mjs) and Herdr's icons under the app's mods.
        (self.home / "mods").mkdir()
        (self.home / "mods/chat").symlink_to(MOD)
        (self.home / "mods/workspace-chrome").symlink_to(HERDR / "defaults/mods/workspace-chrome")
        self.transcript = dir / "session.jsonl"
        self.transcript.write_text("")
        self.append(records)
        props = {"transcript": str(self.transcript), "cwd": CWD, **props}
        env = {**os.environ, "HERDR_APP_HOME": str(self.home), "HERDR_SHOT_MOD": str(mod),
               "HERDR_SHOT_PROPS": json.dumps(props), "HERDR_SHOT_SIZE": "%dx%d" % size}
        # A message sent goes nowhere: the person's own terminals are a real `hc` away.
        (dir / "bin").mkdir()
        (dir / "bin/hc").write_text("#!/bin/sh\n")
        (dir / "bin/hc").chmod(0o755)
        # The agent asked for its commands.
        listed = [{"name": "compact", "description": "Free up context"}, {"name": "clear", "description": "Start over", "aliases": ["new"]},
                  {"name": "rename", "description": "Rename the current conversation", "aliases": ["name"]},
                  {"name": "code-review", "description": "Review the current diff " * 20}]
        (dir / "bin/claude").write_text("#!/bin/sh\ncat > /dev/null; echo '%s'\n" % json.dumps(
            {"type": "control_response", "response": {"response": {"commands": listed}}}))
        (dir / "bin/claude").chmod(0o755)
        # An image copied lands in a file, not in the clipboard of whoever is at the machine.
        self.copied = dir / "copied"
        (dir / "bin/wl-copy").write_text(f'#!/bin/sh\necho "$@" > {self.copied}.args; cat > {self.copied}\n')
        (dir / "bin/wl-copy").chmod(0o755)
        self.saves = dir / "saves"
        self.saves.mkdir()
        env["HERDR_SHOT_SAVE"] = str(self.saves)
        # Where a session is read is kept outside the app: not among the person's own.
        env["XDG_STATE_HOME"] = str(dir / "state")
        env["PATH"] = f"{dir / 'bin'}:{env['PATH']}"
        self.p = subprocess.Popen([harness, "mods::shot::shot", "--exact", "--ignored", "--nocapture"], env=env, cwd=HERDR,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.wait(1500)
        # Herdr hands the keyboard to the pane it shows.
        self.step("command", "focus")
        self.wait(100)

    def step(self, *step):
        self.p.stdin.write(json.dumps(step) + "\n")
        self.p.stdin.flush()
        for line in self.p.stdout:
            if line.startswith("@@ "):
                got = json.loads(line[3:])
                self.clipboard = got["clipboard"]
                self.ran += got.get("ran", [])
                return got
        raise RuntimeError(f"harness quit at {step}")

    def stall(self, secs, *step):
        """The step, and then an app too busy for anything for that long."""
        self.step(*step)
        self.p.send_signal(signal.SIGSTOP)
        time.sleep(secs)
        self.p.send_signal(signal.SIGCONT)

    def close(self):
        self.p.stdin.close()
        self.p.wait(10)

    # Acting
    def wait(self, ms=300): self.step("wait", ms)
    def click(self, x, y, clicks=1): self.step("click", x, y, clicks); self.wait(100)
    def rightclick(self, x, y): self.step("rightclick", x, y); self.wait(100)
    def drag(self, a, b): self.step("drag", *a, *b); self.wait(100)
    def drop(self, x, y, *files): self.step("drop", x, y, [str(f) for f in files]); self.wait(100)
    def wheel(self, x, y, dy): self.step("wheel", x, y, dy); self.wait(100)
    def keys(self, keys): self.step("keys", keys); self.wait(100)
    def type(self, text): self.keys(" ".join("space" if c == " " else c for c in text))
    def resize(self, w, h): self.step("resize", w, h); self.wait(300)
    def restart(self, *size): self.step("restart", *size); self.wait(1500); self.step("command", "focus"); self.wait(100)

    def append(self, records):
        with self.transcript.open("a") as f:
            for r in records: f.write(json.dumps(r) + "\n")

    # Looking
    def shot(self):
        self.n += 1
        path = self.dir / f"shot-{self.n}.png"
        self.step("shot", str(path))
        return Image.open(path).convert("RGB")

    def probe(self):
        f = self.home / "cache/chat/probe.json"
        f.unlink(missing_ok=True)
        self.step("command", "probe")
        for _ in range(100):
            if f.exists() and f.stat().st_size:
                return json.loads(f.read_text())
            self.wait(16)
        raise TimeoutError("the mod gave no probe")


def far(chat, records=(), there=None):
    """A chat of a session on another machine. Its commands run here, /far/ is `there`, the reads are noted."""
    c = chat([], machine="p1", terminal="p1/t1")
    (c.dir / "bin/hc").write_text(f"""#!/bin/bash
[ "$1 $2" = "exec --on" ] || exit 0
shift 3; [ "$1" = --timeout ] && shift 2
[ -e {c.dir}/full ] && {{ echo "16 execs are running already" >&2; exit 1; }}
case "$*" in
  # Commands run one at a time here: with nothing to tell, a wait fails at once instead.
  *inotify*) told=$("${{@/ 50/ 0}}"); [ "$told" = "[null]" ] && exit 1; echo "$told";;
  *) echo read >> {c.dir}/reads; exec "${{@//\\/far\\//{there}/}}";;
esac
""")
    c.append(records)
    return c


def pytest_generate_tests(metafunc):
    if "drawn_at" in metafunc.fixturenames: metafunc.parametrize("drawn_at", [1, 1.2] if metafunc.module.__name__ in SCALED else [1], ids=lambda z: f"x{z}")


@pytest.fixture
def chat(harness, tmp_path, request, drawn_at):
    made = []

    def make(records, size=(700, 900), mod=MOD, **props):
        c = Chat(harness, tmp_path / f"c{len(made)}", records, size, props, mod, zoom=drawn_at)
        made.append(c)
        return c
    yield make
    for c in made: c.close()
    # Whatever a tale is about, the view never moves by itself.
    for c in made: assert [(u[1], u[2]["row"], u[3]["row"]) for _, list in moves.events(c.home / "cache/chat/moves", {}) for u in moves.unasked(list)] == []
    # Shots stay for a failed tale, to look at.
    if not getattr(request.node, "failed", False): shutil.rmtree(tmp_path, ignore_errors=True)


@pytest.fixture
def viewer(harness, tmp_path):
    """The image viewer over a window, showing PIL images; "0.png", "1.png"… in the app's cache."""
    made = []

    def make(*images, size=(700, 500), mod=VIEWER):
        list = [{"path": f"cache/chat/{i}.png", "w": img.width, "h": img.height} for i, img in enumerate(images)]
        c = Chat(harness, tmp_path / f"v{len(made)}", [], size, {"list": list, "i": 0}, mod, {f"{i}.png": img for i, img in enumerate(images)})
        made.append(c)
        return c
    yield make
    for c in made: c.close()


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item, call):
    rep = yield
    if rep.when == "call" and rep.failed: item.failed = True
    return rep


def hex(c):
    return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))


def boxes(img, colors, share=0.3, tol=6):
    """Window-pixel boxes (x0, y0, x1, y1) of row runs where `colors` cover `share` of the width."""
    w, h = img.size
    px = img.load()
    near = lambda p: any(all(abs(a - b) <= tol for a, b in zip(p, c)) for c in colors)
    out, start, xs = [], None, []
    for y in range(h):
        hit = [x for x in range(0, w, 4) if near(px[x, y])]
        if len(hit) * 4 >= share * w:
            if start is None: start, xs = y, []
            xs += [hit[0], hit[-1]]
        elif start is not None:
            out.append((min(xs) // 2, start // 2, max(xs) // 2, y // 2)); start = None
    if start is not None: out.append((min(xs) // 2, start // 2, max(xs) // 2, h // 2))
    return [b for b in out if b[3] - b[1] >= 4]


def count(img, color, box=None, tol=6):
    """Pixels of `color` inside a window-pixel box."""
    c = hex(color) if isinstance(color, str) else color
    region = img.crop(tuple(v * 2 for v in box)) if box else img
    return sum(1 for p in region.get_flattened_data() if all(abs(a - b) <= tol for a, b in zip(p, c)))


def reddish(img, box=(0, 60, 700, 800)):
    """Whether a text there is red, whatever red the theme has."""
    return sum(r - max(g, b) > 50 for r, g, b in img.crop(tuple(v * 2 for v in box)).get_flattened_data()) > 100


def ink(img, box=None, min_dark=60):
    """Window-pixel boxes of text lines: row runs with pixels far from the background, inside `box`."""
    x0, y0, x1, y1 = [v * 2 for v in box] if box else (0, 0, *img.size)
    px = img.load()
    bg = px[x0 + 1, y0 + 1]
    out, start, xs = [], None, []
    for y in range(y0, y1):
        hit = [x for x in range(x0, x1, 2) if sum(abs(a - b) for a, b in zip(px[x, y], bg)) > min_dark * 3]
        if hit:
            if start is None: start, xs = y, []
            xs += [hit[0], hit[-1]]
        elif start is not None:
            out.append((min(xs) // 2, start // 2, max(xs) // 2 + 1, y // 2 + 1)); start = None
    return out


# An edit's block: its background and its red and green rows.
CODE_BOXES = [hex(c) for c in ("#17191d", "#022800", "#3d0100")]
