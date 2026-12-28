#!/bin/bash
# Runs the tales headless: tales.sh [--mod <dir>] [pytest args]. See CLAUDE.md.
set -e
here=$(dirname "$(realpath "$0")")
. "$here/on.sh"
mod=$here/mods/chat
if [ "$1" = --mod ]; then mod=$(realpath "$2"); shift 2; fi
remote=.cache/herdr-tales
on "mkdir -p $remote/look && { [ -x $remote/venv/bin/python ] || { python3 -m venv --system-site-packages $remote/venv && $remote/venv/bin/pip install -q pytest-xdist; }; }"
rsync -a --delete ~/.config/herdr-app/settings.json ~/.config/herdr-app/themes "$(at $remote/look/)"
rsync -a --delete "$mod/" "$(at $remote/mod/)"
# A copy's own viewer beside it goes with it.
viewer=$(dirname "$mod")/chat-image; [ -d "$viewer" ] || viewer=$here/mods/chat-image
rsync -a --delete "$viewer/" "$(at $remote/viewer/)"
sessions=$(dirname "$mod")/sessions; [ -d "$sessions" ] || sessions=$here/mods/sessions
rsync -a --delete "$sessions/" "$(at $remote/sessions/)"
rsync -a --delete --exclude __pycache__ "$here/tales/" "$(at $remote/tales/)"
on "cd $remote/tales && TALES_MOD=\$HOME/$remote/mod TALES_VIEWER=\$HOME/$remote/viewer TALES_LOOK=\$HOME/$remote/look ../venv/bin/python -m pytest -n 8 --basetemp=\$HOME/$remote/tmp $(printf '%q ' "$@")"
