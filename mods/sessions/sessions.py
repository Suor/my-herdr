"""What this machine's Claude Code sessions are, as JSON: `sessions.py` lists them, `sessions.py <text>` finds those where it was said."""
import glob
import json
import os
import re
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
CACHE = f"{HOME}/.cache/herdr-sessions.json"
EDGE = 65536  # the names are written again and again, the last ones are at the end


def field(name, data, last=True):
    found = re.findall(rb'"%s":("(?:[^"\\]|\\.)*")' % name.encode(), data)
    try: return json.loads(found[-1 if last else 0]) if found else ""
    except ValueError: return ""


def read(path, size):
    with open(path, "rb") as f:
        head = f.read(EDGE)
        f.seek(max(0, size - EDGE))
        tail = f.read()
    # Those run by programs, not by a person, are many times more.
    if field("entrypoint", head, last=False) != "cli": return None
    title = field("customTitle", tail) or field("aiTitle", tail)
    prompt = field("lastPrompt", tail)
    if not title and not prompt: return None
    return {"id": os.path.basename(path)[:-6], "cwd": field("cwd", head, last=False), "title": title, "prompt": prompt[:300]}


def sessions():
    try: known = json.load(open(CACHE))
    except (OSError, ValueError): known = {}
    # Profiles share one folder by links.
    folders = {os.path.realpath(p) for p in glob.glob(f"{HOME}/.claude/projects") + glob.glob(f"{HOME}/.claude-*/projects")}
    now, out = {}, []
    for folder in folders:
        for path in glob.glob(f"{folder}/*/*.jsonl"):
            try:
                st = os.stat(path)
                key = [st.st_mtime, st.st_size]
                was = known.get(path)
                now[path] = was if was and was[0] == key else [key, read(path, st.st_size)]
            except OSError: continue
            if now[path][1]: out.append({**now[path][1], "at": st.st_mtime * 1000, "path": path})
    if now != known:
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        with open(f"{CACHE}.{os.getpid()}", "w") as f: json.dump(now, f)
        os.replace(f.name, CACHE)
    return sorted(out, key=lambda s: -s["at"])


def running():
    """{session: its Herdr terminal, or null when it runs in some other one}"""
    out = {}
    for f in glob.glob(f"{HOME}/.claude/sessions/*.json"):
        try:
            d = json.load(open(f))
            env = open(f"/proc/{d['pid']}/environ", "rb").read().split(b"\0")
        except (OSError, ValueError, KeyError): continue
        out[d["sessionId"]] = next((e[15:].decode() for e in env if e.startswith(b"HC_TERMINAL_ID=")), None)
    return out


def said(line):
    """The text of a message, not of a tool's output or of what the app adds."""
    try: r = json.loads(line)
    except ValueError: return ""
    if r.get("type") not in ("user", "assistant") or r.get("isMeta"): return ""
    c = r.get("message", {}).get("content", "")
    return c if isinstance(c, str) else "\n".join(b.get("text", "") for b in c if b.get("type") == "text")


def find(text, most=40, seconds=8):
    till = time.time() + seconds
    needle = json.dumps(text, ensure_ascii=False)[1:-1]
    paths = [s["path"] for s in sessions()]
    rg = lambda *args: subprocess.Popen(["rg", "-i", "-F", *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if not paths: return []
    has = set(rg("-l", "-e", needle, "--", *paths).communicate()[0].decode().splitlines())
    out = []
    for path in paths:
        if path not in has: continue
        if len(out) == most or time.time() > till: break
        p, at = rg("-N", "-e", needle, "--", path), -1
        for line in p.stdout:
            t = " ".join(said(line).split())
            at = t.lower().find(text.lower())
            if at >= 0: break
        p.kill(); p.stdout.close(); p.wait()
        if at >= 0: out.append({"id": os.path.basename(path)[:-6], "said": ("…" if at > 40 else "") + t[max(0, at - 40):at + 160]})
    return out


if __name__ == "__main__":
    text = " ".join(sys.argv[1:])
    print(json.dumps(find(text) if text else {"sessions": [{k: v for k, v in s.items() if k != "path"} for s in sessions()], "running": running()}, ensure_ascii=False))
