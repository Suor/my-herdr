"""What this machine's Claude Code sessions are: `sessions.py` lists them as JSON, `fetch <folder> <machine>` keeps there what was said in them."""
import glob
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import zlib

HOME = os.path.expanduser("~")
CACHE = f"{HOME}/.cache/herdr-sessions.json"
PART = 5 << 20  # `hc exec` cuts what a command prints at 8 MB
MORE = 3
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


def texts(since):
    """What was said in the sessions changed since then, a tar to stdout: a file a session, a line a message.
    The oldest first, so the next call goes on from there; whether there is more."""
    out, sent = sys.stdout.buffer, 0
    with tarfile.open(fileobj=out, mode="w|") as tar:
        for s in sorted(sessions(), key=lambda s: s["at"]):
            if s["at"] <= since + 1: continue
            if sent > PART: return True
            with open(s["path"], "rb") as f:
                # Tools' outputs and images are nearly all of it, and are not even parsed.
                lines = [" ".join(said(l).split()) for l in f if b'"type":"text"' in l or b'"content":"' in l]
            data = zlib.compress("\n".join(filter(None, lines)).encode(errors="replace"))
            info = tarfile.TarInfo(s["id"] + ".txt")
            info.size, info.mtime = len(data), s["at"] / 1000
            tar.addfile(info, io.BytesIO(data))
            sent += len(data)
    return False


def fetch(folder, machine):
    """Brings the texts of a machine, "" for this one, into the folder up to date."""
    os.makedirs(folder, exist_ok=True)
    there = ["hc", "exec", "--on", machine] if machine else []
    code = MORE
    while code == MORE:
        since = max((os.stat(f).st_mtime for f in glob.glob(f"{glob.escape(folder)}/*.txt")), default=0) * 1000
        p = subprocess.Popen([*there, "python3", "-c", open(__file__).read(), "texts", str(since)], stdout=subprocess.PIPE)
        with tarfile.open(fileobj=p.stdout, mode="r|") as tar:
            for info in tar:
                path = f"{folder}/{os.path.basename(info.name)}"
                # Whole or not at all: a file cut short would pass for the newest.
                with open(f"{path}.{os.getpid()}", "wb") as f: f.write(zlib.decompress(tar.extractfile(info).read()))
                os.utime(f.name, (info.mtime, info.mtime))
                os.replace(f.name, path)
        code = p.wait()
    sys.exit(code)


if __name__ == "__main__":
    what, *args = sys.argv[1:] or ["list"]
    if what == "texts": sys.exit(MORE if texts(float(*args)) else 0)
    elif what == "fetch": fetch(*args)
    else: print(json.dumps({"sessions": [{k: v for k, v in s.items() if k != "path"} for s in sessions()], "running": running()}, ensure_ascii=False))
