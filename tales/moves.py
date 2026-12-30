#!/usr/bin/env python3
"""Finds the moves of a chat nobody asked for in what the chats log: moves.py [--since HH:MM] [--follow] [dir]."""
import argparse
import json
import sys
import time
from pathlib import Path

LOGS = Path.home() / ".config/herdr-app/cache/chat/moves"
BY_HAND = {"wheel", "next", "goTo", "goToRow", "goToShare", "send", "open"}


def events(dir, read):
    """Events of each terminal by time: one chat can go on in another copy, after a reload or a look at the terminal.
    `read` keeps the files between calls: only chats with something new since the last one are told."""
    fresh = set()
    for f in sorted(dir.glob("*.jsonl")):
        stat = f.stat()
        written = stat.st_mtime_ns, stat.st_size
        if f.name in read and read[f.name][0] == written: continue
        try: lines = [json.loads(line) for line in f.read_text().splitlines()]
        except ValueError: continue  # Being written.
        chats = {}
        # What comes before the session is found belongs to it too.
        who = next(((m[2].get("terminal"), m[2]["path"]) for m in lines if m[1] == "chat" and m[2].get("path")), None)
        for t, what, *rest in lines:
            arg = rest[0] if rest else None
            if what == "chat":
                if arg.get("path"): who = (arg.get("terminal"), arg["path"])
                continue
            if not who: continue
            chats.setdefault(who, []).append((rest[1] if what == "wheel" else t, what, arg, f.name))
        read[f.name] = written, chats
        fresh |= chats.keys()
    for who in fresh: yield who, sorted((e for name in sorted(read) for e in read[name][1].get(who, [])), key=lambda e: e[0])


def unasked(events):
    """(time, what is wrong, view before, view after, events that led there) for each move not of the reader's doing."""
    was, was_t, was_in, acts, trail, old = None, 0, None, [], [], None
    drew = None  # the view before, one on the move too
    for t, what, arg, file in events:
        trail = [*trail[-30:], (t, what, arg)]
        # Kept at the end the chat pages there itself, else it is a key.
        if what in BY_HAND or what == "page" and not (arg == "Infinity" and was and was.get("stick")): acts.append((t, what, arg))
        if what == "view":
            last, drew = drew, arg if arg["shown"] and arg["h"] else None
            # Followed, the end is there in every frame: what stands at it would go out of view and come back.
            if last and drew and last["stick"] and arg["stick"] and (last["y"], last["w"], last["h"], last.get("zoom")) == (arg["y"], arg["w"], arg["h"], arg.get("zoom")) \
                    and last["c"] - last["y"] - last["h"] < 2 < arg["c"] - arg["y"] - arg["h"] and arg.get("cap") is not None and arg["y"] < arg["cap"] - 2:
                yield t, "the end went out of view", last, arg, trail
        if what != "view" or not arg["shown"] or arg["moving"] or arg.get("share") is None or arg.get("at") is None: continue
        # A message there from the start may have been answered long ago, unless Claude is at it.
        if old is None: old = arg["own"] - (arg.get("status") == "working")
        now, before, apart = arg, was, file != was_in
        # What the reader did may take a while to be laid out.
        acts = [a for a in acts if t - a[0] < 1500 or a[0] >= was_t]
        was, was_t, was_in = arg, t, file
        if not before: continue
        left, left_before = (v["c"] - v["y"] - v["h"] for v in (now, before))
        same = (now["w"], now.get("zoom")) == (before["w"], before.get("zoom"))
        # From the end, another copy opens at the message come meanwhile.
        if apart and before.get("stick") and now["own"] > before["own"] and now["row"] == now["own"] and now["share"] < 0.005: continue
        # Followed to one's own message, a view short of it tells that row: its pixels tell it hasn't gone back.
        if before.get("stick") and now.get("stick") and now["first"] == before["first"] and now["y"] >= before["y"] and now["row"] <= before["row"]: continue
        # The rows above may have got other heights: the row read is the place.
        kept = now["row"] == before["row"] and abs(now["share"] - before["share"]) < 0.005
        far = 0 if kept else abs(now["at"] - before["at"]) if same else abs(now["row"] + now["share"] - before["row"] - before["share"]) * 100
        wheel = sum(abs(a[2]) for a in acts if a[1] == "wheel")
        if now["rows"] < before["rows"]: continue
        # An answer is followed only with the message it is to in view, one just sent or come with it too.
        seen = before["own"] >= before["row"] or now["own"] > before["own"] or before.get("pending") or before["y"] <= (before.get("mine") or -1) <= before["y"] + before["h"]
        if far > 10 and not acts and now["at"] > before["at"] and now["rows"] > before["rows"] and not seen: yield t, "followed with no message of one's own in view", before, now, trail
        # Less than half a line is a row laid out anew.
        elif far > 10 and not acts:
            # At the end, it stays there, whatever comes or goes, and a taller or wider view over it shows more above.
            if not (left < 2 and (left_before < 2 or now["h"] > before["h"]) or left_before < 2 and left < now["h"] and not same or before.get("stick") and (now["row"], now["share"]) >= (before["row"], before["share"])): yield t, "moved by itself", before, now, trail
        elif acts and {a[1] for a in acts} == {"wheel"} and far > 3 * wheel + 1500: yield t, "moved farther than scrolled", before, now, trail
        elif left_before < 2 < left and now["rows"] > before["rows"] and before["own"] > max(old, now["row"]) and not now.get("stick") and now["y"] == before["y"] \
                and not abs((before.get("mine") or -1) - before["y"]) < 20 \
                and not (apart and now["own"] > before["own"]):  # at the top already, or come between two copies
            yield t, "answer not followed", before, now, trail


def tell(who, t, wrong, before, now, trail):
    keys = ["row", "share", "at", "y", "c", "w", "first", "until", "minH", "stick", "cap", "mine", "own", "rows"]
    short = lambda v: round(v, 2) if isinstance(v, float) else v
    clock = lambda t: time.strftime("%T", time.localtime(t / 1000)) + f".{int(t) % 1000:03}"
    print(f"{clock(t)} {who[0]} {who[1]}: {wrong}")
    print("  ", ", ".join(f"{k} {short(before.get(k))}" + (f" → {short(now.get(k))}" if now.get(k) != before.get(k) else "") for k in keys))
    print("  ", " ".join(f"{clock(e[0])} {e[1]}{'' if e[2] is None else f'({short(e[2])})'}" for e in trail if e[1] != "view"))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("dir", nargs="?", type=Path, default=LOGS)
    p.add_argument("--since", default="00:00", help="HH:MM, of yesterday if it is still to come")
    p.add_argument("--follow", action="store_true", help="wait for the first one")
    o = p.parse_args()
    since = time.mktime(time.strptime(time.strftime("%F ") + o.since, "%Y-%m-%d %H:%M")) * 1000
    if since > time.time() * 1000: since -= 86400e3
    read = {}
    while True:
        found = [(who, *u) for who, list in events(o.dir, read) for u in unasked(list) if u[0] >= since]
        for u in sorted(found, key=lambda u: u[1]): tell(*u)
        if found or not o.follow: sys.exit(bool(found))
        time.sleep(5)


if __name__ == "__main__": main()
