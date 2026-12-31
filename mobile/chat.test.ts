// The phone's chat in the engine the phone runs it in, its commands run on this machine: ./tales.sh.
// Requirements: ../FEATURES.md 60-62.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModCopy } from "../../herdr-mobile/src/mods/copy";
import { describeProblem } from "../../herdr-mobile/src/check/check-home";
import { wasmEngine } from "../../herdr-mobile/src/mods/engine-wasm";
import { RUNTIME_FILES } from "../../herdr-mobile/src/mods/runtime.generated";
import { BASE_THEME } from "../../herdr-mobile/src/mods/theme";

const CORE = process.env.CHAT_CORE ?? join(__dirname, "../mods/chat/core.js");
const FILES = { "main.js": readFileSync(join(__dirname, "chat/main.js"), "utf8"), "core.js": readFileSync(CORE, "utf8"), "agy.js": readFileSync(join(__dirname, "../mods/chat/agy.js"), "utf8") };
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let n = 0;
const record = (type, content, more = {}) => ({ type, uuid: `u${n++}`, message: { content }, ...more });
const user = (text) => record("user", text);
const say = (text) => record("assistant", [{ type: "text", text }]);
const long = (count) => Array.from({ length: count }, (_, i) => [user(`question ${i}`), say(`answer ${i} ${"word ".repeat(400)}`)]).flat();

const until = async (what, ms = 8000) => {
  for (const start = Date.now(); Date.now() - start < ms; await new Promise((r) => setTimeout(r, 10))) { const v = what(); if (v) return v; }
  throw new Error(`never: ${what}`);
};
const text = (n) => n == null ? "" : typeof n === "string" ? n : [n.text ?? "", ...(n.diff ?? []).map((l) => l.text), ...(n.k ?? []).map(text)].join(" ");
/** What is tapped to get at the element for which `is` holds. */
const tap = (n, is, over = null) => {
  if (n == null || typeof n === "string") return typeof n === "string" && is(n) ? over : null;
  const on = n.on?.click ?? over;
  if (is(n)) return on;
  for (const k of n.k ?? []) { const hit = tap(k, is, on); if (hit != null) return hit; }
  return null;
};
const find = (n, is) => typeof n !== "object" || !n ? null : is(n) ? n : (n.k ?? []).map((k) => find(k, is)).find(Boolean) ?? null;

const open = [];
let dir;
beforeEach(() => {
  n = 0;
  dir = mkdtempSync(join(tmpdir(), "chat-"));
  mkdirSync(join(dir, "claude/sessions"), { recursive: true });
  mkdirSync(join(dir, "claude/projects/p"), { recursive: true });
});
afterEach(async () => {
  for (const c of open.splice(0)) await c.copy.close();
  rmSync(dir, { recursive: true });
});

/** The chat of a session with these records; `again` keeps what is on disk and on the phone. */
async function chat(records, { again, fresh, status = "idle", screen = () => "" } = {}) {
  const path = join(dir, "claude/projects/p/session.jsonl");
  const append = (rs) => appendFileSync(path, rs.map((r) => JSON.stringify(r) + "\n").join(""));
  // A process of its own stands for Claude: its environment tells where the session is.
  const pid = again?.pid ?? process.pid;
  if (!again) {
    if (!fresh) append(records);
    writeFileSync(join(dir, `claude/sessions/${pid}.json`), JSON.stringify({ pid, sessionId: "session", cwd: "/work" }));
  }
  const ran = [], data = { props: { terminal: "m/t1" }, theme: BASE_THEME, terminals: [{ address: "m/t1", machine: "m", status }], machines: [{ name: "m", state: "connected" }], safeArea: { top: 0, bottom: 0, left: 0, right: 0 } };
  const commands = {
    "terminal.get": () => ({ foreground: { name: "claude", pid } }),
    "terminal.read": () => ({ text: screen() }),
    "terminal.put": (a) => ({ path: `/put/${a.name}` }),
    "photos.pick": () => [{ uri: "file:///phone/photo.jpg", width: 4, height: 3 }],
  };
  const env = { ...process.env, HOME: dir, XDG_STATE_HOME: join(dir, "state") };
  const call = async (name, args) => {
    if (name === "run") { ran.push(args); return commands[args[0]]?.(args[1]) ?? {}; }
    // Its /proc entry can't be given another environment here.
    const [cmd, argv] = args, script = argv.map((s) => s.replaceAll("/proc/$1/environ", join(dir, "environ")));
    return new Promise((done) => execFile(cmd, script, { env, maxBuffer: 1 << 26 }, (e, stdout, stderr) => done({ code: e ? e.code ?? 1 : 0, stdout, stderr })));
  };
  writeFileSync(join(dir, "environ"), `CLAUDE_CONFIG_DIR=${join(dir, "claude")}\0`);
  const storage = again?.storage ?? {};
  const copy = new ModCopy("chat", { engine: (o) => wasmEngine({ ...o, budgetMs: 5000 }), runtime: RUNTIME_FILES, call, post: () => {} } as any, () => data as any, storage, () => {});
  const c = {
    copy, storage, ran, data, pid, append, dir,
    get rows() { return copy.current.lists.rows?.rows ?? []; },
    get list() { return copy.current.lists.rows; },
    get page() { return copy.current.description; },
    tap: (is) => { const on = tap(copy.current.description, is); if (on == null) throw new Error(`nothing to tap: ${is}`); copy.event(on, {}); },
    type: (s) => copy.event(find(copy.current.description, (n) => n.t === "input").on.change, { text: s }),
    set: (patch) => { Object.assign(data, patch); copy.dataChanged(); },
    sent: (name) => ran.filter(([m]) => m === name).map(([, a]) => a),
    place: () => { const f = join(dir, "state/herdr-chat/session.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; },
  };
  open.push(c);
  if (!(await copy.load(FILES))) throw new Error(copy.current.error.message);
  await until(() => fresh ? c.page : c.rows.length || copy.current.error);
  expect(copy.current.error).toBe(null);
  return c;
}
const icon = (name) => (n) => n.t === "icon" && n.name === name;

test("a session opens at its end, each row drawn as the app can", async () => {
  const c = await chat([user("hello"), record("assistant", [{ type: "tool_use", id: "a", name: "Edit", input: { file_path: "/work/a.py" } }]),
    record("user", [], { toolUseResult: { filePath: "/work/a.py", structuredPatch: [{ oldStart: 1, newStart: 1, lines: ["-x = 1", "+x = 2"] }] } }), say("**done**, see `/work/a.py`")]);
  expect(c.rows.map((r) => text(r.node).replace(/\s+/g, " ").trim())).toEqual(["hello", "⚙ Edit", "Update(a.py) +1 -1 x = 1 x = 2", "**done**, see [`/work/a.py`](file:///work/a.py)"]);
  expect(c.list.goto).toEqual({ n: 1, end: true, animated: false });
  expect([c.page, ...c.rows.map((r) => r.node)].map((n) => describeProblem(n)).filter(Boolean)).toEqual([]);
});

test("a message of another session is on the left, by its sender", async () => {
  const c = await chat([user("hello"), user('<hc from="t67">merged</hc>'), user('<hc from="t5 review">fine</hc>')]);
  expect(c.rows.map((r) => [text(r.node).replace(/\s+/g, " ").trim(), JSON.stringify(r.node).includes("flex-end")])).toEqual([["hello", true], ["t67 merged", false], ["review fine", false]]);
  expect(c.rows.map((r) => describeProblem(r.node)).filter(Boolean)).toEqual([]);
});

test("a long session opens with its end and brings the rest as it is scrolled up to", async () => {
  const c = await chat(long(600));
  expect([c.rows.at(-1).key, c.list.before]).toEqual(["u1199:0", true]);
  for (let i = 0; c.list.before && i < 40; i++) { const had = c.rows.length; c.copy.more("rows", "start"); await until(() => c.rows.length > had || !c.list.before); }
  expect(c.rows.map((r) => r.key)).toEqual(Array.from({ length: 1200 }, (_, i) => `u${i}:0`));
}, 30000);

test("what the person scrolled to is where the session opens next, on any device", async () => {
  const c = await chat(long(100));
  c.copy.place("rows", { key: "u150:0", share: 0.2, end: false, user: false });
  c.copy.place("rows", { key: "u151:0", share: 0.25, end: false, user: true });
  const at = await until(c.place);
  expect([at.key, at.share, at.end, at.last, at.by]).toEqual(["u151:0", 0.25, false, "u199:0", "phone"]);
  const again = await chat([], { again: c });
  expect([again.list.goto.key, again.list.goto.share]).toEqual(["u151:0", 0.25]);
});

test("a chat that only follows its answer leaves the place as it was", async () => {
  const c = await chat(long(10));
  c.copy.place("rows", { key: "u18:0", share: 0, end: true, user: false });
  c.append([say("more")]);
  await until(() => c.rows.length === 21);
  c.copy.place("rows", { key: "u20:0", share: 0, end: true, user: true });
  expect((await until(c.place)).key).toBe("u20:0");
});

test("gone to the end by a tap, the session opens at its end next", async () => {
  const c = await chat(long(100));
  c.copy.place("rows", { key: "u150:0", share: 0.2, end: false, user: true });
  await until(c.place);
  await until(() => c.tap(icon("arrow-down")) ?? true);
  const at = await until(() => c.place().end && c.place());
  expect([at.key, at.end, at.last]).toEqual(["u199:0", true, "u199:0"]);
});

test("read on at the computer meanwhile, a tap goes there", async () => {
  const c = await chat(long(100));
  mkdirSync(join(dir, "state/herdr-chat"), { recursive: true });
  writeFileSync(join(dir, "state/herdr-chat/session.json"), JSON.stringify({ key: "u120:0", share: 0.5, end: false, last: "u199:0", time: 1, by: "desktop" }));
  await until(() => text(c.page).includes("Go on from the computer"));
  c.tap((n) => n === "Go on from the computer");
  await until(() => c.list.goto.key);
  expect([c.list.goto.key, c.list.goto.share]).toEqual(["u120:0", 0.5]);
});

test("a message goes with its picture, shows at once and once, and its draft is gone", async () => {
  const c = await chat(long(2));
  c.tap(icon("add"));
  await until(() => find(c.page, icon("images-outline")));
  c.tap(icon("images-outline"));
  await until(() => find(c.page, (n) => n.t === "img"));
  c.type("look at this");
  await until(() => JSON.parse(c.storage.draft).text === "look at this");
  // Closed and opened again before it is sent.
  const again = await chat([], { again: c });
  expect(find(again.page, (n) => n.t === "input").value).toBe("look at this");
  again.tap(icon("arrow-up"));
  await until(() => again.sent("terminal.send").length);
  expect(again.sent("terminal.send")).toEqual([{ terminal: "m/t1", text: "look at this\n/put/photo.jpg" }]);
  await until(() => JSON.parse(again.storage.draft).text === "");
  expect(JSON.parse(again.storage.draft)).toEqual({ text: "", pics: [] });
  expect(text(again.page).split("look at this").length - 1).toBe(1);
  again.append([user([{ type: "text", text: "[Image #1] look at this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }])]);
  await until(() => again.rows.length === 5);
  expect([text(again.page).split("look at this").length - 1, text(again.rows.at(-1).node).trim().startsWith("look at this")]).toEqual([0, true]);
  const img = await until(() => find(again.rows.at(-1).node, (n) => n.t === "img"));
  expect(readFileSync(img.path).toString("base64")).toBe(PNG);
});

test("the first message begins the chat of a new session", async () => {
  const c = await chat([], { fresh: true });
  c.type("hello");
  await until(() => c.storage.draft?.includes("hello"));
  c.tap(icon("arrow-up"));
  await until(() => c.sent("terminal.send").length);
  expect(text(c.page).split("hello").length - 1).toBe(1);
  c.append([user("hello"), say("hi")]);
  await until(() => c.rows.length === 2);
  expect([text(c.page).split("hello").length - 1, c.rows.map((r) => text(r.node).trim())]).toEqual([0, ["hello", "hi"]]);
});

test("Claude's question is answered by a tap", async () => {
  const dialog = ["────────────────────────────", " Bash command", "", "   ls /", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and don't ask again", "   3. No", "", " Esc to cancel"].join("\n");
  const c = await chat(long(2), { status: "blocked", screen: () => dialog });
  await until(() => text(c.page).includes("Do you want to proceed?"));
  c.tap((n) => n === "No");
  await until(() => c.sent("terminal.keys").length);
  expect(c.sent("terminal.keys")).toEqual([{ terminal: "m/t1", keys: ["down", "down", "enter"] }]);
});

test("while Claude works, the button stops it", async () => {
  const c = await chat(long(2), { status: "working" });
  c.tap(icon("stop"));
  await until(() => c.sent("terminal.interrupt").length);
  expect(c.sent("terminal.interrupt")).toEqual([{ terminal: "m/t1" }]);
});
