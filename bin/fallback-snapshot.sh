#!/bin/sh
# Runs on the Proxmox host (the target with fallback.kind = "proxmox-snapshot") via
# `ssh <host> sh -s <id> <name> [<keep> [<max-percent>]] < this-script` (fallback.snapshots_keep and fallback.storage_max_percent).
# Makes snapshot <name> (steward-YYYYMMDD-HHMMSS-xxxx) of guest <id>, but only if the storage supports snapshots and is not full.
# Keeps at most <keep> steward-*-snapshots per guest (the oldest go first, after the new one exists). Output: the last line is
# OK/NONE/ERROR; before it REMOVED or WARNING per old snapshot.
id=$1; name=$2; MAX=${3:-3}; MAXFULL=${4:-85}
case $id in ''|*[!0-9]*) echo "ERROR invalid guest number"; exit 2;; esac
case $MAX in *[!0-9]*|0*) echo "ERROR invalid number of snapshots to keep"; exit 2;; esac
case $MAXFULL in *[!0-9]*|0*) echo "ERROR invalid storage limit"; exit 2;; esac
# The whole string is checked (a case glob on the start alone let `steward-1;rm` through to the shell commands below).
case $name in *[!A-Za-z0-9_-]*) echo "ERROR invalid name"; exit 2;; esac
case $name in steward-[0-9]*) ;; *) echo "ERROR invalid name"; exit 2;; esac
if pct config "$id" >/dev/null 2>&1; then c=pct; t=lxc; s=CT
elif qm config "$id" >/dev/null 2>&1; then c=qm; t=qemu; s=VM
else echo "ERROR guest $id does not exist"; exit 3; fi
N=$(hostname)
pvesh get "/nodes/$N/$t/$id/feature" --feature snapshot --output-format json 2>/dev/null | grep -q '"hasFeature":1' \
  || { echo "NONE the storage of $s $id cannot make snapshots"; exit 4; }
for sid in $($c config "$id" | grep -E '^(rootfs|mp[0-9]+|scsi[0-9]+|virtio[0-9]+|sata[0-9]+|ide[0-9]+|efidisk0|tpmstate0):' | grep -v 'media=cdrom' | sed -E 's/^[^:]+: ([^:,]+):.*/\1/' | sort -u); do
  p=$(pvesm status --storage "$sid" 2>/dev/null | awk 'NR==2 {gsub("%","",$7); printf "%d", $7}')
  [ -n "$p" ] && [ "$p" -gt "$MAXFULL" ] && { echo "NONE storage $sid is ${p}% full (limit ${MAXFULL}%)"; exit 4; }
done
if $c listsnapshot "$id" 2>/dev/null | grep -qw "$name"; then echo "OK $c $id $name (already existed)"; exit 0; fi
# Make the new restore point first, only then remove the oldest ones: a failed snapshot never costs an old one (#634).
$c snapshot "$id" "$name" --description "Steward: rollback point for an action" >/dev/null 2>&1 || { echo "ERROR $c snapshot $id $name failed"; exit 5; }
old=$($c listsnapshot "$id" 2>/dev/null | grep -o 'steward-[0-9]\{8\}-[0-9]\{4,6\}\(-[0-9a-f]\{4\}\)\?' | sort -u | head -n -$MAX)
for o in $old; do
  [ "$o" = "$name" ] && continue
  if $c delsnapshot "$id" "$o" >/dev/null 2>&1; then echo "REMOVED $o"; else echo "WARNING could not remove $o"; fi
done
echo "OK $c $id $name"
