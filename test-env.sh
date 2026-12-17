#!/bin/sh
# A herdr-app nobody sees, for experiments: its own compositor (virtual output), D-Bus,
# herdr-core session, XDG dirs and app home, so nothing reaches the person's screen or core.
#   ./test-env.sh [herdr-app binary]      then drive it with ./test-env.sh run <herdr-app args>
set -eu
T=$(cd "$(dirname "$0")" && pwd)/test-env
export HERDR_APP_HOME="$T/home" HC_SESSION=herdr-test
export XDG_STATE_HOME="$T/xdg/state" XDG_DATA_HOME="$T/xdg/data" XDG_CACHE_HOME="$T/xdg/cache"

if [ "${1:-}" = run ]; then
    shift
    exec "$( [ -x "$T/bin/herdr-app" ] && echo "$T/bin/herdr-app" || echo herdr-app)" "$@"
fi

BIN=${1:-herdr-app}
mkdir -p "$HERDR_APP_HOME" "$XDG_STATE_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
exec dbus-run-session -- sh -c '
    kwin_wayland --virtual --socket herdr-test --width 1600 --height 1000 &
    while [ ! -S "$XDG_RUNTIME_DIR/herdr-test" ]; do sleep 0.2; done
    WAYLAND_DISPLAY=herdr-test DISPLAY= "$0"
    kill $!' "$BIN"
