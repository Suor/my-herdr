#!/usr/bin/env python3
"""How much CPU herdr-app takes, idle or with agents working, compared between builds.

    bench/idle.py [--cases some,all,one,terminals,behind,behind-terminal,working] [--windows focused,unfocused,hidden] [--perf] [label=<herdr-app>,<mods dir> ...]

Each variant and case gets a window nobody sees: its own compositor, D-Bus, home, and two cores, the second being
"machine p1" the panes are on, as at the person's. Variants run side by side on a performance core each and swap
cores between samples, so the machine's load is the same for all. Percents are of one core.
The person's settings, layout and mods, and copies of their biggest recent sessions, are taken once into ~/.cache/herdr-idle.
"""
import argparse, collections, glob, json, os, shutil, signal, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = Path(os.environ.get("BENCH_BASE") or Path.home() / ".cache/herdr-idle")
# Panes, spaces, how many of them show as chats: those opened since the start, as at the person's ("some"), or all;
# then which of them work, counted from the one on screen: 0. "behind" has 5 working in tabs not seen, 3 of them chats.
CASES = {"some": (19, 9, 7), "all": (19, 9, 19), "one": (1, 1, 1), "terminals": (19, 9, 0),
         "behind": (19, 9, 7, {2, 3, 4, 9, 14}), "behind-terminal": (19, 9, 0, {2, 3, 4, 9, 14}), "working": (19, 9, 7, {0, 2, 3, 4, 9, 14})}
IDLE = ["some", "all", "one", "terminals"]
WINDOWS = ["focused", "unfocused", "hidden"]
CORE = Path(shutil.which("herdr-core") or Path.home() / ".local/bin/herdr-core")


def collect():
    """What makes the load like the person's: copies, taken once."""
    if not (BASE / "user").exists():
        source = os.environ.get("BENCH_HOME_FROM", "x1n:.config/herdr-app/")
        subprocess.run(["rsync", "-a", "--copy-links", "--exclude=/cache", "--exclude=/telemetry", "--exclude=*.sock", "--exclude=/view.json",
                        "--exclude=node_modules", source, f"{BASE}/user/"], check=True)
    if not (BASE / "sessions").exists():
        found = [Path(p) for p in glob.glob(str(Path.home() / ".claude/projects/*/*.jsonl"))]
        found = sorted((p for p in found if time.time() - p.stat().st_mtime < 7 * 86400 and p.stat().st_size < 70e6), key=lambda p: -p.stat().st_size)[:19]
        for p in found:
            to = BASE / "sessions" / p.parent.name / p.name
            to.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["cp", "--reflink=auto", p, to], check=True)
    (BASE / "bin").mkdir(exist_ok=True)
    subprocess.run(["cc", "-O2", "-w", "-o", BASE / "bin/claude", HERE / "claude.c"], check=True)


class Instance:
    """One window with its world; runs inside its own dbus-run-session."""

    def __init__(self, case, label, app, mods):
        # Never the person's bus: kwin is scripted below.
        assert os.environ["DBUS_SESSION_BUS_ADDRESS"].startswith("unix:path=/tmp/dbus-"), "not a private D-Bus"
        self.case, self.app, self.procs, self.window = case, app, [], None
        self.root = root = BASE / "r" / f"{list(CASES).index(case)}-{label}"
        shutil.rmtree(root, ignore_errors=True)
        for d in ("run", "state", ".local/share", "claude/sessions", "work"): (root / d).mkdir(parents=True)
        (root / "run").chmod(0o700)
        (root / ".zshrc").touch()  # without one zsh asks to make it instead of running the agent
        subprocess.run(["cp", "-r", "--reflink=auto", BASE / "user", root / "home"], check=True)
        (root / "home/cache/chat/moves").mkdir(parents=True)  # a mod may read only what is there as it loads
        for m in ("chat", "chat-image", "chat-pane"):
            shutil.rmtree(root / "home/mods" / m, ignore_errors=True)
            shutil.copytree(Path(mods) / m, root / "home/mods" / m, ignore=shutil.ignore_patterns("node_modules"))
        subprocess.run(["cp", "-r", "--reflink=auto", BASE / "sessions", root / "claude/projects"], check=True)
        fonts = Path.home() / ".local/share/fonts"
        if fonts.exists(): (root / ".local/share/fonts").symlink_to(fonts)
        self.env = {**os.environ, "HOME": f"{root}", "HERDR_APP_HOME": f"{root}/home", "HC_SESSION": "bench", "XDG_RUNTIME_DIR": f"{root}/run",
                    "XDG_STATE_HOME": f"{root}/state", "XDG_CONFIG_HOME": f"{root}/.config", "XDG_CACHE_HOME": f"{root}/.cache", "XDG_DATA_HOME": f"{root}/.local/share",
                    "CLAUDE_CONFIG_DIR": f"{root}/claude", "WAYLAND_DISPLAY": "bench", "HERDR_APP_BENCH": f"{root}/frames.jsonl", "HERDR_APP_NO_SOUND": "1",
                    "DO_NOT_TRACK": "1", "HERDR_RELEASES_URL": "http://127.0.0.1:9", "PATH": f"{CORE.parent}:/usr/bin"}
        intel = Path("/usr/share/vulkan/icd.d/intel_icd.json")
        # The person's laptop draws on Intel; kwin and the app have to be on the same card.
        node = glob.glob("/dev/dri/by-path/pci-0000:00:02.0-render")
        if intel.exists() and node: self.env |= {"VK_DRIVER_FILES": str(intel), "KWIN_RENDER_NODES": os.path.realpath(node[0]), "__EGL_VENDOR_LIBRARY_FILENAMES": "/usr/share/glvnd/egl_vendor.d/50_mesa.json"}

    def spawn(self, name, *cmd):
        p = subprocess.Popen([str(c) for c in cmd], env=self.env, stdin=subprocess.DEVNULL, stdout=open(self.root / f"{name}.log", "w"), stderr=subprocess.STDOUT)
        self.procs.append(p)
        return p

    def call(self, *cmd, tries=1, **env):
        for k in range(tries):
            r = subprocess.run([str(c) for c in cmd], env={**self.env, **env}, capture_output=True, text=True, timeout=60)
            if r.returncode == 0: return r.stdout
            time.sleep(0.2)
        raise SystemExit(f"{self.root.name}: {' '.join(map(str, cmd))[:200]}: {r.stdout}{r.stderr}")

    def do(self, command, **args): return self.call(self.app, "do", command, json.dumps(args), tries=50)

    def start(self):
        self.spawn("kwin", "kwin_wayland", "--virtual", "--no-lockscreen", "--no-global-shortcuts", "--socket", "bench", "--width", 1920, "--height", 1200, "--scale", 1.25)
        until(lambda: (self.root / "run/bench").exists(), "kwin")
        for session in ("bench", "far"): self.call(CORE, "server", "start", HC_SESSION=session)
        self.call(CORE, "machine", "add", "--name", "p1", "--session", "far", "--via", "sh -c")
        self.window = self.spawn("app", self.app)
        self.call(self.app, "status", tries=100)
        panes, spaces, chats, *rest = CASES[self.case]
        working = rest[0] if rest else ()
        sessions = sorted((self.root / "claude/projects").glob("*/*.jsonl"), key=lambda p: p.stat().st_size)[-panes:]
        for i, s in enumerate(sessions):
            argv = [str(BASE / "bin/claude"), s.stem, f"session {i}", str(HERE / "claude-screen.txt")]
            if panes - 1 - i in working: argv += [str(s), last_uuid(s)]
            if i < spaces:
                work = self.root / "work" / f"repo{i}"
                subprocess.run(["git", "clone", "-q", "--shared", str(HERE.parent), str(work)], check=True)
                self.do("space.new", name=f"space {i}", folder=str(work), machine="p1", argv=argv)
            else: self.do("tab.new", argv=argv)
            if i >= panes - chats:
                self.do("pane.view", mod="chat")
                time.sleep(0.6)  # read while shown, as when a person opens it
        self.screen("focused")

    def screen(self, state):
        """Focus and minimizing go through kwin's scripting on the private bus."""
        js = self.root / "kwin.js"
        js.write_text({"focused": "for (const w of workspace.windowList()) if (w.normalWindow) { w.minimized = false; workspace.activeWindow = w; }",
                       "unfocused": "for (const w of workspace.windowList()) if (w.normalWindow) w.minimized = false; workspace.activeWindow = null;",
                       "hidden": "for (const w of workspace.windowList()) if (w.normalWindow) w.minimized = true;"}[state])
        n = self.call("qdbus6", "org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.loadScript", js, f"b{time.time()}").strip()
        self.call("qdbus6", "org.kde.KWin", f"/Scripting/Script{n}", "org.kde.kwin.Script.run")

    def stop(self):
        if self.window and self.window.poll() is None: self.window.terminate()
        for session in ("bench", "far"):
            for t in json.loads(self.call(CORE, "ls", "--json", HC_SESSION=session)).get("terminals", []):
                if not t["address"].count("/"): subprocess.run([CORE, "kill", t["address"]], env={**self.env, "HC_SESSION": session}, capture_output=True)
            subprocess.run([CORE, "server", "stop"], env={**self.env, "HC_SESSION": session}, capture_output=True)
        for p in reversed(self.procs):
            if p.poll() is None: p.terminate()
        for p in self.procs:
            try: p.wait(5)
            except subprocess.TimeoutExpired: p.kill()


def last_uuid(transcript):
    with open(transcript, "rb") as f:
        f.seek(max(0, os.path.getsize(transcript) - 2_000_000))
        return next((r["uuid"] for r in map(json.loads, reversed(f.read().splitlines()[1:])) if r.get("uuid")), "")


def until(ready, what, secs=20):
    end = time.time() + secs
    while not ready():
        if time.time() > end: raise SystemExit(f"{what} didn't come up")
        time.sleep(0.05)


def threads(pid):
    """Seconds run, context switches by thread name; a thread's number in its name dropped."""
    out = {}
    for t in os.listdir(f"/proc/{pid}/task"):
        try:
            d = f"/proc/{pid}/task/{t}/"
            name = "main" if t == str(pid) else open(d + "comm").read().strip().rstrip("0123456789-")
            out[t] = (name, int(open(d + "schedstat").read().split()[0]) / 1e9, sum(int(l.split()[1]) for l in open(d + "status") if "ctxt" in l))
        except OSError: pass
    return out


def sample(pid, frames, secs):
    lines = lambda: open(frames).read().splitlines()
    a, n, t0 = threads(pid), len(lines()), time.monotonic()
    time.sleep(secs)
    b, rows, took = threads(pid), [json.loads(l) for l in lines()[n:]], time.monotonic() - t0
    by = collections.defaultdict(lambda: [0, 0])
    for t, (name, ran, cs) in b.items():
        was = a.get(t, (name, 0, 0))
        by[name][0] += (ran - was[1]) / took * 100
        by[name][1] += (cs - was[2]) / took
    return {"cpu": sum(v[0] for v in by.values()), "threads": {k: [round(x, 2) for x in v] for k, v in by.items()},
            **{to: round(sum(r.get(k, r["window"]) for r in rows) / max(len(rows), 1), 1) for k, to in (("frames", "frames"), ("scripts", "scripts"), ("script_ms", "script_ms"))}}


def child(spec):
    """Serves the parent: one JSON command a line."""
    say = lambda x: print(json.dumps(x), flush=True)
    i = Instance(**spec)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        i.start()
        say({"pid": i.window.pid, "root": str(i.root)})
        for line in sys.stdin:
            what = json.loads(line)
            if what == "shot": i.call(i.app, "shot", i.root / "shot.png")
            else: i.screen(what)
            say("ok")
    finally: i.stop()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("variants", nargs="*", default=[f"now={shutil.which('herdr-app') or Path.home() / 'projects/herdr-app/target/release/herdr-app'},{HERE.parent}/mods"])
    ap.add_argument("--cases", default=",".join(IDLE)); ap.add_argument("--windows", default=",".join(WINDOWS))
    ap.add_argument("--secs", type=float, default=6); ap.add_argument("--samples", type=int, default=2)
    ap.add_argument("--settle", type=float, default=12, help="the caret blinks for 10 s after a focus; 60 to see watches of chats on another machine renewed, each lasts 50 s")
    ap.add_argument("--perf", action="store_true", help="also a perf profile per case, into the run's folder")
    ap.add_argument("--json", type=Path); ap.add_argument("--child", type=json.loads)
    a = ap.parse_args()
    if a.child: return child(a.child)
    collect()
    clean = {k: os.environ[k] for k in ("LANG", "USER", "LOGNAME", "SHELL") if k in os.environ} | {"PATH": f"{CORE.parent}:/usr/bin", "HOME": str(BASE), "BENCH_BASE": str(BASE)}
    runs = []
    for case in a.cases.split(","):
        for v in a.variants:
            label, rest = v.split("=", 1); app, mods = rest.split(",")
            spec = {"case": case, "label": label, "app": os.path.realpath(app), "mods": os.path.realpath(mods)}
            p = subprocess.Popen(["dbus-run-session", "--", sys.executable, __file__, "--child", json.dumps(spec)], env=clean, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(BASE / f"{case}-{label}.log", "w"), text=True)
            runs.append({**spec, "p": p})
    # P-cores, a hyperthread pair each; the rest of the machine keeps the E-cores and what is left of these.
    cores = [f"{2 * k},{2 * k + 1}" for k in range(6)]
    results = []
    def tell(what):
        for r in runs: print(json.dumps(what), file=r["p"].stdin, flush=True)
        for r in runs: r["p"].stdout.readline()
    try:
        for r in runs:
            line = r["p"].stdout.readline()
            if not line: raise SystemExit(f"{r['case']}-{r['label']} didn't start: " + open(BASE / f"{r['case']}-{r['label']}.log").read()[-1500:])
            r.update(json.loads(line))
        for state in a.windows.split(","):
            tell(state)
            time.sleep(a.settle if state == "focused" else 3)
            for k in range(a.samples):
                probes = []
                for i, r in enumerate(runs):
                    n = len(a.variants); core = cores[(i // n * n + (i + k) % n) % len(cores)]
                    subprocess.run(["taskset", "-apc", core, str(r["pid"])], capture_output=True)
                    probes.append(subprocess.Popen([sys.executable, "-c", f"import sys,json; sys.path.insert(0,{str(HERE)!r}); import idle; print(json.dumps(idle.sample({r['pid']}, {r['root'] + '/frames.jsonl'!r}, {a.secs})))"], stdout=subprocess.PIPE, text=True))
                for r, p in zip(runs, probes):
                    results.append({"case": r["case"], "window": state, "label": r["label"], **json.loads(p.communicate()[0])})
            if state == "focused": tell("shot")
            if a.perf:
                ps = [subprocess.Popen(["perf", "record", "-q", "-e", "cycles:u", "-F", "499", "--call-graph", "dwarf,8192", "-t", str(r["pid"]), "-o", f"{r['root']}/{state}.perf", "--", "sleep", "8"]) for r in runs]  # the main thread: buffers are limited per user
                for p in ps: p.wait()
    finally:
        for r in runs: r["p"].stdin.close()
        for r in runs:
            try: r["p"].wait(20)
            except subprocess.TimeoutExpired: r["p"].terminate()
    if a.json: a.json.write_text(json.dumps(results, indent=1))
    labels = [v.split("=", 1)[0] for v in a.variants]
    print(f"| case | window | " + " | ".join(labels) + " | main thread | frames/s | scripts/s |\n|---|---|" + "---:|" * (len(labels) + 3))
    for case in a.cases.split(","):
        for state in a.windows.split(","):
            got = {l: [r for r in results if (r["case"], r["window"], r["label"]) == (case, state, l)] for l in labels}
            cell = lambda f, d=1: " → ".join(f"{sum(map(f, got[l])) / len(got[l]):.{d}f}" for l in labels)
            print(f"| {case} | {state} | " + " | ".join(" / ".join(f"{r['cpu']:.2f}%" for r in got[l]) for l in labels)
                  + f" | {cell(lambda r: r['threads']['main'][0], 2)} | {cell(lambda r: r['frames'])} | {cell(lambda r: r['scripts'])} |")


if __name__ == "__main__": main()
