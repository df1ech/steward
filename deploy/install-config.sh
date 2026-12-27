#!/bin/sh
# deploy/install-config.sh (run as root): creates /etc/steward with the right owners and modes and copies the example
# files only where the target file is missing. Idempotent: existing files are never overwritten; only modes and owners
# of the folders are set again. Check the result with `steward config check`.
#   install-config.sh [--dry-run] [--dir /etc/steward] [--user steward]
set -eu
DIR=/etc/steward
SU=steward
DRY=
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    --dir) DIR=$2; shift ;;
    --user) SU=$2; shift ;;
    *) echo "usage: install-config.sh [--dry-run] [--dir /etc/steward] [--user steward]" >&2; exit 2 ;;
  esac
  shift
done
SRC=$(cd "$(dirname "$0")/config" && pwd)
[ "$(id -u)" = 0 ] || [ -n "$DRY" ] || { echo "install-config: run as root (or --dry-run)" >&2; exit 1; }
getent group "$SU" >/dev/null || { echo "install-config: group $SU does not exist" >&2; exit 1; }
run() { if [ -n "$DRY" ]; then echo "would run: $*"; else "$@"; fi; }

# Folders: steward reads the config (group), only root writes it. Credentials (systemd LoadCredential=): the folder
# is 0710 so steward can tell "present" (EACCES) from "missing" (ENOENT) without listing or reading it.
run install -d -o root -g "$SU" -m 0750 "$DIR" "$DIR/conf.d" "$DIR/instructions.d"
run install -d -o root -g "$SU" -m 0710 "$DIR/credentials"
for f in steward targets; do
  if [ -e "$DIR/$f.toml" ]; then echo "kept $DIR/$f.toml (exists)"
  else
    run install -o root -g "$SU" -m 0640 "$SRC/$f.example.toml" "$DIR/$f.toml"
    [ -n "$DRY" ] || echo "created $DIR/$f.toml from the example: edit it"
  fi
done
echo "done${DRY:+ (dry run)}: next \`steward config check\`"
