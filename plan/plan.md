# Chat view for Claude Code sessions in herdr-app

## Goals
1. Work with a Claude Code session mostly as a chat, with the real terminal kept as a backup view of the same session.
2. The chat shows the session as it is: normal (proportional, readable-size) font, markdown, links, mermaid diagrams, images inline; file references open on click.
3. Ctrl+Shift+Space switches chat ↔ terminal in both directions; the input keeps the keyboard, also after switching tabs and back.
4. Minimal and our own: parse the jsonl ourselves; third-party mods are reference only when asked.

## Decisions
1. **Claude stays in its terminal; the chat is a second view.** Content comes from the session's jsonl, input goes to the terminal with `hc send`. Herdr-chat's model (its own headless `claude -p`) is out: it can't show existing sessions.
2. **The chat is a client-side view of a pane** (requests 15, 17, 18): any pane can be shown as terminal or chat independently; splits, focus, zoom, headers and the server stay unaware. The mod API can't do it, so it is added to herdr-app itself (open source): a pane may be drawn by a mod instead of its terminal, the choice saved client-side like zoom. The layout-stack prototype is dropped.
3. **Mermaid without a browser**: rendered to SVG by a Node library and shown as an image.
4. **Clicked file refs open in the editor** (Sublime via `smart-subl`, with `:line`).
5. Repo `~/projects/my-herdr`; third-party mods kept under `ref/`, not in git.
6. **The jsonl is watched, not polled** (folder watch on the session's folder).
7. **Terminal by default**: a pane shows chat only after it is switched.
8. **Experiments never touch the user's window**: a herdr-app nobody sees (own compositor, D-Bus, core and home, `test-env.sh`) or a test tab opened without focus; no visible second instance. Its window is never active, so keyboard focus is checked by herdr-app's own tests.
9. **A Chat | Terminal switch at the top right** of the pane's header shows the state in both views.
10. **The draft moves with the view** (request 19): only one of the chat input and Claude's prompt holds it. Entering chat reads Claude's prompt box and cursor off the screen and empties the prompt; leaving pastes the draft back and moves the cursor to its place. Leaving therefore goes through the chat (its key and the header switch), not straight to herdr-app.

## Stages
1. **Chat ↔ terminal with input** — a pane's chat lists its terminal's Claude session, sends with Enter; Ctrl+Shift+Space flips both ways; the input/terminal holds the keyboard after flips and tab switches.
   Check: in the app, flip both ways by key; type right away after each flip and after a tab round-trip; a message sent from the chat appears in the terminal and the chat.
2. **Rendering** — markdown with links; mermaid blocks as diagrams; pasted and read images inline; file refs clickable.
   Check: a session with a link, a mermaid block, a pasted image and a `path:line` ref renders each, and clicking the ref opens the file at the line.
3. **Same content as the terminal** — nothing the terminal shows is missing from the chat (cf. request 7).
   Check: compare the last turns of one session in both views.
4. **Draft and cursor survive the flip** — a multi-line draft with the cursor mid-text goes chat → terminal → chat unchanged.
   Check: in the test env, a draft typed in Claude's prompt shows in the chat input with the cursor in place, and comes back to the prompt once, cursor in place.

## Open questions
- Q1. Permission prompts and questions: answer them in the terminal (flip) or show them in the chat?
- Q2. Tool calls: how much to show — one folded line per run, each call, or nothing?
- Q3. Text between tool calls that the TUI shows as a summary (`thinking` blocks): show in the chat?
