#!/bin/bash
# bin/ssh-keys-per-target.sh: own ssh key per target for the steward user, instead of a copy of root's key.
# Run as the OS user steward. Never prints private key material, only public halves and fingerprints.
#   ssh-keys-per-target.sh list                      targets, key files present, which file Steward's code would use
#   ssh-keys-per-target.sh generate <id>[_<purpose>]… new ed25519 key without passphrase, 0600, show the public half
#                                                    and the suggested authorized_keys line (from= this machine)
#   ssh-keys-per-target.sh config                    print a suggested ~/.ssh/config block (writes nothing)
# <id>: a target id from Steward's config that has an ssh_user (lib/ssh-identity.js KEY_IDS); optional purpose key,
# e.g. <id>_backup. Env: STEWARD_SSH_DIR (overrides paths.ssh_dir), STEWARD_FROM_IP (default: first address of `hostname -I`), NODE.
# Generating a key changes nothing elsewhere: until the public half is in the target's authorized_keys, that target
# refuses the new key and Steward's code (which then uses it) fails for that target; so generate per target right
# before installing it, or set the file aside until then.
set -euo pipefail
umask 077
APP=$(cd "$(dirname "$0")/.." && pwd)
NODE=${NODE:-node}
PURPOSES="fallback backup local"
die() { echo "ssh-keys-per-target: $*" >&2; exit 1; }
[ "$(id -u)" != 0 ] || [ -n "${STEWARD_SSH_DIR:-}" ] || die "run as the steward user, not root (or set STEWARD_SSH_DIR)"
js() { "$NODE" --input-type=module -e "import * as I from '$APP/lib/ssh-identity.js'; $1"; }
DIR=$(js 'console.log(I.sshDir())')
IDS=$(js 'console.log(Object.values(I.KEY_IDS).join(" "))')
# A target id may itself contain "_": the whole name first, else the part before the last "_" plus a purpose.
known() { case " $IDS " in *" $1 "*) return 0;; esac; return 1; }
valid() { known "$1" && return 0
  [[ $1 == *_* ]] && known "${1%_*}" || return 1
  case " $PURPOSES " in *" ${1##*_} "*) return 0;; esac; return 1; }

cmd=${1:-list}; [ $# -gt 0 ] && shift
case $cmd in
list)
  echo "ssh dir: $DIR"
  for f in "$DIR"/id_*; do [ -f "$f" ] && [ "${f%.pub}" = "$f" ] || continue
    printf '  %-34s %s %s\n' "${f##*/}" "$(stat -c %a "$f")" "$(ssh-keygen -lf "$f" 2>/dev/null | awk '{print $1, $2, $NF}')"; done
  echo "use per target (fallback = ssh's own choice: ~/.ssh/config, then the default key):"
  js 'for (const t of I.targets()) for (const p of ["", ...t.purposes]) { const k = I.identity(t.ips[0] || t.id, p);
    console.log(`  ${(t.id + (p ? "/" + p : "")).padEnd(22)} ${k ? k.file + "  (" + k.from + ")" : "fallback"}`); }'
  ;;
generate)
  [ $# -gt 0 ] || die "usage: generate <id>[_<purpose>]…  (ids: $IDS; purposes: $PURPOSES)"
  FROM=${STEWARD_FROM_IP:-$(hostname -I 2>/dev/null | awk '{print $1}')}
  [[ $FROM =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "cannot determine this machine's IP; set STEWARD_FROM_IP"
  install -d -m 0700 "$DIR"
  for name in "$@"; do
    valid "$name" || die "unknown target/purpose: $name (ids: $IDS; purposes: $PURPOSES)"
    f="$DIR/id_ed25519_$name"
    [ ! -e "$f" ] && [ ! -e "$f.pub" ] || die "$f already exists: not overwritten"
    ssh-keygen -q -t ed25519 -N '' -C "steward-$name@$(hostname -s)" -f "$f" </dev/null
    chmod 0600 "$f"; chmod 0644 "$f.pub"
    echo "== $name: $f ($(stat -c %a "$f"))"
    echo "   fingerprint: $(ssh-keygen -lf "$f.pub" | awk '{print $1, $2}')"
    echo "   public half:"; echo "   $(cat "$f.pub")"
    echo "   suggested authorized_keys line on the target:"
    echo "   from=\"$FROM\",no-agent-forwarding,no-X11-forwarding $(cat "$f.pub")"
  done
  ;;
config)
  echo "# Suggested ~/.ssh/config block for Steward. Not written; review and install it yourself."
  echo "# Only the per-target key: ssh adds config IdentityFile entries to -i, so an old key listed here would also be"
  echo "# offered by Steward's own calls. Install it after the targets accept the new keys."
  js 'for (const t of I.targets()) { console.log(`\nHost ${[...t.ips, ...t.names].join(" ")}`);
    console.log(`  IdentityFile ~/.ssh/id_ed25519_${t.id}\n  IdentitiesOnly yes`); }'
  ;;
*) sed -n '2,12p' "$0"; exit 2;;
esac
