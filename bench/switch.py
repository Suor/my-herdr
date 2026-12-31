#!/usr/bin/env python3
"""How long the main thread takes to show the next tab, chats against terminals: switch.py [--perf] [label=<herdr-app>,<mods dir> ...]

Each variant and kind of tabs gets a window nobody sees, as in idle.py. Tabs are switched one at a time, the window at rest between.
"""
import argparse, json, os, shutil, statistics, subprocess, sys, time
from pathlib import Path

import idle

TABS = 6
idle.CASES |= {"chats": (TABS, 1, TABS), "terms": (TABS, 1, 0)}


def child(spec, switches, perf):
    i = idle.Instance(**spec)
    try:
        i.start()
        time.sleep(4)
        subprocess.run(["taskset", "-apc", spec["label"].rsplit("@", 1)[1], str(i.window.pid)], capture_output=True)
        got = []
        # The last line may still be being written.
        lines = lambda: (i.root / "frames.jsonl").read_text().split("\n")[:-1]
        for _ in range(TABS): i.do("tab.next"); time.sleep(1)
        rec = subprocess.Popen(["perf", "record", "-q", "-e", "cycles:u", "-F", "1999", "--call-graph", "dwarf,16384", "-t", str(i.window.pid), "-o", i.root / "switch.perf"]) if perf else None
        for _ in range(switches):
            n = len(lines())
            main = lambda: int(Path(f"/proc/{i.window.pid}/task/{i.window.pid}/schedstat").read_text().split()[0]) / 1e6
            a = main()
            i.do("tab.next")
            time.sleep(2.2)
            rows = [json.loads(l) for l in lines()[n:]]
            got.append({"main": main() - a, "frame": sum(r["frame_ms"] for r in rows), "longest": max(r.get("frame_max_ms", 0) for r in rows), "frames": sum(r.get("frames", r["window"]) for r in rows),
                        "script": sum(r["script_ms"] for r in rows), "native": sum(r["materialize_ms"] for r in rows)})
        if rec: rec.terminate(); rec.wait()
        i.call(i.app, "shot", i.root / "shot.png")
        print(json.dumps(got), flush=True)
    finally: i.stop()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("variants", nargs="*", default=[f"now={shutil.which('herdr-app') or Path.home() / 'projects/herdr-app/target/release/herdr-app'},{idle.HERE.parent}/mods"])
    ap.add_argument("--kinds", default="chats,terms"); ap.add_argument("--switches", type=int, default=2 * TABS); ap.add_argument("--perf", action="store_true")
    ap.add_argument("--child", type=json.loads)
    a = ap.parse_args()
    if a.child: return child(a.child, a.switches, a.perf)
    idle.collect()
    clean = {k: os.environ[k] for k in ("LANG", "USER", "LOGNAME", "SHELL") if k in os.environ} | {"PATH": f"{idle.CORE.parent}:/usr/bin", "HOME": str(idle.BASE), "BENCH_BASE": str(idle.BASE)}
    runs = []  # each on a performance core of its own
    for v in a.variants:
        for kind in a.kinds.split(","):
            label, rest = v.split("=", 1); app, mods = rest.split(",")
            spec = {"case": kind, "label": f"{label}@{2 * len(runs)}", "app": os.path.realpath(app), "mods": os.path.realpath(mods)}
            runs.append((label, kind, subprocess.Popen(["dbus-run-session", "--", sys.executable, __file__, "--switches", str(a.switches), *["--perf"] * a.perf, "--child", json.dumps(spec)], env=clean, stdout=subprocess.PIPE, text=True)))
    for label, kind, p in runs:
        got = json.loads(p.communicate()[0].splitlines()[-1])
        print(f"{label:8} {kind}: " + ", ".join(f"{k} {statistics.median(g[k] for g in got):.1f} (max {max(g[k] for g in got):.1f})" for k in got[0]))


if __name__ == "__main__": main()
