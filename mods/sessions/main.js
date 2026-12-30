// Go to a Claude session: an open one is shown, a closed one is resumed in a new tab. Finds by title, last
// message, folder and what was said, on this computer and on the connected ones.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, spaces, machines, exec, run, notify, theme, props, closeOverlay, readTextFile, appHome } from "herdr";

const SHOWN = 100;
const WARN = "#e3814f";
// What was said, a folder a machine and a file a session: all of it is here, so a search is one quick look.
const SAID = `${appHome()}/cache/sessions`;
const GROUPS = ["Open", "Closed", "Open outside Herdr"];
// {machine: {sessions, running}}, kept between openings and restarts: shown at once, then read anew.
const known = new Map();
// What `known` has, ready to be looked through: thousands of sessions are too many to go over on each draw.
let index = null;
const learn = (machine, list) => { known.set(machine, list); index = null; };
const key = (machine, id) => `${machine ?? ""}/${id}`;
const one = (s) => (s ?? "").replace(/\s+/g, " ").trim();
// As the tab strip names a tab: with no status glyph.
const clean = (s) => one(s).replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}/~]+/u, "");
const ready = () => machines().filter((m) => m.layout === "ready").map((m) => m.name);
const base = (path) => path.split("/").filter(Boolean).pop() ?? "/";
// With the words it is found by.
const findable = (r) => {
  const low = [r.name, base(r.cwd), r.space ?? "", r.agent?.program?.name ?? "", r.machine ?? ""].join(" ").toLowerCase();
  return { ...r, low, lower: `${low} ${(r.prompt ?? "").toLowerCase()}` };
};
const lastFirst = (rows) => rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

function sessionsKnown() {
  if (index) return index;
  const byTerminal = new Map(), closed = [];
  for (const [machine, { sessions, running }] of known) for (const s of sessions) {
    const t = running[s.id], k = key(machine, s.id);
    if (t) byTerminal.set(machine ? `${machine}/${t}` : t, { ...s, key: k });
    else closed.push(findable({ ...s, key: k, machine, group: t === null ? 2 : 1, name: s.title || one(s.prompt), at: s.at }));
  }
  return index = { byTerminal, closed: lastFirst(closed) };
}

function ago(ms) {
  const m = Math.max(0, (Date.now() - ms) / 60000);
  return m < 1 ? "now" : m < 60 ? `${Math.floor(m)} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}

export default class Sessions extends View {
  init(_props, cx) {
    this.text = ""; this.said = new Map(); this.asked = 0; this.waits = 0; this.off = new Set();
    this.at = null;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Go to a session…" });
    this.input.on("change", (_e, cx) => this.typed(cx));
    this.input.on("submit", () => { if (this.text === one(this.input.value())) this.enter(); else this.entered = true; });
    this.input.focus();
    for (const { name } of machines()) if (!known.has(name)) try { learn(name, JSON.parse(localStorage.getItem(`list-${name ?? ""}`)) ?? { sessions: [], running: {} }); } catch {}
    const script = `${appHome()}/mods/sessions/sessions.py`;
    for (const m of ready()) {
      this.ask(cx, m, async () => exec("python3", ["-c", await readTextFile(script)], { on: m }), (out) => { learn(m, JSON.parse(out)); localStorage.setItem(`list-${m ?? ""}`, out); });
      this.ask(cx, m, () => exec("python3", [script, "fetch", `${SAID}/${m ?? "_"}`, m ?? ""]));
    }
  }

  // Runs a command about a machine and hands over what it printed.
  ask(cx, machine, run, then) {
    this.waits++;
    cx.spawn(async (cx) => {
      try {
        const r = await run();
        if (r.code) throw new Error(r.stderr);
        then?.(r.stdout);
      } catch (e) { console.error(String(e)); this.off.add(machine); }
      this.waits--;
      cx.notify();
    });
  }

  // The list changes once, when all is found: rows that come later would push those being read.
  typed(cx) {
    const text = one(this.input.value()), asked = ++this.asked;
    this.entered = false;
    cx.spawn(async (cx) => {
      const said = text.length > 2 ? await this.find(text) : new Map();
      if (asked !== this.asked) return;
      this.text = text; this.said = said;
      // Enter goes to what is found by its name, though one found by what was said may stand above.
      const rows = this.rows();
      this.at = (rows.find((r) => r.rank < 2) ?? rows[0])?.key ?? null;
      this.scroll.scroll_to_item(0);
      if (this.entered) this.enter();
      cx.notify();
    });
  }

  // {session's key: the words around}
  async find(text) {
    const found = new Map(), words = text.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");
    const r = await exec("rg", ["--no-config", "--no-ignore", "-i", "-o", "-m1", "--no-heading", "--no-line-number", "-e", `.{0,40}${words}.{0,160}`, SAID]);
    if (r.code > 1) console.error(r.stderr);
    for (const line of r.stdout.split("\n")) {
      const at = line.indexOf(".txt:"), [machine, id] = line.slice(0, at).split("/").slice(-2), k = key(machine === "_" ? null : machine, id);
      const said = line.slice(at + 5);
      if (at > 0 && !found.has(k)) found.set(k, (said.toLowerCase().indexOf(text.toLowerCase()) === 40 ? "…" : "") + said);
    }
    return found;
  }

  enter() { const rows = this.rows(); this.go(rows.find((r) => r.key === this.at) ?? rows[0]); }

  // By group, then by where it was found: the title and the place, the last message, what was said. The last active on top.
  rows() {
    const { byTerminal, closed } = sessionsKnown(), all = spaces();
    const open = agents().map((a) => {
      const s = byTerminal.get(a.address), space = all.find((w) => w.id === a.space);
      const live = clean(a.title), title = s?.title || (live && live !== a.program?.name ? live : "") || a.pane_name || "";
      // The name a person gave the tab is what they look for.
      const tab = space?.tabs.find((x) => x.id === a.tab), given = tab?.named && tab.name !== a.program?.name && !title.toLowerCase().includes(tab.name.toLowerCase()) ? tab.name : "";
      return findable({ key: s?.key ?? a.address, group: 0, agent: a, machine: space?.machine ?? null, cwd: s?.cwd ?? space?.folder ?? "", at: s?.at ?? a.since, prompt: s?.prompt ?? "",
        name: [given, title].filter(Boolean).join(" · ") || a.tab_name, space: a.space_name });
    });
    const f = this.found;
    if (f?.closed !== closed || f.text !== this.text || f.said !== this.said) this.found = { closed, text: this.text, said: this.said, rows: this.fit(closed) };
    return [...this.fit(lastFirst(open)), ...this.found.rows];
  }

  fit(rows) {
    const words = this.text.toLowerCase().split(" ").filter(Boolean), has = (s) => words.every((w) => s.includes(w));
    const rank = (r) => has(r.low) ? 0 : has(r.lower) ? 1 : this.said.get(r.key) ? 2 : null;
    const found = rows.map((r) => [rank(r), r]).filter(([k]) => k != null).sort(([a], [b]) => a - b);
    // Found by the last message only, it tells so.
    return GROUPS.flatMap((_name, g) => found.filter(([, r]) => r.group === g).slice(0, SHOWN))
      .map(([k, r]) => ({ ...r, rank: k, said: [undefined, one(r.prompt), this.said.get(r.key)][k] }));
  }

  close() { closeOverlay(props().overlay); }

  go(r) {
    if (!r) return;
    if (r.group === 2) return void notify({ title: "This session is open outside Herdr", body: r.name, timeout: 4000 });
    this.close();
    if (r.agent) return void run("agent.focus", { terminal: r.agent.address });
    const argv = ["claude", "--resume", r.id];
    // Next to the other work on that project, else in a space of its own.
    const near = spaces().filter((w) => w.machine === r.machine && w.folder && `${r.cwd}/`.startsWith(`${w.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0];
    if (near) run("tab.new", { space: near.id, folder: r.cwd, argv });
    else run("space.new", { machine: r.machine ?? "", folder: r.cwd, argv });
  }

  head(t, group, k) {
    return div().flex_none().px(10).pt(k ? 14 : 4).pb(4).text_size(12).font_semibold().text_color(group ? t.dim : t.accent).child(GROUPS[group]);
  }

  row(t, r, on) {
    const st = r.agent?.status, place = [base(r.cwd), r.machine].filter(Boolean).join(" · ");
    return v_flex().id(`s-${r.key}`).flex_none().w_full().px(10).py(7).gap(3).rounded(7).cursor_pointer()
      .when(on, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover)).on_click(() => this.go(r))
      .child(h_flex().w_full().gap(10).items_center()
        .child(st === "working"
          ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
          : div().w(12).flex_none().text_color(t[st] ?? t.dim).child(!r.agent ? "" : st === "idle" ? "○" : "●"))
        .child(div().flex_1().min_w(0).truncate().text_color(r.agent ? t.foreground : t.muted).child(r.name))
        .child(div().flex_none().text_size(12).text_color(t.dim).child(place))
        .child(div().flex_none().w(48).flex().justify_end().text_size(12).text_color(t.dim).child(r.at ? ago(r.at) : "")))
      .when(Boolean(r.said), (el) => el.child(div().w_full().pl(22).truncate().text_size(12).text_color(t.dim).child(r.said ?? "")));
  }

  render() {
    const t = theme(), rows = this.rows(), first = (k) => rows[k].group !== rows[k - 1]?.group;
    // Where a row stands among the list's children, its group's name before it.
    const child = (i) => i + rows.slice(0, i + 1).filter((_r, k) => first(k)).length;
    let i = Math.max(0, rows.findIndex((r) => r.key === this.at));
    const move = (by, cx) => { if (!rows.length) return; i = (i + by + rows.length) % rows.length; this.at = rows[i].key; this.scroll.scroll_to_item(i ? child(i) : 0); cx.notify(); };
    const off = [...this.off].map((m) => m ?? "this computer");
    return v_flex().id("sessions").track_focus(this.handle).size_full().min_h(0).p(12).gap(8).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        const by = { down: 1, up: -1, pagedown: Math.min(10, rows.length - 1 - i), pageup: -Math.min(10, i) }[e.key];
        if (e.key === "escape") this.close();
        else if (by != null) move(by, cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
        .when(this.waits > 0, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.dim).spin(900))))
      .when(off.length > 0, (el) => el.child(div().flex_none().px(10).text_color(WARN).child(`⚠ Could not read sessions from ${off.join(", ")}`)))
      .child(rows.length
        ? v_flex().id("list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll)
          .children(rows.flatMap((r, k) => [...(first(k) ? [this.head(t, r.group, k)] : []), this.row(t, r, k === i)]))
        : div().flex_1().px(10).py(7).text_color(t.dim).child(this.waits ? "Looking…" : "Nothing found"));
  }
}
