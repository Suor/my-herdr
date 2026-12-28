// Go to a Claude session: an open one is shown, a closed one is resumed in a new tab. Finds by title, last
// message and folder at once, then by what was said, on this computer and on the connected ones.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, spaces, machines, exec, run, notify, theme, props, closeOverlay, readTextFile, appHome } from "herdr";

const SHOWN = 100;
const WARN = "#e3814f";
// {machine: {sessions, running}}, kept between openings: shown at once, then read anew.
const known = new Map();
const key = (machine, id) => `${machine ?? ""}/${id}`;
const one = (s) => (s ?? "").replace(/\s+/g, " ").trim();
// As the tab strip names a tab: with no status glyph.
const clean = (s) => one(s).replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}/~]+/u, "");
const base = (path) => path.split("/").filter(Boolean).pop() ?? "/";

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
    this.input.on("submit", () => this.go(this.rows().find((r) => r.key === this.at) ?? this.rows()[0]));
    this.input.focus();
    for (const m of machines()) if (m.layout === "ready") this.ask(cx, m.name, "", (got) => known.set(m.name, got));
  }

  // Runs sessions.py there and hands over what it printed.
  ask(cx, machine, text, then) {
    this.waits++;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", ["-c", await readTextFile(`${appHome()}/mods/sessions/sessions.py`), text], { on: machine });
        if (r.code) throw new Error(r.stderr);
        then(JSON.parse(r.stdout));
      } catch (e) { console.error(String(e)); this.off.add(machine); }
      this.waits--;
      cx.notify();
    });
  }

  typed(cx) {
    this.text = one(this.input.value());
    this.at = null; this.said = new Map();
    this.scroll.scroll_to_item(0);
    const asked = ++this.asked;
    if (this.text.length > 2) cx.timer.after(250, (cx) => {
      if (asked !== this.asked) return;
      for (const m of known.keys()) this.ask(cx, m, this.text, (got) => { if (asked === this.asked) for (const s of got) this.said.set(key(m, s.id), s.said); });
      cx.notify();
    });
    cx.notify();
  }

  // Open ones first, the last active on top, then those closed, then those where it was only said.
  rows() {
    const words = this.text.toLowerCase().split(" ").filter(Boolean);
    const fits = (...of) => { const s = of.join(" ").toLowerCase(); return words.every((w) => s.includes(w)); };
    const byTerminal = new Map(), closed = [];
    for (const [machine, { sessions, running }] of known) for (const s of sessions) {
      const t = running[s.id], k = key(machine, s.id);
      if (t) byTerminal.set(machine ? `${machine}/${t}` : t, { ...s, key: k });
      else closed.push({ ...s, key: k, machine, elsewhere: t === null, name: s.title || one(s.prompt), at: s.at });
    }
    const open = agents().map((a) => {
      const s = byTerminal.get(a.address), space = spaces().find((w) => w.id === a.space);
      const live = clean(a.title);
      return { key: s?.key ?? a.address, agent: a, machine: space?.machine ?? null, cwd: s?.cwd ?? space?.folder ?? "", at: s?.at ?? a.since, prompt: s?.prompt ?? "",
        name: s?.title || (live && live !== a.program?.name ? live : "") || a.pane_name || a.tab_name, space: a.space_name };
    }).sort((a, b) => b.agent.seq - a.agent.seq);
    const all = [...open, ...closed.sort((a, b) => b.at - a.at)];
    const found = all.flatMap((r) => {
      const seen = [r.name, base(r.cwd), r.space ?? "", r.agent?.program?.name ?? "", r.machine ?? ""];
      // Found by the last message only, it tells so.
      return fits(...seen) ? [r] : fits(...seen, r.prompt) ? [{ ...r, said: one(r.prompt) }] : [];
    });
    const has = new Set(found.map((r) => r.key));
    return [...found, ...all.filter((r) => !has.has(r.key) && this.said.has(r.key)).map((r) => ({ ...r, said: this.said.get(r.key) }))].slice(0, SHOWN);
  }

  close() { closeOverlay(props().overlay); }

  go(r) {
    if (!r) return;
    if (r.elsewhere) return void notify({ title: "This session is open outside Herdr", body: r.name, timeout: 4000 });
    this.close();
    if (r.agent) return void run("agent.focus", { terminal: r.agent.address });
    const argv = ["claude", "--resume", r.id];
    // Next to the other work on that project, else in a space of its own.
    const near = spaces().filter((w) => w.machine === r.machine && w.folder && `${r.cwd}/`.startsWith(`${w.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0];
    if (near) run("tab.new", { space: near.id, folder: r.cwd, argv });
    else run("space.new", { machine: r.machine ?? "", folder: r.cwd, argv });
  }

  row(t, r, on) {
    const st = r.agent?.status, place = [base(r.cwd), r.machine, r.elsewhere ? "outside Herdr" : ""].filter(Boolean).join(" · ");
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
    const t = theme(), rows = this.rows();
    let i = Math.max(0, rows.findIndex((r) => r.key === this.at));
    const move = (by, cx) => { if (!rows.length) return; i = (i + by + rows.length) % rows.length; this.at = rows[i].key; this.scroll.scroll_to_item(i); cx.notify(); };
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
      .when(off.length > 0, (el) => el.child(div().flex_none().px(10).text_color(WARN).child(`⚠ No sessions from ${off.join(", ")}`)))
      .child(rows.length
        ? v_flex().id("list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(rows.map((r, k) => this.row(t, r, k === i)))
        : div().flex_1().px(10).py(7).text_color(t.dim).child(this.waits ? "Looking…" : "Nothing found"));
  }
}
