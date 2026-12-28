#!/bin/sh
# Runs on the Proxmox host (the target with fallback.kind = "proxmox-snapshot") via
# `ssh <host> sh -s [<today> [<days> [<max>]]] < this-script`,
# daily (units to copy: deploy/examples/snapshot-clean-up/). Only touches snapshots named
# steward-YYYYMMDD-HHMM[SS[-xxxx]]: removed if older than <days> (1-90, default 7), and per guest never more than the newest <max>
# (1-20, default 3). <today> = the date that counts as today (YYYYMMDD, for the test; default "today"). Exit 1 when a removal or the date fails, so that
# systemd sees it (#634).
KEEP_DAYS=${2:-7}; MAX=${3:-3}
number() { case $1 in ''|*[!0-9]*|0*|????*) return 1;; esac; [ "$1" -le "$2" ]; }
number "$KEEP_DAYS" 90 && number "$MAX" 20 || { echo "ERROR invalid number of days (1-90) or snapshots (1-20)"; exit 2; }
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
