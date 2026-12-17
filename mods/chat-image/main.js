// The chat's images over the whole window (props {list: [{path, w, h}], i}):
// ←/→ step through them, +/−/0, a pinch or Ctrl-scroll zoom, a scroll pans, Esc or a click closes.
import { View, div, image } from "gpui-kit";
import { v_flex } from "gpui-base";
import { props, closeOverlay, theme, settings } from "herdr";

export default class ChatImage extends View {
  init(_props, cx) {
    this.i = props()?.i ?? 0;
    this.reset();
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  reset() { this.zoom = 1; this.pan = { x: 0, y: 0 }; }

  close() { closeOverlay(props().overlay); }

  render() {
    const t = theme(), list = props()?.list ?? [];
    const a = list[this.i];
    if (!a) return div();
    // Sizes and event positions come in window px; the layout is in script px.
    const z = Number(settings().zoom) || 1;
    const box = this.size ?? { width: 800, height: 600 };
    const fit = Math.min((box.width - 48) / a.w, (box.height - 48) / a.h);
    const w = a.w * fit * this.zoom, h = a.h * fit * this.zoom;
    const left = box.width / 2 + this.pan.x - w / 2, top = box.height / 2 + this.pan.y - h / 2;
    // Zooms keeping the image point under `at` (element px) where it is.
    const zoomAt = (f, at) => {
      const next = Math.min(20, Math.max(0.1, this.zoom * f)), r = next / this.zoom;
      const p = at ? { x: at.x / z, y: at.y / z } : { x: box.width / 2, y: box.height / 2 };
      const l = p.x - (p.x - left) * r, tp = p.y - (p.y - top) * r;
      this.zoom = next;
      this.pan = { x: l + w * r / 2 - box.width / 2, y: tp + h * r / 2 - box.height / 2 };
    };
    return v_flex().id("chat-image").track_focus(this.handle).size_full().relative().overflow_hidden().bg("#000000d0")
      .on_size_change((size, cx) => {
        const s = { width: size.width / z, height: size.height / z };
        if (s.width !== box.width || s.height !== box.height) { this.size = s; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        const n = list.length;
        if (e.key === "left" || e.key === "right") { this.i = (this.i + (e.key === "left" ? n - 1 : 1)) % n; this.reset(); }
        else if (e.key_char === "+" || e.key === "=" || e.key === "+") zoomAt(1.25);
        else if (e.key === "-") zoomAt(0.8);
        else if (e.key === "0") this.reset();
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .on_pinch((e, cx) => { zoomAt(1 + e.delta, e.local_position); cx.notify(); })
      .on_scroll_wheel((e, cx) => {
        if (e.modifiers.control) zoomAt(Math.exp(e.delta.y / 200), e.local_position);
        else this.pan = { x: this.pan.x + e.delta.x / z, y: this.pan.y + e.delta.y / z };
        cx.notify();
      })
      .on_click(() => this.close())
      .child(image(a.path).absolute().left(left).top(top).w(w).h(h))
      .when(list.length > 1, (el) => el.child(div().absolute().top(12).right(18).text_size(13).text_color(t.dim).child(`${this.i + 1} / ${list.length}`)));
  }
}
