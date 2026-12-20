# Where tales and shots run: HOST from local.sh (not tracked) is a machine to ssh to, else this one.
[ -f "$(dirname "${BASH_SOURCE[0]}")/local.sh" ] && . "$(dirname "${BASH_SOURCE[0]}")/local.sh"
# Runs a command line there, from its home.
on() { if [ -n "$HOST" ]; then ssh "$HOST" "$1"; else (cd ~ && bash -c "$1"); fi; }
# A path under its home, as rsync and scp take it.
at() { if [ -n "$HOST" ]; then echo "$HOST:$1"; else echo "$HOME/$1"; fi; }
