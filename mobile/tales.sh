#!/bin/bash
# Checks the phone's chat with no phone: tales.sh [vitest args]. Needs ~/projects/herdr-mobile with its packages installed.
cd "$(dirname "$(realpath "$0")")/../../herdr-mobile" && node scripts/build-mod-files.mjs && exec pnpm exec vitest run --globals --root "$OLDPWD" "$@"
