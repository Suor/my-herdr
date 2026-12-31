#!/bin/bash
# Puts a tried copy of the chat in place of the live one: install.sh <its main.js>. Open chats say "Updating…" meanwhile.
set -e
new=$(realpath "${1:?main.js}"); cd "$(dirname "$(realpath "$0")")"
herdr-app check "$(dirname "$new")" | tail -1
flag=${HERDR_APP_HOME:-~/.config/herdr-app}/cache/chat/updating
trap 'rm -f "$flag"' EXIT
touch "$flag"; sleep 3
cp "$(dirname "$new")"/{*.svg,codex.js,agy.js,core.js} mods/chat/
cp "$new" mods/chat/main.js.new && mv mods/chat/main.js.new mods/chat/main.js
sleep 3
