#!/bin/bash
# Install the example tools as root-owned copies (not symlinks: the account that runs them must not be able to
# change code that root might run).
#   sudo ./install.sh tools|gemini|all [--dry-run]
set -euo pipefail
src=$(dirname "$(readlink -f "$0")")
prefix=/usr/local; dry=0; part=''
for a in "$@"; do
  case "$a" in
    tools|gemini|all) part=$a ;;
    --dry-run) dry=1 ;;
    *) echo "usage: $0 tools|gemini|all [--dry-run]" >&2; exit 2 ;;
  esac
done
[ -n "$part" ] || { echo "usage: $0 tools|gemini|all [--dry-run]" >&2; exit 2; }
[ "$dry" -eq 1 ] || [ "$(id -u)" -eq 0 ] || { echo "run as root (or use --dry-run)" >&2; exit 1; }
run() { if [ "$dry" -eq 1 ]; then echo "would: $*"; else "$@"; fi; }
put() { # <mode> <target dir> <file>...
  local mode=$1 dir=$2 f; shift 2
  run install -d -m 755 "$dir"
  for f in "$@"; do run install -m "$mode" -o root -g root "$f" "$dir/$(basename "$f")"; done
}
if [ "$part" != gemini ]; then
  put 755 "$prefix/bin" "$src"/tools/bin/*
  put 644 "$prefix/lib/homelab-tools" "$src"/tools/lib/*.sh
fi
if [ "$part" != tools ]; then
  put 755 "$prefix/bin" "$src"/gemini/bin/*
  put 755 "$prefix/libexec" "$src"/gemini/libexec/*
  put 644 "$prefix/share/homelab-tools" "$src"/gemini/share/*
  echo "not installed: sudoers and config files, see gemini/README.md"
fi
