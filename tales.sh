#!/bin/bash
# Runs the tales headless on p1: tales.sh [--mod <dir>] [pytest args]. See CLAUDE.md.
set -e
here=$(dirname "$(realpath "$0")")
mod=$here/mods/chat
if [ "$1" = --mod ]; then mod=$(realpath "$2"); shift 2; fi
remote=.cache/herdr-tales
ssh suor "mkdir -p $remote/look"
rsync -a --delete ~/.config/herdr-app/settings.json ~/.config/herdr-app/themes "suor:$remote/look/"
rsync -a --delete "$mod/" "suor:$remote/mod/"
rsync -a --delete --exclude __pycache__ "$here/tales/" "suor:$remote/tales/"
ssh suor "cd ~/$remote/tales && TALES_MOD=~/$remote/mod TALES_LOOK=~/$remote/look python3 -m pytest --basetemp=$HOME/$remote/tmp $(printf '%q ' "$@")"
