# Facts

Checked against herdr-app 0.1.20, herdr-core (`hc`) 0.1.23, Claude Code 2.1.337 on 2026-12-06. `~` paths are `~/.config/herdr-app/` unless stated.

## herdr-app
1. Mods are JavaScript in an embedded engine (gpui-shell, QuickJS); Rust draws. No HTML, CSS, web view, Node APIs or `setTimeout`. — `AGENTS.md:37-51`
2. A `stack` layout node shows one child (`active`); `layout.select {stack, child}` switches it. — `AGENTS.md:270`, `AGENTS.md:886`
3. `<mod>.<command>` key actions reach **shown** copies only; a copy in the hidden child of a stack doesn't get them. Its timers keep running while hidden. — `AGENTS.md:1146-1151`
4. keys.json sections: `global`, `layout:<name>`, `terminal` (a terminal has focus), `mod:<name>`; the more specific wins. Actions can be `{"command", "args"}` objects. — `AGENTS.md:727-737`
5. `TextView.markdown(id, md)` renders Markdown; `.on_link_click(url => …)` overrides link opening. — `AGENTS.md:1366`, `gpui-kit.d.ts:20773`
6. `image(path)` draws PNG/JPEG/SVG from the app folder only; `fs.writeFile` accepts `Uint8Array` and writes under the app folder. — `gpui-kit.d.ts:20330-20338`, `gpui-kit.d.ts:22302`, `AGENTS.md:1488`
7. `TextareaState` has `focus()`, `blur()`, `submit` and `paste_other` events, auto-grow. — `gpui-kit.d.ts:21534-21570`
8. Plain scroll areas take a `ScrollHandle` with `scroll_to_item(index)`. — `gpui-kit.d.ts:21401-21413`
9. Shipped layouts are read-only: clone first (`layout.clone`). — `AGENTS.md:230-246`

## herdr-core / Claude Code
1. `hc get <t> --json` gives the terminal's foreground process (`foreground.pid`, `name: "claude"`) and agent status (`working|blocked|done|idle`); it does not give the contents of a permission prompt. — observed output of `hc get t1 --json`
2. `hc send <t> <text>` pastes and presses Enter, waiting for a person's unfinished draft. `hc keys` presses named keys. — `hc send --help`, `hc keys --help`
3. `~/.claude/sessions/<pid>.json` maps a running Claude process to `sessionId` and `cwd`. — observed `~/.claude/sessions/208999.json`
4. Transcript: `<config>/projects/<cwd with / → ->/<sessionId>.jsonl`, one JSON record per line; records chain via `parentUuid`; assistant blocks `text`, `thinking`, `tool_use`; user content a string or blocks `text`, `image` (base64), `tool_result`. — observed `~/.claude/projects/-home-suor-projects-conf/c69d637d-….jsonl`
5. The TUI may show the text that comes between tool calls as a model-written summary (marked `· summary`) whose text is stored as a `thinking` block, not `text`. — same jsonl, the record with "Эта правка добавляет одну команду `toggle`…"
6. Several Claude config dirs exist on this machine (`~/.claude`, `~/.claude-my`, `~/.claude-ds2`…), selected via `CLAUDE_CONFIG_DIR`. — `ls ~/.claude*`

## Mermaid
1. `beautiful-mermaid` 1.1.3 renders Mermaid to SVG in Node without a DOM or browser. — https://www.npmjs.com/package/beautiful-mermaid
2. Its SVG colours go through CSS custom properties and `color-mix()`, plus a Google Fonts `@import`; these have to be resolved to plain colours for a non-browser SVG renderer. — `renderMermaidSVG` output, 51 `var(` uses in a 4-node graph

## herdr-app source (herdrdev/herdr-app, Apache-2.0, cloned at a5b0c75, 2026-12-04, into ref/herdr-app)
1. Open source: Apache-2.0, Rust. — `gh api repos/herdrdev/herdr-app`, https://herdr.dev/about
2. The mod API has no per-pane view: a pane is a terminal or a mod pane; headers are fixed-height. — `~/.config/herdr-app/AGENTS.md:39`, `:570-590`
3. A tab pane's content is drawn in `render_block`: `Content::Terminal` → `shown_terminal(pane_term(id))`, `Content::Mod` → `render_slot(id)`. — `ref/herdr-app/src/window.rs:5080-5105`
4. `pane_term` is the one place choosing which terminal view a pane shows (`terminal.show` swap, else its own). — `src/window.rs:1972-1975`
5. Per-pane mod copies already exist for headers: slot `"{pane}#frame"`, props `{pane, terminal}`, built identically in `visible()` and `owned_mods()`. — `src/window.rs:1493-1502`, `:1544-1568`, `:5917-5923`
6. Client-only tab state (`zoomed`, `focused`) is kept in `view.json` via `mirror::TabView`, not in the server's layout doc. — `src/model.rs:17-21`, `src/mirror.rs:44-59`
7. A terminal is resized only when painted; hidden panes of the active tab keep their last size. — `src/terminal.rs:3413-3417`, `src/window/pane_size.rs:293-316`

## Checked in the isolated test env (2026-12-06)
1. Claude's prompt box wraps its text itself at `cols − 4` columns (56 of 60); a pasted newline stays a newline. — `hc read` of a 60-column terminal
2. In Claude's prompt Ctrl+U deletes to the line start only; Ctrl+C clears it but arms "Press Ctrl-C again to exit". — same
3. GPUI sends focus/blur events and draws the caret only in an active window (`vendor/gpui-pre/src/window.rs:4080-4090`, `vendor/gpui-kit/crates/base/src/input/base/state.rs:4289-4293`); the hidden compositor's window never becomes active.
4. `beautiful-mermaid` 1.1.3 misparses an arrow glued to node ids: `A-->B` gives one node `A--`. — `node mermaid.mjs` on `graph LR\n A-->B`
5. `TextView` markdown loads images over HTTP(S) only; local files need `image()`. — `crates/herdr-shell/src/materialize/text_view.rs:177-205`
