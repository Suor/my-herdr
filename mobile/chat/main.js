// Claude's session as a chat on the phone: what is read from the transcript is shared with the desktop's chat (core.js).
// props: { terminal }
import { View, ScrollHandle, div, h_flex, v_flex, icon, image, input, list, markdown, diff } from "herdr-ui";
import { exec, machines, notify, props, run, safeArea, terminals, theme } from "herdr";
import { setHome, SESSION, TRANSCRIPT, READ_PLACE, KEEP_PLACE, sessionId, addKeyed, absPath, askBox, baseName, editHead, fence, fileLang, linkFiles, namedFiles, pieces, quotePasted, toolsLine, userText, withLines, words, CHIP } from "./core.js";

// About so much of the transcript is read at once, in characters: some screens of it.
const FIRST = 150000, MORE = 300000;
// Rows made of records at a time: a script is stopped when it takes longer than the app lets it.
const STEP = 60;
const POLL_WORKING = 700, POLL = 2500;
const LOOK = `stat -c %s "$1" 2>/dev/null || echo 0; echo "$(grep -o '"sessionId":"[^"]*"' "$2" 2>/dev/null | head -1 | cut -d'"' -f4)"; set -- "$3"; ${READ_PLACE}`;
// Images live inside the transcript: each is put into a file once, to be shown as any other of that machine, and kept for a week.
const PICTURES = `d="$HOME/.cache/herdr-chat"; mkdir -p "$d"; find "$d" -type f -mtime +7 -delete; code=$1; path=$2; shift 2
while [ $# -gt 0 ]; do f="$d/$1"; [ -s "$f" ] || { python3 -c "$code" image "$path" "$2" "$3" | base64 -d > "$f.new" && mv "$f.new" "$f"; }; shift 3; done; echo "$d"`;

export default class Chat extends View {
  init({ terminal }, cx) {
    this.terminal = terminal;
    this.machine = terminals().find((t) => t.address === terminal)?.machine;
    this.rows = [];
    this.scroll = new ScrollHandle();
    this.scroll.on_change((place, cx) => this.moved(place, cx));
    this.draft = JSON.parse(localStorage.getItem("draft") ?? "null") ?? { text: "", pics: [] };
    this.shownText = this.draft.text;
    this.pending = [];
    this.pics = new Map();
    this.want = new Map();
    this.open(cx);
  }

  exec(cmd, args) { return exec(cmd, args, { on: this.machine }); }

  open(cx) {
    cx.spawn(async (cx) => {
      try {
        const got = await run("terminal.get", { terminal: this.terminal });
        const r = await this.exec("sh", ["-c", `echo "$HOME"; ${SESSION}`, "_", String(got.foreground?.pid ?? 0)]);
        const [home, path, cwd, about] = r.stdout.split("\n");
        // Its first message begins the transcript; it may ask something before.
        if (!path) { await this.dialog(cx); throw new Error("What you send begins the chat"); }
        setHome(home);
        this.cwd = cwd;
        this.about = about;
        await this.show(path, cx);
        this.error = null;
      } catch (e) {
        this.error = e.message;
        cx.timer.after(2000, (cx) => this.open(cx));
      }
      cx.notify();
    });
  }

  // The end of the transcript, or as much of it as reaches the place read last.
  async show(path, cx) {
    const look = await this.look(path);
    const tail = await this.tail(path, 0, FIRST, cx);
    const place = look.place;
    while (place && tail.at > 0 && !tail.rows.some((r) => r.key === place.key)) {
      const older = await this.tail(path, tail.at, MORE, cx);
      tail.at = older.at;
      tail.rows.unshift(...older.rows);
    }
    Object.assign(this, { path, at: tail.at, size: tail.end, rows: tail.rows, applied: place?.time });
    this.landed(tail.rows);
    // At the end then, but more has come: it is read from where the reader was.
    const done = !place || !tail.rows.some((r) => r.key === place.key) || (place.end && tail.rows.at(-1).key === place.last);
    if (done) this.scroll.scroll_to_end(); else this.scroll.go_to_place(place);
    this.poll(cx);
  }

  async transcript(...args) {
    const r = await this.exec("python3", ["-c", TRANSCRIPT, ...args.map(String)]);
    if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || "the transcript can't be read");
    const cut = r.stdout.indexOf("\n");
    return [r.stdout.slice(0, cut).split(" ").map(Number), r.stdout.slice(cut + 1).split("\n")];
  }

  async parse(lines, cx, rows = []) {
    for (let i = 0; i < lines.length; i += STEP) {
      for (const line of lines.slice(i, i + STEP)) if (line) try {
        const o = JSON.parse(line);
        if (o.type !== "queue-operation") addKeyed(rows, o);
      } catch {}
      // A turn of the app's between the steps.
      await new Promise((done) => cx.timer.after(0, done));
    }
    return rows;
  }

  async tail(path, before, size, cx) {
    const [[at, end], lines] = await this.transcript("tail", path, before, size);
    return { at, end, rows: await this.parse(lines, cx) };
  }

  older(cx) {
    if (this.reading || !this.at) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        const { at, rows } = await this.tail(this.path, this.at, MORE, cx);
        this.at = at;
        this.rows.unshift(...rows);
      } catch (e) { console.warn(e.message); }
      this.reading = false;
      cx.notify();
    });
  }

  async look(path) {
    const r = await this.exec("sh", ["-c", LOOK, "_", path, this.about, sessionId(path)]);
    const [size, session, place] = r.stdout.split("\n");
    return { size: Number(size), session, place: place ? JSON.parse(place) : null };
  }

  get status() { return terminals().find((t) => t.address === this.terminal)?.status; }

  // One line to the machine serves everything, one call after another: a command that waited there for news would hold up all the rest.
  poll(cx) {
    cx.timer.cancel(this.polling);
    this.polling = cx.timer.after(this.status === "working" || this.pending.length || this.ask ? POLL_WORKING : POLL, (cx) => cx.spawn(async (cx) => {
      try {
        const look = await this.look(this.path);
        if (look.session && look.session !== sessionId(this.path)) return this.open(cx);
        if (look.size > this.size) await this.grown(cx);
        const p = look.place, away = p && p.by !== "phone" && p.time !== this.applied ? p : null;
        if (away?.time !== this.away?.time) { this.away = away; cx.notify(); }
        await this.dialog(cx);
        this.failures = 0;
      } catch (e) { console.warn(e.message); this.failures = (this.failures ?? 0) + 1; }
      // One that fails alone is no news.
      const offline = this.failures > 1;
      if (offline !== this.offline) { this.offline = offline; cx.notify(); }
      this.poll(cx);
    }));
  }

  async grown(cx) {
    const path = this.path, [[at], lines] = await this.transcript("rows", path, this.size);
    if (this.path !== path) return;
    const from = this.rows.length;
    // The rows before are looked at too: tools go on with the line they began.
    const last = this.rows.at(-1), names = last?.names?.length;
    await this.parse(lines, cx, this.rows);
    this.size = at;
    if (last?.names?.length !== names) this.touch(last);
    this.landed(this.rows.slice(from));
    cx.notify();
  }

  // A message is shown by the transcript once it is there. Claude marks the images in it, where they are no words of the person's.
  landed(rows) {
    const said = (s) => words(s).replaceAll("[Image]", "");
    for (const r of rows) if (r.kind === "user") {
      const k = this.pending.findIndex((p) => said(p.text) === said(r.text));
      if (k >= 0) this.pending.splice(0, k + 1);
    }
  }

  // A permission or a question is only on Claude's screen.
  async dialog(cx) {
    if (this.status !== "blocked" && !this.ask) return;
    const text = (await run("terminal.read", { terminal: this.terminal })).text;
    const ask = this.status === "blocked" ? askBox(text.split("\n").map((s) => s.trimEnd()), true) : null;
    if (JSON.stringify(ask) !== JSON.stringify(this.ask ?? null)) { this.ask = ask; cx.notify(); }
  }

  answer(i, cx) {
    const d = i - this.ask.current;
    run("terminal.keys", { terminal: this.terminal, keys: [...Array(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"] }).catch((e) => this.failed(e));
    this.ask = null;
    cx.notify();
  }

  failed(e) { notify({ title: "Could not reach it", body: e.message, level: "error" }); }

  touch(row) { row.rev = (row.rev ?? 0) + 1; }

  // The place

  moved(place, cx) {
    const end = this.atEnd;
    this.atEnd = place.end;
    if (end !== place.end) cx.notify();
    // Only where the person brought it: a chat that follows its answer must not take the place read elsewhere.
    if (place.user) this.keepPlace(false, cx);
  }

  goToEnd(cx) {
    this.scroll.scroll_to_end(true);
    this.keepPlace(true, cx);
  }

  keepPlace(toEnd, cx) {
    this.toEnd = toEnd;
    if (this.keeping) return;
    this.keeping = true;
    cx.timer.after(1000, () => {
      this.keeping = false;
      const last = this.rows.at(-1)?.key, time = Date.now();
      const { key, share, end } = this.toEnd ? { key: last, share: 0, end: true } : this.scroll.place();
      this.applied = time;
      this.exec("sh", ["-c", KEEP_PLACE, "_", sessionId(this.path), JSON.stringify({ key, share, end, last, time, by: "phone" }), "phone"]).catch(() => {});
    });
  }

  follow(cx) {
    const place = this.away;
    this.away = null;
    this.applied = place.time;
    cx.spawn(async (cx) => {
      while (this.at > 0 && !this.rows.some((r) => r.key === place.key)) {
        const { at, rows } = await this.tail(this.path, this.at, MORE, cx);
        this.at = at;
        this.rows.unshift(...rows);
      }
      if (place.end) this.scroll.scroll_to_end(); else this.scroll.go_to_place(place);
      cx.notify();
    });
  }

  // Sending

  keep() { localStorage.setItem("draft", JSON.stringify(this.draft)); }

  // The field keeps its own text: it is told of another only when that is not what was typed.
  setText(text) { this.draft.text = this.shownText = text; this.keep(); }

  attach(from, cx) {
    this.adding = false;
    cx.notify();
    run("photos.pick", { from }).then((pics) => {
      if (!pics.length && from === "clipboard") notify({ title: "No image in the clipboard" });
      this.draft.pics.push(...pics);
      this.keep();
      cx.notify();
    }).catch((e) => this.failed(e));
  }

  send(cx) {
    const { text, pics } = this.draft, body = text.trim();
    if ((!body && !pics.length) || this.sending) return;
    this.sending = true;
    const message = { text: body, pics };
    cx.spawn(async (cx) => {
      try {
        const paths = [];
        for (const p of pics) paths.push((await run("terminal.put", { terminal: this.terminal, uri: p.uri, name: baseName(p.uri) })).path);
        // Claude attaches the images whose paths stand on lines of their own.
        this.pending.push(message);
        await run("terminal.send", { terminal: this.terminal, text: [body, ...paths].filter(Boolean).join("\n") });
        // It is typed on meanwhile: only what went is cleared.
        const now = this.draft.text;
        this.draft.pics = this.draft.pics.filter((p) => !pics.includes(p));
        this.setText(now.startsWith(text) ? now.slice(text.length).trimStart() : now);
        if (body.startsWith("/")) this.pending = this.pending.filter((m) => m !== message);
        this.goToEnd(cx);
      } catch (e) {
        this.pending = this.pending.filter((m) => m !== message);
        this.failed(e);
      }
      this.sending = false;
      cx.notify();
    });
    cx.notify();
  }

  // Drawing

  openLink(url) {
    if (!url.startsWith("file://")) return run("link.open", { url }).catch((e) => this.failed(e));
    const [, path, line] = decodeURI(url.slice(7)).match(/^(.*?)(?::(\d+))?(?::\d+)?$/);
    this.view(path, line);
  }

  view(path, line, title = baseName(path)) { run("screen.open", { mod: "chat-view", title, props: { machine: this.machine, path, line: line ? Number(line) : null } }).catch((e) => this.failed(e)); }

  md(id, text) { return markdown(id, linkFiles(text, this.cwd)).selectable().on_link_click((e) => this.openLink(e.url)); }

  // Where the machine has a picture of the transcript; null until it is out of it.
  picture(row, p, cx) {
    if (p.file) return absPath(p.file, this.cwd);
    const src = p.row ?? p, name = `${sessionId(this.path)}-${src.ref.join("-")}.${(src.media ?? "image/png").split("/")[1]}`;
    const had = this.pics.get(name);
    if (had) return had;
    const want = this.want.get(name) ?? { ref: src.ref, rows: new Set() };
    want.rows.add(row);
    this.want.set(name, want);
    if (this.fetching) return null;
    this.fetching = true;
    cx.spawn(async (cx) => {
      while (this.want.size) {
        const some = [...this.want].slice(0, 8);
        try {
          const dir = (await this.exec("sh", ["-c", PICTURES, "_", TRANSCRIPT, this.path, ...some.flatMap(([n, w]) => [n, ...w.ref.map(String)])])).stdout.trim();
          for (const [n, w] of some) { this.pics.set(n, `${dir}/${n}`); w.rows.forEach((r) => this.touch(r)); }
        } catch (e) { console.warn(e.message); }
        for (const [n] of some) this.want.delete(n);
        cx.notify();
      }
      this.fetching = false;
    });
    return null;
  }

  // Of its own shape before it is loaded, so that nothing moves as it comes.
  shot(row, p, height, cx) {
    const dim = (p.row ?? p).dim ?? [4, 3], path = this.picture(row, p, cx);
    const w = Math.round(Math.min(320, height * dim[0] / dim[1])), h = Math.round(w * dim[1] / dim[0]);
    return div().w(w).h(h).rounded(8).overflow_hidden().bg(theme().surface)
      .when(Boolean(path), (el) => el.on_click(() => this.view(path, null, "Image")).child(image(path, { on: this.machine }).size_full()));
  }

  shots(row, ps, height, cx) { return h_flex().flex_wrap().gap(8).children(ps.map((p) => this.shot(row, p, height, cx))); }

  bubble(id, text, t, above, from) {
    // The pictures are right above: their marks in the text would say it twice.
    const { md } = namedFiles(quotePasted(above ? text.replace(CHIP, "").trim() : text));
    return h_flex().when(!from, (el) => el.justify_end()).child(v_flex().max_w("88%").gap(8).px(14).pt(10).pb(4).rounded(18).bg(from ? t.raised : t.accent + "1f")
      .when(Boolean(from), (el) => el.child(div().text_size(13).text_color(t.muted).child(from ?? "")))
      .when(Boolean(above), (el) => el.child(above)).child(this.md(id, md)));
  }

  row(row, cx) {
    const t = theme(), id = row.key;
    const quiet = (s) => div().text_size(13).text_color(t.muted).child(s);
    switch (row.kind) {
      case "user": return this.bubble(id, row.text, t, row.pics?.length && this.shots(row, row.pics, 110, cx));
      case "peer": return this.bubble(id, row.text, t, null, row.name || row.from);
      case "thinking": return div().opacity(0.6).italic().child(this.md(id, row.text).text_size(14));
      case "shell": return this.md(id, fence(row.text, row.lang));
      case "edit": return this.edit(row, t);
      case "tools": return quiet(`⚙ ${toolsLine(row.names)}`);
      case "stopped": return quiet("■ Interrupted");
      case "image": return this.shots(row, [row], 220, cx);
      default: return v_flex().gap(8).children(pieces(row.text, row.images).map((p, j) =>
        p.mermaid != null ? this.md(`${id}-${j}`, fence(p.mermaid, "mermaid"))
        : p.images ? this.shots(row, p.images, 220, cx)
        : p.sounds ? v_flex().children(p.sounds.map((s) => div().text_size(14).text_color(t.accent).child(`♪ ${baseName(s)}`)))
        : this.md(`${id}-${j}`, p.md).when(Boolean(row.error), (e) => e.text_color(t.ansi1))));
    }
  }

  edit(row, t) {
    if (!row.lines) withLines(row, false);
    const [[before, path, after], sum, add, del] = editHead(row, this.cwd), more = row.lines.find((l) => l.more);
    return v_flex().gap(6)
      .child(h_flex().flex_wrap().gap(8).text_size(13)
        .child(div().flex_shrink().on_click(() => this.view(row.file, row.hunks?.[0]?.newStart)).child(before + path + after))
        .when(sum != null, (e) => e.child(div().text_color(t.muted).child(sum ?? "")))
        .when(sum == null, (e) => e.child(h_flex().gap(6).child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`-${del}`)))))
      .child(diff(row.key, row.lines.filter((l) => !l.more), fileLang(row.file)).text_size(11.5))
      .when(Boolean(more), (e) => e.child(div().py(6).text_size(13).text_color(t.muted).on_click((_e, cx) => { withLines(row, !row.full); this.touch(row); cx.notify(); }).child(more?.text)));
  }

  askCard(t) {
    const a = this.ask, text = (s, size = 15) => div().text_size(size).child(s);
    const body = a.raw ?? a.body;
    return v_flex().mx(12).mb(8).p(14).gap(10).rounded(14).border_1().border_color(t.accent + "80").bg(t.surface)
      .when(Boolean(a.title), (el) => el.child(div().text_size(13).text_color(t.muted).child(a.title)))
      .when(Boolean(a.about), (el) => el.child(text(a.about)))
      .when(Boolean(body), (el) => el.child(div().max_h(180).overflow_y_scroll().child(markdown("ask", fence(body ?? "", a.title === "Bash command" ? "bash" : "")))))
      .when(Boolean(a.notes), (el) => el.child(text(a.notes)))
      .when(Boolean(a.question), (el) => el.child(div().text_size(16).font_semibold().child(a.question)))
      .when(Boolean(a.more), (el) => el.child(text(a.more)))
      .children(a.options.map((o, i) => v_flex().px(12).py(10).rounded(10).bg(i === a.current ? t.accent : t.raised).text_color(i === a.current ? t.accent_foreground : t.foreground)
        .on_click((_e, cx) => this.answer(i, cx)).child(div().text_size(15).font_medium().child(o.label))
        .when(o.more.length > 0, (el) => el.child(div().text_size(13).child(o.more.join(" "))))))
      .child(div().text_size(14).text_color(t.accent).py(4).on_click(() => this.toTerminal()).child("Answer in the terminal"));
  }

  toTerminal() { run("terminal.screen", { terminal: this.terminal }).catch((e) => this.failed(e)); }

  composer(t, working) {
    const { text, pics } = this.draft, ready = text.trim() || pics.length;
    const round = (name, on, bg, color) => div().size(40).rounded_full().bg(bg).items_center().justify_center().on_click(on).child(icon(name).text_size(20).text_color(color));
    return v_flex().px(8).pt(6).pb(Math.max(8, safeArea().bottom)).gap(8).bg(t.background)
      .when(Boolean(this.adding), (el) => el.child(h_flex().gap(8).children([["images-outline", "Gallery", "gallery"], ["camera-outline", "Camera", "camera"], ["clipboard-outline", "Paste", "clipboard"]].map(([i, label, from]) =>
        h_flex().flex_1().gap(6).py(10).items_center().justify_center().rounded(10).bg(t.raised).on_click((_e, cx) => this.attach(from, cx)).child(icon(i).text_size(18)).child(div().text_size(14).child(label))))))
      .when(pics.length > 0, (el) => el.child(h_flex().gap(10).overflow_x_scroll().children(pics.map((p, k) => div().relative().size(72)
        .child(image(p.uri).size(72).rounded(10))
        .child(div().absolute().top(-2).right(-2).size(32).items_end().on_click((_e, cx) => { pics.splice(k, 1); this.keep(); cx.notify(); })
          .child(div().size(22).rounded_full().bg(t.raised).border_1().border_color(t.border).items_center().justify_center().child(icon("close").text_size(14))))))))
      .child(h_flex().items_end().gap(6)
        .child(round("terminal-outline", () => this.toTerminal(), t.background, t.muted))
        .child(round(this.adding ? "close" : "add", (_e, cx) => { this.adding = !this.adding; cx.notify(); }, t.background, t.muted))
        .child(input("message").flex_1().value(this.shownText).multiline().placeholder("Message").text_size(16).min_h(40).max_h(160).px(14).py(9).rounded(20).border_1().border_color(t.input).bg(t.surface)
          .on_change((e, cx) => { const was = Boolean(this.draft.text.trim()); this.draft.text = e.text; this.keep(); if (was !== Boolean(e.text.trim())) cx.notify(); }))
        .child(this.sending ? round("hourglass-outline", () => {}, t.raised, t.muted)
          : ready || !working ? round("arrow-up", (_e, cx) => this.send(cx), ready ? t.accent : t.raised, ready ? t.accent_foreground : t.dim)
          : round("stop", () => run("terminal.interrupt", { terminal: this.terminal }).catch((e) => this.failed(e)), t.raised, t.foreground)));
  }

  render(cx) {
    const t = theme(), status = this.status, working = status === "working";
    if (status !== this.was) { this.was = status; if (this.path) this.poll(cx); }
    const offline = this.offline || machines().find((m) => m.name === this.machine)?.state !== "connected";
    const pill = (label, on) => div().h(40).px(14).items_center().justify_center().rounded_full().bg(t.accent).on_click(on).child(div().text_size(14).text_color(t.accent_foreground).child(label));
    return v_flex().size_full()
      .child(this.path ? list("rows").flex_1().px(14).py(10).gap(12).text_size(15).track_scroll(this.scroll).on_older(this.at > 0 ? (cx) => this.older(cx) : null)
          .rows(this.rows, { key: (r) => r.key, rev: (r) => r.rev ?? 0, render: (r) => this.row(r, cx) })
        : div().flex_1().items_center().justify_center().text_color(t.muted).child(this.error ?? "Opening…"))
      .child(v_flex().relative()
        .child(h_flex().absolute().bottom("100%").left(0).right(0).mb(8).px(8)
          .when(Boolean(this.away), (el) => el.child(pill("Go on from the computer", (_e, cx) => this.follow(cx))))
          .when(this.atEnd === false, (el) => el.child(div().ml("auto").size(40).rounded_full().bg(t.raised).border_1().border_color(t.border).items_center().justify_center()
            .on_click((_e, cx) => { this.goToEnd(cx); cx.notify(); }).child(icon("arrow-down").text_size(18)))))
        .children(this.pending.map((m, k) => div().px(14).pb(8).opacity(0.6).child(this.bubble(`pending-${k}`, userText(m.text) || " ", t,
          m.pics.length && h_flex().gap(6).children(m.pics.map((p) => image(p.uri).size(56).rounded(8)))))))
        .child(h_flex().h(20).px(16).gap(6).items_center().text_size(13).text_color(t.muted)
          .when(offline, (el) => el.child("Reconnecting…"))
          .when(!offline && working, (el) => el.child(icon("sync-outline").text_size(13).text_color(t.working).spin()).child("Working…")))
        .when(Boolean(this.ask), (el) => el.child(this.askCard(t)))
        .child(this.composer(t, working)));
  }
}
