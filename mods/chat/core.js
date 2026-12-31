// What a chat is read from, whatever draws it: the transcript, its records as rows, Claude's dialogs.
import { AGY_RECORDS } from "./agy.js";

// The home folder of the machine whose files are named.
let home = "";
export function setHome(dir) { home = dir; }

// pid → config dir (CLAUDE_CONFIG_DIR) → sessions/<pid>.json → projects/*/<sessionId>.jsonl
// A terminal on another machine (`box/t1`) has its Claude and its files there.
// Runs where the transcript is. `rows path from`: the complete lines after `from`, cut to what the chat
// reads, after a "consumed-up-to total" line; an image keeps only its [line offset, index] to fetch it by, and its size.
// `tail path end size`: the last of them before `end` (0: the file's own), about `size` of what the chat reads.
// `image path offset index`: that image's base64. `calls path 0`: the last commands Claude asked to run, whole.
export const TRANSCRIPT = `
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
# Claude records what another session sent as meta, though it answers it as any message.
def sent(o):
    c = (o.get("message") or {}).get("content")
    return isinstance(c, str) and "<cross-session-message " in c[:80]
def slim(o, off):
    t = o.get("type")
    if t == "attachment":
        a = o.get("attachment")
        ok = isinstance(a, dict) and a.get("type") == "queued_command"
        if ok:
            for k, im in enumerate(images(a.get("prompt"))): im["source"] = kept(im.get("source") or {}, [off, k])
        return {"type": t, "uuid": o.get("uuid"), "attachment": {k: a.get(k) for k in ("type", "prompt", "origin")}} if ok else None
    if t == "system" and o.get("subtype") == "turn_duration": return {"type": t, "subtype": "turn_duration"}
    if t == "queue-operation":
        c = o.get("content")
        ok = o.get("operation") in ("enqueue", "popAll") and isinstance(c, str) and not c.startswith("<task-notification>")
        return {"type": t, "operation": o["operation"], "content": c} if ok else None
    if t not in ("user", "assistant") or o.get("isSidechain") or o.get("isCompactSummary") or o.get("isMeta") and not sent(o): return None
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
    r, s = o.get("toolUseResult"), {"type": t, "uuid": o.get("uuid"), "message": {"content": c}}
    if o.get("isApiErrorMessage"): s["isApiErrorMessage"] = True
    if isinstance(r, dict) and "structuredPatch" in r:
        s["toolUseResult"] = {"filePath": r.get("filePath"), "structuredPatch": r["structuredPatch"], "type": r.get("type"), "content": r.get("content") if r.get("type") == "create" else None}
    if isinstance(r, dict) and isinstance(r.get("bashEditDiff"), dict):
        s["toolUseResult"] = {"bashEditDiff": {"files": r["bashEditDiff"].get("files") or []}}
    return s
total = f.seek(0, 2)
if mode == "tail":
    import mmap
    out, size, mm = [], 0, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) if total else b""
    at = end = mm.rfind(b"\\n", 0, start or total) + 1
    while at > 0 and size < int(sys.argv[4]):
        was, at = at, mm.rfind(b"\\n", 0, at - 1) + 1
        try: o = slim(json.loads(mm[at:was]), at)
        except ValueError: o = None
        if o: out.append(json.dumps(o, ensure_ascii=False)); size += len(out[-1])
    sys.stdout.buffer.write(("%d %d\\n" % (at, end) + "\\n".join(reversed(out))).encode())
    sys.exit()
records = lambda o, off: [slim(o, off)]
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
// watchFolder sees only this machine. There, one command waits for all its chats, up to 50 s: few may run at once.
// A newer one ends the one before it. Of each chat it tells the size its transcript grew to, or the transcript of the session its Claude went on to, as after /clear.
export const WAIT = `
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
export const SKIP_USER = /^<(local-command|system-reminder|task-notification|bash-|user-prompt)/;

// A code block whose fence no backtick run inside can close.
export const fence = (s, lang = "") => { const f = "`".repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${f}${lang}\n${s}\n${f}`; };

// Output whose format the command tells for sure: a file shown by `cat`, `head` and the like, a diff. Anything else stays plain.
// The highlighter knows a language by its name or its file extension: these are only extensions it lacks.
export const LANGS = { mk: "makefile", nut: "js" };
export const SHEBANG = { perl: "perl", python: "python", python3: "python", bash: "sh", sh: "sh", zsh: "sh", node: "js", ruby: "ruby" };
export function outputLang(cmd, text) {
  if (/^git\s+(diff|show)\b/.test(cmd ?? "")) return "diff";
  const args = cmd?.match(/^(?:cat|head|tail|bat|less|more)\s+(.+)$/)?.[1].split(/\s+/).filter((a) => !/^-|^\d+$/.test(a));
  if (!args?.length) return "";
  return fileLang(args[args.length - 1]) || SHEBANG[text?.match(/^#!(?:\S*\/)?(?:env\s+)?(\w+)/)?.[1]] || "";
}
export function fileLang(file) {
  const name = baseName(file), dot = name.lastIndexOf(".");
  if (/^(GNU)?makefile$/i.test(name)) return "makefile";
  return dot > 0 ? LANGS[name.slice(dot + 1).toLowerCase()] ?? name.slice(dot + 1).toLowerCase() : "";
}

// A file edit reads as in Claude's terminal: numbered lines, removed and added ones on red and green.
export const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
// As many lines as Claude's terminal shows: the rest is counted, not drawn.
export const WROTE = 9, DIFF = 20, SHOWN = 200;
// An image named in a message: "[Image #2]" as Claude records it, "[Image 2]" as the input wrote it.
export const CHIP = /\[Image #?(\d+)\]/g;
// What Claude takes as an image from its path, and what shows as one here.
export const TAKEN = /\.(png|jpe?g|gif|webp)$/i, PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i;
export function editHead({ file, hunks, content, shell }, cwd) {
  const path = cwd && file.startsWith(cwd + "/") ? file.slice(cwd.length + 1) : file;
  if (content != null) return [["Write(", path, ")"], `Wrote ${plural(content.split("\n").length, "line")}`];
  const n = (c) => hunks.reduce((s, h) => s + h.lines.filter((l) => l[0] === c).length, 0);
  return [shell ? [`${shell} `, path, ""] : ["Update(", path, ")"], null, n("+"), n("-")];
}
// Worked out as the row is read: word marks for a whole chat don't fit in a frame's time.
export const withLines = (row, full) => Object.assign(row, { full, lines: editLines(row, full) });
// How many lines an edit draws folded, without working them out: rows weigh this much whether drawn yet or opened.
export const folded = (row) => Object.assign(row, { size: row.content != null ? Math.min(row.content.split("\n").length, WROTE + 1)
  : Math.min(row.hunks.reduce((n, h) => n + 1 + h.lines.length, -1), DIFF + 1) });
export function editLines({ hunks, content }, full) {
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
export const TOKEN = /\s+|\w+|[^\w\s]/gu;
// Each side as [token, changed] by the longest common run of tokens; null for lines too unlike to mark word by word.
export function wordDiff(a, b) {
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
export function shellRow(s) {
  const cmd = s.match(/^<bash-input>([\s\S]*)<\/bash-input>/)?.[1].trim();
  if (cmd) return { kind: "user", text: /[\n`]/.test(cmd) ? fence(`! ${cmd}`) : `\`! ${cmd}\``, cmd };
  const out = s.match(/^<bash-stdout>([\s\S]*?)<\/bash-stdout><bash-stderr>([\s\S]*?)<\/bash-stderr>/);
  if (!out) return null;
  const text = [out[1], out[2]].filter((x) => x.trim()).join("\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return text.trim() ? { kind: "shell", text } : "";
}

// What Claude records in the person's name when stopped.
export const STOPPED = /^\[Request interrupted by user( for tool use)?\]$/;

export const PASTED = /<pasted_content id="[^"]*">\n?([\s\S]*?)\n?<\/pasted_content id="[^"]*">/g;

export function userText(s) {
  const cmd = s.match(/<command-name>([^<]*)<\/command-name>(?:[\s\S]*?<command-args>([^<]*)<\/command-args>)?/);
  if (cmd) return `${cmd[1]} ${cmd[2] ?? ""}`.trim();
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  // Claude Code wraps pasted text in tags.
  s = s.replace(PASTED, "$1");
  // Lines break where the person broke them, which markdown would run together; a quote ends on its own line.
  s = s.split(/(^```[\s\S]*?^```)/m).map((p, k) => k % 2 ? p : p.replace(/^(>.*)\n(?!>|\n)/gm, "$1\n\n").replace(/([^\n])\n(?=[^\n])/g, "$1  \n")).join("");
  return SKIP_USER.test(s) ? "" : s;
}

// Another session's message: `hc send` types it at Claude's prompt, SendMessage has Claude record it.
const TYPED = /^<hc from="([^"\s]+)(?: ([^"]*))?"[^>]*>\s*([\s\S]*?)\s*<\/hc>$/;
const PEER = /^(?:Another Claude session sent a message:\s*)?<cross-session-message [^>]*?(?:from-name="([^"]*)"[^>]*)?>\s*([\s\S]*?)\s*<\/cross-session-message>/;
export function saidRow(s) {
  const typed = /^\s*<(hc|pasted_content) /.test(s) && s.replace(PASTED, "$1").trim().match(TYPED), peer = s.trim().match(PEER);
  if (typed) return { kind: "peer", from: typed[1], name: typed[2], text: userText(typed[3]) };
  if (peer) return { kind: "peer", name: peer[1] || "another session", text: userText(peer[2]) };
  const text = userText(s);
  return text ? { kind: "user", text } : null;
}

// A message by its words: Claude's records lay it out and number its images in their own way.
export const words = (s) => (userText(s) || s).replace(CHIP, "[Image]").replace(/\s+/g, "");

export const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
export const fileName = (p) => baseName(p.replace(/\/+$/, ""));
export const blocks = (c) => typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
export const userPic = (b) => ({ kind: "image", data: b.source?.data, ref: b.source?.ref, dim: b.source?.dim, media: b.source?.media_type, user: true });

// The transcript of the Claude with that pid, its folder and the file that tells its session.
export const SESSION = `
    exec 2>/dev/null
    cfg=$(tr '\\0' '\\n' < /proc/$1/environ 2>/dev/null | sed -n 's/^CLAUDE_CONFIG_DIR=//p')
    cfg=\${cfg:-$HOME/.claude}
    # The first match: formerNames repeats old session ids after it.
    id=$(grep -o '"sessionId":"[^"]*"' "$cfg/sessions/$1.json" | head -1 | cut -d'"' -f4)
    [ -n "$id" ] || exit 1
    cwd=$(grep -o '"cwd":"[^"]*"' "$cfg/sessions/$1.json" | head -1 | cut -d'"' -f4)
    f=$(ls "$cfg"/projects/*/"$id".jsonl 2>/dev/null | head -1)
    [ -n "$f" ] && printf '%s\\n%s\\n%s\\n' "$f" "$cwd" "$cfg/sessions/$1.json"`;

// Where a session is read is a file on its machine: the person goes on from there on any device.
// { key, share, end, last, time, by }: the row at the top, how far down it, whether at the end and which row was the last then.
const PLACES = '"${XDG_STATE_HOME:-$HOME/.local/state}/herdr-chat"';
export const READ_PLACE = `cat ${PLACES}/"$1.json" 2>/dev/null; true`;
export const KEEP_PLACE = `mkdir -p ${PLACES} && printf %s "$2" > ${PLACES}/"$1.json.$3" && mv ${PLACES}/"$1.json.$3" ${PLACES}/"$1.json"`;
export const sessionId = (path) => baseName(path).replace(/\.jsonl$/, "");

// A row by its record: the same on every device, whatever is read before it.
export function addKeyed(rows, o) {
  const from = rows.length;
  addRecord(rows, o);
  if (o.uuid) for (let i = from; i < rows.length; i++) rows[i].key = `${o.uuid}:${i - from}`;
}

// One record → rows appended to `rows`: {kind: user|text|thinking|tools|image, ...}.
export function addRecord(rows, o) {
  // Claude's turn is over: background shells keep its status "working", but nothing more is coming.
  if (o.type === "system") {
    if (o.subtype === "turn_duration") { rows.idle = true; const last = rows.findLast((r) => ["text", "user", "peer"].includes(r.kind)); if (last?.kind === "text") last.final = true; }
    return;
  }
  if (o.isSidechain || o.isMeta || o.isCompactSummary) return;
  // A message sent while Claude works is recorded where it took it in, as an attachment.
  const a = o.attachment;
  if (o.type === "attachment" && a?.type === "queued_command") {
    const parts = blocks(a.prompt), row = saidRow(parts.filter((b) => b.type === "text").map((b) => b.text).join("\n")), pics = parts.filter((b) => b.type === "image").map(userPic);
    // Of what comes from no person only a session's message shows: background agents' reports don't.
    if (row?.kind === "peer") rows.push(row);
    else if (a.origin?.kind !== "human") return;
    else if (row) rows.push({ ...row, ...(pics.length > 0 && { pics }) }); else rows.push(...pics);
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
        const t = STOPPED.test(b.text) ? { kind: "stopped" } : shellRow(b.text) ?? saidRow(b.text);
        if (t?.cmd) rows.cmd = t.cmd;
        if (t?.kind === "shell") t.lang = outputLang(rows.cmd, t.text);
        if (t?.kind) rows.push(t);
        if (t?.kind === "user" && !t.cmd) said = t;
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

export function toolsLine(names) {
  const n = new Map();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].map(([k, c]) => c > 1 ? `${k} ×${c}` : k).join(", ");
}

export const PATHLIKE = /^(~\/|\/|\.{1,2}\/)?[\w.@~-]+(\/[\w.@~-]+)*\.[\w~]+(:\d+(:\d+)?)?$|^(~|\/)[\w.@~\/-]+$/;

export function absPath(p, cwd) {
  if (p.startsWith("~/")) return home + p.slice(1);
  if (p.startsWith("/")) return p;
  return `${cwd}/${p}`;
}

// A bare fence that never closes is a stray closer, as after ```bash nested in ```markdown with three backticks
// each: it would turn the rest of the message into code.
export function dropStrayFence(md) {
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
export function quotePasted(md) {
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

export function linkFiles(md, cwd) {
  const parts = md.split(/(```[\s\S]*?```)/);
  return parts.map((part, i) => i % 2 ? part : part
    // Markdown itself makes links only of web addresses.
    .replace(/`[^`\n]+`|(?<=^|[\s*]|(?<!\])\()file:\/\/\/[^\s<>`)]*[^\s<>`).,;:!?*](?![^[\]\n]*\]\()/gm, (m) => m[0] === "`" ? m : `[${m.replace(/[_*~]/g, "\\$&")}](${m})`)
    .replace(/(?<!\[)`((?:https?|file):\/\/[^\s`]+)`(?!\])/g, (_m, u) => `[\`${u}\`](${u.replace(/\(/g, "%28").replace(/\)/g, "%29")})`)
    .replace(/(?<!\[)`([^`\n]+)`(?!\])/g, (m, p) => PATHLIKE.test(p) && p.includes("/") || /\.\w+:\d+$/.test(p) ? `[\`${p}\`](file://${encodeURI(absPath(p, cwd))})` : m)
    .replace(/\]\((?!https?:|mailto:|file:|#)([^)\s]+)\)/g, (_m, p) => `](file://${encodeURI(absPath(p.replace(/^<|>$/g, ""), cwd))})`)
  ).join("");
}

export const IMAGE = /!\[[^\]]*\]\(<?((?:~|\/)[^)>\s]+\.(?:png|jpe?g|gif|webp|svg))>?\)/g;
// An image file named by its path in a code span: shown too, when the file is there.
export const NAMED_IMAGE = /`([^`\s]*\/[^`\s]+\.(?:png|jpe?g|gif|webp))`/g;

// A sound file an answer names: in a code span, a link, or by its `file://` address.
export const NAMED_SOUND = /(?:`|\]\(<?)(?:file:\/\/)?((?!https?:)[^`()<>\s]*\/[^`()<>\s]+\.(?:wav|mp3|og[ga]|opus|flac|m4a|aac))[`>)]|file:\/\/(\/[^\s<>`)]+\.(?:wav|mp3|og[ga]|opus|flac|m4a|aac))/g;

// A path in the person's message, dropped or typed: quoted when it has spaces.
export const NAMED = /(?<=^|\s|(?<!\])\()(?:'((?:~|\/)[^'\n]+)'|"((?:~|\/)[^"\n]+)"|((?:~\/|\/)[^\s'"`)]*[^\s'"`).,;:!?]))/gm;
// "/api/users" is prose: a path has an extension or starts where files live.
export const isFile = (p) => /^(~|\/(home|tmp|var|etc|usr|opt|mnt|media|run|root|srv))\/./.test(p) || /^\/.*\.\w+(:\d+){0,2}$/.test(p);
export const quoted = (p) => !/[\s'"]/.test(p) ? p : p.includes("'") ? `"${p}"` : `'${p}'`;
export const short = (s, max) => s.length <= max ? s : `${s.slice(0, Math.ceil(max / 2) - 1)}…${s.slice(-Math.floor(max / 2))}`;
// No-break spaces pad the chip inside its highlight, as the input's token is padded; no-break hyphens keep it on one line.
export const chip = (s) => `\u2060\u00a0${s.replace(/[\\`*_~[\]<>]/g, "\\$&").replace(/ /g, "\u00a0").replace(/-/g, "\u2011")}\u00a0\u2060`;

// The files a message names, each path in it a chip that opens the file.
export function namedFiles(text) {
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
export function pieces(md, images = []) {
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
export function textPieces(out, md, left, heard) {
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

// The dialog Claude waits on (a question or a permission) lives only on screen: a rule, what it is about, what is to be
// run between two dashed rules, the question, its options ("❯" marks the current one) with indented details, the keys.
// One taller than the terminal has its top cut, so it is told from the bottom up. `waits`: Claude says it waits.
export function askBox(texts, waits) {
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
