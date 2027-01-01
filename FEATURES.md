# Requirements: Claude's pane as a chat


Collected from the user's own words across the sessions that built it (Dec 6–18, 2026), the later word winning
where they changed their mind; `plan/user-requests.md` keeps the earliest verbatim. The goal: work in the chat
mostly, the terminal as a backup; **as good as the terminal everywhere, better where a GUI can be (images, prose)**.
Tales in `tales/` check what can run headless; **[t]** needs a real terminal and herdr behind it.
Each section names where it lives: herdr-app itself, or a mod in `mods/`. Numbers stay as first given, for tales to cite.

## A chat is a way to see a pane (herdr-app, `mods/chat-pane`)

1. A pane is shown as its terminal or as a chat; nothing else changes. No extra panes, no stack: splits, tabs,
   workspaces and moves work as for any pane, each pane independently. **[t]**
2. Ctrl-Shift-Space switches the focused pane between the two. New panes and tabs open as terminals. **[t]**
3. Only a pane running Claude, Codex or Antigravity can be a chat; when it exits (two Ctrl-D too), the pane goes back to the terminal.
4. The pane's header shows `<session title> - claude`, then the folder and the branch, and the chat/terminal state
   on the right, dropped when there is no room for it. The window is titled by the session in focus, for the panel
   and for what logs the time spent. **[t]**
5. Keys the chat doesn't use itself go to Herdr as in a terminal pane (Alt+Shift+Up/Down, Alt+1…). **[t]**
6. The view a pane was in is remembered.

## Showing the session (`mods/chat`)

7. Claude's session as it is, with a normal font: markdown rendered, links work, file references and `file://` addresses open the file in
   the editor (`path:line` spans, relative links, `.nut` and other files included); a bare name or a path from some
   folder of the project is found as smart-open finds it, through the project's Sublime folders. Sound, video, pdf and
   other files that are no text open in their default app. A path may have `~` anywhere in it. **[t]**
   A stray closing fence (```bash nested in ```markdown, both closed) doesn't turn the rest into code.
   Code or paragraphs pasted after a typed "> " stay one quote: code as one block, paragraphs up to the double
   blank line after the paste.
8. Mermaid diagrams are drawn, with nothing to install.
9. The person's messages read as in ChatGPT: a bubble on the right; line breaks and `>` quotes as typed, also while
   the message is still queued. Each shows once: sent while Claude works, with an image or not, or after a command Claude keeps no record of.
51. Up on the first line of the input takes the queued messages back into it, all of them, one per line, as in Claude's
    prompt: above what is typed there, a long one in full, images and files still in place. With nothing queued Up
    only moves the cursor.
10. A message shows its pasted images as the input did: thumbnails above the text, and each `[Image N]` in it a chip
    like the input's token: a rounded pill, padded the same on all sides, never broken across lines.
    An image dropped from a file goes by its file name instead of "Image N", after a restart too.
46. A file path in a message, dropped or typed, is a chip with the file name that opens the file, and the file shows
    over the text: an image as its thumbnail, any other as a sheet with its extension. An image too wide for the message is
    shrunk to it, in its own shape. A message naming more than
    eight files is a pasted log and stays as it is, as do code and things like `/api/users`.
11. Tool calls show as tool calls, one line: `⚙ Read, Grep ×2`; an image a tool read shows under it at once, as in
    Claude, its room the right one before it is loaded, and goes from there when an answer names its file (12),
    once out of sight, so nothing read moves. **[t]**
12. Images in Claude's answer show after the paragraph naming them, a file read several times as last read, small and in one row of same-height thumbnails
    (about three to a row, then wrapping), spaced, with a margin before and after, from the first draw. None is
    stretched over 100%, as in the viewer; the others in the row keep their size.
    A sound file named by its path, a link or a `file://` address has a player there, as in a browser: a button, the time and
    a slider, of several with their names. One plays at a time, through a switch to the terminal and back too. **[t]**
13. A click on an image opens it in the viewer (below); closing it leaves the chat where it was.
14. `!cmd` shows as the person's message and its output as a block, syntax-colored when the command tells the
    format (`cat Makefile`, a `#!` line, `git diff`).
15. A message sent from the chat shows at once, dimmed, where Claude will take it in (the terminal's order), until
    it lands; `Working…` shows while Claude works, also after a switch. The first one of a session does too. **[t]**
16. Messages Claude's background agents exchange are not shown; every edit of the main session is.
    What another session sent isn't the person's: a grey bubble on the left with its tab's name, else its title,
    and "Next" counts it apart. It doesn't move the reader. **[t]**
    An error (no answer from the API, a limit reached) is red with a ⚠, and a turn stopped is a quiet line of its own,
    not a message of the person. **[t]**

## Edits (`mods/chat`, herdr-app's editor)

17. As in Claude's terminal: header `Update(path) +N -M`, `Write(path)` and its line count, files a shell command
    changed; file line numbers; red and green lines in the terminal's dark colors, changed words a step brighter.
    The header's file opens at the extract's first line on a click, looking as the rest of the header.
18. Code is always on a dark block, in either theme, using the whole width; syntax-colored by the file, or by a guess
    when a block names no language, or one with no grammar here (squirrel), and reads as code; a selection on it
    keeps the text readable.
19. Long lines wrap; the block is as tall as its lines and never scrolls inside: the wheel over it scrolls the chat.
20. Folded as the terminal does; the `… +N lines` line opens the rest, highlighted too, without a flicker, and a
    second click folds it back, the reader staying where they were.
21. Edit text is selectable like any text (it is an editor's text, with its colors), and never looks worse for it.

## Selection and keyboard (`mods/chat`)

22. As in the terminal: anything selected goes to the clipboard as it is made, in prose and in edits alike.
23. The input keeps the keyboard through any selection or click, so typing, Ctrl-V and Ctrl-C work right after;
    Shift+Insert, Ctrl+Insert and Shift+Delete paste, copy and cut there as in any Linux app;
    Ctrl+Shift+V, which voice input presses, pastes there too, not into Claude.
24. Shift+Enter and Alt+Enter break the line, shown at once. **[t]** for sending.
25. Esc interrupts Claude, and the message Claude puts back in its prompt comes into the input, before what is
    typed there, so the next one sent doesn't join it. A long one, folded there to `[Pasted text #4 +3 lines]`, comes
    whole; a paste this chat doesn't know stays in Claude's prompt. **[t]** Ctrl-C copies the input's selection and never
    interrupts. Ctrl-C twice, or Ctrl-D twice on an empty input, closes the session, and the pane shows the
    terminal at once; the first press shows "Press Ctrl-C again to close the session" over the chat.
26. A pasted image goes into the text where the cursor was, as a chip with its thumbnail above; deleting the chip
    takes the thumbnail away; sent, it shows without being fetched again. **[t]** for pasting and sending.
45. Files dropped anywhere on the chat go into the text where the cursor was, each a chip with the file name and its
    thumbnail or sheet above. Claude gets the path: an image's becomes its image, any other stays text.
27. Claude's dialogs (permissions, `/model` with Left/Right for effort, its questions) show as cards on their own
    tinted panel, the question standing out from the chat: Up/Down cycle, Enter picks; keys go to the dialog.
    The card tells what is to be run and what for, the whole command even when it is taller than the terminal, and
    when Claude is to refuse by itself. A dialog not understood shows as it is: Claude never waits in silence. **[t]**
28. What is typed in the input, cursor included, survives a switch, a mod reload and a restart, shown at once:
    never empty for a moment after a switch back.
    A message sent waits, pale, as long as it takes to reach Claude, a restart included, and goes once, never into
    Claude's detailed transcript, which has no prompt: the chat leaves it first. Only Up takes it back (51), over what
    is typed since, which stays, cursor included. **[t]**
41. The input box has the same padding above and below its text, with images over the text or without.
29. Claude's draft comes into the input on switching to the chat, cursor included, and goes back on leaving; Claude's
    own prompt is never touched otherwise, and its faint hints never become text. **[t]**

## Scrolling and showing again (`mods/chat`, herdr-app)

30. Opens at the end of the chat, at once. New rows never move what is read, even at the end: a "↓ Next" badge
    over the input says they came, and how many of one's own messages, of those still waiting and of Claude's final
    answers begin below; a click on it scrolls through a page down. A message waiting below always shows it. **[t]**
    After a message of one's own sent at the end its answer is followed until the message reaches the top, and again
    whenever the reader comes back to the end with it on screen; a restart or an update of the chat meanwhile changes
    nothing in that, nor do rows come over the message while it waits for its turn. Never with it out of view.
    Scrolled up, sending a message moves nothing. **[t]**
    Scrolling up, one's own message above what is read shows at the top in one line, as in Claude. It comes in as if
    it stood right above the view, by as much as is scrolled up, and goes out the same way down; a click goes to it. **[t]**
31. Touchpad scrolling has momentum that a tap stops, as in a browser.
32. PgUp, PgDn and Ctrl-End (as in Claude) page and go to the end, Ctrl-Home to the very first message. A page is
    seen going by. **[t]**
33. A chat never jumps or reflows visibly and keeps its place: switching to the terminal and back, to another tab
    or workspace and back, closing the image viewer, a mod reload, new rows, paging. Showing it again is as
    instant as the terminal. **[t]** for switches.
    Only the reader moves it, or a message of one's own sent at the end, followed to the top (30), also after a restart. **[t]**
    Claude stopping and going on moves nothing either: "Working…" has its room at the end always. **[t]**
    As a followed answer comes, a message still waiting under it and "Working…" stay where they are in every frame. **[t]**
    About to be replaced by a newer mod, it says "Updating…" over the input. **[t]**
34. Zooming the window or narrowing the pane reflows without lag; in the same frame a chat at the end stays at the
    end, and one scrolled up keeps what is at its top there; bubbles take the new width both ways.
35. The place is remembered from both the top and the bottom across restarts, so the height is known up front and
    the chat fills in from the end without flicker.
    Opened on a busy machine, it is at its place all the same, and goes on showing what comes. **[t]**
60. A session is read from one place on every device: opened on the phone it is where the desktop's reader stopped, and
    the other way round a chat on screen stays still and offers "Go on from the phone". Only a person's own scrolling
    sets the place, not a chat that follows its answer.

## Reading and speed (`mods/chat`)

36. The transcript is watched, not polled; a session on another machine (`hc` on another host) works the same way,
    with one command waiting there for all the chats, however many are open. **[t]**
37. Follows `/clear`, a resumed session and a restarted Claude. **[t]**
38. A new session, or a failure, never blinks: what is on screen stays until there is something new.
39. Typing stays instant: nothing heavy runs on the main thread, only new rows are drawn, rows above never redraw,
    and only what can be on screen is drawn; Claude's screen is read only while the chat is shown and Claude waits
    on a dialog.
40. No "Entity has been released" or other error banners, ever.

43. While Claude waits on a dialog, the input is hidden and the keyboard is the dialog's: text typed then would
    vanish. Only on the dialog's "Type something…" option it shows, and Enter sends its text into that option. The
    input comes back with what it held. **[t]** (`mods/chat`)

44. A slash command opening a message is a chip too, in the bubble and in the input, where one inside the message is as well. Typing `/` at any
    place of the message lists, over the chat without moving it, the agent's
    commands (its own, skills, custom ones, the project's), each with its aliases
    and what it does, as Claude Code itself lists them; matched from the start of a name, an alias or a word in one; Tab takes the first and
    leaves the rest of the message as it is. Ready for other
    agents than Claude (Codex) to bring their own list. (`mods/chat`)
47. Settings, a gear at the input's right end, level with its first line, as far from the side as from the top and bottom: for Claude's edits, new files, files changed by commands, and any of them
    outside the project folder (the terser of the two wins): the diff, only its header line (`show` opens one), or nothing.
    One choice for all chats, kept over restarts, applied at once with what is read left in place. Hidden diffs leave
    no gap, and the tool lines around them join into one. All show by default. It stays open while choosing; Esc or a click outside closes it.
    Images Claude read and mentioned in no answer show or hide the same way; those mentioned, and the person's own, always show.
    (`mods/chat`)
48. Ctrl+F finds in the whole session, however long, from the end up: each Enter goes to the next match above, Shift+Enter to the next below, past
    the first or the last one it starts from the other end. Opened again, it goes on with the same words from the same place. Any case, words apart by Markdown marks too, also in diffs (a folded one unfolds). All matches are lit, the
    current one brighter, a third of the way down the chat. Esc closes it and leaves the chat there. **[t]** (`mods/chat`)
49. Scrolling reaches the first message of any session: rows come as one nears an end of those drawn, and what is read stays put. **[t]** (`mods/chat`)
50. A scrollbar at the right edge, always there when the chat is longer than the view, tells where in the whole session one is, not only
    in the rows drawn. Dragged, or pressed beside its thumb, it goes there. **[t]** (`mods/chat`)

## Codex (`mods/chat/codex.js`)

52. Codex's pane is a chat too, on this machine or another, its terminal staying as it is: what is sent, stopped or
    answered in one shows in the other. The chat joins the app server `codex-pane` starts with each Codex.
    - A message sent while it works joins the turn, as in its terminal; Esc stops the turn.
    - Its questions and permissions are cards; one press never answers two.
    - `/new`, `/resume` and the like in the terminal take the chat along.
    - A command that opens a menu goes to the terminal, which shows at once.
    - What only the terminal can answer, or a Codex with no server, shows as a card with a button to the terminal.

## Antigravity (`mods/chat/agy.js`)

58. Antigravity's pane is a chat too, on this machine or another, started in any way: read from its journal, answered
    and written to through its terminal. **[t]**
    - Its questions and permissions are cards, with "Write-in..." taking a text and `[ ]` marked by a click.
    - `/clear`, `/resume` and the like in the terminal take the chat along.
    - A command goes to the terminal, which shows at once; a skill or a prompt of its own (`/plan`) is a message.
59. A chat with nothing to show tells why: "Loading…" with a spinner, "No messages yet", or what went wrong. **[t]**

## The image viewer (`mods/chat-image`)

42. Over the whole app, the image at 100% (a pixel of it is a pixel of the screen), or smaller to fit the window; the
    scale shows beside the count unless it is 100%. `1` is 100%, `0` goes back to how it opened. Right-click has a menu: Copy image (Ctrl+C; as PNG, whatever it is),
    Save as… (Ctrl+S), Copy path.  Left/Right step through all the chat's images (not only the last
    answer's), +/- and a pinch or Ctrl+scroll zoom around the pointer, which stays where it points.

## Going to a session (`mods/sessions`)

52. Ctrl+P lists Claude's sessions in groups, each with its name: Open, Closed, Open outside Herdr, the last used on top
    of each, on this computer and on the connected ones. A match in the title or the folder goes before one in the last message. Typing finds them by title, the name given to the tab, last message, folder and machine, all words in any order.
53. From three letters on it also finds what was said, by the person or Claude, not in a tool's output, and shows
    the words around. These come last in their groups. The first row is the one chosen, till the arrows go to another. **[t]**
    All that is found shows at once, as fast as one types, of other machines too: the list never grows by parts. **[t]**
54. Enter or a click goes to an open one, and resumes a closed one in a new tab of its project's space, on its machine;
    a project with no space gets one. One open outside Herdr is told to be so, never started twice.
55. Runs by programs (`claude -p`) are not listed. The list is there at once, of other machines and after a restart
    too, and a machine out of reach is named.

## The row of tabs (herdr-app, its `sheet-tabs`)

56. Tabs shrink to share the row, the active one too, down to a few letters of the name, and only then the row
    scrolls. The full name is in the tooltip. **[t]**
57. A double click on a tab renames it, and never closes it, though it grows once chosen and its cross may come
    under the pointer. **[t]**

## On the phone (`mobile/`, mods for a build of herdr-mobile of our own)

61. A Claude terminal opens as its chat: Markdown with its text selectable, diffs as on the desktop, images, Claude's
    questions answered by a tap, the terminal a tap away. Only the end of a session is read to open it, however long it is.
62. The input grows with its text, takes pictures from the gallery, the camera and the clipboard, and keeps a draft
    with them until it is sent. A picture reaches Claude as one pasted in its terminal does.
