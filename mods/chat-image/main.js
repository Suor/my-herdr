// The chat's images over the whole window (props {list: [{path, w, h}], i}):
// ←/→ step through them, +/−, a pinch or Ctrl-scroll zoom, 1 is 100%, 0 as opened, a scroll pans, Esc or a click closes.
// Right-click has a menu; Ctrl+C and Ctrl+S do its first two.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as herdr from "herdr";
import { props, closeOverlay, theme, settings, exec, appHome, home, notify } from "herdr";

const COPY = `case "$1" in *.png) f=$1 ;; *) f=$2; magick -density 192 "$1[0]" "png:$f" || exit 1 ;; esac
wl-copy --type image/png < "$f" > /dev/null 2>&1`;

export default class ChatImage extends View {
  init(_props, cx) {
    this.i = props()?.i ?? 0;
    this.reset();
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // No scale is the opening one: 100%, or less to fit the window.
  reset() { this.scale = null; this.pan = { x: 0, y: 0 }; }

  close() { closeOverlay(props().overlay); }

  // What was done, in the corner for a moment.
  say(text, cx) {
    this.said = text; cx.notify();
    cx.timer.after(1500, (cx) => { if (this.said === text) { this.said = null; cx.notify(); } });
  }

  // `herdr.pickNewFile` is missing in an older Herdr.
  actions() {
    const path = props()?.list?.[this.i]?.path ?? "", file = path.startsWith("/") ? path : `${appHome()}/${path}`;
    const failed = (title, r) => notify({ title, body: r.stderr, level: "error" });
    return [
      ["Copy image", "Ctrl+C", (cx) => cx.spawn(async (cx) => {
        // Most programs only paste PNG.
        const r = await exec("sh", ["-c", COPY, "_", file, `${appHome()}/cache/chat/copy.png`]);
        if (r.code === 0) this.say("Copied", cx); else failed("Image not copied", r);
      })],
      herdr.pickNewFile && ["Save as…", "Ctrl+S", (cx) => cx.spawn(async (cx) => {
        const dir = (await exec("xdg-user-dir", ["DOWNLOAD"]).catch(() => null))?.stdout.trim() || home();
        const to = await herdr.pickNewFile({ name: file.split("/").pop(), folder: dir });
        if (!to) return;
        const r = await exec("cp", ["--", file, to]);
        if (r.code === 0) this.say("Saved", cx); else failed("Image not saved", r);
      })],
      ["Copy path", "", (cx) => { cx.write_to_clipboard(file); this.say("Path copied", cx); }],
    ].filter(Boolean);
  }

  menuBox(t, box) {
    const items = this.actions(), w = 190, h = items.length * 31 + 10;
    const { x, y } = this.menu;
    return v_flex().id("menu").absolute().left(Math.min(x, box.width - w - 4)).top(Math.min(y, box.height - h - 4)).w(w).p(5)
      .rounded(9).border_1().border_color(t.border).bg(t.popover).text_size(12.8).text_color(t.foreground)
      .on_click((_e, cx) => cx.stop_propagation())
      .children(items.map(([label, key, act], i) => h_flex().id(`mi-${i}`).h(31).px(8).rounded(7).items_center().justify_between()
        .hover((s) => s.bg(t.hover)).child(label).child(div().text_color(t.dim).child(key))
        .on_click((_e, cx) => { cx.stop_propagation(); this.menu = null; cx.notify(); act(cx); })));
  }

  render() {
    const t = theme(), list = props()?.list ?? [];
    const a = list[this.i];
    if (!a) return div();
    // Sizes and event positions come in window px; the layout is in script px.
    const z = Number(settings().zoom) || 1;
    // It takes the whole window: known before it is laid out, or the image would open in another place first.
    const { width, height } = window.viewport_size(), box = this.size ?? { width: width / z, height: height / z };
    // An image pixel at 100%: one of the screen's own, so it is as sharp as it was made; a drawing has none to keep.
    const px = /\.svg$/.test(a.path) ? 1 : 1 / (z * (window.scale_factor?.() ?? 1));
    const scale = this.scale ?? Math.min(1, (box.width - 48) / (a.w * px), (box.height - 48) / (a.h * px));
    const w = a.w * px * scale, h = a.h * px * scale;
    const left = box.width / 2 + this.pan.x - w / 2, top = box.height / 2 + this.pan.y - h / 2;
    // Zooms keeping the image point under `at` (element px) where it is.
    const zoomAt = (f, at) => {
      const next = Math.min(20, Math.max(0.05, scale * f)), r = next / scale;
      const p = at ? { x: at.x / z, y: at.y / z } : { x: box.width / 2, y: box.height / 2 };
      const l = p.x - (p.x - left) * r, tp = p.y - (p.y - top) * r;
      this.scale = next;
      this.pan = { x: l + w * r / 2 - box.width / 2, y: tp + h * r / 2 - box.height / 2 };
    };
    const percent = Math.round(scale * 100), grid = (v) => Math.round(v / px) * px;
    return v_flex().id("chat-image").track_focus(this.handle).size_full().relative().overflow_hidden().bg("#000000d0")
      .on_size_change((size, cx) => {
        const s = { width: size.width / z, height: size.height / z };
        if (s.width !== box.width || s.height !== box.height) { this.size = s; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        const n = list.length, act = e.keystroke === "ctrl-c" ? "Copy image" : e.keystroke === "ctrl-s" ? "Save as…" : null;
        if (e.key === "escape" && !this.menu) return;
        this.menu = null;
        if (act) this.actions().find(([label]) => label === act)?.[2](cx);
        else if (e.key === "escape") { /* only the menu goes */ }
        else if (e.key === "left" || e.key === "right") { this.i = (this.i + (e.key === "left" ? n - 1 : 1)) % n; this.reset(); }
        else if (e.key_char === "+" || e.key === "=" || e.key === "+") zoomAt(1.25);
        else if (e.key === "-") zoomAt(0.8);
        else if (e.key === "1") zoomAt(1 / scale);
        else if (e.key === "0") this.reset();
        else return cx.notify();
        cx.stop_propagation(); cx.notify();
      })
      .on_pinch((e, cx) => { zoomAt(1 + e.delta, e.local_position); cx.notify(); })
      .on_scroll_wheel((e, cx) => {
        if (e.modifiers.control) zoomAt(Math.exp(e.delta.y / 200), e.local_position);
        else this.pan = { x: this.pan.x + e.delta.x / z, y: this.pan.y + e.delta.y / z };
        cx.notify();
      })
      .on_mouse_down("right", (e, cx) => {
        const p = e.local_position ?? e.position;
        this.menu = { x: p.x / z, y: p.y / z }; cx.stop_propagation(); cx.notify();
      })
      .on_click((_e, cx) => { if (this.menu) { this.menu = null; cx.notify(); } else this.close(); })
      .child(image(a.path).absolute().left(grid(left)).top(grid(top)).w(w).h(h))
      .child(div().absolute().top(12).right(18).text_size(13).text_color(t.dim)
        .child([this.said, percent !== 100 && `${percent}%`, list.length > 1 && `${this.i + 1} / ${list.length}`].filter(Boolean).join("   ")))
      .when(Boolean(this.menu), (el) => el.child(this.menuBox(t, box)));
  }
}
