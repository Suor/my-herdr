// A Claude Code pane drawn as a chat (`pane.view {mod: "chat"}`, props {pane, terminal}):
// read from its jsonl transcript, typed into its terminal.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, TextView, TextareaState, Textarea, ScrollHandle, Editor, EditorState, Slider, SliderState, SliderTrack, SliderIndicator, SliderThumb } from "gpui-base";
import * as herdr from "herdr";
import { props, hc, exec, run, theme, settings, appHome, home, nextCommand, watchFolder, notify, checking, terminalRows, terminals, focused, panes, openOverlay } from "herdr";
import { writeFile, readFile, readdir, unlink, mkdir, exists } from "fs/promises";
import { Buffer } from "buffer";
import { createHash } from "crypto";
import { Codex, COMMANDS, NO_SERVER, QUIET, SOCKET, TERMINAL, codexBox, proxy } from "./codex.js";
import { AGY_COMMANDS, AGY_RECORDS, AGY_SKILLS, JOURNAL, agyAsk } from "./agy.js";

// Rows drawn, newest back: a row weighs 1 and each diff line 1 more, as each costs a frame's script about a row's time.
const DRAWN = 350;
const CACHE = `${appHome()}/cache/chat`;
const MOVES = `${CACHE}/moves`;
const MOD = `${appHome()}/mods/chat`;

// terminal → the chat that last showed it. Switching to the terminal and back makes a new copy:
// it takes over the old one's transcript, images and scroll position instead of rebuilding them.
const LAST = new Map();
// terminal → the thread its Codex was last seen at.
const THREADS = new Map();
// The input binds these keys itself: ours, matched at the input's depth and added later, win.
let BOUND = false;

const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 16);

// pid → config dir (CLAUDE_CONFIG_DIR) → sessions/<pid>.json → projects/*/<sessionId>.jsonl
// A terminal on another machine (`box/t1`) has its Claude and its files there.
// Runs where the transcript is. `rows path from`: the complete lines after `from`, cut to what the chat
// reads, after a "consumed-up-to total" line; an image keeps only its [line offset, index] to fetch it by, and its size.
// `image path offset index`: that image's base64. `calls path 0`: the last commands Claude asked to run, whole.
const TRANSCRIPT = `
import base64, json, struct, sys
mode, path, start = sys.argv[1], sys.argv[2], int(sys.argv[3])
def images(c):
    for b in c if isinstance(c, list) else []:
        if b.get("type") == "image": yield b
        elif b.get("type") == "tool_result": yield from (x for x in images(b.get("content")) if x.get("type") == "image")
if mode == "image" and sys.argv[4].startswith("/"):
    with open(sys.argv[4], "rb") as p: sys.exit(print(base64.b64encode(p.read()).decode()))
f = open(path, "rb")
if mode == "image":
    f.seek(start)
    o = json.loads(f.readline())
    print(list(images(o["message"]["content"] if "message" in o else o["attachment"]["prompt"]))[int(sys.argv[4])]["source"]["data"])
    sys.exit()
if mode == "calls":
    f.seek(max(0, f.seek(0, 2) - (1 << 20)))
    calls = []
    for line in f:
        try: c = (json.loads(line).get("message") or {}).get("content")
        except ValueError: continue
        calls += [b["input"] for b in c if b.get("type") == "tool_use" and (b.get("input") or {}).get("command")] if isinstance(c, list) else []
    print(json.dumps([{k: c.get(k) for k in ("command", "description")} for c in calls[-8:]]))
    sys.exit()
# From its first bytes: the room for an image is the right one before it is loaded.
def sides(data):
    b = base64.b64decode(data[:64])
    if b[:4] == b"\\x89PNG": return struct.unpack(">II", b[16:24])
    if b[:3] == b"GIF": return struct.unpack("<HH", b[6:10])
    if b[:4] == b"RIFF" and b[12:16] == b"VP8X": return [1 + int.from_bytes(b[i:i + 3], "little") for i in (24, 27)]
    if b[:4] == b"RIFF" and b[12:16] == b"VP8L": n = int.from_bytes(b[21:25], "little"); return [1 + (n & 0x3fff), 1 + (n >> 14 & 0x3fff)]
    if b[:4] == b"RIFF" and b[12:16] == b"VP8 ": return [v & 0x3fff for v in struct.unpack("<HH", b[26:30])]
    if b[:2] != b"\\xff\\xd8": return None
    b, i = base64.b64decode(data[:1 << 18]), 2
    while i + 9 < len(b):
        if 0xc0 <= b[i + 1] <= 0xcf and b[i + 1] not in (0xc4, 0xc8, 0xcc): return struct.unpack(">HH", b[i + 5:i + 9])[::-1]
        i += 2 + int.from_bytes(b[i + 2:i + 4], "big")
def kept(source, ref):
    try: dim = sides(source["data"])
    except Exception: dim = None
    return {"media_type": source.get("media_type"), "ref": ref, "dim": dim}
def slim(o, off):
    t = o.get("type")
    if t == "attachment":
        a = o.get("attachment")
        ok = isinstance(a, dict) and a.get("type") == "queued_command"
        if ok:
            for k, im in enumerate(images(a.get("prompt"))): im["source"] = kept(im.get("source") or {}, [off, k])
        return {"type": t, "attachment": {k: a.get(k) for k in ("type", "prompt", "origin")}} if ok else None
    if t == "system" and o.get("subtype") == "turn_duration": return {"type": t, "subtype": "turn_duration"}
    if t == "queue-operation":
        c = o.get("content")
        ok = o.get("operation") in ("enqueue", "popAll") and isinstance(c, str) and not c.startswith("<task-notification>")
        return {"type": t, "operation": o["operation"], "content": c} if ok else None
    if t not in ("user", "assistant") or o.get("isSidechain") or o.get("isMeta") or o.get("isCompactSummary"): return None
    c = (o.get("message") or {}).get("content")
    for k, im in enumerate(images(c)): im["source"] = kept(im.get("source") or {}, [off, k])
    if isinstance(c, list):
        keep = []
        for b in c:
            k = b.get("type")
            if k == "tool_result":
                ims = list(images(b.get("content")))
                if ims: keep.append({"type": k, "tool_use_id": b.get("tool_use_id"), "content": ims})
            elif k == "tool_use": keep.append({"type": k, "id": b.get("id"), "name": b.get("name"), "input": {"file_path": (b.get("input") or {}).get("file_path")}})
            elif k == "thinking": keep.append({"type": k, "thinking": b.get("thinking")})
            else: keep.append(b)
        c = keep
    r, s = o.get("toolUseResult"), {"type": t, "message": {"content": c}}
    if o.get("isApiErrorMessage"): s["isApiErrorMessage"] = True
    if isinstance(r, dict) and "structuredPatch" in r:
        s["toolUseResult"] = {"filePath": r.get("filePath"), "structuredPatch": r["structuredPatch"], "type": r.get("type"), "content": r.get("content") if r.get("type") == "create" else None}
    if isinstance(r, dict) and isinstance(r.get("bashEditDiff"), dict):
        s["toolUseResult"] = {"bashEditDiff": {"files": r["bashEditDiff"].get("files") or []}}
    return s
records = lambda o, off: [slim(o, off)]
total = f.seek(0, 2)
if "/.system_generated/" in path:
    ${AGY_RECORDS.replaceAll("\n", "\n    ")}
    records = lambda o, off: agy(o, True)
    f.seek(0)
    while f.tell() < start: agy(json.loads(f.readline()), False)
f.seek(start)
at, out, size = start, [], 0
for line in f:
    if not line.endswith(b"\\n") or size > 4 << 20: break
    try: got = records(json.loads(line), at)
    except ValueError: got = []
    at += len(line)
    for o in got:
        if o: out.append(json.dumps(o, ensure_ascii=False)); size += len(out[-1])
sys.stdout.buffer.write(("%d %d\\n" % (at, total) + "\\n".join(out)).encode())
`;
const transcript = (machine, args, opts) => machine ? exec("hc", ["exec", "--on", machine, "python3", "-c", TRANSCRIPT, ...args], opts) : exec("python3", ["-c", TRANSCRIPT, ...args], opts);
const machineOf = (terminal) => terminal.includes("/") ? terminal.slice(0, terminal.indexOf("/")) : null;
const sh = (machine, script, args, opts) =>
  machine ? exec("hc", ["exec", "--on", machine, "sh", "-c", script, "_", ...args], opts) : exec("sh", ["-c", script, "_", ...args], opts);

// watchFolder sees only this machine. There, one command waits for all its chats, up to 50 s: few may run at once.
// A newer one ends the one before it. Of each chat it tells the size its transcript grew to, or the transcript of the session its Claude went on to, as after /clear.
const WAIT = `
import ctypes, glob, json, os, select, sys, time
chats, end, libc = json.loads(sys.argv[1]), time.time() + 50, ctypes.CDLL(None)
fd, me, last = libc.inotify_init1(os.O_CLOEXEC), str(os.getpid()), os.environ.get("XDG_RUNTIME_DIR", "/tmp") + "/herdr-chat-" + sys.argv[2]
with open(last, "w") as f: f.write(me)
def newer():
    try: return open(last).read() not in (me, "")
    except OSError: return True
for d in {last, *(os.path.dirname(p) for c in chats for p in c[:2])}: libc.inotify_add_watch(fd, d.encode(), 0x2 | 0x80 | 0x100)  # modify, moved to, create
def news(path, about, size):
    try:
        id = json.load(open(about))["sessionId"]
        new = os.path.basename(path) != id + ".jsonl" and glob.glob(os.path.dirname(os.path.dirname(path)) + "/*/" + id + ".jsonl")
        if new: return new[0]
    except (OSError, ValueError, KeyError): pass
    try: now = os.path.getsize(path)
    except OSError: return None
    return now if now != size else None
while True:
    found, left = [news(*c) for c in chats], end - time.time()
    if left < 0 or newer() or any(n is not None for n in found): break
    if select.select([fd], [], [], left)[0]: os.read(fd, 1 << 16)
if not newer(): os.remove(last)
print(json.dumps(found))
`;
// machine → {chats: session → {size, seen}, asked: those the command knows of, by: the copy that hears its end, seen, at}
const WAITS = new Map();
// Of this app: others may wait there for theirs.
const ME = Math.random().toString(36).slice(2);

const NEW = "No messages yet";
// The last thing a program that failed has said; hc says it in JSON.
function why(r) {
  const last = (r.stderr || r.stdout || "").trim().split("\n").at(-1);
  try { return JSON.parse(last).error.message; } catch { return last || "no answer"; }
}

// What to read, or, with nothing to read yet, a note telling why.
async function sessionOf(terminal) {
  const r0 = await hc(["get", terminal, "--json"]);
  if (r0.code !== 0) throw new Error(why(r0));
  const got = JSON.parse(r0.stdout);
  if (got.foreground?.name === "codex") return codexOf(terminal, got.foreground.pid, got.title);
  if (got.foreground?.name === "agy") return agyOf(terminal, got.foreground);
  const pid = got.foreground?.name === "claude" ? got.foreground.pid : null;
  if (!pid) return { note: "Waiting for Claude, Codex or Antigravity to start here" };
  const machine = machineOf(terminal);
  const r = await sh(machine, `
    exec 2>/dev/null
    cfg=$(tr '\\0' '\\n' < /proc/$1/environ 2>/dev/null | sed -n 's/^CLAUDE_CONFIG_DIR=//p')
    cfg=\${cfg:-$HOME/.claude}
    # The first match: formerNames repeats old session ids after it.
    id=$(grep -o '"sessionId":"[^"]*"' "$cfg/sessions/$1.json" | head -1 | cut -d'"' -f4)
    [ -n "$id" ] || exit 1
    cwd=$(grep -o '"cwd":"[^"]*"' "$cfg/sessions/$1.json" | head -1 | cut -d'"' -f4)
    f=$(ls "$cfg"/projects/*/"$id".jsonl 2>/dev/null | head -1)
    [ -n "$f" ] && printf '%s\\n%s\\n%s\\n' "$f" "$cwd" "$cfg/sessions/$1.json"`, [String(pid)]);
  const [path, cwd, about] = r.stdout.split("\n");
  if (!path && r.stderr.trim()) throw new Error(why(r));
  return path ? { path, cwd, about, machine } : { note: NEW };
}

async function agyOf(terminal, { pid, cwd }) {
  const machine = machineOf(terminal), r = await sh(machine, JOURNAL, [String(pid)]), path = r.stdout.trim();
  if (r.code !== 0) throw new Error(why(r));
  return { agent: "agy", cwd, machine, ...(path ? { path } : { note: NEW }) };
}

// Codex is told of by its server; one started without it has none.
async function codexOf(terminal, pid, title) {
  const machine = machineOf(terminal), path = `codex:${machine ?? ""}:${pid}`;
  const [sock, cwd] = (await sh(machine, SOCKET, [String(pid)])).stdout.split("\n");
  if (!sock) return { agent: "codex", path, machine, title, command: null, note: "Not connected" };
  const target = machine && JSON.parse((await hc(["machine", "ls", "--json"])).stdout).machines.find((m) => m.name === machine)?.target;
  if (machine && !target) throw new Error(`no ssh address for ${machine}`);
  return { agent: "codex", path, cwd, machine, title, command: proxy(sock, target) };
}

// --- transcript -> rows ---------------------------------------------------------------

const SKIP_USER = /^<(local-command|system-reminder|task-notification|bash-|user-prompt)/;

// A code block whose fence no backtick run inside can close.
const fence = (s, lang = "") => { const f = "`".repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${f}${lang}\n${s}\n${f}`; };

// Output whose format the command tells for sure: a file shown by `cat`, `head` and the like, a diff. Anything else stays plain.
// The highlighter knows a language by its name or its file extension: these are only extensions it lacks.
const LANGS = { mk: "makefile", nut: "js" };
const SHEBANG = { perl: "perl", python: "python", python3: "python", bash: "sh", sh: "sh", zsh: "sh", node: "js", ruby: "ruby" };
function outputLang(cmd, text) {
  if (/^git\s+(diff|show)\b/.test(cmd ?? "")) return "diff";
  const args = cmd?.match(/^(?:cat|head|tail|bat|less|more)\s+(.+)$/)?.[1].split(/\s+/).filter((a) => !/^-|^\d+$/.test(a));
  if (!args?.length) return "";
  return fileLang(args[args.length - 1]) || SHEBANG[text?.match(/^#!(?:\S*\/)?(?:env\s+)?(\w+)/)?.[1]] || "";
}
function fileLang(file) {
  const name = baseName(file), dot = name.lastIndexOf(".");
  if (/^(GNU)?makefile$/i.test(name)) return "makefile";
  return dot > 0 ? LANGS[name.slice(dot + 1).toLowerCase()] ?? name.slice(dot + 1).toLowerCase() : "";
}

// A file edit reads as in Claude's terminal: numbered lines, removed and added ones on red and green.
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
// As many lines as Claude's terminal shows: the rest is counted, not drawn.
const WROTE = 9, DIFF = 20, SHOWN = 200;
// An image named in a message: "[Image #2]" as Claude records it, "[Image 2]" as the input wrote it.
const CHIP = /\[Image #?(\d+)\]/g;
// What Claude takes as an image from its path, and what shows as one here.
const TAKEN = /\.(png|jpe?g|gif|webp)$/i, PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i;
function editHead({ file, hunks, content, shell }, cwd) {
  const path = cwd && file.startsWith(cwd + "/") ? file.slice(cwd.length + 1) : file;
  if (content != null) return [["Write(", path, ")"], `Wrote ${plural(content.split("\n").length, "line")}`];
  const n = (c) => hunks.reduce((s, h) => s + h.lines.filter((l) => l[0] === c).length, 0);
  return [shell ? [`${shell} `, path, ""] : ["Update(", path, ")"], null, n("+"), n("-")];
}
// How each kind of diff shows: "diff", "head" (its header line, opened by a click) or "hide". Kept by Herdr for every chat.
const DIFFS = "chat.diffs", SHOW = { edit: "diff", write: "diff", shell: "diff", outside: "diff", read: "diff" }, STRICT = ["diff", "head", "hide"];
const KINDS = [["edit", "Claude's edits"], ["write", "New files"], ["shell", "By commands"], ["outside", "Outside the project"]];
// The height of the line with the message answered.
const ASKED = 31;
const LOOKS = [["diff", "Diff"], ["head", "Header"], ["hide", "Hide"]];
const SETTINGS = [["Images in the chat", [["read", "Read, not mentioned"]], [["diff", "Show"], ["hide", "Hide"]]], ["Diffs in the chat", KINDS, LOOKS]];
let showsSet = 0; // how many times it was changed here
const diffsShown = () => ({ ...SHOW, ...herdr.shared(DIFFS) });
// Worked out as the row is read: word marks for a whole chat don't fit in a frame's time.
const withLines = (row, full) => Object.assign(row, { full, lines: editLines(row, full) });
// How many lines an edit draws folded, without working them out: rows weigh this much whether drawn yet or opened.
const folded = (row) => Object.assign(row, { size: row.content != null ? Math.min(row.content.split("\n").length, WROTE + 1)
  : Math.min(row.hunks.reduce((n, h) => n + 1 + h.lines.length, -1), DIFF + 1) });
function editLines({ hunks, content }, full) {
  const cut = (lines, max) => lines.length <= max ? lines : !full ? [...lines.slice(0, max), { kind: "…", more: true, text: `… +${lines.length - max} lines` }]
    : [...lines.slice(0, SHOWN), { kind: "…", more: true, text: lines.length > SHOWN ? `… +${lines.length - SHOWN} lines, fewer` : "… fewer lines" }];
  if (content != null) return cut(content.split("\n").map((text, i) => ({ kind: " ", n: i + 1, text })), WROTE);
  return cut(hunks.flatMap((h, k) => {
    let o = h.oldStart, n = h.newStart;
    const lines = h.lines.filter((l) => "+- ".includes(l[0])).map((l) => ({ kind: l[0], n: h.newStart == null ? null : l[0] === "-" ? o++ : (l[0] === " " && o++, n++), text: l.slice(1) }));
    // Removed lines and the added ones right after them pair up in order, to mark the words that changed.
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].kind !== "-" || lines[i - 1]?.kind === "-") continue;
      let d = i; while (lines[d]?.kind === "-") d++;
      let a = d; while (lines[a]?.kind === "+") a++;
      for (let j = 0; j < Math.min(d - i, a - d); j++) [lines[i + j].parts, lines[d + j].parts] = wordDiff(lines[i + j].text, lines[d + j].text) ?? [];
    }
    return k ? [{ kind: "…", text: "…" }, ...lines] : lines;
  }), DIFF);
}
// Each side of a diff takes its file's colors, context lines the new side's; a line splits where its color or a changed word does.
// Code reads as in Claude's terminal, dark in either theme: its red and green lines, changed words a step brighter.
const CODE = { bg: "#17191d", fg: "#f8f8f2", dim: "#7d828c", selection: "#3a5a8c" };
const diffColor = (kind) => kind === "+" ? { line: "#022800", word: "#0f5a0a" } : { line: "#3d0100", word: "#7a1410" };
const TOKEN = /\s+|\w+|[^\w\s]/gu;
// Each side as [token, changed] by the longest common run of tokens; null for lines too unlike to mark word by word.
function wordDiff(a, b) {
  const x = a.match(TOKEN) ?? [], y = b.match(TOKEN) ?? [];
  if (x.length * y.length > 4000) return null;
  const L = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const pa = [], pb = [];
  let i = 0, j = 0, shared = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { shared += /\S/.test(x[i]); pa.push([x[i++], false]); pb.push([y[j++], false]); }
    else if (j < y.length && (i === x.length || L[i][j + 1] >= L[i + 1][j])) pb.push([y[j++], true]);
    else pa.push([x[i++], true]);
  }
  const words = (t) => t.filter((w) => /\S/.test(w)).length;
  return shared >= 0.4 * Math.max(words(x), words(y)) ? [pa, pb] : null;
}

// `!cmd` typed at Claude's prompt: the command reads as the person's message, its output as a block on Claude's side.
function shellRow(s) {
  const cmd = s.match(/^<bash-input>([\s\S]*)<\/bash-input>/)?.[1].trim();
  if (cmd) return { kind: "user", text: /[\n`]/.test(cmd) ? fence(`! ${cmd}`) : `\`! ${cmd}\``, cmd };
  const out = s.match(/^<bash-stdout>([\s\S]*?)<\/bash-stdout><bash-stderr>([\s\S]*?)<\/bash-stderr>/);
  if (!out) return null;
  const text = [out[1], out[2]].filter((x) => x.trim()).join("\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return text.trim() ? { kind: "shell", text } : "";
}

// What Claude records in the person's name when stopped.
const STOPPED = /^\[Request interrupted by user( for tool use)?\]$/;

const PASTED = /<pasted_content id="[^"]*">\n?([\s\S]*?)\n?<\/pasted_content id="[^"]*">/g;

function userText(s) {
  const cmd = s.match(/<command-name>([^<]*)<\/command-name>(?:[\s\S]*?<command-args>([^<]*)<\/command-args>)?/);
  if (cmd) return `${cmd[1]} ${cmd[2] ?? ""}`.trim();
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  // Claude Code wraps pasted text in tags.
  s = s.replace(PASTED, "$1");
  // Lines break where the person broke them, which markdown would run together; a quote ends on its own line.
  s = s.split(/(^```[\s\S]*?^```)/m).map((p, k) => k % 2 ? p : p.replace(/^(>.*)\n(?!>|\n)/gm, "$1\n\n").replace(/([^\n])\n(?=[^\n])/g, "$1  \n")).join("");
  return SKIP_USER.test(s) ? "" : s;
}

// A message by its words: Claude's records lay it out and number its images in their own way.
const words = (s) => (userText(s) || s).replace(CHIP, "[Image]").replace(/\s+/g, "");

const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
const fileName = (p) => baseName(p.replace(/\/+$/, ""));
const blocks = (c) => typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
const userPic = (b) => ({ kind: "image", data: b.source?.data, ref: b.source?.ref, dim: b.source?.dim, media: b.source?.media_type, user: true });

// One record → rows appended to `rows`: {kind: user|text|thinking|tools|image, ...}.
function addRecord(rows, o) {
  // Claude's turn is over: background shells keep its status "working", but nothing more is coming.
  if (o.type === "system") {
    if (o.subtype === "turn_duration") { rows.idle = true; const last = rows.findLast((r) => r.kind === "text" || r.kind === "user"); if (last?.kind === "text") last.final = true; }
    return;
  }
  if (o.isSidechain || o.isMeta || o.isCompactSummary) return;
  // A message sent while Claude works is recorded where it took it in, as an attachment.
  const a = o.attachment;
  if (o.type === "attachment" && a?.type === "queued_command" && a.origin?.kind === "human") {
    const parts = blocks(a.prompt), text = userText(parts.filter((b) => b.type === "text").map((b) => b.text).join("\n")), pics = parts.filter((b) => b.type === "image").map(userPic);
    if (text) rows.push({ kind: "user", text, ...(pics.length > 0 && { pics }) }); else rows.push(...pics);
  }
  const m = o.message;
  if (!m) return;
  rows.idle = false;
  const e = o.toolUseResult;
  if (o.type === "user" && e?.structuredPatch && (e.structuredPatch.length || e.type === "create"))
    rows.push(folded({ kind: "edit", file: e.filePath, hunks: e.structuredPatch, content: e.type === "create" ? (e.content ?? "").replace(/\n$/, "") : null }));
  // A shell command that changed files gets their diffs too, as Claude's terminal shows under it.
  if (o.type === "user") for (const f of e?.bashEditDiff?.files ?? []) if (f.hunks?.length)
    rows.push(folded({ kind: "edit", file: f.filePath, hunks: f.hunks, content: null, shell: f.created ? "Created" : f.deleted ? "Deleted" : "Updated" }));
  let said, pics = [];
  for (const b of blocks(m.content)) {
    if (o.type === "user") {
      if (b.type === "text") {
        const t = STOPPED.test(b.text) ? { kind: "stopped" } : shellRow(b.text) ?? userText(b.text);
        if (t?.cmd) rows.cmd = t.cmd;
        if (t?.kind === "shell") t.lang = outputLang(rows.cmd, t.text);
        if (t?.kind) rows.push(t); else if (t) rows.push(said = { kind: "user", text: t });
      }
      else if (b.type === "image") pics.push(userPic(b));
      else if (b.type === "tool_result") for (const c of blocks(b.content)) if (c.type === "image") {
        const read = { kind: "image", data: c.source?.data, ref: c.source?.ref, dim: c.source?.dim, media: c.source?.media_type, path: rows.reads?.get(b.tool_use_id), at: rows.length };
        rows.push(read);
        (rows.read ??= []).push(read);
      }
    } else if (o.type === "assistant") {
      if (b.type === "text" && b.text.trim()) {
        // Images read before that the answer names, each file as last read: they go from there to their paragraph.
        const last = new Map((rows.read ?? []).filter((r) => r.path && b.text.includes(baseName(r.path))).map((r) => [r.path, r]));
        const images = [...last.values()].filter((r) => !r.named);
        for (const r of images) { r.named = true; (rows.leaving ??= []).push(r); }
        rows.push(o.isApiErrorMessage ? { kind: "text", text: `⚠ ${b.text}`, images, error: true } : { kind: "text", text: dropStrayFence(b.text), images });
      }
      else if (b.type === "thinking" && b.thinking?.trim()) rows.push({ kind: "thinking", text: b.thinking });
      else if (b.type === "tool_use") {
        if (b.name === "Read") (rows.reads ??= new Map()).set(b.id, b.input?.file_path);
        const last = rows[rows.length - 1];
        if (last?.kind === "tools") last.names.push(b.name); else rows.push({ kind: "tools", names: [b.name] });
      }
    }
  }
  // A message's own images show in it, as they did in the input; alone they are a row of their own.
  if (said && pics.length) said.pics = pics; else rows.push(...pics);
}

function toolsLine(names) {
  const n = new Map();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].map(([k, c]) => c > 1 ? `${k} ×${c}` : k).join(", ");
}

// --- markdown helpers -------------------------------------------------------------------

const PATHLIKE = /^(~\/|\/|\.{1,2}\/)?[\w.@~-]+(\/[\w.@~-]+)*\.[\w~]+(:\d+(:\d+)?)?$|^(~|\/)[\w.@~\/-]+$/;

function absPath(p, cwd) {
  if (p.startsWith("~/")) return home() + p.slice(1);
  if (p.startsWith("/")) return p;
  return `${cwd}/${p}`;
}

// Claude also names files relative to a folder above its own, the parent of a directory it was added.
async function locate(machine, abs, cwd) {
  const rel = abs.startsWith(cwd + "/") ? abs.slice(cwd.length + 1) : null, paths = [abs];
  if (rel) for (let d = cwd; d.length > home().length && d.includes("/");) { d = d.slice(0, d.lastIndexOf("/")); paths.push(`${d}/${rel}`); }
  const r = await sh(machine, 'for p; do [ -e "$p" ] && { printf %s "$p"; exit; }; done', paths).catch(() => null);
  return r?.stdout || null;
}

// Copies a file of another machine here, past the mod: what a command tells it is cut at 8 MB.
async function fetchFile(machine, abs, cwd, file) {
  const r = await exec("sh", ["-c", 'hc exec --on "$1" cat "$2" > "$3"', "_", machine, await locate(machine, abs, cwd) ?? abs, file]);
  if (r.code !== 0) throw new Error(r.stderr);
}

// A bare fence that never closes is a stray closer, as after ```bash nested in ```markdown with three backticks
// each: it would turn the rest of the message into code.
function dropStrayFence(md) {
  const lines = md.split("\n");
  let open = null;
  for (const [i, line] of lines.entries()) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!m) continue;
    if (!open) open = { i, fence: m[1], info: m[2].trim() };
    else if (m[1][0] === open.fence[0] && m[1].length >= open.fence.length && !m[2].trim()) open = null;
  }
  if (open && !open.info) lines.splice(open.i, 1);
  return lines.join("\n");
}

// "> " typed and then code pasted marks only its first line: the code's other lines, blank ones inside it
// included, join the quote as one fenced block, which markdown would otherwise end at them.
function quotePasted(md) {
  const lines = md.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    // Pasted paragraphs: single blank lines between them, and a wider gap where the message goes on.
    if (/^> {0,3}\S/.test(lines[i]) && (i === 0 || !lines[i - 1].startsWith(">"))) {
      let end = i + 1;
      while (end < lines.length && !lines[end].startsWith(">") && !(!lines[end].trim() && !lines[end + 1]?.trim())) end++;
      if (end < lines.length - 1 && !lines[end].trim() && lines.slice(i + 1, end).some((l) => !l.trim())) {
        out.push(lines[i], ...lines.slice(i + 1, end).map((l) => (l.trim() ? `> ${l}` : ">")));
        i = end - 1;
        continue;
      }
    }
    if (!/^> {5,}\S/.test(lines[i])) { out.push(lines[i]); continue; }
    const code = [lines[i].slice(2)];
    for (let k = i + 1; k < lines.length && !lines[k].startsWith(">"); k++) {
      const next = lines.slice(k).find((l) => l.trim());
      if (!/^ {4,}\S/.test(lines[k].trim() ? lines[k] : next ?? "")) break;
      code.push(lines[k]);
      i = k;
    }
    const cut = Math.min(...code.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
    out.push("> ```", ...code.map((l) => `> ${l.slice(cut)}`), "> ```");
  }
  return out.join("\n");
}

// `path:line` code spans become links; links with a non-web target point at files.
// What a search looks for: its words in a row, whatever their case and the Markdown marks between them.
const findRe = (q) => new RegExp(q.trim().split(/\s+/).map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("[*_`~]*\\s+[*_`~]*"), "giu");
// Its places in a text as [start, end]: a link's address isn't on screen, so it isn't one.
function findIn(src, re) {
  const urls = src.includes("](") ? [...src.matchAll(/\]\([^)\s]*\)/g)].map((m) => [m.index, m.index + m[0].length]) : [];
  return [...src.matchAll(re)].map((m) => [m.index, m.index + m[0].length]).filter(([a, b]) => !urls.some(([x, y]) => a < y && b > x));
}
const FOUND = { text: ["#ffd54a80", "#ff8c1acc"], code: ["#7a6200", "#c25700"] };

function linkFiles(md, cwd) {
  const parts = md.split(/(```[\s\S]*?```)/);
  return parts.map((part, i) => i % 2 ? part : part
    // Markdown itself makes links only of web addresses.
    .replace(/`[^`\n]+`|(?<=^|[\s*]|(?<!\])\()file:\/\/\/[^\s<>`)]*[^\s<>`).,;:!?*](?![^[\]\n]*\]\()/gm, (m) => m[0] === "`" ? m : `[${m.replace(/[_*~]/g, "\\$&")}](${m})`)
    .replace(/(?<!\[)`((?:https?|file):\/\/[^\s`]+)`(?!\])/g, (_m, u) => `[\`${u}\`](${u.replace(/\(/g, "%28").replace(/\)/g, "%29")})`)
    .replace(/(?<!\[)`([^`\n]+)`(?!\])/g, (m, p) => PATHLIKE.test(p) && p.includes("/") || /\.\w+:\d+$/.test(p) ? `[\`${p}\`](file://${encodeURI(absPath(p, cwd))})` : m)
    .replace(/\]\((?!https?:|mailto:|file:|#)([^)\s]+)\)/g, (_m, p) => `](file://${encodeURI(absPath(p.replace(/^<|>$/g, ""), cwd))})`)
  ).join("");
}

const IMAGE = /!\[[^\]]*\]\(<?((?:~|\/)[^)>\s]+\.(?:png|jpe?g|gif|webp|svg))>?\)/g;
// An image file named by its path in a code span: shown too, when the file is there.
const NAMED_IMAGE = /`([^`\s]*\/[^`\s]+\.(?:png|jpe?g|gif|webp))`/g;

// A sound file an answer names: in a code span, a link, or by its `file://` address.
const NAMED_SOUND = /(?:`|\]\(<?)(?:file:\/\/)?((?!https?:)[^`()<>\s]*\/[^`()<>\s]+\.(?:wav|mp3|og[ga]|opus|flac|m4a|aac))[`>)]|file:\/\/(\/[^\s<>`)]+\.(?:wav|mp3|og[ga]|opus|flac|m4a|aac))/g;

// What plays, whichever chat shows it: { file, at, since }, seconds and when it started from there.
let SOUND = null;
const HEARD = new Map(); // file → the second it was left at
const soundAt = (file) => SOUND?.file === file ? SOUND.at + (Date.now() - SOUND.since) / 1000 : HEARD.get(file) ?? 0;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
// As wide from the start as at the end, for the slider by it to stay.
const played = (at, long) => `${clock(at).padStart(clock(long).length, "0")} / ${clock(long)}`;
// One player at a time, that of a chat before a mod reload too; its number may have gone to another program since.
const HUSH = 'p=$(cat "$1" 2>/dev/null); [ "$p" ] && grep -qa ffplay "/proc/$p/cmdline" 2>/dev/null && kill "$p"; ';

// The player goes by itself: a command of a mod's own may not take as long as a song.
function playSound(file, at) {
  if (SOUND) HEARD.set(SOUND.file, soundAt(SOUND.file));
  const now = SOUND = { file, at, since: Date.now() };
  exec("sh", ["-c", `${HUSH}command -v ffplay > /dev/null || { echo "ffplay is not installed" >&2; exit 1; }
    ffplay -nodisp -autoexit -loglevel quiet -ss "$2" "$3" > /dev/null 2>&1 & echo $! > "$1"`, "_", `${CACHE}/playing`, String(at), file])
    .then((r) => { if (r.code !== 0) throw r.stderr; })
    .catch((e) => { if (SOUND === now) { SOUND = null; HEARD.set(file, at); } notify({ title: `Can't play ${baseName(file)}`, body: String(e), level: "error" }); });
}

function pauseSound() {
  HEARD.set(SOUND.file, soundAt(SOUND.file));
  SOUND = null;
  exec("sh", ["-c", HUSH, "_", `${CACHE}/playing`]).catch(() => {});
}

// A path in the person's message, dropped or typed: quoted when it has spaces.
const NAMED = /(?<=^|\s|(?<!\])\()(?:'((?:~|\/)[^'\n]+)'|"((?:~|\/)[^"\n]+)"|((?:~\/|\/)[^\s'"`)]*[^\s'"`).,;:!?]))/gm;
// "/api/users" is prose: a path has an extension or starts where files live.
const isFile = (p) => /^(~|\/(home|tmp|var|etc|usr|opt|mnt|media|run|root|srv))\/./.test(p) || /^\/.*\.\w+(:\d+){0,2}$/.test(p);
// A message with the dropped files' paths in it, and those of the images if they go so.
const withPaths = (m, files, image) => [...m.images.entries()].reduceRight((text, [i, { range, a }]) =>
  a.n && !image ? text : text.slice(0, range.start) + (a.n ? image : quoted)(files[i]) + text.slice(range.end), m.content).trim();
const quoted = (p) => !/[\s'"]/.test(p) ? p : p.includes("'") ? `"${p}"` : `'${p}'`;
const short = (s, max) => s.length <= max ? s : `${s.slice(0, Math.ceil(max / 2) - 1)}…${s.slice(-Math.floor(max / 2))}`;
// No-break spaces pad the chip inside its highlight, as the input's token is padded; no-break hyphens keep it on one line.
const chip = (s) => `\u2060\u00a0${s.replace(/[\\`*_~[\]<>]/g, "\\$&").replace(/ /g, "\u00a0").replace(/-/g, "\u2011")}\u00a0\u2060`;

// The files a message names, each path in it a chip that opens the file.
function namedFiles(text) {
  const files = new Set();
  const md = text.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, i) => i % 2 ? part : part.replace(NAMED, (m, a, b, c) => {
    const path = a ?? b ?? c;
    if (!isFile(path)) return m;
    files.add(path);
    const url = encodeURI(absPath(path)).replace(/[()]/g, (x) => x === "(" ? "%28" : "%29");
    return `[${chip(short(fileName(path), 40))}](file://${url})`;
  })).join("");
  // More is a pasted log or traceback, which reads as it is.
  return files.size > 8 ? { md: text, files: [] } : { md, files: [...files] };
}

// Splits markdown around ```mermaid blocks, ![](local image) references and the image rows it names.
function pieces(md, images = []) {
  const out = [], left = [...images], heard = new Set();
  let at = 0;
  for (const m of md.matchAll(/```mermaid\n([\s\S]*?)```/g)) {
    textPieces(out, md.slice(at, m.index), left, heard);
    out.push({ mermaid: m[1] });
    at = m.index + m[0].length;
  }
  textPieces(out, md.slice(at), left, heard);
  if (left.length) out.push({ images: left.map((row) => ({ row })) });
  return out;
}

// Images go after the paragraph that references them, in one row, so its text reads unbroken; a sound's player, at its first mention.
function textPieces(out, md, left, heard) {
  for (const para of md.split(/(?<=\n[ \t]*\n)/)) {
    const files = [];
    const text = para.replace(IMAGE, (_m, file) => { files.push({ file }); return ""; });
    for (const row of left.filter((r) => para.includes(baseName(r.path)))) { files.push({ row }); left.splice(left.indexOf(row), 1); }
    const shown = (file) => files.some((f) => baseName(f.file ?? f.row.path) === baseName(file));
    for (const [, file] of text.matchAll(NAMED_IMAGE)) if (!shown(file)) files.push({ file, named: true });
    const last = out[out.length - 1];
    if (last?.md != null) last.md += text;
    else if (text.trim()) out.push({ md: text });
    if (files.length) out.push({ images: files });
    const sounds = [...para.matchAll(NAMED_SOUND)].map(([m, a, b]) => { try { return m.includes("file://") ? decodeURI(a ?? b) : a; } catch { return a ?? b; } }).filter((f) => !heard.has(f) && heard.add(f));
    if (sounds.length) out.push({ sounds });
  }
}

// The terminal's last rows as text, and the row they begin at. Null without a view of it.
// Only the text crosses over: a screen of cells is thousands of objects to make.
function lastRows(terminal, count) {
  const total = terminalRows(terminal, 0, 0)?.total;
  if (!total) return null;
  const from = Math.max(0, total - count);
  const texts = herdr.terminalText?.(terminal, from, count)?.rows ?? terminalRows(terminal, from, count).rows.map((r) => r.cells.map((c) => c.text || " ").join("").trimEnd());
  return { total, from, texts };
}

// Claude's prompt box: the rows between the last two rules, "❯ " then two-space indents.
// Its TUI wraps lines itself, so a row break is a newline unless the next word wouldn't have fit.
// Returns the draft and, per box row, its screen row and where it starts in the draft.
function promptBox(terminal, { from, texts } = lastRows(terminal, 100) ?? {}) {
  if (!texts) return null;
  const rules = texts.flatMap((s, i) => /^─{8,}$/.test(s) ? [i] : []);
  if (rules.length < 2) return null;
  const [a, b] = rules.slice(-2);
  // Antigravity marks its prompt as it does a message said and a dialog's option: the box is as wide as the screen, with a status line under it.
  const agy = texts[a + 1]?.startsWith(">") && texts[a].length === texts[b].length && texts.slice(b + 1).filter((s) => s.trim()).length < 3;
  if (!agy && !texts[a + 1]?.startsWith("❯")) return null;
  const rows = terminalRows(terminal, from + a, b - a).rows;
  // Without faint marks a hint can't be told from a draft: the draft then stays in Claude's prompt.
  if (rows[1].cells[0]?.faint === undefined) return null;
  const width = rows[0].cells.length - 4;
  // Claude's hints are faint: they aren't the draft.
  const typed = (i) => rows[i].cells.map((c) => c.faint ? " " : c.text || " ").join("").trimEnd().slice(2);
  let draft = "";
  const lines = [];
  for (let i = 1; i < b - a; i++) {
    const cells = rows[i].cells.slice(2), text = typed(i);
    if (i > 1) {
      const prev = typed(i - 1), word = text.split(" ")[0];
      draft += prev.length + 1 + word.length > width ? " " : "\n";
    }
    lines.push({ row: from + a + i, at: draft.length, cells });
    draft += text;
  }
  // Its hint isn't faint, only gray.
  if (agy && /\(shift\+tab to cycle\)$/.test(draft)) draft = "";
  return { draft, lines };
}

// The draft offset (UTF-16) at a screen cell, or null outside the box.
function offsetAt(box, cell) {
  const line = box.lines.find((l) => l.row === cell.row);
  if (!line) return null;
  let col = 2, at = line.at;
  for (const c of line.cells) {
    if (col >= cell.col) break;
    col += c.wide ? 2 : 1;
    at += (c.text || " ").length;
  }
  return Math.min(at, box.draft.length);
}

// The dialog Claude waits on (a question or a permission) lives only on screen: a rule, what it is about, what is to be
// run between two dashed rules, the question, its options ("❯" marks the current one) with indented details, the keys.
// One taller than the terminal has its top cut, so it is told from the bottom up. `waits`: Claude says it waits.
function askBox(terminal, waits) {
  const { texts } = lastRows(terminal, 100) ?? {};
  if (!texts) return null;
  const width = Math.max(...texts.map((s) => s.length));
  // A dialog's top is a ─ or ▔ rule; the prompt box's starts with "❯", and isn't one.
  const a = texts.findLastIndex((s) => /^[─▔]{8,}$/.test(s));
  if (texts[a + 1]?.startsWith("❯") || a < 0 && !waits) return null;
  let rest = texts.slice(a + 1);
  const dashes = rest.flatMap((s, i) => /^\s*╌{8,}$/.test(s) ? [i] : []), end = dashes.at(-1), start = dashes.at(-2) ?? -1;
  const [title, ...about] = end == null || start < 0 ? [] : rest.slice(0, start).map((s) => s.trim()).filter(Boolean);
  const body = end == null ? null : rest.slice(start + 1, end).map((s) => s.replace(/^ (│ ?)?/, "")).join("\n");
  if (end != null) rest = rest.slice(end + 1);
  // A request nobody answers is refused by Claude Code itself: it tells when, maybe over two lines.
  let blocks = null;
  const b = rest.findIndex((s) => /automatically block this request in/.test(s));
  if (b >= 0) {
    const n = /session/.test(rest[b]) ? 1 : 2;
    blocks = rest.slice(b, b + n).map((s) => s.trim()).join(" ").match(/request in (.+?)(?:,|\.?$)/)?.[1] ?? "";
    rest.splice(b, n);
  }
  const NUMBERED = /^(\s*(?:❯\s*)?)(\d+\.|▸)\s+(.*)$/;
  // With no numbers the options are the lines in a column with the current one.
  let option = (s) => s.match(NUMBERED);
  if (!rest.some(option)) {
    const at = rest.findIndex((s) => /^\s*❯\s+\S/.test(s)), col = rest[at]?.search(/[^\s❯]/);
    if (at >= 0 && waits) {
      let k = at;
      while (rest[k - 1]?.trim()) k--;
      const under = new Set();
      for (; rest[k]?.trim(); k++) if (rest[k].search(/[^\s❯]/) === col) under.add(rest[k]);
      option = (s) => under.has(s) ? [s, s.slice(0, col), "", s.slice(col)] : null;
    }
    else if (!waits || !rest.some((s) => s.trim())) return null;
    // No options at all: it is shown as it is, to be answered by keys or in the terminal.
    else return { raw: (body == null ? rest : texts.slice(a + 1)).map((s) => s.replace(/^ /, "")).join("\n").replace(/^\n+|\s+$/g, ""), options: [], current: 0, tail: [], blocks };
  }
  const lead = [], options = [], tail = [];
  let current = 0, last = "";
  for (const s of rest) {
    const m = option(s), opt = options.at(-1), text = s.trim();
    if (m) {
      if (m[1].includes("❯")) current = options.length;
      // "Opus 5.5 ✔     For complex work", "Yes, and switch to auto mode · auto mode handles…": the label, then what it means.
      const [label, ...more] = m[3].split(/\s{2,}| · /);
      options.push({ num: m[2] === "▸" ? "" : m[2], label, more });
    }
    else if (!opt) lead.push(text);
    else if (/^\s{4,}\S/.test(s)) {
      // Wrapped, as its first word didn't fit, it goes on with the line before.
      const wrapped = last.length + 1 + text.split(" ")[0].length > width - 1;
      if (!wrapped) opt.more.push(text); else if (opt.more.length) opt.more[opt.more.length - 1] += ` ${text}`; else opt.label += ` ${text}`;
    }
    else if (text && !/^[↑↓] \d+ more/.test(text)) tail.push(text.split(" · ").filter((k) => !/^ctrl\+x r /.test(k)).join(" · "));
    last = s;
  }
  // A question of several tabs begins with them.
  const tabs = /^Ask\s{2,}/.test(lead[0] ?? "") ? lead.shift().split(/\s{2,}/).slice(1).join(" · ") : null;
  const paras = lead.join("\n").trim().split(/\n{2,}/), q = paras.findLastIndex((p) => p.endsWith("?")), at = q < 0 ? paras.length - 1 : q;
  return { title: title ?? tabs, about: about.join(" "), body, cut: a < 0 && start < 0 && body != null, notes: paras.slice(0, at).join("\n\n"), question: paras[at], more: paras.slice(at + 1).join("\n\n"), options, current, tail, blocks };
}

// --- the view ---------------------------------------------------------------------------

// Where each session's chat was read, from its top and so from its bottom too: opened again, it is there.
const POS = "positions", KEEP = 50;
function loadPos(path) { try { return JSON.parse(localStorage.getItem(POS) ?? "{}")[path] ?? null; } catch { return null; } }
function savePos(path, { y, h, c, w, place, row, first, until, unseen, n, fresh, own }) {
  let all; try { all = JSON.parse(localStorage.getItem(POS) ?? "{}"); } catch { all = {}; }
  const was = all[path];
  if (was && Math.abs(was.y - y) < 1 && Math.abs(was.h - h) < 1 && Math.abs(was.c - c) < 1 && was.w === w && was.first === first && was.until === until && was.unseen === unseen && was.n === n && was.own === own) return;
  all[path] = { y, h, c, w, place, row, first, until, unseen, n, fresh, own, at: Date.now() };
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP);
  localStorage.setItem(POS, JSON.stringify(Object.fromEntries(keep)));
}

// What was typed, by terminal: a reload or restart makes a new copy that finds no old one to take it from.
// Every open chat looks many times a second, and each answer is copied into JS: for a moment one serves every look at a pane.
const seen = new Map();
function paneNow(id) {
  let was = seen.get(id);
  if (!(Date.now() - was?.at < 100)) seen.set(id, was = { at: Date.now(), pane: !id ? null : herdr.pane ? herdr.pane(id) : panes().find((p) => p.pane === id) });
  return was.pane;
}
const agentIn = (p) => p?.program?.key ? ["claude", "codex", "antigravity"].find((k) => k === p.program.key) : { "claude-code": "claude", codex: "codex", antigravity: "antigravity" }[p?.app];

const QUIT_MS = 1500;

// The room for "Working…" under the rows.
const FOOT = 36;

// A slash command opening a message: Claude's own, a skill's or a custom one.
const SLASH_RE = /^\/[\w:.-]+(?=\s|$)/;
// Slash commands by agent: `ask` has it list them, run in the session's folder on its machine; `terminal`: those it
// leaves out of that list, as they only work in its terminal, where the chat sends them.
const SLASH = {
  claude: {
    // Nothing is sent to the model; no hooks, no MCP servers, no session left behind.
    ask: `cd "$1" 2>/dev/null; PATH="$PATH:$HOME/.local/bin"
printf '%s\\n' '{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}' |
  timeout 25 claude -p --input-format stream-json --output-format stream-json --verbose --strict-mcp-config --no-session-persistence --settings '{"disableAllHooks":true}'`,
    read(out) {
      for (const line of out.split("\n")) if (line.includes('"control_response"')) return JSON.parse(line).response?.response?.commands;
    },
    terminal: `add-dir Add a working directory for file access
artifacts List your artifacts and those shared with you
background Detach this session to run as a background agent
branch Branch the conversation at this point
btw Ask a side question without adding to the conversation
bug Report a bug or share your conversation
cd Move this session to another working directory
chrome Configure Claude in Chrome
copy Copy the last response to the clipboard
desktop Continue this session in the desktop app
diff Review the changes in the working tree
exit,quit Exit Claude Code
export Export the conversation as plain text
feedback Send product feedback
fork Copy the conversation into a new background session
help Show help and available commands
hooks View hook configurations
ide Manage IDE integrations and show status
install-github-app Install the Claude GitHub App for a repository
keybindings Open the keyboard shortcuts file
login Sign in to your Anthropic account
logout Sign out from your Anthropic account
memory Edit CLAUDE.md files and auto memory
mobile Show a QR code for the mobile app
permissions Manage allow, ask and deny rules for tools
plan Have Claude write a plan first
plugin Manage plugins
release-notes View what changed in Claude Code
remote-control Make this session available from claude.ai
restart Restart Claude Code and resume this session
resume Resume a conversation, or open the session picker
rewind,checkpoint,undo Rewind the conversation or code to an earlier point
sandbox Toggle sandbox mode
ship Commit, push, open a pull request and watch it
skills List available skills
status Show version, model, account and connectivity
statusline Configure the status line
steward Watch the open pull request and push fixes
subtask Hand a task to a subagent that knows the conversation
tasks,bashes View and manage background work
teleport,tp Pull a cloud session into this terminal
terminal-setup Install a Shift+Enter keybinding for newlines
theme Change the color theme
tui Set the terminal's renderer
upgrade Open the upgrade page
voice Toggle voice dictation
workflows Watch, pause or resume workflows`.split("\n").map((l) => {
      const [, names, description] = l.match(/^(\S+) (.*)$/), [name, ...aliases] = names.split(",");
      return { name, aliases, description };
    }),
  },
};
SLASH.codex = { terminal: COMMANDS };
SLASH.agy = { ...AGY_SKILLS, terminal: AGY_COMMANDS };
const DRAFTS = "drafts";
// transcript:line offset,index of a dropped image → its file name, which Claude's transcript doesn't keep.
const NAMES = "image-names";
const namesAll = () => { try { return JSON.parse(localStorage.getItem(NAMES) ?? "{}"); } catch { return {}; } };
// terminal → the messages sent and not taken by it yet, in order. They wait as long as it takes, a restart included.
const OUTBOX = "outbox";
const outboxAll = () => { try { return JSON.parse(localStorage.getItem(OUTBOX) ?? "{}"); } catch { return {}; } };
// One try at a time to send a message, whichever copy of the chat makes it, and none once it went or was taken back.
const CLAIM = `mkdir -p "$1" && cd "$1" && exec 9> "$2.lock" && flock 9 || exit 1; [ -e "$2.gone" ] && exit 1; [ -e "$2.sent" ] && { echo was; exit; }
`;
// hc waits for a draft in the terminal's prompt. Stopped meanwhile it sends nothing, and an app that quit leaves it to finish.
const SEND = `${CLAIM}env -u HC_TERMINAL_ID -u HC_SCOPE timeout 500 hc send "$3" "$4" 9>&- & p=$!; echo $p > "$2.pid"
[ -e "$2.gone" ] && kill $p; wait $p; c=$?; [ $c = 0 ] && touch "$2.sent"; rm -f "$2.pid"; exit $c`;
const TAKE_BACK = `mkdir -p "$1" && cd "$1" || exit 1; touch "$2.gone"; [ -e "$2.pid" ] && kill $(cat "$2.pid"); exec 9> "$2.lock"; flock 9; find . -type f -mtime +3 -delete; [ ! -e "$2.sent" ]`;
function draftsAll() { try { return JSON.parse(localStorage.getItem(DRAFTS) ?? "{}"); } catch { return {}; } }

// A row keeps what it drew: the chat's own render only places rows, so a new row or a tick rebuilds no other.
class Row extends View {
  init(props) { this.p = props; }
  update(props) { this.p = props; }
  render() { return this.p.chat.drawRow(this.p.i); }
}

// Drawn apart from the chat: it follows every scroll.
class Bar extends View {
  init(props) { this.chat = props.chat; }
  render() { return this.chat.drawBar(); }
}

// The message what is read answers, once it has gone out above.
class Asked extends View {
  init(props) { this.chat = props.chat; }
  // Moved as it is drawn, with the rows: a frame later its edge would crawl over them.
  render() { this.chat.moveAsked(); return this.chat.drawAsked(); }
}

export default class Chat extends View {
  // Following the bottom is the scroll area's own job: it lands there in the frame the rows grow or reflow.
  get stick() { return this._stick; }
  set stick(on) {
    // The end is the last row's again, not that of an old place looked at.
    if (on && this.until != null) { this.until = null; this.remake = true; }
    this.paging = false;
    this._stick = on; this.keepToEnd();
  }

  get cap() { return this._cap; }
  set cap(y) { this._cap = y; this.keepToEnd(); }

  get lift() { return this._lift; }
  set lift(lift) { this._lift = lift; this.keepToEnd(); }

  // Down to one's own message at the top, where the area can be told of it: else a page at a time.
  // While rows go away above, that message is not where it was.
  keepToEnd() {
    const s = this.scroll, stick = s?.stick_to_bottom, held = this.cap != null && this.pushed == null;
    stick?.(Boolean(this.stick && this.toOwn == null && (!held || stick.length > 1 && !this.lift)), held ? this.cap : undefined);
  }

  init(_props, cx) {
    for (const k of ["attach", "takeOver", "hold", "slide", "drawPast", "page", "next", "goTo", "goToRow", "goToShare", "send",
      "pageToOwn", "key", "interrupt", "openFind", "closeFind", "findUp", "findBack", "unqueue", "complete", "ctrlC", "ctrlD", "drop", "giveBack", "takeDraft", "leave", "openViewer"]) {
      const f = this[k];
      this[k] = (...args) => { this.log(k, /^(number|string)$/.test(typeof args[0]) ? String(args[0]) : undefined); return f.apply(this, args); };
    }
    this.views = new Map(); // first row index of a drawn item → its Row
    this.redraw = new Set(); // Row indices, or null for the chat itself, waiting on a loaded file
    this.sent = new Map(); // a pending message → its images, { file, name }
    this.rows = [];
    this.idle = 0; // ticks passed over while hidden
    this.pending = [];
    this.out = []; // those of them not sent yet, { id, text, content, images, draft, path }
    this.queued = new Set(); // the pending messages Claude has in its queue
    this.drafts = new Map(); // a pending message → its input content, for one with tokens
    this.session = null; // { terminal, path, cwd, size }
    this.sliders = new Map(); // sound file → its player's { state, long, rows, held }
    this.assets = new Map(); // key → app-relative path, or null while being made
    this.scroll = ScrollHandle.new();
    this.scroll.keep_place?.(true);
    this.bar = cx.new(Bar, { chat: this });
    this.over = cx.new(Asked, { chat: this });
    this.askFocus = cx.focus_handle();
    this.input = TextareaState.new({ placeholder: `Message${{ claude: " Claude", codex: " Codex", antigravity: " Antigravity" }[agentIn(panes().find((p) => p.pane === props()?.pane))] ?? ""}…` });
    this.input.set_auto_grow(1, 8);
    // The thumbnails over the input follow its tokens: one deleted takes its image away.
    this.input.on("change", (_e, cx) => {
      this.log("input", this.input.value().length);
      const ids = this.input.tokens().map((s) => s.token.id).join();
      if (ids !== this.tokenIds) { this.tokenIds = ids; cx.notify(); }
      // A known command typed out to its space becomes a chip, as a completed one does.
      const cursor = this.input.selected_range().end, word = this.slashWord(cursor);
      const typed = this.slashWord(cursor - 1, true) ?? this.slashWord(this.input.value().search(/\s/), true);
      if (word || typed) this.loadCommands();
      if (typed && this.commands().some((c) => c.name === typed.name || c.aliases?.includes(typed.name))) this.chipCommand(typed, typed.name);
      // The suggestions follow every key while a command is typed, and go with it.
      if (word || this.slashShown) { this.slashShown = Boolean(word); cx.notify(); }
    });
    this.input.on("focus", () => { this.inputFocused = true; });
    this.input.on("blur", () => { this.inputFocused = false; });
    this.findInput = InputState.new({ placeholder: "Find…" });
    this.findInput.on("change", (_e, cx) => this.search(cx));
    this.findInput.on("focus", () => { this.finding = true; });
    this.findInput.on("blur", () => { this.finding = false; });
    // Holds the whole chat: an edit's selection stays drawn while the keyboard is in the input.
    this.focus = cx.focus_handle();
    // A pasted image is kept as a file; its token marks where in the text it goes.
    this.attached = [];
    this.input.on("paste_other", (_e, cx) => {
      const n = this.nextImage(), id = `image-${Date.now()}`, file = `${CACHE}/paste-${id}.png`;
      cx.spawn(async (cx) => {
        const r = await exec("sh", ["-c", 'wl-paste --type image/png > "$1"', "_", file]);
        if (r.code !== 0) return notify({ title: "No image pasted", body: r.stderr, level: "error" });
        this.attached.push({ id, file, n });
        this.input.replace_with_token({ id, text: `[Image ${n}]`, label: `Image ${n}` });
        cx.notify();
      });
    });
    if (checking()) return;
    cx.spawn(async (cx) => {
      await mkdir(MOVES, { recursive: true }).catch(() => {});
      for (const f of await readdir(MOVES).catch(() => [])) if (parseInt(f) < Date.now() - 3 * 86400e3) await unlink(`${MOVES}/${f}`).catch(() => {});
    });
    const old = LAST.get(props()?.terminal);
    if (old?.session?.path) { this.takeOver(old, cx); this.sendOut(cx); }
    else {
      if (props()?.transcript) this.preview(props().transcript, cx); else this.attach(props()?.terminal, cx);
      this.sendLeft(props()?.terminal, cx);
    }
    this.restoreDraft(props()?.terminal);
    // Claude's prompt is the person's while the pane shows the terminal: only a chat on screen takes its draft.
    if (panes().find((p) => p.pane === props()?.pane)?.view === "chat") this.takeDraft(props()?.terminal, cx);
    if (!BOUND) {
      BOUND = true;
      cx.bind_keys(["tab", "enter"].map((k) => ({ keystroke: k, action: `chat_${k}`, context: "Chat > Input" })));
      cx.bind_keys([{ keystroke: "up", action: "chat_up", context: "Unqueue > Input" }]);
      cx.bind_keys(["pageup", "pagedown", "ctrl-end", "escape", "ctrl-c", "ctrl-f", "ctrl-shift-v", "shift-tab", "shift-enter", "alt-enter"].flatMap((k) => ["Chat > Input", "Chat"].map((context) => ({ keystroke: k, action: `chat_${k}`, context }))));
    }
    // Measured rows grow the list after a draw: a cheap look keeps it at the bottom.
    cx.timer.every(150, (cx) => {
      if (this.session?.machine && this.session.path && this.session.agent !== "codex") this.waitThere(this.session, cx);
      // Behind another tab nothing moves: a look a second does, till it shows or has something to draw.
      if (this.tab && focused()?.tab !== this.tab && !this.dirty && !this.remake && this.showsSeen === showsSet && this.idle < 6) { this.idle++; return; }
      const ticks = this.idle + 1;
      this.idle = 0; this.showsSeen = showsSet;
      this.logView();
      this.logTerminal();
      const { start, end } = this.input.selected_range();
      if (`${start}-${end}` !== this.cursor) this.log("cursor", this.cursor = `${start}-${end}`);
      this.saveLog();
      this.applyShows(cx);
      if (this.canUnqueue() !== this.upTakes) cx.notify();
      this.tuck(cx);
      // Seen here, the rows that came were cut short as too long a script, and the reading with them.
      if (this.growing) { this.growing = false; this.remake = true; this.follow(this.session, cx); }
      if (this.remake) { this.syncViews(cx); this.remake = false; cx.notify(); }
      if (this.dirty) {
        this.steady(cx);
        this.dirty--;
        for (const i of this.redraw) { const v = i == null ? null : this.views.get(i); if (i == null) cx.notify(); else if (v) cx.notify(v); }
        if (!this.dirty) this.redraw.clear();
      }
      // Where the reader is, for the copy that takes over after a switch to the terminal and back.
      // Not before the view is there, however long a frame takes: with nothing to scroll to, it goes to the top.
      this.arrived();
      this.findMine();
      if (this.target && Date.now() - this.target.at > (this.target.there ? 300 : 3000) && this.frames > this.target.frame + (this.target.there ? 0 : 5)) { this.target = null; cx.notify(); }
      // The same since the last look, the place is as told then.
      const drawnAs = `${this.logged?.key} ${this.frames} ${this.toOwn} ${JSON.stringify(this.fresh)}`;
      if (drawnAs !== this.viewOf && !this.restore && this.rows.length && this.shown() && this.settled()) {
        this.viewOf = drawnAs;
        const place = this.scroll.place?.();
        this.view = { y: this.scroll.offset().y, h: this.scroll.viewport_size().height, c: this.scroll.content_size().height, w: this.scroll.viewport_size().width, place, row: this.drawn()[place?.[1]?.[0]] };
        // A chat behind its terminal has no layout to tell: its zeros would wipe the place.
        if (this.session?.path && this.view.h > 0) savePos(this.session.key ?? this.session.path, { ...this.view, first: this.first, until: this.until, unseen: Boolean(this.unseen), n: this.rows.length, fresh: this.fresh, own: this.followed() });
      }
      // A read or a watch that never comes back would freeze the chat: past their timeouts, reading starts over.
      const s = this.session;
      if (s?.path && s.beat && Date.now() - s.beat > 150000) {
        console.error(`chat: reading ${s.path} stalled since ${new Date(s.beat).toISOString()}, starting over`);
        this.follow(s, cx);
      }
      // Scrolled down to the very end by wheel: the chat keeps to the end again. Only a scroll counts:
      // new rows not laid out yet leave the end where it was. A touchpad's momentum may die a hair short of the end.
      const o = this.scroll.offset().y, v = this.scroll.viewport_size().height, c = this.scroll.content_size().height;
      // Hidden, or not laid out since the last time, it would seem near its end for ever, and draw the whole session.
      if (this.slid && (this.slid.o !== o || this.slid.c !== c)) this.slid = null;
      if (this.follower && !this.slid && !this.stick && !this.restore && this.settled() && !(this.target && Date.now() - this.target.at < 60) && v > 0 && c > v) {
        if (this.first > 0 && o < v) { this.slide(cx, true); cx.notify(); }
        else if (this.until != null && o + 2 * v > c) { this.slide(cx); cx.notify(); }
      }
      if ((this.wheeled || this.paging) && !this.stick && !this.slid && !this.restore && !this.target && this.until == null && this.rows.length && o + v >= c - (this.wheeled === "down" ? 4 : 1)) { this.atEnd(o); cx.notify(); }
      this.wheeled = false;
      // What came is all on screen once laid out (a tick after it was read): nothing is left to point at.
      // Out of sight nothing is: the end told is still the old one.
      if (this.unseen && Date.now() - (this.readAt ?? 0) > 300 && !this.restore && !this.target && this.drawnAt >= (this.readAt ?? 0) && o + v >= c - 1) { this.unseen = false; this.fresh = null; cx.notify(); }
      this.lifted();
      if (this.stick && !this.restore && !this.lift && !this.atBottom()) this.page(Infinity, cx);
      const { pane, terminal } = props() ?? {};
      const p = paneNow(pane), status = p?.status;
      // Herdr keeps this copy while the pane shows its terminal: shown again, it takes the draft back.
      this.tab = p?.tab;
      const viewed = p?.view === "chat";
      if (viewed && this.viewed === false) this.takeDraft(terminal, cx);
      if (terminal) this.saveDraft(terminal);
      this.viewed = viewed;
      this.onScreen = viewed && this.shown();
      if (this.onScreen) exists(`${CACHE}/updating`).then((on) => { if (on !== Boolean(this.updating)) { this.updating = on; cx.notify(); } });
      // A narrower pane makes the rows taller: a chat on screen at the bottom follows within a frame.
      // Hidden, it has no layout to follow, and many open chats would keep the app busy.
      if (p && !this.onScreen) { this.follower?.cancel(); this.follower = null; }
      else this.follower ??= cx.timer.every(16, (cx) => {
        this.moveSounds(cx);
        if (this.still()) return;
        this.arrived();
        this.reflowed(cx);
        this.moveBar(cx);
        this.lifted();
        this.findMine();
        if (this.stick && this.onScreen && !this.restore && !this.lift && !this.target && !this.atBottom()) this.page(Infinity, cx);
        this.logView();
      });
      // Claude gone for a second after being there: the pane is a terminal again.
      // Never seen here, as after a reboot, it gets three seconds: it may be starting.
      // The program, not the app: Herdr keeps the app it last heard of after Claude quits.
      if (agentIn(p)) this.away = 0;
      else if (viewed && (this.away ??= p.program?.key ? -13 : null) != null && (this.away += ticks) >= 7 && this.away - ticks < 7 && this.session) run("pane.view", { pane, mod: "chat" });
      if (status !== this.status) { this.status = status; cx.notify(); }
      if (this.session?.agent === "agy" && this.told !== `${status} ${p?.title}`) { this.told = `${status} ${p?.title}`; this.recheck(cx); }
      // A command may start no turn.
      if (this.starting && (status === "working" || Date.now() - this.starting > 3000)) { this.starting = null; cx.notify(); }
      // Reading the screen takes milliseconds: only the shown copy looks, and only while Claude waits on a dialog.
      const ask = !terminal || !viewed || !this.shown() ? null : this.session?.agent === "codex" ? this.codexAsk(status) : this.session?.agent === "agy" ? (status === "blocked" ? agyAsk(lastRows(terminal, 100)?.texts ?? []) : null) : status === "blocked" || this.ask ? askBox(terminal, status === "blocked") : null;
      if (JSON.stringify(ask) !== JSON.stringify(this.ask)) {
        // A dialog takes the keyboard while the input is hidden; its end, or its "Type something" option, gives it back.
        const mine = focused()?.pane === pane;
        this.ask = ask; cx.notify();
        if (ask?.cut) this.findCall(ask.body);
        if (this.typing()) { if (mine) this.input.focus(); }
        else if (ask && mine) this.askFocus.focus();
        if (!ask && this.askFocus.is_focused()) this.input.focus();
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        // Herdr hands the keyboard over whenever this pane gets it.
        const c = await nextCommand();
        if (c === "focus") { this.refocus(); cx.notify(); }
        // What a tale checks: the state behind what is on screen.
        if (c === "probe") await writeFile(`${CACHE}/probe.json`, JSON.stringify(this.probe()));
        // Sent to every shown copy: the one in the focused pane goes back to the terminal.
        if (c === "leave" && focused()?.pane === props()?.pane) this.leave();
      }
    });
  }

  // The old copy loses its session, which stops its reading.
  takeOver(old, cx) {
    old.watch?.cancel();
    for (const k of ["session", "rows", "pending", "cap", "mine", "toOwn", "stick", "unseen", "view", "attached", "sent", "out", "queued", "drafts", "minH", "first", "pinned", "until", "fresh", "updating", "note"]) this[k] = old[k];
    // What the old copy was still loading went with it.
    this.assets = new Map([...old.assets].filter(([, a]) => a !== null));
    // Editors belong to the copy that made them.
    for (const row of this.rows) row.ed = null;
    this.syncViews(cx);
    const typed = old.input.content();
    if (typed.text) this.input.set_value(typed);
    // The old scroll area went with its copy: scrolling to a placeholder spanning the old view puts it back.
    // One not shown yet was still to go to its place.
    const view = old.restore ? old.going : this.view ?? old.going;
    if (view?.y > 0 && view.h > 0) this.hold(view, cx);
    old.session = null; old.stick = false;
    const w = WAITS.get(this.session.machine);
    if (w?.by === old) w.seen = 0;
    LAST.set(this.session.terminal, this);
    this.follow(this.session, cx);
    // Claude may have restarted into another session while no copy was shown.
    const mine = this.session;
    cx.spawn(async (cx) => {
      const now = await sessionOf(mine.terminal).catch(() => null);
      if (now?.path && now.path !== mine.path && this.session === mine) this.attach(mine.terminal, cx);
    });
  }

  // Every move of the view and what came before it goes to disk as it happens, for tales/moves.py to find those nobody
  // asked for: were it judged here, one misjudged would be lost.
  log(what, arg) {
    const now = Date.now(), last = this.moves?.at(-1);
    if (what === "wheel" && last?.[1] === what && now - last[3] < 150) { last[2] += arg; last[3] = now; }
    else {
      if (!(this.moves?.length < 500)) {
        this.saveLog();
        const { terminal, path } = this.session ?? {};
        this.moves = [[now, "chat", { terminal, path }]];
        this.written = { n: 0, text: "" };
        this.movesFile = `${MOVES}/${now}-${(terminal ?? "").replaceAll("/", "-")}-${Math.random().toString(36).slice(2, 6)}.jsonl`;
      }
      this.moves.push(what === "wheel" ? [now, what, arg, now] : [now, what, arg]);
    }
    this.unsaved = true;
  }

  logView() {
    const s = this.scroll, path = this.session?.path;
    if (!path) return;
    if (this.sizes) { this.log("sizes", this.sizes); this.sizes = null; }
    if (path !== this.logged?.path) { this.logged = { path }; this.log("chat", { terminal: this.session.terminal, path }); }
    const { width: w, height: h } = s.viewport_size(), c = s.content_size().height, y = s.offset().y, rows = this.rows.length, p = paneNow(props()?.pane);
    const view = { y, h, c, w, rows, first: this.first, until: this.until, pinned: this.pinned, minH: this.minH, stick: this.stick, cap: this.cap, mine: this.mine, unseen: this.unseen,
      shown: this.shown() && (!p || p.view === "chat"), status: this.status, pending: this.pending.length, zoom: this.zoom ?? settings().zoom ?? 1, moving: Boolean(this.restore || this.toOwn != null && this.frames === this.brought?.frame || this.target || this.lift || !this.settled()) };
    const [row, share] = this.scroll.place?.()?.[1] ?? [], key = JSON.stringify([view, row, share]);
    if (key === this.logged.key) return;
    this.logged.key = key;
    const i = this.drawn()[row], sums = this.heights();
    this.log("view", { ...view, row: i, share, at: sums[i] + share * (sums[i + 1] - sums[i]), own: this.rows.findLastIndex((r) => r.kind === "user") });
  }

  // How much of the terminal changed and how long Claude's draft is, read only while its tab is on screen.
  logTerminal() {
    const t = this.session?.terminal, was = this.screen;
    if (!t || !this.shown() || Date.now() - (was?.at ?? 0) < 500) return;
    const { total, version } = terminalRows(t, 0, 0) ?? {};
    if (!total) return;
    // Rows are thousands of cells to copy: not again while nothing came.
    if (version != null && version === was?.version) { was.at = Date.now(); return; }
    const read = lastRows(t, 100), lines = read.texts.slice(-60);
    const changed = lines.filter((s, i) => s !== was?.lines[i]).length;
    // Claude's prompt box is read by its cells, an object each: not again for the same text.
    const box = read.texts.slice(read.texts.findLastIndex((s) => s.startsWith("❯"))).join("\n");
    const draft = box === was?.box ? was.draft : promptBox(t, read)?.draft.length;
    this.screen = { at: Date.now(), version, lines, box, draft };
    if (changed) this.log("terminal", { total, changed, draft });
  }

  saveLog() {
    if (!this.unsaved) return;
    this.unsaved = false;
    // Only the last one may still change.
    const w = this.written, line = (m) => JSON.stringify(m) + "\n";
    while (w.n < this.moves.length - 1) w.text += line(this.moves[w.n++]);
    writeFile(this.movesFile, w.text + line(this.moves.at(-1))).catch(() => {});
  }

  // One's own message is known by its pixels: it goes up by as much as the rows gone above took, once they are.
  lifted() {
    const lift = this.lift;
    // The place asked for is told at once, laid out or not.
    if (!lift || !(this.frames > lift.frame)) return;
    const laid = this.scroll.place?.()?.[1]?.[0] === lift.k;
    if (laid) for (const m of ["cap", "mine"]) if (this[m] != null) this[m] -= lift.y - this.scroll.offset().y;
    if (laid || Date.now() - lift.at > 300) this.lift = null;
  }

  // Rows come over one's own message while it waits for its turn: its top is told from the end, by what is under it.
  // Laid out in part, it would seem higher than it is.
  findMine() {
    const c = this.scroll.content_size().height, n = this.pending.length;
    if (this.mine == null || !c || this.until != null || this.lift || this.restore || this.pushed >= this.frames) return;
    const own = this.rows.findLastIndex((r) => r.kind === "user");
    const under = n ? [this.waits?.[n - 1]] : this.drawn().filter((i) => i >= own).map((i) => this.rows[i].px);
    if (own < this.first && !n || under.some((h) => h == null)) return;
    const y = c - FOOT - under.reduce((a, h) => a + h, 0);
    if (y > this.mine + 1) { if (this.cap != null) this.cap = y; this.mine = y; }
    if (this.pushed != null) { this.pushed = null; this.keepToEnd(); }
  }

  // Asked for a place, the scroll area tells it at once, and its pixels only once laid out: at the very top no row but
  // the first can be.
  settled() {
    const at = this.scroll.place?.()?.[1];
    return !at || this.scroll.offset().y >= 1 || (at[0] === 0 && at[1] < 0.05);
  }

  // Keeps the reader's place while the texts are laid out again: a placeholder spanning the view keeps the
  // content from being cut shorter than it, and the chat stays transparent until the content is back.
  // At another width, with rows gone above or more come below, those pixels are elsewhere: the place itself is returned to, until the height settles.
  hold(view, cx) {
    this.restore = this.going = view;
    this.scroll.scroll_to_item(1);
    let until = null, was = null, still = 0, byRow = view.more, frame = null, laid = 0;
    const known = view.place?.[1] && this.scroll.go_to_place;
    const task = cx.timer.every(16, (cx) => {
      if (!this.shown()) return;
      // Told by frames, not by time alone: a long chat takes longer than any wait to lay out, a tab just opened isn't drawn.
      if (this.frames === frame) return;
      frame = this.frames;
      const w = this.scroll.viewport_size().width, c = this.scroll.content_size().height;
      if (!w) return cx.notify();
      until ??= Date.now() + (known ? 200 : 1000);
      const late = ++laid > 5 && Date.now() > until;
      const k = this.drawn().indexOf(view.row), moved = k >= 0 && view.place?.[1] && view.place[1][0] !== k;
      const place = moved ? [[0, 0], [k, view.place[1][1]], ...view.place.slice(2)] : view.place;
      if (w !== view.w || moved || byRow || this.toOwn != null) {
        this.minH = null; this.restore = { y: 0, h: 0, row: view.row };
        // A message of one's own come meanwhile is where it opens: the end, or the old place, would flash by.
        if (this.toOwn != null && this.scroll.go_to_place && (this.brought?.row !== this.toOwn || !this.atBottom())) {
          if (!this.settled() || this.drawn()[this.scroll.place?.()?.[1]?.[0]] !== this.toOwn) this.brought = null;
          this.pageToOwn(cx);
          if (this.toOwn == null || late) { this.restore = null; task.cancel(); }
          return;
        }
        if (!place || !this.scroll.go_to_place) this.stick = true;
        else if (!this.stick) this.scroll.go_to_place(place);
        // Seen only once there: a frame of the top would flash by.
        else if (!this.atBottom()) { const h = this.scroll.viewport_size().height; this.restore = { y: c - h, h, row: view.row }; this.scroll.scroll_to_item(1); }
        still = c === was && this.settled() ? still + 1 : 0; was = c;
        if (this.stick && this.atBottom() || still > 3 || late) { this.restore = null; task.cancel(); }
        return cx.notify();
      }
      const back = Math.abs(this.scroll.offset().y - view.y) < 1 && this.scroll.content_size().height >= view.c - 1;
      // The rows may take another height than when it was saved: those pixels can show another row, or be nowhere.
      const at = this.scroll.place?.()?.[1];
      if (known && (back ? at && (at[0] !== place[1][0] || Math.abs(at[1] - place[1][1]) > 0.01) : late)) { byRow = true; laid = 0; until = Date.now() + 1000; }
      // Rows above may still be growing, as a big table does: the place is kept by its row from here on.
      else if (back || late) { this.restore = null; task.cancel(); if (known && back) this.scroll.go_to_place(place); }
      cx.notify();
    });
  }

  // Nothing moved since the last look, nor is about to: this is all a chat being read costs between the ticks above.
  still() {
    const s = this.scroll, v = s.viewport_size(), at = `${s.offset().y} ${v.width} ${v.height} ${s.content_size().height} ${this.frames} ${this.rows.length}`;
    // Looked at once more after a scroll: the place is told only by the next layout.
    this.looks = at === this.looked ? this.looks + 1 : 0;
    this.looked = at;
    return this.looks > 1 && this.goal == null && this.toOwn == null && !this.slid && !this.drag && !this.lift && !this.restore && !this.target && !this.sizes && !(Date.now() - this.reflow?.at < 1000);
  }

  shown() {
    const tab = paneNow(props()?.pane)?.tab;
    return !tab || focused()?.tab === tab;
  }

  attach(terminal, cx) {
    this.watch?.cancel();
    this.session = terminal ? { terminal, path: null, machine: machineOf(terminal) } : null;
    this.rows = []; this.pending = this.out.map((m) => m.text); this.error = this.note = null; this.cap = this.mine = null; this.stick = true; this.minH = null; this.pinned = null; this.until = null; this.find = this.found = null;
    this.syncViews(cx);
    cx.notify();
    if (!terminal) return;
    LAST.set(terminal, this);
    const mine = this.session;
    cx.spawn(async (cx) => {
      // A new session has no transcript until its first message.
      while (!mine.path) {
        const s = await sessionOf(terminal).catch((e) => ({ note: `The session can't be reached: ${e.message}` }));
        if (this.session !== mine) return;
        Object.assign(mine, s, { size: 0 });
        this.tell(s.note ?? null, cx);
        if (!mine.path) await cx.sleep(1000);
        if (this.session !== mine) return;
      }
      this.follow(mine, cx);
    });
  }

  // What an empty chat says; null while it is loading.
  tell(note, cx) { if (note !== this.note) { this.note = note; cx.notify(); } }

  // Reads the transcript as it grows.
  follow(mine, cx) {
    if (mine.agent === "codex") return this.followCodex(mine, cx);
    const terminal = mine.terminal, dir = mine.path.slice(0, mine.path.lastIndexOf("/"));
    // One loop per session: a newer one, started by the watchdog, retires this.
    const gen = mine.gen = (mine.gen ?? 0) + 1, live = () => this.session === mine && mine.gen === gen;
    cx.spawn(async (cx) => {
      while (live()) {
        mine.beat = Date.now();
        try {
          this.watch = mine.machine ? this.watchThere(mine) : watchFolder(dir);
          await this.read(mine, cx);
          const changed = await this.watch;
          // /clear starts a new jsonl in the same folder: look the session up again
          if (live() && !mine.agent && changed.some((p) => p.endsWith(".jsonl") && p !== mine.path)) {
            const again = await sessionOf(terminal).catch(() => null);
            if (again?.path && again.path !== mine.path && live()) { this.attach(null, cx); this.attach(terminal, cx); return; }
          }
        } catch (e) {
          // A failed read must not end the reading: it goes on, and the log tells why it stopped.
          console.error(`chat: reading ${mine.path} failed: ${e?.stack ?? e}`);
          await cx.sleep(1000);
        }
      }
    });
  }

  watchThere(s) {
    const p = new Promise((wake) => { s.wake = wake; });
    p.cancel = () => { s.wake = null; WAITS.get(s.machine)?.chats.delete(s); };
    return p;
  }

  // Each chat looks for its own news: woken from another copy, it would stop with that one.
  waitThere(s, cx) {
    const now = Date.now();
    if (!WAITS.has(s.machine)) WAITS.set(s.machine, { chats: new Map(), asked: new Set(), by: null, seen: 0, at: 0 });
    const w = WAITS.get(s.machine);
    if (!w.chats.has(s)) w.chats.set(s, {});
    w.chats.get(s).seen = now;
    if (w.by === this) w.seen = now;
    if (s.wake && s.news) { s.wake([s.news]); s.wake = s.news = null; }
    // A closed copy hears nothing. Chats opened together are asked about together.
    if (now - w.seen > 3000 || !w.asked.has(s) && now - w.at > 1000) this.askThere(w, s.machine, cx);
  }

  askThere(w, machine, cx) {
    const at = w.at = w.seen = Date.now();
    w.by = this;
    cx.spawn(async (cx) => {
      while (w.at === at) {
        for (const [s, c] of w.chats) if (Date.now() - c.seen > 5000) w.chats.delete(s);
        const chats = [...w.chats.keys()], told = chats.map((s) => [s.path, s.about ?? "", w.chats.get(s).size ?? s.size]);
        w.asked = new Set(chats);
        const r = await exec("hc", ["exec", "--on", machine, "--timeout", "60", "python3", "-c", WAIT, JSON.stringify(told), ME], { timeout: 65000 }).catch(() => ({ code: 1 }));
        if (w.at !== at) return;
        const found = r.code ? [] : JSON.parse(r.stdout || "[]");
        chats.forEach((s, i) => {
          const c = w.chats.get(s), n = found[i];
          if (s.wake) s.beat = Date.now();
          if (!c || n == null) return;
          if (typeof n === "number") c.size = n;
          s.news = typeof n === "number" ? s.path : n;
        });
        // Until a chat has gone on to its new session, the same is told at once.
        if (!r.stdout || found.some((n) => typeof n === "string")) await cx.sleep(1000);
      }
    });
  }

  // Antigravity goes to another conversation, new or resumed, with no trace in the journal's folder: only its title tells.
  recheck(cx) {
    const mine = this.session;
    cx.spawn(async (cx) => {
      let now;
      while (this.session === mine && !now) { await cx.sleep(1000); now = await sessionOf(mine.terminal).catch(() => null); }
      if (this.session === mine && mine.path && now?.agent === "agy" && now.path !== mine.path) { this.attach(null, cx); this.attach(mine.terminal, cx); }
    });
  }

  followCodex(mine, cx) {
    const terminal = mine.terminal, gen = mine.gen = (mine.gen ?? 0) + 1, live = () => this.session === mine && mine.gen === gen;
    const again = (cx) => { this.attach(null, cx); this.attach(terminal, cx); };
    cx.spawn(async (cx) => {
      let pause = 1000;
      while (live() && mine.command) {
        const c = mine.codex = new Codex({ command: mine.command, thread: THREADS.get(terminal), title: mine.title, seen: mine.seen ??= new Set() });
        this.watch = { cancel: () => c.close() };
        mine.beat = Date.now();
        // A quiet session says nothing, a dead connection neither: asked, only the first answers.
        const ping = cx.timer.every(60000, () => { c.call("thread/loaded/list", {}).then(() => { mine.beat = Date.now(); }, () => {}); });
        c.start().catch((e) => c.close(e.message));
        try {
          for (;;) {
            const e = await c.next();
            if (!live()) break;
            mine.beat = Date.now(); pause = 1000;
            if (e.thread) { THREADS.set(terminal, e.thread); return again(cx); }
            THREADS.set(terminal, c.thread);
            Object.assign(mine, { key: `codex:${c.thread}`, cwd: c.cwd ?? mine.cwd });
            this.takeCodex(mine, e, cx);
          }
        } catch (e) {
          if (live()) { console.error(`chat: ${mine.path}: ${e?.stack ?? e}`); this.error = `Codex can't be reached: ${e?.message ?? e}`; cx.notify(); }
        } finally { ping.cancel(); c.close(); }
        // Codex may have been started again, with another server. One that can't be reached at all is asked ever less often.
        let now;
        while (live() && !now?.path) { await cx.sleep(pause); now = await sessionOf(terminal).catch(() => null); }
        pause = Math.min(2 * pause, 30000);
        if (live() && (now.path !== mine.path || !now.command)) return again(cx);
      }
    });
  }

  takeCodex(s, e, cx) {
    const before = this.rows.length, unanswered = this.unanswered(), rows = s.codex.fresh(e);
    this.rows.idle = !s.codex.turn;
    this.note = NEW;
    for (const r of rows) {
      const last = this.rows.at(-1);
      if (r.kind === "tools" && last?.kind === "tools") last.names.push(...r.names);
      else if (r.kind === "edit") this.rows.push(folded(r));
      else if (r.kind === "text") this.rows.push({ ...r, text: dropStrayFence(r.text) });
      else if (r.kind === "shell") this.rows.push({ ...r, lang: outputLang(r.cmd, r.text) });
      else if (r.kind === "user") this.rows.push({ ...r, text: !r.cmd ? userText(r.text) || r.text : /[\n`]/.test(r.cmd) ? fence(r.text) : `\`${r.text}\`` });
      else this.rows.push(r);
    }
    if (rows.length) this.grown(s, before, unanswered, cx); else cx.notify();
  }

  // What Codex waits on comes from its server; what only its terminal asks shows as its status alone, after a while:
  // the status falls behind an answer given here.
  codexAsk(status) {
    const s = this.session, ask = s.command === null ? NO_SERVER : s.codex?.ask();
    if (status !== "blocked" || ask) this.blockedAt = null; else this.blockedAt ??= Date.now();
    return ask ?? (this.blockedAt && Date.now() - this.blockedAt > 1500 ? TERMINAL : null);
  }

  // Only what the chat shows comes over: images (most of the bytes) are fetched when drawn.
  // A transcript file shown with no terminal behind it, for looking at the chat headless.
  preview(path, cx) {
    this.session = { path, terminal: props().terminal, cwd: props().cwd ?? home(), machine: props().machine ?? null, size: 0 };
    LAST.set(this.session.terminal, this);
    this.stick = true;
    this.follow(this.session, cx);
  }

  async read(s, cx) {
    const from = s.size, lines = [];
    // A long one comes in parts: its rows are shown once all are here, or the place read last would be looked for among a few.
    let at = from, total;
    do {
      const r = await transcript(s.machine, ["rows", s.path, String(at)], { timeout: 60000 });
      if (this.session !== s || s.size !== from) return;
      if (r.code !== 0) this.tell(`The session can't be read: ${why(r)}`, cx);
      // Tried again: of what is not read, nobody tells twice.
      if (r.code !== 0 && s.machine) throw new Error(r.stderr);
      if (r.code !== 0) return;
      const [head, ...part] = r.stdout.split("\n"), was = at;
      [at, total] = head.split(" ").map(Number);
      if (total < from) { s.size = 0; this.rows = []; return this.read(s, cx); }
      if (at === was) break;
      for (const line of part) lines.push(line);
    } while (at < total);
    this.tell(NEW, cx);
    if (at === from) return;
    s.size = at;
    // The answer may come whole, with the end of its turn.
    const before = this.rows.length, unanswered = this.unanswered();
    const back = [];
    for (const line of lines) if (line) try {
      const o = JSON.parse(line);
      if (o.type === "queue-operation") this.queueChanged(o, back); else addRecord(this.rows, o);
    } catch {}
    if (this.rows.length > before) this.log("rows", { from: before, kinds: this.rows.slice(before).slice(-50).map((r) => r.kind).join(" ") });
    if (back.length) this.giveBack(back, cx);
    this.grown(s, before, unanswered, cx);
  }

  // Shows the rows added after the first `before` ones, when the message at `unanswered` had no answer yet.
  grown(s, before, unanswered, cx) {
    const held = this.stick;
    this.growing = true;
    // What is read stays put, but at the end a message of one's own is followed by its answer until it reaches the top.
    if (before) this.letGo(cx);
    // A copy that took over another told of it before it had a width.
    this.keepToEnd();
    const own = this.rows.slice(before).some((r) => r.kind === "user");
    const asked = before && !own && this.rows.length > before && this.cap == null && this.mine == null && this.follows() ? unanswered : null;
    // Never drawn since, it is still to go to the message.
    const going = this.toOwn != null && !this.scroll.viewport_size().height ? this.toOwn : null;
    this.toOwn = going ?? (asked != null && this.topAt() != null && this.topAt() <= asked + 0.01 ? asked : null);
    if (this.toOwn != null) this.stick = true;
    else if (before && this.follows() && own) { this.cap ??= this.ownAt(cx); if (this.cap == null) this.toOwn = this.rows.findIndex((r, i) => i >= before && r.kind === "user"); this.mine = this.cap; this.stick = true; }
    else if (before && this.rows.length > before && this.cap == null) { if (own && !this.pending.length) this.mine = this.until == null ? this.ownAt(cx) : null; if (!this.unseen) this.fresh = this.atBottom() ? { from: before, at: this.topAt() } : null; this.stick = false; this.unseen = true; this.readAt = Date.now(); }
    const names = namesAll();
    let named = false;
    for (const r of this.rows.slice(before)) if (r.kind === "user") {
      const sent = this.sent.get(this.landed(r.text, !before));
      for (const [k, p] of (r.pics ?? []).entries()) {
        const key = `${s.key ?? s.path}:${p.ref}`;
        p.file ??= sent?.[k]?.file;
        if (sent?.[k]?.name) { names[key] = sent[k].name; named = true; }
        p.name = names[key];
      }
    }
    if (named) localStorage.setItem(NAMES, JSON.stringify(Object.fromEntries(Object.entries(names).slice(-500))));
    // With nothing under it yet, the message moves with the end till its new top is known.
    if (this.rows.length > before) { this.pushed = this.cap != null && (this.pending.length || own && this.rows.length > before + 1 && this.rows.at(-1).kind === "user") ? this.frames : null; this.keepToEnd(); }
    this.error = null;
    if (!before) this.tuck(cx, true);
    // New rows push old ones out above: what is read stays by its row, not by its pixels.
    // Until rows changed before are laid out, the place told is among the old ones.
    const place = this.lift?.place ?? this.scroll.place?.(), read = this.lift?.row ?? (this.restore ? this.restore.row : this.drawn()[place?.[1]?.[0]]);
    if (!this.stick && read != null && (read < this.firstDrawn() || this.crowded())) this.drawAround(read);
    const moved = this.first !== this.firstDrawn();
    // At the end but never drawn, a copy has no place of its own to stay at: it is the one last seen.
    const pos = (!before || held && !this.stick && !this.scroll.viewport_size().height) && this.rows.length ? loadPos(s.key ?? s.path) : null;
    // What came since it was last seen is still to be read, also by one who was at the end.
    const more = pos?.n < this.rows.length;
    // An answer followed then has been followed since: its message is at the top, or the end is in view.
    const to = more && pos.own != null ? this.rows.findIndex((r, i) => i >= pos.own && r.kind === "user") : -1;
    if (to >= 0) Object.assign(pos, { row: to, place: [[0, 0], [-1, 0]] });
    const away = pos && (more || pos.c - pos.y - pos.h > 1);
    if (!away) this.syncViews(cx, before - 1);
    this.first = this.firstDrawn();
    const k = this.drawn().indexOf(read);
    if (k >= 0 && moved && !this.restore) {
      this.lift = { row: read, place, k, y: this.lift?.y ?? this.scroll.offset().y, at: Date.now(), frame: this.frames };
      this.scroll.go_to_place([[0, 0], [k, place[1][1]], ...place.slice(2)]);
    }
    // Making the rows may take longer than a script is let to: the place is not lost then.
    if (away) { this.stick = false; this.unseen = more || Boolean(pos.unseen); this.fresh = to >= 0 ? null : pos.fresh ?? (more && pos.c - pos.y - pos.h <= 1 ? { from: pos.n, at: null } : null); this.readAt = Date.now(); this.minH = pos.c; this.pinned = pos.first ?? null; this.until = pos.until ?? null; if (pos.row != null && this.crowded()) this.drawAround(pos.row); this.hold({ ...pos, more }, cx); this.syncViews(cx); }
    // Never drawn, it would open at the very start for a frame.
    if (this.toOwn != null && !this.restore && !this.scroll.viewport_size().height) this.hold({ y: 0, h: 0, c: 0, row: this.toOwn, more: true }, cx);
    cx.notify();
    this.growing = false;
  }

  // Takes the message a new row shows off the pending ones, by its words: Claude keeps no record of some
  // (a `/model`), and those sent before it go too, or each message after would show twice.
  landed(text, history) {
    const k = this.pending.findIndex((p) => words(p) === words(text)), unsent = (p) => this.out.some((m) => m.text === p);
    // Not sent yet, it can't have been taken in: the history may only hold the same words.
    if (this.pending.length && unsent(this.pending[0]) && (history || k < 0)) return;
    const gone = this.pending.splice(0, Math.max(k, 0) + 1);
    for (const p of gone) this.queued.delete(p);
    if (gone.length) this.starting = Date.now();
    return gone.at(-1);
  }

  queueChanged({ operation, content }, back) {
    const k = this.pending.findIndex((p) => words(p) === words(content));
    if (operation === "enqueue") { if (k >= 0) this.queued.add(this.pending[k]); return; }
    // The history read at the start tells of messages given back long ago; the screen may have told of these, sent again since.
    if (this.queued.delete(this.pending[k]) || this.popping) back.push(k >= 0 ? this.pending.splice(k, 1)[0] : content.replace(PASTED, "$1"));
  }

  // Up on the first line takes the queued messages back, as in Claude's prompt. With none queued Claude would open its history.
  canUnqueue() {
    if (this.finding || this.popping || !this.out.length && !this.pending.some((p) => this.queued.has(p))) return false;
    const before = this.input.value().slice(0, this.input.selected_range().start);
    // The input doesn't tell where it wraps: about there.
    return !before.includes("\n") && before.length * 7.7 < Math.min(900, (this.scroll.viewport_size().width || 900) - 48) - 58;
  }

  unqueue(cx) {
    if (!this.canUnqueue()) return;
    if (this.out.length) return this.takeBack(cx);
    const mine = this.popping = {}, until = Date.now() + 3000;
    this.key("up");
    // The screen shows them well before the transcript of another machine is read.
    const look = (cx) => {
      if (this.popping !== mine) return;
      const back = this.unqueuedOnScreen();
      if (back) { this.pending = this.pending.filter((p) => !back.includes(p)); this.giveBack(back, cx); }
      else if (Date.now() < until) cx.timer.after(30, look);
      // Claude took them in just before the key, and it opened the history: Down leaves it.
      else { this.popping = null; this.key("down"); }
    };
    cx.timer.after(30, look);
  }

  // Those not sent yet come back without a word to Claude, then those in its queue.
  takeBack(cx) {
    const mine = this.popping = {}, back = [];
    cx.spawn(async (cx) => {
      for (const m of [...this.out]) if ((await exec("sh", ["-c", TAKE_BACK, "_", `${CACHE}/outbox`, m.id]).catch(() => ({ code: 1 }))).code === 0) { this.outDone(m); this.unpend(m.text); back.push(m.text); }
      if (this.popping === mine) this.popping = null;
      if (back.length) this.putBack(back);
      cx.notify();
      if (!this.out.length) this.unqueue(cx);
    });
  }

  // The queued messages once they are all in Claude's prompt, which folds a long one.
  unqueuedOnScreen() {
    const draft = promptBox(this.session?.terminal)?.draft, all = this.pending.filter((p) => this.queued.has(p));
    if (!draft || !all.length) return null;
    const re = words(draft).split(/\[Pastedtext#\d+(?:\+\d+lines)?\]/).map((s) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("[^]+");
    return new RegExp(`^${re}$`).test(words(all.join("\n"))) ? all : null;
  }

  // The messages come back above what is typed here. Their text is this chat's own: Claude's prompt folds a long one.
  giveBack(texts, cx) {
    this.popping = null;
    for (const text of texts) this.queued.delete(text);
    cx.notify();
    // Behind its terminal the chat leaves them in Claude's prompt, and takes them as any draft once shown.
    const p = paneNow(props()?.pane);
    if (p && p.view !== "chat") return;
    // Ctrl-U takes a screen line, then its break; spare ones do nothing.
    for (let i = texts.reduce((n, s) => n + 2 * s.split("\n").length + s.length / 20, 2); i > 0; i--) this.key("ctrl-u");
    this.putBack(texts);
  }

  // What is typed here stays, under the messages, and the cursor in it.
  putBack(texts) {
    const typed = this.input.content(), sel = this.input.selected_range(), attached = this.attached;
    this.input.set_value("");
    this.attached = [];
    for (const [k, text] of texts.entries()) {
      if (k) this.input.replace("\n");
      const d = this.drafts.get(text);
      if (d) this.insert(d, d.attached); else this.input.replace(text);
    }
    if (!typed.text) return;
    this.input.replace("\n");
    const at = this.input.value().length;
    this.insert(typed, attached);
    this.input.set_selected_range({ start: at + sel.start, end: at + sel.end });
  }

  // Images are numbered anew: each message has its own "Image 1".
  insert({ text, tokens }, attached) {
    let at = 0;
    for (const { range, token } of tokens) {
      if (range.start > at) this.input.replace(text.slice(at, range.start));
      at = range.end;
      const a = attached.find((a) => a.id === token.id), n = a?.n ? this.nextImage() : null;
      if (a) this.attached.push({ ...a, n });
      this.input.replace_with_token(n ? { ...token, text: `[Image ${n}]`, label: a.name ? token.label : `Image ${n}` } : token);
    }
    if (at < text.length) this.input.replace(text.slice(at));
  }

  // A page by key or by Next is seen going by, for the eye to follow; the way to the end is a leap.
  // There a page is a viewport-sized placeholder at the new position, revealed like a restored view
  // (revealing the last row would show the top of a row taller than the view).
  page(dir, cx) {
    if (dir !== Infinity && this.scroll.glide) return this.glide(dir, cx);
    if (this.stick && this.toOwn != null && this.scroll.go_to_place) return this.pageToOwn(cx);
    this.heads(dir < 0);
    this.reflowed(cx);
    if (dir === Infinity && this.until != null) { this.cap = null; this.unseen = false; this.stick = true; this.syncViews(cx); return cx.notify(); }
    const o = this.scroll.offset().y, v = this.scroll.viewport_size().height, c = this.scroll.content_size().height;
    let y = Math.max(0, Math.min(c - v, o + dir * v * 0.9));
    // A message of one's own at the top: the rest of the answer waits below.
    if (this.cap != null && dir === Infinity && y > this.cap) { y = this.cap; this.cap = null; this.unseen = true; }
    if (dir !== Infinity) this.cap = null;
    if (y >= c - v - 1 && this.until == null) this.atEnd(y); else this.stick = false;
    this.target = { y, h: v, at: Date.now(), frame: this.frames };
    if (Math.abs(y - o) >= 1) this.scroll.scroll_to_item(1);
    cx.notify();
  }

  // The scroll asked for takes two frames, and then the reader may scroll on.
  arrived() {
    const s = this.scroll, end = s.content_size().height - s.viewport_size().height;
    if (this.target && Math.abs(s.offset().y - Math.min(this.target.y, end)) < 1) this.target.there = true;
  }

  next(cx) {
    this.page(1, cx);
  }

  // A message there before the chat was opened has no known height to stop at: it is brought to the top by its row,
  // and that stops at the end while the answer is short.
  pageToOwn(cx) {
    const k = this.drawn().indexOf(this.toOwn), c = this.scroll.content_size().height, asked = this.brought;
    if (this.frames === asked?.frame) return;
    // Drawn since at the same height, and short of the end: the message is at the top. The row told is only the one asked for.
    if (k < 0) { this.toOwn = null; this.stick = true; }
    else if (asked?.row === this.toOwn && asked.c === c) { this.mine = this.scroll.offset().y; this.toOwn = null; this.stick = false; this.unseen = true; }
    else { this.brought = { row: this.toOwn, c, frame: this.frames }; this.scroll.go_to_place([[0, 0], [k, 0]]); }
    cx.notify();
  }

  // One's last message, with no final answer to it yet.
  unanswered() {
    const i = this.rows.findLastIndex((r) => r.kind === "user");
    return i < 0 || this.rows.slice(i).some((r) => r.final) ? null : i;
  }

  glide(dir, cx) {
    this.heads(dir < 0);
    const v = this.scroll.viewport_size().height;
    if (this.stick && (dir > 0 || this.scroll.content_size().height <= v)) return;
    this.stick = false; this.cap = null;
    // Reaching the end keeps to it, but only on the way down: a glide up starts there.
    this.paging = dir > 0;
    if (dir < 0) this.wheeled = false;
    this.scroll.glide(dir * v * 0.9);
    cx.notify();
  }

  // A zoom or a new width moves one's own message: it is found again from the end, which it is close to.
  reflowed(cx) {
    const w = this.scroll.viewport_size().width, c = this.scroll.content_size().height, was = this.laid;
    if (!w || !c) return;
    this.laid = { w, c };
    if (was && was.w !== w) this.reflow = { at: Date.now(), rows: this.rows.length };
    // Edits take their new height some frames after the width.
    const settling = this.reflow && Date.now() - this.reflow.at < 1000 && this.reflow.rows === this.rows.length;
    if (!was || (was.w === w && !(settling && was.c !== c))) return;
    for (const k of ["cap", "mine"]) if (this[k] != null) this[k] = c - (was.c - this[k]) * c / was.c;
    this.letGo(cx);
  }

  // Where a message of one's own coming now begins. A new width is counted in first, or it would be once more after.
  // Null in a copy never drawn: it has no heights yet.
  ownAt(cx) { this.reflowed(cx); const c = this.scroll.content_size().height; return c ? c - FOOT : null; }

  // A picture come to a row above the view makes it taller: what is read stays by its row, not by its pixels.
  steady(cx) {
    const place = this.scroll.place?.(), k = place?.[1]?.[0], row = this.drawn()[k];
    // Only the first draw after it came gives it its size.
    if (this.dirty !== 10 || row == null || this.stick || this.restore || this.target || this.lift || ![...this.redraw].some((i) => i != null && i < row)) return;
    this.lift = { row, place, k, y: this.scroll.offset().y, at: Date.now(), frame: this.frames };
    this.scroll.go_to_place(place);
    // The lift ends with a frame of the chat, and an image redraws only its row.
    cx.notify();
  }

  // The remembered height would leave a void over the rows at another width, and push them up by what comes below.
  letGo(cx) {
    if (!this.minH || this.restore || !this.scroll.go_to_place) return;
    const place = this.scroll.place();
    this.minH = null;
    if (place && !this.stick) this.scroll.go_to_place(place);
    cx.notify();
  }

  // Where the view is in the whole session, in pixels: as laid out for the rows drawn, about so for the others.
  whereabouts() {
    const o = this.scroll.offset().y, h = this.scroll.viewport_size().height, c = this.scroll.content_size().height;
    const sums = this.heights(), first = sums[this.first] ?? 0, end = sums[this.end()] ?? 0;
    // The guess is off alike for the rows drawn and the others.
    const k = end > first ? Math.max(0.5, Math.min(2, c / (end - first))) : 1;
    const above = o + first * k, below = Math.max(0, c - o - h) + (sums.at(-1) - end) * k;
    return { h, c, k, above, below, all: above + h + below };
  }

  // Heights of the rows before each one, for as long as they stay the same.
  heights() {
    const by = [this.rows.length, Math.round(this.scroll.viewport_size().width), this.zoom ?? 1, this.shows];
    if (!by.every((v, i) => v === this.summed?.by[i])) {
      const sums = [0], look = JSON.stringify(by.slice(1));
      for (const [i, row] of this.rows.entries()) {
        const k = row.names ? look + row.names.length : look;
        if (row.high?.k !== k) row.high = { k, h: this.head(i) ? this.tall(row) : 0 };
        sums.push(sums[i] + row.high.h);
      }
      this.summed = { by, sums };
    }
    return this.summed.sums;
  }

  moveBar(cx) {
    if (!this.rows.length) return;
    // A jump not laid out yet leaves nothing to measure the next one by.
    if (this.slid && (this.slid.o !== this.scroll.offset().y || this.slid.c !== this.scroll.content_size().height || Date.now() - this.slid.at > 300)) this.slid = null;
    // Drawing far rows takes longer than a frame: the thumb would fall behind the mouse, so they wait for it to pause.
    const near = this.first === 0 && this.until == null, paused = !this.drag || Date.now() - this.drag.at > 60;
    if (this.goal != null && !this.slid && (near || paused)) { const to = this.goal; this.goal = null; this.goToShare(to, cx); }
    this.moveAsked(cx);
    const now = this.barNow();
    if (now !== this.barAt) { this.barAt = now; cx.notify(this.bar); }
    if (now !== this.nextAt) { this.nextAt = now; if ((this.unseen || this.until != null || this.pending.length) && this.below() !== this.nexts) cx.notify(); }
  }

  barNow() { const { h, above, all } = this.whereabouts(); return [h, above, all].map(Math.round).join(); }

  grip() {
    const { h, above, below, all } = this.whereabouts();
    if (!(h > 0) || above + below < 1) return null;
    const size = Math.max(28, h * h / all);
    return { h, size, top: (h - size) * (this.drag ? this.drag.share : above / (above + below)) };
  }

  drawBar() {
    const at = this.grip(), t = theme();
    this.barAt = this.barNow();
    if (!at) return div();
    const pull = (y, cx) => { const to = Math.max(0, Math.min(1, (y - this.drag.grip) / (at.h - at.size))); if (to !== this.drag.share) this.heads(to < this.drag.share); this.drag.at = Date.now(); this.drag.share = this.goal = to; cx.notify(this.bar); };
    // The mouse is in the window's pixels, the bar in zoomed ones.
    const down = (e) => e.local_position.y * at.h / e.bounds.height;
    return div().id("bar").absolute().top(0).right(0).w(14).h(at.h).cursor_default()
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        const y = down(e), on = y >= at.top && y <= at.top + at.size;
        this.drag = { grip: on ? y - at.top : at.size / 2, share: at.top / (at.h - at.size) };
        if (!on) pull(y, cx);
      })
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button === "left") pull(down(e), cx); else { this.drag = null; cx.notify(this.bar); }
      })
      .on_mouse_up("left", (_e, cx) => { this.drag = null; cx.notify(this.bar); })
      .child(div().absolute().top(at.top).right(3).w(8).h(at.size).rounded(4).bg(t.dim).opacity(this.drag ? 0.8 : 0.45));
  }

  // The message answered is looked for going up, and only in the way going down.
  heads(up) { this.up = up; }

  // As if it stood right above the view: it comes in and goes out by as much as is scrolled.
  moveAsked(cx) {
    const c = this.scroll.content_size().height, y = Math.max(0, Math.min(c - this.scroll.viewport_size().height, this.scroll.offset().y));
    const was = this.askedOf, now = this.askedOf = { y, c, first: this.first };
    const same = was?.c === now.c && was.first === now.first;
    // Rows drawn or grown move the pixels, not the reading.
    const by = same ? was.y - now.y : 0;
    // As it is drawn the place told is still that of the last frame.
    const i = now.i = this.asked(cx ? 0 : -by);
    if (same && !by && was.i === i) return;
    const out = i == null ? 0 : Math.max(0, Math.min(ASKED, (this.askedOut ?? 0) + (by < 0 || this.up ? by : 0)));
    if (out === (this.askedOut ?? 0) && (!out || i === this.askedAt)) return;
    this.askedOut = out; this.askedAt = out ? i : null;
    cx?.notify(this.over);
  }

  // The message answered by what is `by` pixels below the top.
  asked(by = 0) {
    const rows = this.drawn(), at = this.scroll.place?.()?.[1], tall = (k) => this.rows[rows[k]]?.drawn ?? 0;
    let k = at?.[0], y = k == null ? 0 : at[1] * tall(k) + by;
    if (by) {
      while (y < 0 && k > 0) y += tall(--k);
      while (y >= tall(k) && k < rows.length - 1) y -= tall(k++);
    }
    const top = rows[k];
    if (top == null || this.rows[top].kind === "user") return null;
    let i = top - 1;
    while (i >= 0 && this.rows[i].kind !== "user") i--;
    return i < 0 ? null : i;
  }

  drawAsked() {
    const i = this.askedAt, t = theme();
    // Over the rows: they stay where they are. The same room however far out it is: the chat needs no layout for it.
    const room = div().absolute().top(0).left(0).right(0).h(ASKED);
    if (i == null || !this.rows[i]) return room;
    return room.child(div().absolute().top(0).left(0).right(0).h(this.askedOut).overflow_hidden().child(div().absolute().bottom(0).left(0).right(0).h(ASKED).flex().justify_center().bg(t.background)
      .child(div().w_full().max_w(900).px(12).child(div().id("asked").w_full().h(ASKED).px(12).py(5).rounded_b(10).bg(t.accent + "1f").text_size(13).truncate().cursor_pointer()
        .child(this.rows[i].text.replace(/\s+/g, " ").slice(0, 300)).on_click((_e, cx) => this.goToRow(i, cx))))));
  }

  goToRow(i, cx) {
    this.stick = false; this.cap = this.minH = this.target = null;
    if (i < this.first || i >= this.end()) this.drawAround(i);
    this.syncViews(cx);
    this.first = this.firstDrawn();
    this.scroll.go_to_place([[0, 0], [this.drawn().indexOf(i), 0]]);
    cx.notify();
  }

  // The rows at this share of the session, drawn if they aren't.
  goToShare(share, cx) {
    if (share === 1) return this.page(Infinity, cx);
    const { h, c, k, all } = this.whereabouts(), sums = this.heights(), y = share * (all - h);
    this.stick = false; this.cap = this.minH = this.target = this.restore = null;
    const into = y - sums[this.first] * k;
    this.slid = { o: this.scroll.offset().y, c, at: Date.now() };
    // Not near an end where more rows come: they are brought around a row, and this place names none.
    if (into >= (this.first > 0 ? h : 0) && into <= c - h * (this.until != null ? 2 : 1)) this.scroll.go_to_place([[0, into / c]]);
    else {
      const at = into < 0 ? y / k : sums[this.end()] + (into - c) / k;
      let i = 0;
      while (i < this.rows.length - 1 && sums[i + 1] <= at) i++;
      this.drawPast(i, DRAWN / 6);
      this.pinned = this.rowAbove(i, DRAWN / 6);
      this.syncViews(cx);
      this.first = this.firstDrawn();
      this.scroll.go_to_place([[0, 0], [this.drawn().findLastIndex((d) => d <= i), Math.max(0, Math.min(1, (at - sums[i]) / (sums[i + 1] - sums[i])))]]);
    }
    cx.notify();
  }

  // Rows drawn end here: at the last one, or some way below an old place looked at.
  end() { return Math.min(this.until ?? Infinity, this.rows.length); }

  // An edit opened by a click weighs as it was folded: opening one never drops rows above it.
  weight(row) {
    const look = row.open ? "head" : this.look(row);
    return look === "diff" ? 1 + (row.size ?? 0) : look === "head" ? 1 : 0;
  }

  // The row so much weight above `i`.
  rowAbove(i, more) {
    let w = 0;
    while (i > 0 && (w += this.weight(this.rows[i - 1])) <= more) i--;
    return i;
  }

  // Draws rows up to so much weight past `i`.
  drawPast(i, more) {
    let k = i + 1, w = 0;
    while (k < this.rows.length && (w += this.weight(this.rows[k])) <= more) k++;
    this.until = k < this.rows.length ? k : null;
    // Pixels remembered among the other rows.
    this.pinned = this.minH = this.mine = this.cap = this.target = null;
  }

  drawAround(i) { this.drawPast(i, DRAWN * 2 / 3); this.pinned = this.rowAbove(i, DRAWN / 3); }

  // More rows are kept drawn than a script has time for: cut short, it would leave the chat at its top.
  crowded() { return this.firstDrawn() < this.rowAbove(this.end(), DRAWN * 1.25); }

  // Read near an end of the rows drawn, more of them come there and go at the other end: what is read stays put.
  slide(cx, up) {
    const place = this.scroll.place?.(), at = this.drawn()[place?.[1]?.[0]];
    if (at == null) return;
    if (up) this.drawPast(Math.min(this.rowAbove(this.first, DRAWN / 3), this.first - 1) - 1, DRAWN); else this.drawPast(this.end() - 1, DRAWN / 3);
    this.target = null;
    this.slid = { o: this.scroll.offset().y, c: this.scroll.content_size().height, at: Date.now() };
    this.syncViews(cx);
    this.first = this.firstDrawn();
    const k = this.drawn().indexOf(at);
    if (k >= 0) this.scroll.go_to_place([[0, 0], [k, place[1][1]], ...place.slice(2)]);
  }

  openFind(cx) {
    if (!this.find) {
      this.find = { re: null, hit: null, marked: [], rows: new Map() };
      // The words of the last time go on from where they were: nothing moves till a key.
      if (this.findInput.value()) this.search(cx, this.found?.q === this.findInput.value() ? this.found.hit : null);
    }
    this.findInput.focus();
    this.findInput.set_selected_range({ start: 0, end: this.findInput.value().length });
    cx.notify();
  }

  closeFind(cx) {
    const { marked } = this.found = this.find;
    this.find = null;
    this.redrawRows(marked, cx);
    if (this.until == null && this.atBottom()) this.atEnd(this.scroll.offset().y);
    this.refocus();
    cx.notify();
  }

  redrawRows(list, cx) {
    for (const i of new Set(list)) if (this.views.has(i)) { if (this.rows[i]?.ed) this.editorOf(this.rows[i]); cx.notify(this.views.get(i)); }
  }

  // A row's texts as they are drawn, by the id they are drawn with.
  texts(row, i) {
    const id = `r${i}`, link = (md) => linkFiles(md, this.session?.cwd ?? home());
    switch (row.kind) {
      case "user": return [[id, link(this.bubbleText(row.text, row.pics).md)]];
      case "thinking": return [[id, link(row.text)]];
      case "shell": return [[id, link(fence(row.text, row.lang))]];
      case "edit": return this.look(row) === "hide" ? [] : [[id, editLines(row, true).filter((l) => !l.more).map((l) => l.text).join("\n")]];
      case "text": return pieces(row.text, row.images).flatMap((p, j) => p.md != null ? [[`${id}-${j}`, link(p.md)]] : []);
      default: return [];
    }
  }

  hits(i) {
    const f = this.find, row = this.rows[i];
    // Most rows have no such words at all: told by a plain look, a long session is gone through at once.
    row.low ??= (row.kind === "edit" ? row.content ?? row.hunks.flatMap((h) => h.lines).join("\n") : row.text ?? "").toLowerCase();
    if (!f.words.every((w) => row.low.includes(w))) return [];
    if (!f.rows.has(i)) f.rows.set(i, this.texts(row, i).flatMap(([id, src]) => findIn(src, f.re).map(([start, end]) => ({ i, id, start, end, src }))));
    return f.rows.get(i);
  }

  search(cx, hit) {
    const f = this.find, q = this.findInput.value();
    // An Enter reports a change too.
    if (!f || f.q === q) return;
    f.q = q;
    f.re = q.trim().length > 1 ? findRe(q) : null;
    f.words = q.toLowerCase().trim().split(/\s+/); f.rows.clear(); f.hit = hit ?? null; f.none = null;
    const was = f.marked;
    f.marked = f.re ? this.drawn().filter((i) => this.hits(i).length) : [];
    this.redrawRows([...was, ...f.marked], cx);
    if (f.re && hit === undefined) this.findUp(cx);
    cx.notify();
  }

  // The next place up; past the first one, again from the end.
  findUp(cx) {
    const f = this.find, from = f?.hit;
    if (!f?.re) return;
    for (let i = Math.min(from?.i ?? Infinity, this.rows.length - 1); i >= 0; i--) {
      const all = this.hits(i), at = i === from?.i ? all.findIndex((h) => h.id === from.id && h.start === from.start) : all.length;
      if (at > 0) return this.goTo(all[at - 1], cx);
    }
    this.noMore("above", cx);
  }

  // The next place down; past the last one, again from the start.
  findBack(cx) {
    const f = this.find, from = f?.hit;
    if (!f?.re) return;
    for (let i = from?.i ?? 0; i < this.rows.length; i++) {
      const all = this.hits(i), at = i === from?.i ? all.findIndex((h) => h.id === from.id && h.start === from.start) : -1;
      if (at + 1 < all.length) return this.goTo(all[at + 1], cx);
    }
    this.noMore("below", cx);
  }

  noMore(where, cx) {
    const f = this.find, from = f.hit;
    f.none = where; f.hit = null;
    if (from) this.redrawRows([from.i], cx);
    cx.notify();
  }

  // About how tall a row is, or its text up to a place: enough to bring that place into view before it is laid out.
  tall(row, src) {
    const wide = Math.min(900, this.scroll.viewport_size().width || 900) - 48;
    const lines = (w, h, gap) => (src ?? row.text ?? "").split("\n").reduce((n, l) => n + (l.trim() ? Math.max(1, Math.ceil(l.length * 7.7 / w)) * h : gap), 0);
    return row.kind === "edit" ? 45 + (src != null ? lines(wide - 60, 19.5, 19.5) : (this.look(row) === "head" ? 0 : row.lines?.length ?? row.size) * 19.5)
      : row.kind === "user" ? 36 + lines(Math.min(600, wide), 25, 10) : row.kind === "image" ? 240 : 12 + lines(wide, 25, 10);
  }

  // A third of the way down the view, whichever rows have to be drawn for it.
  goTo(hit, cx) {
    const f = this.find, old = f.hit, row = this.rows[hit.i];
    f.hit = hit; f.none = null;
    if (row.kind === "edit") {
      if (this.look(row) === "head") row.open = true;
      const folded = (row.lines ?? editLines(row)).filter((l) => !l.more).reduce((n, l) => n + l.text.length + 1, 0);
      if (hit.end >= folded && !row.full) withLines(row, true);
    }
    this.stick = false; this.cap = this.minH = this.target = null;
    if (hit.i < this.first || hit.i >= this.end()) {
      // Few at first, to be there at once: reading near their ends brings the rest.
      this.drawPast(hit.i, DRAWN / 6);
      this.pinned = this.rowAbove(hit.i, DRAWN / 6);
    }
    this.syncViews(cx);
    this.first = this.firstDrawn();
    const rows = this.drawn();
    f.marked = rows.filter((i) => this.hits(i).length);
    this.redrawRows([old?.i, hit.i], cx);
    let k = rows.indexOf(hit.i), h = this.tall(row), y = h * this.tall(row, hit.src.slice(0, hit.start)) / this.tall(row, hit.src) - this.scroll.viewport_size().height / 3;
    while (y < 0 && k > 0) { h = this.tall(this.rows[rows[--k]]); y += h; }
    this.scroll.go_to_place([[0, 0], [k, Math.max(0, Math.min(1, y / h))]]);
    cx.notify();
  }

  findBar(t) {
    const f = this.find;
    return h_flex().id("find")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .absolute().top(8).right(24).w(320).max_w("90%").h(36).px(12).gap(8).items_center().rounded(10)
      .border_1().border_color(t.input).bg(t.raised).shadow_md().text_size(14)
      .child(Input.new(this.findInput).flex_1().min_w(0).text_size(14))
      .when(Boolean(f.none), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(f.marked.length || f.rows.size ? `No more ${f.none}` : "Not found")))
      .child(div().id("find-close").flex_none().px(4).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).child("×").on_click((_e, cx) => this.closeFind(cx)));
  }

  // Back at the end, the answer to one's own message is followed again while the message is still on screen.
  atEnd(y) {
    this.toOwn = null;
    this.unseen = false; this.fresh = null;
    this.cap = this.mine != null && this.mine >= y - 1 ? this.mine : null;
    this.stick = true;
  }

  // Scrolled up, the reader stays there, whoever writes.
  follows() { return this.stick || (this.until == null && this.atBottom()); }

  // The row of the message whose answer is followed; one still to land comes after all.
  followed() {
    if (!this.stick || this.cap == null && this.toOwn == null) return undefined;
    // Scrolled past its top meanwhile, the reader is not taken back to it.
    if (this.topAt() > this.toOwn + 0.01 && this.toOwn != null) return undefined;
    return this.toOwn ?? (this.pending.length ? this.rows.length : this.rows.findLastIndex((r) => r.kind === "user"));
  }

  topAt() { const place = this.scroll.place?.(), top = this.drawn()[place?.[1]?.[0]]; return top == null ? null : top + place[1][1]; }

  // A message still waiting out of view is told of, or it would seem sent.
  waitsBelow() { return !this.stick && this.pending.length > 0 && !this.atBottom() && this.below().includes("pending"); }

  // One's own messages, those still waiting, and the answers that ended Claude's turns, of those that begin below the view.
  below() {
    const place = this.scroll.place?.(), top = this.drawn()[place?.[1]?.[0]];
    if (top == null) return "";
    const { h, k } = this.whereabouts(), sums = this.heights(), end = sums[top] + (sums[top + 1] - sums[top]) * place[1][1] + h / k;
    // Heights are a guess: what came while the end was on screen is below for certain, until the reader moves on.
    const f = this.fresh, at = this.topAt();
    if (f && !this.restore) f.at ??= at;
    const from = f && at <= (f.at ?? at) + 0.01 ? f.from : Infinity;
    let i = Math.min(top, from);
    while (i < Math.min(from, this.rows.length) && sums[i] < end) i++;
    const rows = this.rows.slice(i), mine = rows.filter((r) => r.kind === "user").length, waiting = sums.at(-1) >= end ? this.pending.length : 0, replies = rows.filter((r) => r.final).length;
    return [mine && `${mine} mine`, waiting && `${waiting} pending`, replies && `${replies} ${replies > 1 ? "replies" : "reply"}`].filter(Boolean).join(" · ");
  }

  atBottom() {
    const o = this.scroll.offset(), v = this.scroll.viewport_size(), c = this.scroll.content_size();
    // A copy never drawn is where the last one was.
    const was = v.height ? null : this.restore ?? this.view;
    if (was) return was.y + was.h >= was.c - 1;
    return !this.rows.length || o.y + v.height >= c.height - 1;
  }

  // Claude's dialog takes free text on its "Type something" option.
  typing() { return /^(type something|write-in)/i.test(this.ask?.options[this.ask.current]?.label ?? ""); }

  send(cx) {
    const text = this.input.value().trim();
    const t = this.session?.terminal;
    // Until the queued messages are back Claude's prompt isn't empty: this one would join them there.
    if (!text || !t || this.popping) return;
    if (this.typing()) {
      if (this.session.agent === "codex") { this.session.codex.answer(this.ask.current, text); this.input.set_value(""); return; }
      // Antigravity opens the line to write in only by Enter.
      if (this.session.agent === "agy" && !this.ask.tail.some((s) => s.startsWith("Your answer:"))) run("terminal.send_key", { terminal: t, keys: "enter" });
      run("terminal.paste", { terminal: t, text });
      run("terminal.send_key", { terminal: t, keys: "enter" });
      this.input.set_value("");
      return;
    }
    const content = this.input.content();
    const images = content.tokens.flatMap(({ range, token }) => this.attached.filter((a) => a.id === token.id).map((a) => ({ range, a })));
    if (content.tokens.length) this.drafts.set(text, { ...content, attached: this.attached });
    this.input.set_value("");
    this.attached = [];
    // At once: a copy taking over now would bring the sent text back, to be sent twice.
    this.saveDraft(t);
    // Shown until Claude writes it to the transcript, which can wait for its turn.
    this.letGo(cx);
    this.pending.push(text);
    if (this.follows()) { this.mine = this.cap = this.ownAt(cx); this.stick = true; }
    // Followed too, once the reader comes down to it.
    else { this.mine = this.until == null ? this.ownAt(cx) : null; this.unseen = true; this.readAt = Date.now(); }
    // The pasted files stand in for the images until Claude's copies land, and after: they are the same.
    if (images.length) this.sent.set(text, images.filter(({ a }) => a.n).map(({ a: { file, name } }) => ({ file, name })));
    cx.notify();
    // hc holds a message while it counts a draft, and a draft taken from the prompt it still counts: Ctrl-U ends that.
    if (promptBox(t)?.draft === "") this.key("ctrl-u");
    this.out.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, content: content.text, images, draft: this.drafts.get(text), path: this.session.path });
    this.saveOut(t);
    this.sendOut(cx);
  }

  saveOut(terminal) {
    const all = outboxAll();
    if (this.out.length) all[terminal] = this.out; else delete all[terminal];
    localStorage.setItem(OUTBOX, JSON.stringify(all));
  }

  outDone(m) {
    const i = this.out.findIndex((o) => o.id === m.id);
    if (i >= 0) this.out.splice(i, 1);
    this.saveOut(this.session?.terminal ?? props()?.terminal);
  }

  unpend(text) { const i = this.pending.indexOf(text); if (i >= 0) this.pending.splice(i, 1); }

  // What an app that quit left unsent goes on being sent, to the same session only: a terminal's name may be another's now.
  sendLeft(terminal, cx) {
    const left = terminal ? outboxAll()[terminal] ?? [] : [];
    for (const m of left) { Object.assign(m, { left: true, held: Boolean(m.path) }); if (m.draft) this.drafts.set(m.text, m.draft); }
    this.out.unshift(...left);
    this.pending.unshift(...left.map((m) => m.text));
    this.sendOut(cx);
    if (left.some((m) => m.held)) cx.spawn(async (cx) => {
      while (this.session?.terminal === terminal && !this.session.path) await cx.sleep(200);
      if (this.session?.terminal !== terminal) return;
      const back = this.out.filter((m) => m.held && m.path !== this.session.path);
      for (const m of this.out) m.held = false;
      for (const m of back) { this.outDone(m); this.unpend(m.text); }
      if (back.length) this.putBack(back.map((m) => m.text));
      cx.notify();
      this.sendOut(cx);
    });
  }

  // One after another, each till the terminal takes it: only the person takes a message back.
  sendOut(cx) {
    const t = this.session?.terminal;
    if (this.sending || !t) return;
    this.sending = true;
    cx.spawn(async (cx) => {
      for (let m; m = this.session?.terminal === t && this.out.find((o) => !o.held);) {
        const r = await Promise.race([this.sendOne(t, m, cx), this.arrival(m, cx)]).catch((e) => ({ code: 1, stderr: e?.message ?? String(e) }));
        while (this.popping) await cx.sleep(30);
        if (!this.out.some((o) => o.id === m.id)) continue;
        if (r.code === 0) {
          this.outDone(m);
          // Sent before the restart, it may be in the transcript already.
          if (m.left && r.stdout?.trim() === "was") this.unpend(m.text);
          cx.notify();
          continue;
        }
        if (!m.told && r.code !== 124) { m.told = true; notify({ title: "Not sent yet, trying again", body: why(r), level: "error" }); }
        do await cx.sleep(3000); while (!await this.caughtUp(cx));
        if (this.came(m)) this.outDone(m);
      }
      this.sending = false;
    });
  }

  came(m) { return !this.pending.includes(m.text) || this.queued.has(m.text); }

  // The link may go after the message went: hc then waits for an answer that never comes, and the next message for it.
  async arrival(m, cx) {
    while (this.out.includes(m) && !this.came(m)) await cx.sleep(300);
    return { code: 0 };
  }

  // All Claude wrote is read, or can't be: then a message can't be sent either.
  async caughtUp(cx) {
    const s = this.session;
    if (!s?.path || s.agent === "codex") return true;
    return this.read(s, cx).then(() => true, () => false);
  }

  // Claude's detailed transcript (Ctrl-O) has no prompt: what is sent there is lost, though it seems taken.
  async toPrompt(t, cx) {
    const away = () => lastRows(t, 3)?.texts.some((s) => /^\s*Showing detailed transcript · /.test(s));
    if (!away()) return;
    this.key("ctrl-o");
    for (let i = 0; i < 30 && away(); i++) await cx.sleep(100);
    if (away()) throw new Error("Claude shows its detailed transcript");
  }

  async sendOne(t, m, cx) {
    const { agent, codex } = this.session ?? {}, command = agent && this.commandIn(m.text), dir = `${CACHE}/outbox`;
    if (!agent) await this.toPrompt(t, cx);
    if (agent !== "codex" && !command && !m.images.length) return this.sendText(t, m);
    if (agent === "codex" && !codex) throw new Error("Codex isn't connected yet");
    const files = [];
    for (const { a } of m.images) {
      const put = this.session.machine ? await exec("hc", ["put", "--json", t, a.file]) : null;
      if (put && put.code !== 0) return put;
      files.push(put ? JSON.parse(put.stdout).path : a.file);
    }
    // Antigravity takes an image in by its path after an @.
    if (agent === "agy" && !command) return this.sendText(t, { id: m.id, text: withPaths(m, files, (f) => (quoted(f) === f ? "@" : "") + quoted(f)) });
    const claim = await exec("sh", ["-c", `${CLAIM}touch "$2.sent"`, "_", dir, m.id]);
    if (claim.code !== 0 || claim.stdout) return claim;
    const r = agent ? await (command ? this.sendCommand(t, m, command) : this.sendCodex(m, files)).catch((e) => ({ code: 1, stderr: e.message })) : await this.sendWithImages(t, m, files, cx);
    if (r.code !== 0) await unlink(`${dir}/${m.id}.sent`).catch(() => {});
    return r;
  }

  sendText(t, m) { return exec("sh", ["-c", SEND, "_", `${CACHE}/outbox`, m.id, t, m.text], { timeout: 600000 }); }

  nextImage() { return this.attached.filter((a) => a.n).length + 1; }

  // Dropped files go where the cursor is: an image as a pasted one does, any other as its path.
  drop(paths, cx) {
    const before = this.input.value().slice(0, this.input.selected_range().start);
    if (/\S$/.test(before)) this.input.replace(" ");
    for (const file of paths) {
      const id = `file-${Date.now()}-${this.attached.length}`, name = fileName(file), n = TAKEN.test(file) ? this.nextImage() : null;
      this.attached.push({ id, file, n, name });
      this.input.replace_with_token({ id, text: n ? `[Image ${n}]` : quoted(file), label: short(name, 40) });
      this.input.replace(" ");
    }
    this.refocus();
    cx.notify();
  }

  // Claude takes an image as its path pasted alone, so text and paths go in turn, then Enter.
  async sendWithImages(t, { content: text, images }, files, cx) {
    let at = 0;
    const paste = (s) => s && run("terminal.paste", { terminal: t, text: s });
    for (const [i, { range, a }] of images.entries()) {
      paste(at ? text.slice(at, range.start) : text.slice(0, range.start).trimStart());
      paste(a.n ? files[i] : quoted(files[i]));
      // Claude reads the image before the text after it may land.
      if (a.n) await cx.sleep(300);
      at = range.end;
    }
    paste(text.slice(at).trimEnd());
    await cx.sleep(200);
    run("terminal.send_key", { terminal: t, keys: "enter" });
    return { code: 0 };
  }

  // Codex's and Antigravity's commands are their terminal's.
  commandIn(text) {
    const name = text.match(SLASH_RE)?.[0].slice(1);
    return name && this.commands().some((c) => !c.prompt && (c.name === name || c.aliases?.includes(name))) ? name : null;
  }

  // One that answers in the terminal is gone on with there.
  async sendCommand(t, m, name) {
    const r = await exec("env", ["-u", "HC_TERMINAL_ID", "-u", "HC_SCOPE", "hc", "send", t, m.text], { timeout: 600000 });
    if (r.code === 0) { this.unpend(m.text); if (!QUIET.includes(name)) this.showTerminal(); }
    return r;
  }

  async sendCodex(m, files) {
    await this.session.codex.send(withPaths(m, files), files.filter((_f, i) => m.images[i].a.n));
    return { code: 0 };
  }

  saveDraft(terminal) {
    const c = this.input.content(), d = c.text ? JSON.stringify({ ...c, sel: this.input.selected_range(), attached: this.attached }) : null;
    if (d === this.savedDraft) return;
    this.savedDraft = d;
    const all = draftsAll();
    if (d) all[terminal] = d; else delete all[terminal];
    localStorage.setItem(DRAFTS, JSON.stringify(all));
  }

  restoreDraft(terminal) {
    const d = terminal && !this.input.value() ? draftsAll()[terminal] : null;
    if (!d) return;
    const { text, tokens, sel, attached } = JSON.parse(d);
    this.attached = attached ?? [];
    this.input.set_value({ text, tokens });
    if (sel) this.input.set_selected_range(sel);
    this.savedDraft = d;
  }

  // The draft moves between Claude's prompt and this input, cursor and all, so only one holds it.
  takeDraft(terminal, cx) {
    const box = terminal && (agentIn(panes().find((p) => p.terminal === terminal)) === "codex" ? codexBox : promptBox)(terminal), lent = this.lent;
    this.lent = null;
    // Emptied in the terminal: so is the input. Without a screen to read, the input stays as it was.
    if (lent != null && box && !box.draft) { this.input.set_value(""); this.attached = []; cx.notify(); }
    if (!box?.draft) return;
    run("terminal.select", { terminal, at: "cursor" });
    cx.timer.after(50, (cx) => {
      const cell = terminals().find((t) => t.address === terminal)?.selection?.start;
      run("terminal.clear_selection", { terminal });
      const at = (cell && offsetAt(box, cell)) ?? box.draft.length;
      if (box.draft !== lent && box.draft !== this.input.value()) {
        // What was typed here meanwhile stays, after the draft.
        const mine = lent == null ? this.input.value() : "";
        this.input.set_value(mine ? `${box.draft}\n${mine}` : box.draft);
        this.input.set_selected_range({ start: at, end: at });
      }
      const before = [...box.draft.slice(0, at)].length, after = [...box.draft.slice(at)].length;
      // Spare presses do nothing in an empty prompt; a row break guessed wrong is still one character.
      for (let i = 0; i < after + 2; i++) run("terminal.send_key", { terminal, keys: "delete" });
      for (let i = 0; i < before + 2; i++) run("terminal.send_key", { terminal, keys: "backspace" });
      cx.notify();
    });
  }

  leave() {
    const { pane, terminal } = props() ?? {};
    const text = this.input.value();
    if (terminal && text) {
      run("terminal.paste", { terminal, text });
      const after = [...text.slice(this.input.selected_range().end)].length;
      for (let i = 0; i < after; i++) run("terminal.send_key", { terminal, keys: "left" });
      // Kept here too, so coming back shows it at once; Claude's copy is taken back then.
      this.lent = text;
    }
    run("pane.view", { pane, mod: "chat" });
  }

  key(keys) {
    const terminal = this.session?.terminal ?? props()?.terminal;
    if (terminal) run("terminal.send_key", { terminal, keys });
  }

  // Claude puts an interrupted message back in its prompt: it comes here, or the next one sent would join it.
  interrupt(cx) {
    const terminal = this.session?.terminal, codex = this.session?.codex;
    if (codex) return void (this.ask ? codex.refuse() : codex.interrupt())?.catch((e) => notify({ title: "Not stopped", body: e.message, level: "error" }));
    if (!terminal || this.ask) return this.key("escape");
    this.key("escape");
    let tries = 15;
    const look = (cx) => {
      if (promptBox(terminal)?.draft) this.takeDraft(terminal, cx);
      else if (--tries > 0) cx.timer.after(200, look);
    };
    cx.timer.after(200, look);
  }

  // Copies the input's selection, and never goes to Claude: someone copying a selection would interrupt it. Esc does.
  ctrlC(cx) {
    const input = this.finding ? this.findInput : this.input, { start, end } = input.selected_range();
    if (start !== end) return cx.write_to_clipboard(input.value().slice(start, end));
    if (this.finding) return;
    // Twice closes the session, as in Claude's terminal; both go together, the first alone would only interrupt.
    if (this.quitPress("Ctrl-C", cx)) { this.key("ctrl-c"); this.key("ctrl-c"); this.showTerminal(); }
  }

  // Claude closes on an empty prompt; typing here, its prompt is empty but the person isn't done.
  ctrlD(cx) {
    if (this.input.value()) return;
    this.key("ctrl-d");
    if (this.quitPress("Ctrl-D", cx)) this.showTerminal();
  }

  // A second press of the same key soon after; the first shows the notice Claude's terminal does.
  quitPress(name, cx) {
    const now = Date.now(), again = this.quit?.name === name && now - this.quit.at < QUIT_MS;
    this.quit = again ? null : { name, at: now };
    cx.notify();
    if (!again) cx.timer.after(QUIT_MS, (cx) => { if (this.quit && Date.now() - this.quit.at >= QUIT_MS) { this.quit = null; cx.notify(); } });
    return again;
  }

  // Claude is on its way out: the terminal shows at once, not when Herdr notices. What is typed stays a draft.
  showTerminal() { run("pane.view", { pane: props()?.pane, mod: "chat" }); }

  // Arrows rather than digits: they pick an option the same way in every Claude dialog.
  answer(i) {
    if (this.session?.agent === "codex") {
      if (this.ask.options[i].terminal) return this.showTerminal();
      // Only what is on screen is answered: a second press must not take the next question with it.
      const c = this.session.codex;
      if (JSON.stringify(c.ask()) === JSON.stringify(this.ask)) c.answer(i);
      return;
    }
    const terminal = props()?.terminal;
    const d = i - this.ask.current;
    for (let k = 0; k < Math.abs(d); k++) run("terminal.send_key", { terminal, keys: d > 0 ? "down" : "up" });
    // Enter would answer a question with several to choose, its options taken or not.
    run("terminal.send_key", { terminal, keys: this.session?.agent === "agy" && /^\[.\] /.test(this.ask.options[i].label) ? "space" : "enter" });
  }

  // What comes after an await has no `cx` to draw by: the next tick does.
  drawSoon() { this.redraw.add(null); this.dirty = Math.max(this.dirty ?? 0, 1); }

  // The top of a long command is out of the terminal, and what it is for with it: the transcript has it all.
  async findCall(body) {
    const end = body.slice(body.lastIndexOf("\n") + 1).trim(), s = this.session;
    if (!s?.path || this.call?.end === end) return;
    this.call = { end };
    const r = await transcript(s.machine, ["calls", s.path, "0"]).catch(() => null);
    const found = r?.code === 0 && JSON.parse(r.stdout).findLast((c) => c.command.trimEnd().endsWith(end));
    if (found && this.call?.end === end) { this.call = { ...found, end }; this.drawSoon(); }
  }

  codexKey(key, cx) {
    const c = this.session.codex, n = Number(key);
    if (key === "enter") return this.answer(this.ask.current);
    if (n >= 1 && n <= this.ask.options.length) return this.answer(n - 1);
    if (key === "escape") return this.interrupt(cx);
    if ((key === "up" || key === "down") && c?.ask()) { c.step(key === "up" ? -1 : 1); this.ask = c.ask(); this.refocus(); cx.notify(); }
  }

  askCard(t) {
    const ask = this.ask, call = ask.cut && this.call?.command ? this.call : null;
    const title = call ? "Bash command" : ask.title, about = call ? call.description : ask.about;
    const body = ask.raw ?? call?.command ?? (ask.cut ? `…\n${ask.body}` : ask.body);
    const lang = title === "Bash command" ? "bash" : "", fence = "`".repeat(Math.max(3, ...(body?.match(/`+/g) ?? []).map((q) => q.length + 1)));
    // Keys go to Claude's dialog itself (←/→ change effort in /model, letters are shortcuts); the screen shows the result.
    const KEYS = ["up", "down", "left", "right", "enter", "escape", "tab"];
    // Its own tinted panel, the question in bold: it waits on the person and must not read as one more paragraph.
    return div().w_full().max_w(900).mx_auto().px(24).pb(6).child(v_flex().id("ask").track_focus(this.askFocus).w_full().p(14).gap(10)
      .rounded(14).border_1().border_color(t.accent + "80").bg(t.accent + "14")
      .on_key_down((e, cx) => {
        const m = e.modifiers;
        if (!KEYS.includes(e.key) && !(e.key_char && !m.control && !m.alt && !m.platform)) return;
        cx.stop_propagation();
        if (this.session?.agent === "codex") return this.codexKey(e.key, cx);
        run("terminal.send_key", { terminal: props()?.terminal, keys: e.keystroke });
      })
      .when(Boolean(title || about), (el) => el.child(v_flex().gap(2)
        .when(Boolean(title), (el) => el.child(div().text_size(13).text_color(t.dim).child(title)))
        .when(Boolean(about), (el) => el.child(div().text_size(15).child(about)))))
      .when(Boolean(body), (el) => el.child(div().id("ask-body").w_full().max_h(240).overflow_y_scroll().child(this.markdown("ask-text", `${fence}${lang}\n${body}\n${fence}`))))
      .when(Boolean(ask.notes), (el) => el.child(this.markdown("ask-notes", ask.notes)))
      .when(Boolean(ask.question), (el) => el.child(div().text_size(16).font_semibold().child(this.markdown("ask-lead", ask.question))))
      .when(Boolean(ask.more), (el) => el.child(this.markdown("ask-more", ask.more)))
      .when(ask.blocks != null, (el) => el.child(h_flex().gap(6).items_center().text_size(13).text_color(t.working)
        .child(svg("mods/workspace-chrome/clock.svg").size(14).flex_none().text_color(t.working)).child(`Refused by itself in ${ask.blocks}`)))
      .when(ask.options.length > 0, (el) => el.child(v_flex().p(4).gap(2).rounded(10).border_1().border_color(t.border).bg(t.raised).children(ask.options.map((o, i) => {
        const on = i === ask.current, ink = on ? t.background : t.foreground;
        return h_flex().id(`ask-${i}`).items_start().px(10).py(6).gap(8).rounded(7).cursor_pointer().text_color(ink)
          .when(on, (el) => el.bg(t.accent)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { cx.stop_propagation(); this.answer(i); })
          .when(Boolean(o.num), (el) => el.child(div().flex_none().min_w(14).text_size(14).text_color(on ? ink : t.dim).child(o.num.replace(".", ""))))
          .child(v_flex().flex_1().min_w(0).child(div().text_size(14).font_medium().child(o.label))
            .when(o.more.length > 0, (el) => el.child(div().text_size(13).text_color(on ? ink : t.dim).child(o.more.join(" ")))));
      }))))
      .when(Boolean(ask.raw), (el) => el.child(div().id("ask-terminal").text_size(14).text_color(t.accent).cursor_pointer().child("Answer in the terminal").on_click(() => this.showTerminal())))
      .when(ask.tail.length > 0, (el) => el.child(div().text_size(13).text_color(t.dim).child(ask.tail.join(" · ")))));
  }

  async openLink(url) {
    if (!url.startsWith("file://")) return exec("xdg-open", [url]);
    const [, path, line] = decodeURI(url.slice(7)).match(/^(.*?)((?::\d+){0,2})$/), s = this.session;
    const cwd = s?.cwd ?? home(), rel = path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path;
    // Not found where Claude's folder says: smart-open looks the name up in the project and its Sublime folders.
    exec(`${home()}/projects/bin/smart-open`, ["--from", cwd, (await locate(s?.machine, path, cwd) ?? rel) + line]);
  }

  // An image row's or a diagram's file in the app folder with its size, made once (async); null until ready.
  // The size is needed up front: an image laid out before its file loads gets no height and overlaps what follows.
  asset(key, make, measure) {
    if (!this.assets.has(key) || this.assets.get(key) === null) (this.waiting ??= new Map()).set(key, [...(this.waiting.get(key) ?? []), this.drawing ?? null]);
    if (!this.assets.has(key)) {
      this.assets.set(key, null);
      make().then(async (path) => {
        if (measure) return measure(path);
        const r = await exec("identify", ["-format", "%w %h", `${appHome()}/${path}[0]`]);
        const [w, h] = r.stdout.split(" ").map(Number);
        if (!(w && h)) throw new Error(r.stderr);
        return { path, w, h };
      }).then((a) => this.assets.set(key, a), () => this.assets.set(key, false)).then(() => { for (const i of this.waiting.get(key) ?? []) this.redraw.add(i); this.waiting.delete(key); this.dirty = 10; }); // GPUI loads the file after the first paint and doesn't repaint us
    }
    return this.assets.get(key);
  }

  imageData(row) {
    const ext = (row.media ?? "image/png").split("/")[1].replace("jpeg", "jpg");
    const s = this.session;
    const name = `img-${hash(row.id || row.data || `${s?.path}:${row.ref}`)}.${ext}`;
    return this.asset(name, async () => {
      const rel = `cache/chat/${name}`;
      if (!(await exists(`${appHome()}/${rel}`))) {
        const got = row.data ? null : await transcript(s.machine, ["image", s.path, ...row.ref.map(String)]);
        if (got && got.code !== 0) throw new Error(got.stderr);
        await writeFile(`${appHome()}/${rel}`, Buffer.from(row.data || got.stdout.trim(), "base64"));
      }
      return rel;
    });
  }

  // A picture of a row, or of a message of one's own: loading, it has its size but no path.
  picture(p) {
    const row = p.row ?? p, a = p.file ? this.imageFile(p.file) : this.imageData(row);
    return a ?? (row.dim ? { w: row.dim[0], h: row.dim[1] } : null);
  }

  imageFile(path) {
    const abs = absPath(path, this.session?.cwd ?? home());
    const name = `file-${hash(abs)}${abs.slice(abs.lastIndexOf("."))}`;
    return this.asset(name, async () => {
      const r = await exec("cp", [(await locate(null, abs, this.session?.cwd ?? home()) ?? abs), `${CACHE}/${name}`]);
      if (r.code !== 0) {
        // A session on another machine names files there.
        const m = this.session?.machine;
        if (!m) throw new Error(r.stderr);
        await fetchFile(m, abs, this.session.cwd, `${CACHE}/${name}`);
      }
      return `cache/chat/${name}`;
    });
  }

  // Null until its length is known, false when there is no such sound.
  sound(path) {
    const abs = absPath(path, this.session?.cwd ?? home()), cwd = this.session?.cwd ?? home(), m = this.session?.machine;
    return this.asset(`sound-${hash(abs)}`, async () => {
      const here = await locate(null, abs, cwd);
      if (here || !m) return here ?? abs;
      const file = `${CACHE}/sound-${hash(abs)}${abs.slice(abs.lastIndexOf("."))}`;
      await fetchFile(m, abs, cwd, file);
      return file;
    }, async (file) => {
      const r = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
      if (!(Number(r.stdout) > 0)) throw new Error(r.stderr);
      return { path: file, long: Number(r.stdout) };
    });
  }

  // The slider moves by itself, its row is drawn anew only for another second told.
  moveSounds(cx) {
    for (const [file, s] of this.sliders) {
      if (SOUND?.file === file && soundAt(file) >= s.long) { SOUND = null; HEARD.set(file, s.long); }
      const at = s.held ?? Math.min(s.long, soundAt(file)), told = `${SOUND?.file === file} ${Math.floor(at)}`;
      if (!s.state) {
        s.state = SliderState.new({ min: 0, max: s.long, step: 0.01 });
        s.state.on("change", (v, cx) => { s.held = v; this.moveSounds(cx); });
        s.state.on("release", (v) => { s.held = null; if (SOUND?.file === file) playSound(file, v); else HEARD.set(file, v); });
      }
      if (s.held == null && at !== s.at) s.state.set_value(s.at = at);
      if (told !== s.told) { s.told = told; this.redrawRows(s.rows, cx); }
    }
  }

  // As in a browser: a button, the time, and a slider; of several each tells its name.
  players(id, files, t) {
    const all = files.map((f) => [f, this.sound(f)]).filter(([, a]) => a !== false);
    return v_flex().gap(8).when(all.length > 0, (el) => el.py(8)).children(all.map(([f, a], k) => {
      // A slider can't be made while drawing: the next tick does.
      if (a && !this.sliders.has(a.path)) this.sliders.set(a.path, { long: a.long, rows: new Set(), held: null });
      const s = a && this.sliders.get(a.path), on = Boolean(a) && SOUND?.file === a.path, at = a ? Math.min(a.long, s.held ?? soundAt(a.path)) : 0;
      s?.rows.add(this.drawing);
      return h_flex().w_full().gap(12).items_center()
        .child(h_flex().flex_none().w(340).max_w_full().h(36).pr(16).items_center().rounded(8).border_1().border_color(t.border).bg(t.raised)
          .child(div().id(`${id}-${k}-play`).flex_none().size(34).flex().items_center().justify_center().cursor_pointer()
            .on_click((_e, cx) => { cx.stop_propagation(); if (!a) return; if (on) pauseSound(); else playSound(a.path, soundAt(a.path) >= a.long ? 0 : soundAt(a.path)); this.moveSounds(cx); })
            .child(svg(`mods/chat/${on ? "pause" : "play"}.svg`).size(14).text_color(a ? t.foreground : t.dim)))
          .child(div().flex_none().mr(16).text_size(13).text_color(t.dim).child(a ? played(at, a.long) : "0:00"))
          .when(Boolean(s?.state), (el) => el.child(Slider.new(s.state).flex_1().min_w(0).child(SliderTrack.new(s.state).flex().items_center().h(34).w_full().cursor_pointer()
            .child(SliderIndicator.new(s.state).relative().w_full().h(4).rounded(2).bg(t.border).range_style((fill) => fill.rounded(2).bg(t.accent))
              .child(SliderThumb.new(s.state).size(12).rounded(6).bg(t.accent).ml(-6).mt(-4)))))))
        .when(files.length > 1, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.dim).child(baseName(f))));
    }));
  }

  diagram(src) {
    const t = theme();
    const name = `mmd-${hash(src + t.background + t.foreground)}`;
    return this.asset(name, async () => {
      const svg = `${CACHE}/${name}.svg`;
      if (!(await exists(svg))) {
        await writeFile(`${CACHE}/${name}.mmd`, src);
        const r = await exec("node", [`${MOD}/mermaid.mjs`, `${CACHE}/${name}.mmd`, svg, t.background, t.foreground], { cwd: MOD });
        if (r.code !== 0) throw new Error(r.stderr);
      }
      return `cache/chat/${name}.svg`;
    });
  }

  markdown(id, md) {
    const src = linkFiles(md, this.session?.cwd ?? home()), hit = this.find?.hit, view = TextView.markdown(id, src);
    if (this.find?.re) for (const [a, b] of findIn(src, this.find.re)) view.highlight_range(a, b, FOUND.text[hit?.id === id && hit.start === a ? 1 : 0]);
    return view.selectable(true).text_size(15)
      .on_link_click((url) => this.openLink(url))
      // As in the terminal: a selection is copied as made, and the keyboard stays with the input.
      .on_selection_change((sel, cx) => { if (sel) { cx.write_to_clipboard(sel.text.replace(/\u2011/g, "-")); for (const row of this.rows) this.unselect(row); } this.refocus(); });
  }

  refocus() { if (this.find) this.findInput.focus(); else (this.ask && !this.typing() ? this.askFocus : this.input).focus(); }

  probe() {
    const o = this.scroll.offset().y, v = this.scroll.viewport_size().height, c = this.scroll.content_size().height;
    return { input: this.input.value(), sel: this.input.selected_range(), inputFocused: Boolean(this.inputFocused), tokens: this.input.tokens().map((s) => s.token.text), labels: this.input.tokens().map((s) => s.token.label), ask: this.ask && { ...this.ask, call: this.call?.command }, stick: Boolean(this.stick), restoring: Boolean(this.restore), unseen: Boolean(this.unseen), nexts: this.nexts ?? "", updating: Boolean(this.updating), asked: this.rows[this.askedAt]?.text ?? null, cap: this.cap ?? null, mine: this.mine ?? null,
      scroll: { y: o, h: v, c }, place: this.scroll.place?.() ?? null, rows: this.rows.length, first: this.first, until: this.until ?? null, bar: this.grip(), hit: this.find?.hit ? [this.find.hit.i, this.find.hit.start] : null, find: this.find ? this.findInput.value() : null, none: this.find?.none ?? null, note: this.error ?? this.note ?? null, pending: this.pending, pics: this.rows.flatMap((r) => (r.pics ?? []).map((p) => p.name ?? null)),
      players: [...this.sliders].map(([file, s]) => ({ name: baseName(file), time: played(Math.min(s.long, s.held ?? soundAt(file)), s.long), on: SOUND?.file === file, long: s.long })),
      edits: this.rows.flatMap((r, i) => r.ed ? [{ i, sel: r.ed.selected_range(), full: Boolean(r.full) }] : []) };
  }

  // Text selected in an edit goes to the clipboard as a message's does, and only the newest selection stays.
  copyEdit(cx) {
    let got = null;
    for (const row of this.rows) {
      const r = row.ed?.selected_range();
      if (!r || r.end <= r.start) continue;
      const k = `${r.start}:${r.end}`;
      if (row.edSel !== k && !got) { got = row; row.edSel = k; cx.write_to_clipboard(row.ed.value().slice(r.start, r.end)); }
      else this.unselect(row);
    }
  }

  unselect(row) {
    const r = row.ed?.selected_range();
    if (r && r.end > r.start) row.ed.set_selected_range({ start: r.end, end: r.end });
    row.edSel = null;
  }

  // Three images to a row at one height, the rest wrapping; the layout sizes them, so a narrower pane redraws nothing.
  // Every row has three slots and a spare, so the same gaps: rows share one height, and a lone image stays about
  // 240px tall in the 852px column.
  pics(id, images, t) {
    const assets = images.map((p) => this.picture(p)).filter((a, k) => !(images[k].named && a === false));
    if (!assets.length) return div();
    const ratio = (a) => a ? a.w / a.h : 4 / 3, avg = assets.reduce((s, a) => s + ratio(a), 0) / assets.length, rows = [];
    for (let i = 0; i < assets.length; i += 3) rows.push(assets.slice(i, i + 3));
    const sum = (row) => row.reduce((s, a) => s + ratio(a), 0) + (3 - row.length) * avg, ROW = Math.max(3.5, ...rows.map(sum));
    // Shares of the whole, and margins for gaps: what an image kept at its own size leaves goes to no other.
    const share = (el, grow, k) => el.flex_grow(grow / ROW).flex_basis(0).when(k < 3, (el) => el.mr(12)), slot = (grow) => [div(), grow];
    return v_flex().w_full().gap(12).py(8).children(rows.map((row, r) => {
      const pics = row.map((a, k) => [this.thumb(`${id}-${r * 3 + k}`, a, t, ratio(a)), ratio(a)]);
      const room = [...Array.from({ length: 3 - row.length }, () => slot(avg)), slot(ROW - sum(row))];
      // The person's images keep to the right, as their message does.
      const mine = images[0].row?.user;
      return h_flex().w_full().when(Boolean(mine), (el) => el.justify_end()).children((mine ? [...room, ...pics] : [...pics, ...room]).map(([el, grow], k) => share(el, grow, k)));
    }));
  }

  // Page pixels in an image's one at 100%, as in the viewer: one of the screen's own. A drawing has none to keep.
  own(a) { return /\.svg$/.test(a.path) ? Infinity : 1 / ((Number(settings().zoom) || 1) * (window.scale_factor?.() ?? 1)); }

  // The height keeps its shape: a padding is a share of the width.
  thumb(id, a, t, ratio) {
    const most = a ? a.w * this.own(a) : Infinity;
    return div().id(id).when(Number.isFinite(most), (el) => el.max_w(most)).relative().child(div().w_full().pb(`${100 / ratio}%`))
      .child(a?.path ? image(a.path).absolute().top(0).left(0).size_full()
        : div().absolute().top(0).left(0).size_full().text_color(t.dim).child(a === false ? "[image unavailable]" : "…"))
      .when(Boolean(a?.path), (el) => el.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.openViewer(a); }));
  }

  // A thumbnail; the click opens the chat's images over the whole window.
  pic(id, a, t, height) {
    if (a === false) return div().text_color(t.dim).child("[image unavailable]");
    if (!a) return div().text_color(t.dim).when(Boolean(height), (el) => el.h(height)).child("…");
    const k = height ? Math.min(height / a.h, this.own(a)) : Math.min(1, 720 / a.w, 360 / a.h);
    // No wider than its place, in its own shape: a padding is a share of the width.
    return div().id(id).relative().w(a.w * k).max_w_full().when(Boolean(a.path), (el) => el.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.openViewer(a); }))
      .child(div().w_full().pb(`${100 * a.h / a.w}%`)).when(Boolean(a.path), (el) => el.child(image(a.path).absolute().top(0).left(0).size_full()));
  }

  // A file over the text: its thumbnail, or a sheet with its extension; a click opens it.
  card(id, file, label, t) {
    const a = PICTURE.test(file) && this.imageFile(file), ext = fileName(file).match(/.\.(\w{1,5})(:\d+){0,2}$/)?.[1];
    return this.captioned(a !== false ? this.pic(id, a, t, 64)
      : div().id(id).h(64).min_w(52).px(8).flex().items_center().justify_center().rounded(8).border_1().border_color(t.border).bg(t.raised)
        .cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.openLink(`file://${encodeURI(absPath(file))}`); }).child(ext?.toUpperCase() ?? "file"), label, t);
  }

  captioned(el, label, t) { return v_flex().max_w_full().gap(2).items_center().text_size(12).text_color(t.dim).child(el).child(short(label, 24)); }

  // As the input showed it: the images and files over the text, each named in it by a chip.
  bubbleText(text, pics = []) {
    const n = [...text.matchAll(CHIP)].map((m) => m[1]);
    const { md: linked, files } = namedFiles(quotePasted(text)), label = (k) => pics[k]?.name ?? `Image ${n[k] ?? k + 1}`;
    let at = 0;
    return { md: linked.replace(CHIP, () => chip(short(label(at++), 40))).replace(SLASH_RE, chip), files, label };
  }

  bubble(id, text, t, pics = []) {
    const { md, files, label } = this.bubbleText(text, pics), view = this.markdown(id, md);
    const shown = linkFiles(md, this.session?.cwd ?? home());
    for (const m of shown.matchAll(/\u2060[^\u2060]*\u2060/g)) view.highlight_range(m.index, m.index + m[0].length, t.accent + "26");
    return h_flex().justify_end().child(v_flex().min_w(0).max_w(640).gap(8).px(20).py(12).rounded(22).bg(t.accent + "1f")
      .when(pics.length + files.length > 0, (el) => el.child(h_flex().flex_wrap().gap(8)
        .children(pics.map((p, k) => this.captioned(this.pic(`${id}-pic-${k}`, this.picture(p), t, 64), label(k), t)))
        .children(files.map((f, k) => this.card(`${id}-file-${k}`, f, fileName(f), t)))))
      .child(view));
  }

  // An edit's lines go to a read-only editor: selectable and colored by the file's language. Its cursor's line is
  // clear, as it is painted over the line's red or green.
  // Made outside render, where retained state may be; a copy that takes over makes its own.
  editorOf(row) {
    const shown = row.lines.filter((l) => !l.more), text = shown.map((l) => l.text).join("\n");
    if (row.ed) row.ed.set_value(text);
    else row.ed = EditorState.new({ language: fileLang(row.file), value: text, readonly: true, soft_wrap: true, fit_content: true,
      folding: false, indent_guides: false, font_family: settings().font_family ?? "JetBrains Mono", font_size: 13, syntax: herdr.codeColors(),
      colors: { foreground: CODE.fg, background: CODE.bg, gutter: CODE.bg, muted: CODE.dim, selection: CODE.selection, active_line: "#00000000" } });
    row.ed.set_selection_focus?.(this.focus);
    const fills = [];
    let at = 0;
    for (const l of shown) {
      let i = at;
      for (const [w, on] of l.parts ?? []) { if (on) fills.push([i, i + w.length, diffColor(l.kind).word]); i += w.length; }
      at += l.text.length + 1;
    }
    const hit = this.find?.hit;
    if (this.find?.re) for (const [a, b] of findIn(text, this.find.re)) fills.push([a, b, FOUND.code[hit && this.rows[hit.i] === row && hit.start === a ? 1 : 0]]);
    row.ed.decorate({ labels: shown.map((l) => l.n == null ? "" : ` ${l.n} ${l.kind.trim() || " "}`),
      lines: shown.flatMap((l, k) => l.kind === "+" || l.kind === "-" ? [[k, diffColor(l.kind).line]] : []), fills });
  }

  edit(id, row, t, i) {
    const [[before, path, after], sum, add, del] = editHead(row, this.session?.cwd), whole = this.look(row) === "diff";
    const lines = row.lines ?? [], more = lines.find((l) => l.more);
    // The file opens at the extract's first line, as a file link in a message does, and reads as the rest of the line.
    // A removed line's number is the old file's.
    const at = (lines.find((l) => l.n != null && l.kind !== "-") ?? lines.find((l) => l.n != null))?.n ?? row.hunks?.[0]?.newStart;
    const name = h_flex().child(before).child(div().id(`${id}-file`).cursor_pointer()
      .child(path).on_click(() => this.openLink(`file://${encodeURI(row.file)}${at ? `:${at}` : ""}`))).child(after);
    return v_flex().text_size(13)
      .child(h_flex().gap(8).child(name).when(sum != null, (e) => e.child(div().text_color(t.dim).child(sum)))
        .when(sum == null, (e) => e.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`-${del}`)))
        .when(row.open || !whole, (e) => e.child(div().id(`${id}-open`).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).child(row.open ? "hide" : "show")
          .on_click((_e, cx) => { this.log("open", i); this.stick = false; row.open = !row.open; this.syncViews(cx, i); cx.notify(); }))))
      .when(whole, (el) => el.child(v_flex().mt(4).py(6).rounded(6).bg(CODE.bg).text_color(CODE.fg)
        .when(Boolean(row.ed), (e) => e.child(Editor.new(row.ed).bg(CODE.bg).text_color(CODE.fg).border_0()))
        // A host before read-only editors could be laid over: plain lines.
        .when(!row.ed, (e) => e.font_family(settings().font_family ?? "JetBrains Mono").children(row.lines.filter((l) => !l.more).map((l) =>
          h_flex().when(l.kind === "+" || l.kind === "-", (e) => e.bg(diffColor(l.kind).line)).child(div().w(56).flex_none().pr(8).text_right().text_color(CODE.dim).child(l.n == null ? "" : `${l.n} ${l.kind.trim()}`)).child(div().flex_1().min_w(0).child(l.text)))))
        .when(Boolean(more), (e) => e.child(div().id(`${id}-more`).pl(16).text_color(CODE.dim).cursor_pointer().hover((s) => s.text_color(CODE.fg))
          .font_family(settings().font_family ?? "JetBrains Mono").child(more.text)
          // Opening it keeps the reader where they are rather than following the bottom.
          .on_click((_e, cx) => { this.log("open", i); this.stick = false; withLines(row, !row.full); if (row.ed) this.editorOf(row); cx.notify(); })))));
  }

  renderRow(row, i, t, images) {
    const id = `r${i}`;
    switch (row.kind) {
      case "user":
        return this.bubble(id, row.text, t, row.pics);
      case "thinking":
        return div().opacity(0.6).italic().child(this.markdown(id, row.text));
      case "shell":
        return div().text_size(13).child(this.markdown(id, fence(row.text, row.lang)));
      case "edit":
        return this.edit(id, row, t, i);
      case "tools":
        return div().text_size(13).text_color(t.dim).child(`⚙ ${toolsLine(row.names)}`);
      case "stopped":
        return div().text_size(13).text_color(t.dim).child("■ Interrupted");
      case "image":
        return this.pics(id, images, t);
      default:
        return v_flex().gap(8).children(pieces(row.text, row.images).map((p, j) =>
          p.mermaid != null ? this.mermaidBlock(`${id}-${j}`, p.mermaid, t)
          : p.images ? this.pics(`${id}-${j}`, p.images, t)
          : p.sounds ? this.players(`${id}-${j}`, p.sounds, t)
          : this.markdown(`${id}-${j}`, p.md).when(row.error, (e) => e.text_color(t.ansi1))));
    }
  }

  mermaidBlock(id, src, t) {
    const svg = this.diagram(src);
    return svg ? this.pic(id, svg, t) : this.markdown(id, "```mermaid\n" + src + "```");
  }

  // Every image the chat shows, in order: the viewer steps through them all.
  allImages() {
    const out = [];
    for (const row of this.rows.slice(this.firstDrawn(), this.end())) {
      const groups = row.kind === "image" ? row.named || this.look(row) === "hide" ? [] : [[{ row }]]
        : row.kind === "user" ? [(row.pics ?? []).map((p) => ({ row: p, file: p.file })), namedFiles(row.text).files.filter((f) => PICTURE.test(f)).map((file) => ({ file }))]
        : row.kind === "text" ? pieces(row.text, row.images).filter((p) => p.images).map((p) => p.images) : [];
      for (const g of groups) for (const p of g) { const a = p.file ? this.imageFile(p.file) : this.imageData(p.row); if (a) out.push(a); }
    }
    return out;
  }

  openViewer(a) {
    const all = this.allImages().map(({ path, w, h }) => ({ path, w, h })), i = all.findIndex((x) => x.path === a.path);
    const list = i < 0 ? [{ path: a.path, w: a.w, h: a.h }] : all;
    openOverlay({ mod: "chat-image", kind: "dialog", width: 1, height: 1, frame: "none", props: { list, i: Math.max(0, i) } });
  }

  // Rows get their views here, outside render where views can't be made; the last row may have grown since it drew.
  // How a row shows: an edit as its kind is set, or more tersely as files outside the project are; one opened by a click whole.
  look(row) {
    const s = this.shows ??= diffsShown(), cwd = this.session?.cwd;
    // An image named by an answer shows there, whatever is chosen for where it was read.
    if (row?.kind !== "edit") return row?.gone || row?.kind === "image" && !row.user && s.read === "hide" ? "hide" : "diff";
    const kind = s[row.shell ? "shell" : row.content != null ? "write" : "edit"];
    const look = cwd && !row.file.startsWith(cwd + "/") && STRICT.indexOf(s.outside) > STRICT.indexOf(kind) ? s.outside : kind;
    return look === "head" && row.open ? "diff" : look;
  }

  // Whether a row has a view: images in a run share the first one's, and tool lines left together by hidden edits do too.
  head(i) {
    const row = this.rows[i];
    if (this.look(row) === "hide") return false;
    if (row?.kind === "tools") {
      let k = i - 1; while (this.look(this.rows[k]) === "hide") k--;
      return this.rows[k]?.kind !== "tools";
    }
    if (row?.kind !== "image") return true;
    let k = i - 1; while (this.look(this.rows[k]) === "hide") k--;
    return this.rows[k]?.kind !== "image" || !this.rows[k].user !== !row.user;
  }

  // An image named by an answer goes from where it was read once that place is out of sight: what is read never moves.
  tuck(cx, now) {
    const rows = this.rows;
    if (!rows.leaving?.length || !now && (this.restore || this.target || !this.shown())) return;
    const place = this.scroll.place?.(), top = this.drawn()[place?.[1]?.[0]];
    if (!now && top == null) return;
    // The place of one's own message is known by its pixels: nothing over it may go.
    const own = this.mine == null ? -1 : this.pending.length ? Infinity : rows.findLastIndex((r) => r.kind === "user");
    const sums = this.heights(), { h, k } = now ? {} : this.whereabouts(), end = now ? 0 : sums[top] + 1.5 * h / k;
    const go = rows.leaving.filter((r) => now || r.at > own && (this.stick || r.at < top || sums[r.at] > end + sums[top + 1] - sums[top]));
    if (!go.length) return;
    rows.leaving = rows.leaving.filter((r) => !go.includes(r));
    const from = Math.min(...go.map((r) => r.at));
    for (const r of go) r.gone = true;
    for (const r of rows.slice(from)) r.high = null;
    this.summed = null;
    if (now) return;
    this.letGo(cx);
    this.syncViews(cx, from);
    this.first = this.firstDrawn();
    if (!this.stick) this.scroll.go_to_place([[0, 0], [this.drawn().indexOf(top), place[1][1]], ...place.slice(2)]);
    cx.notify();
  }

  // Asked for many times a frame.
  drawn() {
    const { first } = this, end = this.end();
    if (!this.order || this.order.first !== first || this.order.end !== end) this.order = { first, end, rows: [...this.views.keys()].filter((i) => i >= first && i < end).sort((a, b) => a - b) };
    return this.order.rows;
  }

  setShow(kind, look, cx) { showsSet++; this.refocus(); herdr.setShared(DIFFS, { ...diffsShown(), [kind]: look }); this.applyShows(cx); cx.notify(); }

  // Set here or in another chat: the row being read stays at the top, or the next one shown if it is now hidden.
  applyShows(cx) {
    const now = diffsShown();
    this.shows ??= now;
    if (JSON.stringify(now) === JSON.stringify(this.shows)) return;
    const place = this.scroll.place?.();
    // Where the scrollbar led is a share of the rows drawn, not a row: the one about there is taken.
    if (place?.length === 1) {
      const sums = this.heights(), from = sums[this.first], y = from + place[0][1] * (sums[this.end()] - from);
      place.push([this.drawn().findLastIndex((i) => sums[i] <= y), 0]);
    }
    const at = this.drawn()[place?.[1]?.[0]], was = this.look(this.rows[at]);
    this.shows = now;
    for (const row of this.rows) row.open = false;
    this.reflow = { at: Date.now(), rows: this.rows.length };
    this.syncViews(cx, 0);
    this.first = this.firstDrawn();
    if (!this.stick && at != null && this.scroll.go_to_place) {
      const same = this.look(this.rows[at]) === was, rows = this.drawn(), k = rows.findIndex((i) => i >= at);
      // The height remembered would leave a void over fewer rows.
      this.minH = null;
      this.scroll.go_to_place([[0, 0], ...(k < 0 ? [[rows.length - 1, 1]] : same && rows[k] === at ? [[k, place[1][1]], ...place.slice(2)] : [[k, 0]])]);
    }
    cx.notify();
  }

  syncViews(cx, changed = Infinity) {
    this.order = null;
    const first = this.firstDrawn(), end = this.end(), head = (i) => this.head(i);
    while (changed > 0 && !head(changed)) changed--;
    for (const [i, v] of this.views) if (i < first || i >= end || i >= changed && !head(i)) { v.release(); this.rows[i]?.ed?.release(); if (this.rows[i]) this.rows[i].ed = null; this.views.delete(i); }
    for (let i = first; i < end; i++) {
      // Whether a row has a view depends on it and those above. An edit may have been opened.
      if (i < changed && this.views.has(i) && this.rows[i].kind !== "edit" || !head(i)) continue;
      const v = this.views.get(i);
      // An edit's lines are worked out once it is drawn: most of a long session's never are.
      const edit = this.rows[i].kind === "edit" && this.look(this.rows[i]) === "diff";
      if (edit && !this.rows[i].lines) withLines(this.rows[i]);
      if (!edit && this.rows[i].ed) { this.rows[i].ed.release(); this.rows[i].ed = null; }
      if (edit && !this.rows[i].ed && herdr.codeColors) this.editorOf(this.rows[i]);
      if (!v) this.views.set(i, cx.new(Row, { chat: this, i }));
      else if (i >= changed) cx.notify(v);
    }
  }

  // A row's view the host no longer takes is drawn in place this once, and made again on the next tick.
  placeRows(el) {
    for (const [i, v] of [...this.views].filter(([i]) => i >= this.first && i < this.end()).sort((a, b) => a[0] - b[0])) {
      try { el = el.child(v, { keep: true }); }
      catch (e) {
        this.views.delete(i); this.order = null; this.remake = true;
        el = el.child(this.drawRow(i));
      }
    }
    return el;
  }

  drawRow(i) {
    const row = this.rows[i], images = [{ row }];
    if (!row) return div();
    // Told of each draw anew, whether the height is another or not. All settings are copied to be asked for one.
    const sized = (s) => { row.px = s.height; const h = Math.round(s.height / this.zoom); if (row.drawn !== h) (this.sizes ??= {})[i] = row.drawn = h; };
    for (let k = i + 1; row.kind === "image" && this.rows[k] && !this.head(k); k++) if (this.look(this.rows[k]) !== "hide") images.push({ row: this.rows[k] });
    if (row.kind === "tools") {
      const names = [...row.names];
      for (let k = i + 1; this.rows[k] && !this.head(k); k++) names.push(...(this.rows[k].names ?? []));
      return div().w_full().max_w(900).px(24).py(6).on_size_change(sized).child(this.renderRow({ kind: "tools", names }, i, theme(), images));
    }
    this.drawing = i;
    try { return div().w_full().when(row.kind !== "edit", (e) => e.max_w(900)).px(24).py(6).on_size_change(sized).child(this.renderRow(row, i, theme(), images)); }
    finally { this.drawing = null; }
  }

  firstDrawn() {
    // Opened at a remembered place, the rows drawn then stay drawn, however many came after.
    if (this.pinned != null && this.pinned < this.end()) return this.pinned;
    const first = Math.min(this.rowAbove(this.end(), DRAWN), Math.max(0, this.end() - 1));
    // Rows above go many at a time: each going moves those below, and one's own message is to be found again.
    return this.first < first && this.first >= this.rowAbove(this.end(), DRAWN * 1.25) ? this.first : first;
  }

  render() {
    const t = theme();
    this.frames = (this.frames ?? 0) + 1;
    this.zoom = settings().zoom ?? 1;
    this.drawnAt = Date.now();
    this.first = this.firstDrawn();
    const rows = this.rows.slice(this.first), none = !rows.length && !this.pending.length;
    const loading = none && this.session && !this.error && !this.note;
    const empty = !this.session ? "No terminal here" : this.error ?? (none ? this.note ?? "Loading…" : null);
    const anchor = this.restore ?? this.target;
    const busy = ((this.status === "working" || this.starting) && !this.rows.idle) || this.pending.length > 0;
    return v_flex().id("chat").key_context((this.upTakes = this.canUnqueue()) ? "Chat Unqueue" : "Chat").track_focus(this.focus).size_full()
      .on_drop((e, cx) => this.drop(e.paths, cx))
      .on_action("chat_pageup", (_e, cx) => this.page(-1, cx))
      .on_action("chat_pagedown", (_e, cx) => this.page(1, cx))
      .on_action("chat_ctrl-end", (_e, cx) => this.page(Infinity, cx))
      .on_action("chat_escape", (_e, cx) => { if (this.find) this.closeFind(cx); else if (this.setting) { this.setting = false; cx.notify(); } else this.interrupt(cx); }).on_action("chat_shift-tab", () => this.key("shift-tab"))
      // The input's own Enter would first break the line at the cursor.
      .on_action("chat_enter", (_e, cx) => { if (this.finding) this.findUp(cx); else this.send(cx); })
      .on_action("chat_up", (_e, cx) => this.unqueue(cx)).on_action("chat_tab", (_e, cx) => { if (!this.finding) this.complete(cx); }).on_action("chat_ctrl-c", (_e, cx) => this.ctrlC(cx))
      .on_action("chat_ctrl-f", (_e, cx) => this.openFind(cx))
      // The terminal's paste key, which dictation tools press: what it pastes is a message, not Claude's.
      .on_action("chat_ctrl-shift-v", (_e, cx) => { const text = cx.read_from_clipboard(); if (text) (this.finding ? this.findInput : this.input).replace(text); })
      // Both break the line, as in Claude's prompt; Herdr's textarea would send on Shift+Enter.
      .on_action("chat_shift-enter", (_e, cx) => { if (this.finding) this.findBack(cx); else this.input.replace("\n"); })
      .on_action("chat_alt-enter", () => { if (!this.finding) this.input.replace("\n"); })
      // Any other Ctrl or Alt key nothing here takes is Claude's, as in its terminal; Herdr's own keys never get this far.
      .on_key_down((e, cx) => {
        const m = e.modifiers;
        // What is typed can be a password: only that a key was pressed.
        this.log("press", m.control || m.alt || e.keystroke.length > 1 ? e.keystroke : "a character");
        if ((!m.control && !m.alt) || this.finding) return;
        if (e.keystroke === "ctrl-d") this.ctrlD(cx); else this.key(e.keystroke);
        cx.stop_propagation();
      // The system sans ChatGPT asks for, Noto Sans here: code keeps the mono font it sets for itself.
      }).bg(t.background).text_color(t.foreground).font_family("Noto Sans")
      .map((el) => ["left", "right", "middle"].reduce((el, b) => el
        .on_mouse_down(b, (e) => this.log("mouse", `${b} down ${Math.round(e.position.x)},${Math.round(e.position.y)}`))
        .on_mouse_up(b, (e) => this.log("mouse", `${b} up ${Math.round(e.position.x)},${Math.round(e.position.y)}`)), el))
      .child(empty
        ? h_flex().id("empty").flex_1().px(24).gap(8).justify_center().text_color(t.dim)
          .when(Boolean(loading), (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(14).text_color(t.working).spin(900))).child(div().min_w(0).child(empty))
        : v_flex().id("rows").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll)
          .on_scroll_wheel((e, cx) => { this.log("wheel", e.delta.y); this.wheeled = e.delta.y < 0 ? "down" : true; this.scroll.glide?.(0); if (e.delta.y) { this.heads(e.delta.y > 0); cx.notify(this.over); cx.notify(this.bar); } if (e.delta.y > 0) { this.stick = false; this.cap = null; } })
          .on_mouse_up("left", (_e, cx) => { this.copyEdit(cx); this.refocus(); })
          .when(Boolean(this.restore), (el) => el.opacity(0))
          // Opened at a remembered place, the rows sit at the foot of the height they had: whatever lands or grows
          // above pushes into the room left over, not into the rows on screen.
          .child(v_flex().flex_none().w_full().items_center().when(Boolean(this.minH), (el) => el.min_h(this.minH).justify_end())
            .map((el) => this.placeRows(el))
            .children((this.until == null ? this.pending : []).map((text, k) => div().w_full().max_w(900).px(24).py(6).opacity(0.6).on_size_change((s) => { (this.waits ??= [])[k] = s.height; }).child(this.bubble(`pending-${k}`, userText(text) || text, t, this.sent.get(text)))))
            // Its room is always there: the status comes and goes, and the chat would move with it.
            .when(this.until == null, (el) => el.child(h_flex().opacity(busy ? 1 : 0).w_full().max_w(900).h(FOOT).px(24).gap(8).items_center().text_size(13).text_color(t.dim)
              .when(busy, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(14).text_color(t.working).spin(900))).child("Working…"))))
          // Always the second child: a place counts children.
          .when(Boolean(anchor), (el) => el.child(div().absolute().top(anchor.y).left(0).w(1).h(anchor.h))))
      .child(this.over, { keep: true })
      .child(this.bar, { keep: true })
      .when(Boolean(this.find), (el) => el.child(this.findBar(t)))
      .when(Boolean(this.ask), (el) => el.child(this.askCard(t)))
      // Hidden while Claude waits on a dialog, but for its "Type something": typed text would go nowhere. It keeps its text for after.
      .when(!this.ask || this.typing(), (el) => el.child(h_flex().w_full().justify_center().px(24).pb(14).pt(6)
        .child(v_flex().relative().w_full().max_w(900).gap(8).px(14).py(10).rounded(12).border_1().border_color(t.input).bg(t.raised)
          // Only images still in the text: an empty row would still take the gap above the text.
          .when(this.inText().length > 0, (el) => el.child(this.thumbs(t)))
          // install.sh is about to replace the mod: whatever moves has a reason on screen.
          .when(Boolean(this.updating), (el) => el.child(div().absolute().left(-1).bottom("100%").mb(12).px(10).py(4).rounded(8)
            .bg(t.raised).border_1().border_color(t.input).text_color(t.dim).text_size(13).child("Updating…")))
          .when((Boolean(this.unseen) || this.until != null || this.waitsBelow()) && !this.quit, (el) => el.child(div().id("unseen").absolute().right(-1).bottom("100%").mb(12).px(10).py(4).rounded(8)
            .bg(t.accent).text_color(t.background).text_size(13).cursor_pointer().child((this.nexts = this.below()) ? `↓ Next · ${this.nexts}` : "↓ Next").on_click((_e, cx) => this.next(cx))))
          .when(Boolean(this.quit), (el) => el.child(div().absolute().left(12).bottom("100%").mb(6).px(10).py(4).rounded(8).bg(t.raised)
            .border_1().border_color(t.input).text_size(13).text_color(t.dim).child(`Press ${this.quit.name} again to close the session`)))
          // Over the rows, as Claude's own list is: the chat neither shrinks nor moves.
          .map((el) => { const m = this.slashMatches(); return m.length ? el.child(v_flex().absolute().left(-1).right(-1).bottom("100%").mb(6).py(6).rounded(10)
            .border_1().border_color(t.input).bg(t.raised).shadow_md().text_size(14).text_color(t.dim)
            .children(m.slice(0, 10).map((c, k) => h_flex().px(14).py(2).gap(12).when(k === 0, (d) => d.text_color(t.accent))
              .child(div().w("32%").flex_none().truncate().child(`/${c.name}${c.aliases?.length ? ` (${c.aliases.join(", ")})` : ""}`))
              .child(div().flex_1().min_w(0).truncate().child(c.description ?? ""))))
            .when(m.length > 10, (d) => d.child(div().px(14).py(2).child(`+${m.length - 10}`)))) : el; })
          .when(Boolean(this.setting), (el) => el.child(this.settingsBox(t)))
          .child(h_flex().w_full().items_start().gap(8).child(Textarea.new(this.input).flex_1().min_w(0).text_size(15)
            .token(({ token, line_height }) => h_flex().h(line_height).px(6).rounded(6).bg(t.accent + "26").text_color(t.accent).child(token.label ?? token.text)))
            // As tall as the text's first line, and level with it however many there are. The icon itself, not its button,
            // is as far from the side as from the top.
            .child(h_flex().id("settings").flex_none().size(24).mr(-5).justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Chat settings")
              .child(svg("mods/workspace-chrome/settings.svg").size(14).text_color(t.dim))
              // The press on the gear has closed the box already: it doesn't open it again.
              .on_mouse_down("left", () => { this.shut = Date.now() - (this.shutAt ?? 0) < 50; })
              .on_click((_e, cx) => { this.setting = !this.setting && !this.shut; this.refocus(); cx.notify(); }))))));
  }

  settingsBox(t) {
    const s = this.shows ??= diffsShown();
    return v_flex().id("settings-box")
      .on_mouse_down_out((_e, cx) => { this.setting = false; this.shutAt = Date.now(); cx.notify(); })
      // A press here is not one on the rows under it.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .absolute().right(0).bottom("100%").mb(6).w(360).max_w("100%").p(12).gap(6).rounded(10).border_1().border_color(t.input).bg(t.raised).shadow_md().text_size(13)
      .children(SETTINGS.flatMap(([name, kinds, looks]) => [div().text_color(t.dim).child(name), ...kinds.map(([kind, label]) => h_flex().h(26).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(h_flex().flex_none().rounded(6).bg(t.hover).children(looks.map(([look, name]) => div().id(`show-${kind}-${look}`).w(58).h(24).flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(s[kind] === look ? t.background : t.dim).when(s[kind] === look, (d) => d.bg(t.accent))
          .child(name).on_click((_e, cx) => this.setShow(kind, look, cx))))))]));
  }

  cmdKey() { const s = this.session; return `${s?.agent ? `${s.agent}:` : ""}${s?.machine ?? ""}:${s?.cwd ?? home()}`; }

  // The agent's commands in this session's folder: as last listed there, until it lists them again.
  commands() { return (this.cmds ??= new Map()).get(this.cmdKey()) ?? SLASH[this.session?.agent ?? "claude"].terminal; }

  loadCommands() {
    const key = this.cmdKey(), s = this.session, src = SLASH[s?.agent ?? "claude"], file = `${CACHE}/commands-${hash(key)}.json`;
    if ((this.cmds ??= new Map()).has(key)) return;
    const set = (list) => {
      const names = new Set(list.flatMap((c) => [c.name, ...(c.aliases ?? [])]));
      this.cmds.set(key, [...list, ...src.terminal.filter((c) => !names.has(c.name))]);
      this.drawSoon();
    };
    this.cmds.set(key, src.terminal);
    if (!src.ask) return;
    let fresh = false;
    readFile(file, "utf8").then((text) => { if (!fresh) set(JSON.parse(text)); }).catch(() => {});
    sh(s?.machine, src.ask, [s?.cwd ?? home()], { timeout: 30000 }).then((r) => {
      const list = src.read(r.stdout ?? "")?.filter((c) => !c.name.startsWith("__"))
        .map(({ name, aliases, description, prompt }) => ({ name, aliases, prompt, description: (description ?? "").split("\n")[0].slice(0, 200) }));
      if (!list?.length) return;
      fresh = true; set(list);
      return writeFile(file, JSON.stringify(list));
    }).catch((e) => console.error(`chat: no commands from the agent: ${e}`));
  }

  // The "/name" ending at `end`, anywhere in the message, no chip yet; `spaced`: only with a space after it.
  slashWord(end, spaced) {
    const text = this.input.value(), name = text.slice(0, Math.max(end, 0)).match(/(?:^|\s)\/([\w:.-]*)$/)?.[1];
    if (name == null || !(spaced ? /^\s/ : /^(\s|$)/).test(text.slice(end))) return null;
    const start = end - name.length - 1;
    return this.input.tokens().some((s) => s.range.start <= start && start < s.range.end) ? null : { start, end, name };
  }

  // What a "/name" being typed could be: matched as Claude's own menu does, from the start of a name or an alias, then
  // from a word inside one, separators aside.
  slashMatches() {
    const word = this.slashWord(this.input.selected_range().end);
    if (!word) return [];
    const bare = (s) => s.toLowerCase().replace(/[:_-]/g, ""), typed = bare(word.name);
    const rank = (c) => Math.min(...[c.name, ...(c.aliases ?? [])].map((n) =>
      bare(n).startsWith(typed) ? 0 : n.split(/[:_-]/).some((_w, i, all) => bare(all.slice(i).join("")).startsWith(typed)) ? 1 : 2));
    return this.commands().map((c) => [rank(c), c]).filter(([r]) => r < 2)
      .sort(([a, x], [b, y]) => a - b || (x.name < y.name ? -1 : 1)).map(([, c]) => c);
  }

  chipCommand({ start, end }, name) {
    const text = `/${name}`, after = start + text.length, cursor = this.input.selected_range().end;
    this.input.replace_range_with_token({ start, end }, { id: `cmd-${Date.now()}`, text, label: text });
    this.input.set_selected_range({ start: after, end: after });
    if (!/^\s/.test(this.input.value().slice(after))) this.input.replace(" ");
    const at = Math.max(cursor + after - end, after + 1);
    this.input.set_selected_range({ start: at, end: at });
  }

  complete(cx) {
    const [first] = this.slashMatches();
    if (first) { this.chipCommand(this.slashWord(this.input.selected_range().end), first.name); cx.notify(); }
  }

  // Files still in the text, named as their tokens are.
  inText() {
    const ids = this.input.tokens().map((s) => s.token.id);
    return this.attached.filter((a) => ids.includes(a.id));
  }

  thumbs(t) {
    return h_flex().flex_wrap().gap(8).children(this.inText().map((a) => this.card(`paste-${a.id}`, a.file, a.name ?? `Image ${a.n}`, t)));
  }
}
