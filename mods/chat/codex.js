// Codex behind the chat: the app server `codex-pane` starts beside its terminal tells what happens
// in the session and takes messages and answers. The terminal is another client of the same server.
import { WebSocket } from "websocket";
import { terminalRows } from "herdr";

// The server's socket is named by the process the terminal shows.
export const SOCKET = `s=/run/user/$(id -u)/codex-panes/$1.sock; [ -S "$s" ] && printf '%s\\n%s\\n' "$s" "$(readlink /proc/$1/cwd)"`;
const PROXY = 'PATH="$PATH:$HOME/.local/bin" exec codex app-server proxy --sock';

// `target`: where ssh finds the machine, null for this one.
export const proxy = (sock, target) => target
  ? ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", target, `${PROXY} '${sock}'`]
  : ["sh", "-c", `${PROXY} "$1"`, "_", sock];

// Commands of its terminal, in the order of its own menu.
export const COMMANDS = `model choose what model and reasoning effort to use
permissions choose what Codex is allowed to do
keymap remap TUI shortcuts
vim toggle Vim mode for the composer
experimental toggle experimental features
approve approve one retry of a recent auto-review denial
memories configure memory use and generation
skills use skills to improve how Codex performs specific tasks
import import setup, this project, and recent chats from Claude Code
hooks view and manage lifecycle hooks
review review my current changes and find issues
rename rename the current thread
new start a new chat during a conversation
archive archive this session
delete permanently delete this session
resume resume a saved chat
fork fork the current chat
worktree start or continue a conversation in a new worktree
init create an AGENTS.md file with instructions for Codex
compact summarize conversation to prevent hitting the context limit
config configure Codex preferences
recap summarize the current conversation now
plan switch to Plan mode
goal set or view the goal for a long-running task
agents open the agent command center
side,btw start a side conversation
copy copy the last response or part of it
export export the conversation as markdown
diff show git diff (including untracked files)
mention mention a file
status show current session configuration and token usage
cd change the current working directory
pwd,cwd show the current working directory
usage view account usage or use a usage limit reset
title configure which items appear in the terminal title
statusline configure which items appear in the status line
theme choose a syntax highlighting theme
mcp list MCP tools
apps manage apps
plugins browse plugins
logout log out of Codex
quit,exit exit Codex
feedback send logs to maintainers or save a ZIP
ps list background terminals
stop,clean stop all background terminals
clear clear the terminal and start a new chat`.split("\n").map((l) => {
  const [, names, description] = l.match(/^(\S+) (.*)$/), [name, ...aliases] = names.split(",");
  return { name, aliases, description };
});
// What these do shows in the chat; the others answer in the terminal.
export const QUIET = ["new", "clear", "compact", "init", "recap", "stop", "clean"];

// --- items -> the chat's rows -------------------------------------------------------------

const TOOLS = { read: "Read", listFiles: "List", search: "Search", unknown: "Shell" };
const block = (s) => s.replace(/\n+$/, "");

// A unified diff without its file headers → the hunks the chat draws.
export function hunksOf(diff) {
  const hunks = [];
  for (const line of diff.replace(/\n\nMoved to: [^\n]*$/, "").replace(/\n$/, "").split("\n")) {
    const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (m) hunks.push({ oldStart: +m[1], newStart: +m[2], lines: [] });
    else hunks.at(-1)?.lines.push(line || " ");
  }
  return hunks;
}

const changeRow = ({ path, kind, diff }) => kind.type === "add" ? { kind: "edit", file: path, hunks: [], content: block(diff) }
  : { kind: "edit", file: path, content: null, ...(kind.type === "delete" && { shell: "Deleted" }),
      hunks: kind.type === "delete" ? [{ oldStart: 1, newStart: 1, lines: block(diff).split("\n").map((l) => `-${l}`) }] : hunksOf(diff) };

function userRows(item) {
  const text = [], pics = [];
  for (const [k, c] of item.content.entries()) {
    const id = `${item.id}:${k}`;
    if (c.type === "text") text.push(c.text);
    else if (c.type === "localImage") pics.push({ kind: "image", user: true, id, ref: id, file: c.path });
    else if (c.type === "image" && c.url?.startsWith("data:")) {
      const [, media, data] = c.url.match(/^data:([^;,]*)[^,]*,([\s\S]*)$/) ?? [];
      if (data) pics.push({ kind: "image", user: true, id, ref: id, media, data });
    }
  }
  const said = text.join("\n").trim();
  return said ? [{ kind: "user", text: said, ...(pics.length > 0 && { pics }) }] : pics;
}

export function rowsOf(item) {
  switch (item.type) {
    case "userMessage": return userRows(item);
    case "agentMessage": case "plan": return item.text?.trim() ? [{ kind: "text", text: item.text, images: [] }] : [];
    case "reasoning": { const text = (item.summary?.length ? item.summary : item.content ?? []).join("\n\n"); return text.trim() ? [{ kind: "thinking", text }] : []; }
    case "commandExecution": {
      if (item.source !== "userShell") return [{ kind: "tools", names: (item.commandActions?.length ? item.commandActions : [{ type: "unknown" }]).map((a) => TOOLS[a.type] ?? "Shell") }];
      const cmd = item.commandActions?.map((a) => a.command).join(" | ") || item.command, out = block(item.aggregatedOutput ?? "");
      return [{ kind: "user", text: `! ${cmd}`, cmd }, ...(out.trim() ? [{ kind: "shell", text: out, cmd }] : [])];
    }
    // One refused or failed changed nothing.
    case "fileChange": return item.status === "completed" ? item.changes.map(changeRow) : [];
    case "mcpToolCall": return [{ kind: "tools", names: [`${item.server}.${item.tool}`] }];
    case "dynamicToolCall": return [{ kind: "tools", names: [item.tool] }];
    case "functionCallOutput": return [{ kind: "tools", names: [item.name] }];
    case "webSearch": return [{ kind: "tools", names: ["Web search"] }];
    case "imageView": return [{ kind: "tools", names: ["View image"] }];
    case "imageGeneration": return [{ kind: "tools", names: ["Generate image"] }];
    case "collabAgentToolCall": return [{ kind: "tools", names: ["Agent"] }];
    case "contextCompaction": return [{ kind: "tools", names: ["Compact"] }];
    case "exitedReviewMode": return item.review?.trim() ? [{ kind: "text", text: item.review, images: [] }] : [];
    default: return [];
  }
}

// --- what Codex waits on ------------------------------------------------------------------

const fence = (s, lang = "") => { const f = "`".repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${f}${lang}\n${s}\n${f}`; };
const COMMAND = "item/commandExecution/requestApproval", CHANGE = "item/fileChange/requestApproval", QUESTION = "item/tool/requestUserInput";
const ELSEWHERE = ["item/permissions/requestApproval", "mcpServer/elicitation/request"];
// Shown when only the terminal can answer.
export const TERMINAL = { lead: "Codex is waiting for an answer in its terminal", options: [{ num: "", label: "Open the terminal", more: [], terminal: true }], current: 0, tail: [] };

export const NO_SERVER = { ...TERMINAL, lead: "This Codex was started without the server the chat reads it from. Quit it and run `codex resume`: its options `-c`, `-p`, `--add-dir` and the like start it without one." };

function asked({ method, params: p, at = 0 }, item) {
  const option = (label, result, more = []) => ({ label, more, result });
  const decide = (label, decision, more) => option(label, { decision }, more);
  const number = (options) => options.map((o, i) => ({ num: `${i + 1}.`, ...o }));
  if (method === QUESTION) {
    const q = p.questions[at];
    if (!q || q.isSecret) return TERMINAL;
    const options = (q.options ?? []).map((o) => ({ label: o.label, more: o.description ? [o.description] : [], text: o.label }));
    if (q.isOther || !options.length) options.push({ label: "Type something", more: [] });
    return { lead: q.question, options: number(options), tail: p.questions.length > 1 ? [`${at + 1} of ${p.questions.length}`] : [] };
  }
  const no = [decide("No, and carry on without it", "decline"), decide("No, stop here", "cancel")];
  if (method === CHANGE) {
    const files = (item?.changes ?? []).map((c) => `${{ add: "+++", delete: "---" }[c.kind.type] ?? "***"} ${c.path}\n${block(c.diff)}`).join("\n").split("\n");
    const diff = files.length > 40 ? [...files.slice(0, 40), `… +${files.length - 40} lines`] : files;
    return { lead: [p.reason, `Make these edits?${p.grantRoot ? ` They need writing to \`${p.grantRoot}\`.` : ""}`, item && fence(diff.join("\n"), "diff")].filter(Boolean).join("\n\n"),
      options: number([decide("Yes", "accept"), decide("Yes, and for these files don't ask again this session", "acceptForSession"), ...no]), tail: [] };
  }
  const prefix = p.proposedExecpolicyAmendment, net = p.networkApprovalContext;
  return { lead: [p.reason ?? (net ? null : "Run this command?"), net && `Reach \`${net.host}\`?`, p.command && fence(p.command, "sh")].filter(Boolean).join("\n\n"),
    options: number([decide("Yes", "accept"), decide("Yes, and don't ask again this session", "acceptForSession"),
      ...(prefix?.length ? [decide(`Yes, and never ask for commands starting with ${prefix.join(" ")}`, { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } })] : []), ...no]), tail: [] };
}

// What is typed in its prompt, as `promptBox` tells Claude's: "› " and two-space indents, a blank row and a footer below.
export function codexBox(terminal) {
  const total = terminalRows(terminal, 0, 0)?.total;
  if (!total) return null;
  const from = Math.max(0, total - 60), rows = terminalRows(terminal, from, total - from).rows;
  const whole = (r) => r.cells.map((c) => c.text || " ").join("").trimEnd();
  const a = rows.findLastIndex((r) => /^›( |$)/.test(whole(r)));
  if (a < 0 || rows[a].cells[0]?.faint === undefined) return null;
  // A dialog or a list marks its current line the same way: keys meant for a draft must not get there.
  if (/^› \d+\. /.test(whole(rows[a])) || /\b(enter|esc)\b/i.test(whole(rows.findLast((r) => whole(r))))) return null;
  const typed = (r) => r.cells.map((c) => c.faint ? " " : c.text || " ").join("").trimEnd().slice(2);
  let b = rows.findLastIndex((r) => whole(r));
  while (b > a && whole(rows[b])) b--;
  while (b > a && !whole(rows[b])) b--;
  const width = Math.max(...rows.map((r) => r.cells.length)) - 4;
  let draft = "";
  const lines = [];
  for (let i = a; i <= b; i++) {
    const text = typed(rows[i]);
    if (i > a) draft += typed(rows[i - 1]).length + 1 + text.split(" ")[0].length > width ? " " : "\n";
    lines.push({ row: from + i, at: draft.length, cells: rows[i].cells.slice(2) });
    draft += text;
  }
  return { draft, lines };
}

// --- the connection -----------------------------------------------------------------------

// A thread of its own that outlives the server: not a title being made up, not a subagent.
const main = (th) => th && !th.ephemeral && !th.parentThreadId;

export class Codex {
  // `thread`: the one shown before; `seen`: ids of the items already in the chat.
  constructor({ command, thread, title, seen }) {
    Object.assign(this, { command, thread, title, seen });
    this.n = 0;
    this.calls = new Map();
    this.requests = new Map(); // id → { method, params, at, answers }, oldest first
    this.open = new Map(); // item id → item not finished yet
    this.events = [];
    this.current = 0;
  }

  // The next thing for the chat to show: { items } to add, { thread } when the terminal went to another one,
  // {} when only the state here changed. Throws once the connection is over.
  async next() {
    while (!this.events.length) {
      if (this.over) throw this.over;
      await new Promise((r) => { this.wake = r; });
    }
    return this.events.shift();
  }

  tell(event) { this.events.push(event); this.wake?.(); }

  close(why = "closed") {
    if (this.over) return;
    this.over = new Error(why);
    for (const c of this.calls.values()) c.fail(this.over);
    this.wake?.();
    this.ws?.close().catch(() => {});
  }

  async start() {
    this.ws = await WebSocket.connect("ws://localhost/", { command: this.command });
    if (this.over) return this.ws.close();
    this.pump();
    await this.call("initialize", { clientInfo: { name: "herdr_chat", title: "Herdr chat", version: "1" }, capabilities: { experimentalApi: true } });
    await this.ws.write('{"method":"initialized"}');
    await this.find();
    await this.join();
  }

  async pump() {
    try { for (;;) { const o = JSON.parse(await this.ws.read()); this.beat = Date.now(); this.take(o); } }
    catch (e) { this.close(String(e)); }
  }

  call(method, params) {
    if (this.over) return Promise.reject(this.over);
    const id = ++this.n;
    return new Promise((done, fail) => {
      this.calls.set(id, { done, fail });
      this.ws.write(JSON.stringify({ id, method, params })).catch(fail);
    });
  }

  take(o) {
    if (o.method == null) {
      const c = this.calls.get(o.id);
      this.calls.delete(o.id);
      return o.error ? c?.fail(new Error(o.error.message)) : c?.done(o.result);
    }
    const p = o.params ?? {}, th = p.thread?.id ?? p.threadId;
    if (o.id != null) {
      if (th !== this.thread || ![COMMAND, CHANGE, QUESTION, ...ELSEWHERE].includes(o.method)) return;
      this.requests.set(o.id, { method: o.method, params: p, at: 0, answers: {} });
      return this.tell({});
    }
    if (o.method === "thread/started" && main(p.thread)) return this.moved(th);
    if (th !== this.thread) {
      // The terminal is at another session: resumed there, or at work.
      if (/^thread\/goal\//.test(o.method) || (o.method === "thread/status/changed" && p.status.type === "active")) this.look(th);
      return;
    }
    switch (o.method) {
      // The first message makes the session one that can be joined.
      case "thread/status/changed": if (!this.joined && p.status.type !== "notLoaded") this.join().catch(() => {}); break;
      case "turn/started": this.turn = p.turn.id; return this.tell({});
      case "turn/completed": this.turn = null; this.requests.clear(); this.open.clear(); return this.tell({ items: [], ended: [p.turn] });
      case "item/started": this.open.set(p.item.id, p.item); break;
      case "item/completed": this.open.delete(p.item.id); return this.tell({ items: [p.item] });
      case "serverRequest/resolved": if (this.requests.delete(p.requestId)) { this.current = 0; this.tell({}); } break;
    }
  }

  moved(th) {
    if (th === this.thread) return;
    if (this.thread) this.call("thread/unsubscribe", { threadId: this.thread }).catch(() => {});
    this.tell({ thread: th });
  }

  look(th) { this.call("thread/read", { threadId: th }).then(({ thread }) => { if (main(thread)) this.moved(th); }, () => {}); }

  // The thread the terminal shows: the one before, else by the title it gives the terminal, else the last one opened.
  async find() {
    const { data } = await this.call("thread/loaded/list", {});
    if (this.thread && data.includes(this.thread)) return;
    const all = (await Promise.all(data.map((threadId) => this.call("thread/read", { threadId }).then((r) => r.thread, () => null)))).filter(main);
    const shown = all.findLast((th) => th.name && this.title?.includes(th.name)) ?? all.at(-1);
    // None yet: the terminal is still asking something of its own.
    this.thread = shown?.id ?? null;
  }

  // Events come only once joined; what they repeat of the history is told apart by its ids.
  async join() {
    if (!this.thread || this.joined || this.joining) return;
    this.joining = true;
    try {
      const { cwd } = await this.call("thread/resume", { threadId: this.thread, excludeTurns: true });
      this.joined = true;
      this.cwd = cwd;
      const turns = await this.history();
      const last = turns.at(-1);
      if (last?.status === "inProgress") this.turn = last.id;
      this.tell({ items: turns.flatMap((t) => t.items.filter((i) => t.status !== "inProgress" || i.completedAtMs != null)), ended: turns.filter((t) => t.status !== "inProgress") });
    } catch (e) {
      // A session has nothing to join until its first message.
      if (!/no rollout|not found|not materialized/i.test(e.message)) throw e;
      this.tell({ items: [] });
    } finally { this.joining = false; }
  }

  // Shown again, a chat lacks only the last turns: the whole history can be tens of megabytes.
  async history() {
    if (this.seen.size) {
      const { data } = await this.call("thread/turns/list", { threadId: this.thread, limit: 3, itemsView: "full" });
      if (data.at(-1)?.items.some((i) => this.seen.has(i.id))) return data.reverse();
    }
    return (await this.call("thread/read", { threadId: this.thread, includeTurns: true })).thread.turns;
  }

  // Rows of items new to the chat.
  fresh({ items = [], ended = [] }) {
    const rows = [], once = (id) => !this.seen.has(id) && this.seen.add(id);
    const failed = new Map(ended.filter((t) => t.status === "failed" && t.error).map((t) => [t.items.at(-1)?.id, t]));
    for (const i of items) {
      if (once(i.id)) rows.push(...rowsOf(i));
      if (failed.has(i.id)) { const t = failed.get(i.id); failed.delete(i.id); if (once(t.id)) rows.push({ kind: "text", text: `⚠ ${t.error.message}`, images: [], error: true }); }
    }
    for (const t of failed.values()) if (once(t.id)) rows.push({ kind: "text", text: `⚠ ${t.error.message}`, images: [], error: true });
    return rows;
  }

  async send(text, images = []) {
    if (!this.thread) throw new Error("Codex has no session open yet: see its terminal");
    const threadId = this.thread, cmd = text.match(/^!\s*([\s\S]+)$/)?.[1];
    if (cmd) return this.call("thread/shellCommand", { threadId, command: cmd });
    const input = [...images.map((path) => ({ type: "localImage", path })), { type: "text", text, text_elements: [] }];
    // A turn that ends just now takes no more: the message starts the next one.
    if (this.turn) try { return await this.call("turn/steer", { threadId, input, expectedTurnId: this.turn }); } catch {}
    await this.call("turn/start", { threadId, input });
    await this.join();
  }

  interrupt() { return this.turn ? this.call("turn/interrupt", { threadId: this.thread, turnId: this.turn }) : null; }

  // --- the dialog

  first() { return [...this.requests][0] ?? [null, null]; }

  ask() {
    const [, r] = this.first();
    if (!r) return null;
    const ask = ELSEWHERE.includes(r.method) ? TERMINAL : asked(r, this.open.get(r.params.itemId));
    return { ...ask, current: Math.min(this.current, ask.options.length - 1) };
  }

  step(d) { const n = this.ask()?.options.length ?? 1; this.current = (Math.min(this.current, n - 1) + d + n) % n; }

  respond(id, result) { this.requests.delete(id); this.current = 0; return this.ws.write(JSON.stringify({ id, result })); }

  // Picks an option, or answers with a text of one's own.
  answer(i, typed) {
    const [id, r] = this.first(), option = this.ask()?.options[i];
    if (!option || option.terminal) return null;
    if (r.method !== QUESTION) return this.respond(id, option.result);
    const text = typed ?? option.text;
    if (text == null) { this.current = i; return null; }
    r.answers[r.params.questions[r.at].id] = { answers: [text] };
    this.current = 0;
    return ++r.at < r.params.questions.length ? null : this.respond(id, { answers: r.answers });
  }

  // Esc: no, and stop, as in the terminal.
  refuse() {
    const [id, r] = this.first();
    return r && [COMMAND, CHANGE].includes(r.method) ? this.respond(id, { decision: "cancel" }) : this.interrupt();
  }
}
