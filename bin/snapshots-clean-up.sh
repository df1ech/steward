#!/bin/sh
# Runs on the Proxmox host (the target with fallback.kind = "proxmox-snapshot") via `ssh <host> sh -s [YYYYMMDD] < this-script`,
# daily (units to copy: deploy/examples/snapshot-clean-up/). Only touches snapshots named
# steward-YYYYMMDD-HHMM[SS[-xxxx]]: removed if older than 7 days, and per guest never more than the newest 3.
# Optional argument: the date that counts as "today" (for the test). Exit 1 when a removal or the date fails, so that
# systemd sees it (#634).
KEEP_DAYS=7; MAX=3
cutoff=$(date -d "${1:-today} -$KEEP_DAYS days" +%Y%m%d) || { echo "ERROR invalid date"; exit 2; }
failed=0
for c in pct qm; do
  for id in $($c list 2>/dev/null | awk 'NR>1 {print $1}'); do
    all=$($c listsnapshot "$id" 2>/dev/null | grep -o 'steward-[0-9]\{8\}-[0-9]\{4,6\}\(-[0-9a-f]\{4\}\)\?' | sort -u)
    [ -n "$all" ] || continue
    surplus=$(echo "$all" | head -n -$MAX)
    for s in $all; do
      d=$(echo "$s" | cut -c9-16)
      if [ "$d" -lt "$cutoff" ] || echo "$surplus" | grep -qx "$s"; then
        if $c delsnapshot "$id" "$s" >/dev/null 2>&1; then echo "REMOVED $c $id $s"; else echo "ERROR $c $id $s"; failed=1; fi
      fi
    done
  done
done
echo "DONE cutoff=$cutoff"
exit $failed
