// A file named in a chat: a picture to zoom, or the text around the line it was named with.
// props: { machine, path, line }
import { View, div, image, markdown, v_flex } from "herdr-ui";
import { exec, props, theme } from "herdr";
import { PICTURE, fence, fileLang } from "./core.js";

const LINES = 400;

export default class ChatView extends View {
  init({ machine, path, line }, cx) {
    if (PICTURE.test(path)) return;
    const from = Math.max(1, (line ?? 1) - 20);
    cx.spawn(async (cx) => {
      const r = await exec("sed", ["-n", `${from},${from + LINES}p`, path], { on: machine }).catch((e) => ({ code: 1, stderr: e.message }));
      this.text = r.code === 0 ? fence(r.stdout, fileLang(path)) : null;
      this.error = r.stderr;
      cx.notify();
    });
  }

  render() {
    const { machine, path } = props(), t = theme();
    if (PICTURE.test(path) && !this.error)
      return div().size_full().zoomable().child(image(path, { on: machine }).size_full().on_error((e, cx) => { this.error = e.message; cx.notify(); }));
    return v_flex().flex_1().overflow_y_scroll().p(12).gap(8).child(div().text_size(12).text_color(t.muted).child(path))
      .child(this.text ? markdown("file", this.text).selectable().text_size(13) : div().text_color(t.muted).child(this.error || "…"));
  }
}
