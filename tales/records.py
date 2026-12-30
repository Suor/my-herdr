"""Claude Code transcript records, the few kinds the chat reads, for tales to write as a session would."""
import base64
import io
import itertools

from PIL import Image

_ids = itertools.count(1)


def user(text):
    return [{"type": "user", "message": {"role": "user", "content": text}}]


def user_with_image(text, file):
    data = base64.b64encode(file.read_bytes()).decode()
    return [{"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text},
             {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": data}}]}}]


def queued(text, file=None):
    """Sent while Claude works: recorded as it is taken in."""
    prompt = user_with_image(text, file)[0]["message"]["content"] if file else text
    return [{"type": "attachment", "attachment": {"type": "queued_command", "prompt": prompt, "origin": {"kind": "human"}}}]


def queue(operation, *texts):
    """Claude's queue as it tells of it: "enqueue" a message, "popAll" as Up takes them back."""
    return [{"type": "queue-operation", "operation": operation, "content": t} for t in texts]


def say(text):
    return [{"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}]


def error(text):
    return [{**r, "isApiErrorMessage": True} for r in say(text)]


def stopped(what=""):
    """Esc pressed: recorded as if the person said it."""
    return [{"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": f"[Request interrupted by user{what}]"}]}}]


def think(text):
    return [{"type": "assistant", "message": {"content": [{"type": "thinking", "thinking": text}]}}]


def tools(*names):
    return [{"type": "assistant", "message": {"content": [{"type": "tool_use", "id": f"tu{next(_ids)}", "name": n, "input": {}} for n in names]}}]


def read_image(path, color, size=(400, 300), format="PNG"):
    """An image file Claude read, and got as it was then."""
    out, tid = io.BytesIO(), f"tu{next(_ids)}"
    Image.new("RGB", size, color).save(out, format)
    source = {"type": "base64", "media_type": f"image/{format.lower()}", "data": base64.b64encode(out.getvalue()).decode()}
    return [{"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": "Read", "input": {"file_path": path}}]}},
            {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": [{"type": "image", "source": source}]}]}}]


def edit(path, lines, old_start=1, new_start=None):
    """`lines` as in a unified diff: " kept", "-removed", "+added"."""
    tid = f"tu{next(_ids)}"
    hunk = {"oldStart": old_start, "newStart": new_start or old_start, "lines": lines,
            "oldLines": sum(l[0] in " -" for l in lines), "newLines": sum(l[0] in " +" for l in lines)}
    return [
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": "Edit", "input": {"file_path": path}}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]},
         "toolUseResult": {"filePath": path, "structuredPatch": [hunk], "type": "update"}},
    ]


def write(path, content):
    tid = f"tu{next(_ids)}"
    return [
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": "Write", "input": {"file_path": path}}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]},
         "toolUseResult": {"filePath": path, "structuredPatch": [], "type": "create", "content": content}},
    ]


def bash(cmd, out):
    return user(f"<bash-input>{cmd}</bash-input>") + user(f"<bash-stdout>{out}</bash-stdout><bash-stderr></bash-stderr>")


def done():
    return [{"type": "system", "subtype": "turn_duration"}]


def session(*parts):
    return [r for p in parts for r in p]
