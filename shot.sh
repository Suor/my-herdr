#!/bin/bash
# Draws a mod headless on p1, with no window: shot.sh <out.png> [props-json] [WxH] [ms] [mod]
# A "transcript" path in props is a local file: it goes to p1 first.
set -e
out=${1:?out.png}; props=${2:-null}; size=${3:-900x900}; ms=${4:-3000}; mod=${5:-chat}
remote=.cache/herdr-shot
ssh suor "mkdir -p $remote"
# The person's settings and themes, so it draws as their window does.
rsync -a --delete ~/.config/herdr-app/settings.json ~/.config/herdr-app/themes "suor:$remote/home/"
file=$(python3 -c 'import json,sys; p=json.loads(sys.argv[1]); print((p or {}).get("transcript",""))' "$props")
if [ -n "$file" ]; then
  scp -q "$file" "suor:$remote/in.jsonl"
  props=$(python3 -c 'import json,sys; p=json.loads(sys.argv[1]); p["transcript"]=sys.argv[2]; print(json.dumps(p))' "$props" "/home/suor/$remote/in.jsonl")
fi
ssh suor "cd ~/projects/herdr-app && home=\$(mktemp -d) && cp -r ~/$remote/home/. \$home/ && \
  HERDR_APP_HOME=\$home HERDR_SHOT_MOD=\$HOME/projects/my-herdr/mods/$mod HERDR_SHOT_PROPS='$props' HERDR_SHOT_SIZE=$size \
  HERDR_SHOT_MS=$ms HERDR_SHOT_OUT=\$HOME/$remote/out.png cargo test -q --release --bin herdr-app mods::shot -- --ignored 2>&1 | grep -E 'panicked|error|FAILED' -A5; \
  rm -rf \$home"
scp -q "suor:$remote/out.png" "$out"
