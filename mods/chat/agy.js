// Antigravity's CLI: its journal as the records Claude would write, its dialogs and commands.

// Which journal the agy process `$1` is at: it holds its conversation's lock. A new one has none until its first message.
export const JOURNAL = `d=$HOME/.gemini/antigravity-cli
id=$(ls -l /proc/$1/fd 2>/dev/null | sed -n 's|.*/presence/\\(.*\\)\\.lock$|\\1|p' | tail -1)
f=$d/brain/$id/.system_generated/logs/transcript_full.jsonl
[ ! -f "$f" ] || echo "$f"`;

// Goes into the transcript's reader: `agy` gives a journal line's records, and is told of each line before too,
// as a result names its call only by the step number.
export const AGY_RECORDS = `
import difflib, mimetypes, re, urllib.parse
calls = {}
TOOLS = {"read_file": "Read", "run_command": "Shell", "search_web": "Web search", "invoke_subagent": "Agent"}
def picture(path):
    media = mimetypes.guess_type(path)[0] or ""
    if not media.startswith("image/"): return None
    try:
        with open(path, "rb") as p: data = base64.b64encode(p.read(1 << 18)).decode()
    except OSError: return None
    return {"type": "image", "source": kept({"media_type": media, "data": data}, [0, path])}
def hunks(path, edits, told):
    try:
        with open(path, errors="replace", newline="") as p: text = p.read(4 << 20)
    except OSError: text = ""
    out, added = [], 0
    for old, new in edits:
        a, b = old.splitlines(), new.splitlines()
        at = text.find(new) if new else -1
        # Later edits may have taken the text away: the lines are then shown with no numbers.
        line = text.count("\\n", 0, at) + 1 - added if at >= 0 else None
        if told and len(edits) == 1: line, added = int(told[1]), 0
        for group in difflib.SequenceMatcher(None, a, b, False).get_grouped_opcodes(3):
            lines = []
            for tag, i, i2, j, j2 in group:
                if tag == "equal": lines += [" " + s for s in a[i:i2]]
                else: lines += ["-" + s for s in a[i:i2]] + ["+" + s for s in b[j:j2]]
            out.append({"oldStart": line and line + group[0][1], "newStart": line and line + added + group[0][3], "lines": lines})
        added += len(b) - len(a)
    return out
def agy(o, told):
    t, step, text = o.get("type"), o.get("step_index"), o.get("content") or ""
    said = lambda who, content, **more: {"type": who, "message": {"content": content}, **more}
    media = lambda: [p for p in (picture(urllib.parse.unquote(m.get("uri", "").removeprefix("file://"))) for m in o.get("media") or []) if p]
    if t == "PLANNER_RESPONSE":
        content = [{"type": k, k: v.strip()} for k, v in (("thinking", o.get("thinking") or ""), ("text", text)) if v.strip()]
        for k, c in enumerate(o.get("tool_calls") or []):
            name, args = c.get("name") or "", c.get("args") or {}
            calls[step + 1 + k] = name, args
            if name not in ("edit_file", "write_file"):
                content.append({"type": "tool_use", "id": str(step + 1 + k), "name": TOOLS.get(name) or name.replace("_", " ").capitalize(), "input": {"file_path": args.get("Path")}})
        return [said("assistant", content)] + ([] if o.get("tool_calls") else [{"type": "system", "subtype": "turn_duration"}])
    if not told: return []
    if t == "USER_INPUT":
        m = re.search("<USER_REQUEST>\\n?(.*)\\n?</USER_REQUEST>", text, re.S)
        pics = []
        def chip(m):
            p = picture(m[1])
            if p: pics.append(p)
            return "[Image #%d]" % len(pics) if p else m[0]
        text = re.sub(r"@(/\\S+\\.(?:png|jpe?g|gif|webp))(?!\\S)", chip, m[1] if m else text)
        return [said("user", [{"type": "text", "text": text}] + pics + media())]
    if t != "GENERIC" or o.get("status") != "DONE": return []
    name, args = calls.get(step) or ("", {})
    path = args.get("Path")
    if name == "write_file": return [said("user", [], toolUseResult={"filePath": path, "structuredPatch": [], "type": "create", "content": args.get("Content")})]
    if name == "edit_file":
        edits = [(e.get("Target") or "", e.get("Replacement") or "") for e in args.get("Edits") or [args]]
        return [said("user", [], toolUseResult={"filePath": path, "structuredPatch": hunks(path, edits, re.search(r"starting at line (\\d+)", text)), "type": "update"})]
    shown = media()
    return [said("user", [{"type": "tool_result", "tool_use_id": str(step), "content": shown}])] if shown else []
`;

const command = (l) => { const [, names, description] = l.match(/^(\S+) (.*)$/), [name, ...aliases] = names.split(","); return { name, aliases, description }; };

export const AGY_COMMANDS = `add-dir Add a directory to the workspace
agents Inspect subagents and list custom agents
artifact View and review artifacts
btw Ask a side question without interrupting the current task
changelog Show release notes and changes
clear,new Clear conversation and start a new one
compact Compact the conversation now
config,settings Open settings panel
context Visualize current context usage
copy Copy the last response to the clipboard
credits Show remaining credits and purchase link
detach Detach from the shared CLI server, leaving active sessions running
diff View uncommitted changes and per-turn diffs
effort Set the reasoning effort
exit,quit Exit the CLI
feedback Submit feedback to improve the agent
fork,branch Create a branch of the current conversation at this point
help Show available commands and keybindings
hooks Manage hook configurations for tool events
keybindings Set custom keybindings
logout Log out
mcp Manage MCP servers
model Set a model, or run a single prompt on another model
open Open a file or view opened or edited files
permissions Manage tool permissions
plugin Manage plugins
projects Create and edit projects
record Dictate a prompt using your microphone
remote-control Turn on remote control for this session
rename Rename the current conversation
resume,switch Browse and resume past conversations
rewind,undo Rewind conversation to a previous message
skills List available skills
statusline Toggle the statusline
tasks View background tasks
theme Select or customize the color scheme
thinking Toggle streaming the model's full thinking
title Toggle custom terminal window title
upgrade Show your plan and open the page to upgrade it
usage,quota View model quota usage
voice Dictate a prompt or talk with the agent by voice`.split("\n").map(command);

// What becomes a message, unlike the commands above: its own prompts, and skills by their files.
const PROMPTS = `boost Invoke the Boost multi-agent orchestrator for complex tasks
browser Invoke a browser agent for web tasks
goal Run until the specified goal is completely finished
learn Reflect on recent work to capture reusable skills or rules
plan Plan carefully before executing a task
schedule Run an instruction on a recurring schedule or as a one-time timer
teamwork Invoke a team of agents to tackle large projects`.split("\n").map((l) => ({ ...command(l), prompt: true }));
export const AGY_SKILLS = {
  ask: `cd "$1" 2>/dev/null; for f in .agents/skills/*/SKILL.md "$HOME"/.gemini/config/skills/*/SKILL.md; do
[ -f "$f" ] && printf '%s\\t%s\\n' "$(basename "$(dirname "$f")")" "$(sed -n 's/^description: *//p' "$f" | head -1)"; done; true`,
  read: (out) => {
    const skills = out.split("\n").filter(Boolean).map((l) => { const [name, description] = l.split("\t"); return { name, description, prompt: true }; });
    return [...skills, ...PROMPTS.filter((p) => !skills.some((s) => s.name === p.name))];
  },
};

// Its dialog on the last lines of the screen, as a card.
export function agyAsk(texts) {
  let end = texts.findLastIndex((s) => s.trim());
  // Its status line, the mode and the model at the right.
  if (/^(esc to|\? for) |^\s{8,}\S.* · /.test(texts[end])) end--;
  const top = texts.findLastIndex((s, i) => i < end && (/^─{8,}$/.test(s) || /^Accessing workspace:/.test(s)));
  const lines = texts.slice(top + 1, end + 1), about = [], options = [], tail = [];
  let current = 0;
  const numbered = lines.some((s) => /^(> |  )\d+\. /.test(s)), first = numbered ? -1 : lines.findIndex((s) => /^> \S/.test(s));
  const option = (s, i) => numbered ? s.match(/^(> |  )(\d+\.) (.*)$/) : first >= 0 && i >= first && !tail.length && s.trim() ? [s, s.slice(0, 2), "", s.slice(2)] : null;
  lines.forEach((s, i) => {
    const m = option(s, i);
    if (m) { if (m[1] === "> ") current = options.length; options.push({ num: m[2], label: m[3], more: [] }); }
    else if (!options.length) about.push(s);
    else if (/^\s{5,}\S/.test(s) && !tail.length) options.at(-1).label += ` ${s.trim()}`;
    // Even an empty line ends the options with no numbers.
    else tail.push(s.trim());
  });
  const text = about.join("\n").trim(), base = { title: null, about: "", body: null, cut: false, notes: "", question: "", more: "", options, current, tail: tail.filter(Boolean), blocks: null };
  // Nothing to choose from: it is shown as it is, to be answered by keys or in the terminal.
  if (!options.length) return { ...base, tail: [], raw: text };
  const paras = text.split(/\n\s*\n/), question = paras.pop().split("\n").map((s) => s.trim()).join(" ");
  const body = paras.join("\n\n").replace(/^Requesting permission for:\n/, "").replace(/^ {1,3}/gm, "");
  return { ...base, title: /^─/.test(texts[top]) ? texts[top - 1]?.trim() || null : null, body: body || null, question: question.replace(/^Question 1\/1: /, "") };
}
