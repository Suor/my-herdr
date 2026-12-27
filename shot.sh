#!/bin/bash
# Draws a mod headless, with no window: shot.sh <out.png> [props-json] [WxH] [ms] [mod-dir] [do-json]
# mod-dir is a local folder, so a working copy can be tried without the live mod reloading in the person's window.
# A "transcript" path in props is a local file: it goes where the shot is drawn first. do-json acts on the mod before the shot
# (see `mods::shot` in herdr-app) and the clipboard it leaves is printed.
set -e
. "$(dirname "$(realpath "$0")")/on.sh"
out=${1:?out.png}; props=${2:-null}; size=${3:-900x900}; ms=${4:-3000}; mod=${5:-$(dirname "$0")/mods/chat}; act=${6:-[]}
remote=.cache/herdr-shot
on "mkdir -p $remote"
there=$(on 'echo $HOME')
# The person's settings and themes, so it draws as their window does.
rsync -a --delete ~/.config/herdr-app/settings.json ~/.config/herdr-app/themes "$(at $remote/home/)"
rsync -a --delete "$mod/" "$(at $remote/mod/)"
file=$(python3 -c 'import json,sys; p=json.loads(sys.argv[1]); print((p or {}).get("transcript",""))' "$props")
if [ -n "$file" ]; then
  scp -q "$file" "$(at $remote/in.jsonl)"
  props=$(python3 -c 'import json,sys; p=json.loads(sys.argv[1]); p["transcript"]=sys.argv[2]; print(json.dumps(p))' "$props" "$there/$remote/in.jsonl")
fi
# The harness takes one step a line: wait, the acts, then the shot.
steps=$(python3 -c 'import json,sys; [print(json.dumps(s)) for s in [["wait", int(sys.argv[1])], *json.loads(sys.argv[2]), ["shot", sys.argv[3]]]]' "$ms" "$act" "$there/$remote/out.png")
echo "$steps" | on "cd ~/projects/herdr-app && home=\$(mktemp -d -p ~/$remote) && cp -r ~/$remote/home/. \$home/ && mkdir -p \$home/mods && ln -s ~/projects/herdr-app/defaults/mods/workspace-chrome \$home/mods/ && \
  HERDR_APP_HOME=\$home HERDR_SHOT_MOD=\$HOME/$remote/mod HERDR_SHOT_PROPS='$props' HERDR_SHOT_SIZE=$size \
  cargo test -q --release --bin herdr-app mods::shot -- --ignored --nocapture 2>&1 | grep -E '^@@|panicked|error|FAILED' -A5; rm -rf \$home"
scp -q "$(at $remote/out.png)" "$out"
