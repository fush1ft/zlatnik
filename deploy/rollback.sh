#!/usr/bin/env bash
# Roll back Ski Monitor on node1 to the backup recorded in /home/admin/backups/zlatnik.last (user admin, sudo -n).
#
# Order (the live site stays untouched until a complete restore exists next to it):
#   1. guards: recorded backup exists, is a directory, has index.html, is outside the webroot
#   2. cp -a backup -> /var/www/html/.zlatnik.restore-$TS (temp dir next to live, same filesystem)
#   3. check the temp dir has index.html; otherwise stop, live untouched
#   4. two renames on the same filesystem (atomic): live -> /var/www/html/.zlatnik.swap-$TS, temp -> live
#      check live has index.html; otherwise rename back, live untouched
#   5. move the swapped-out v2 from the sibling .zlatnik.swap-$TS to /home/admin/backups/zlatnik.failed-$TS.
#      If /home and /var/www/html are on different filesystems this mv is a copy+delete, but live is already restored.
#   6. only now remove the zlatnik cron line.
# Nothing is deleted by this script.
set -euo pipefail
LAST=/home/admin/backups/zlatnik.last
BACKUPS=/home/admin/backups
WEBROOT=/var/www/html
LIVE=$WEBROOT/zlatnik

die() { echo "FAIL: $*, nothing changed" >&2; exit 1; }

# move a leftover temp dir out of the webroot into backups (nothing is deleted)
leftover_out() {
  [ -e "$1" ] || return 0
  if sudo -n mv "$1" "$BACKUPS/zlatnik.restore-broken-$TS"; then
    echo "leftover temp dir moved to $BACKUPS/zlatnik.restore-broken-$TS" >&2
  else
    echo "WARNING: leftover temp dir $1 is still in the webroot, move it to $BACKUPS by hand" >&2
  fi
}

# 1) guards
[ -s "$LAST" ] || die "$LAST not found or empty"
B=$(tr -d '\r' < "$LAST" | sed -e 's/[[:space:]]*$//')
[ -n "$B" ] || die "$LAST is empty"
[ -d "$B" ] || die "backup missing: $B"
[ -f "$B/index.html" ] || die "backup has no index.html: $B"
case "$B" in "$WEBROOT"/*) die "backup is inside the webroot: $B";; esac

TS=$(date +%Y%m%d-%H%M%S)-$$   # seconds + pid: unique even for two runs in the same second
RESTORE=$WEBROOT/.zlatnik.restore-$TS
SWAP=$WEBROOT/.zlatnik.swap-$TS
FAILED=$BACKUPS/zlatnik.failed-$TS
if [ -e "$RESTORE" ] || [ -e "$SWAP" ]; then die "temp path already exists ($RESTORE or $SWAP)"; fi

# 2) restore into a temp dir next to live
if ! sudo -n cp -a "$B" "$RESTORE"; then
  echo "FAIL: copying backup to $RESTORE failed, live untouched" >&2
  leftover_out "$RESTORE"
  exit 1
fi

# 3) the temp dir must be a complete site
if ! sudo -n test -f "$RESTORE/index.html"; then
  echo "FAIL: restored copy has no index.html, live untouched" >&2
  leftover_out "$RESTORE"
  exit 1
fi

# 4) swap with two renames, both inside $WEBROOT (same filesystem -> atomic)
had_live=0
if [ -e "$LIVE" ]; then
  if ! sudo -n mv "$LIVE" "$SWAP"; then
    echo "FAIL: could not move live $LIVE aside to $SWAP; if $LIVE is missing put it back with: sudo mv $SWAP $LIVE" >&2
    leftover_out "$RESTORE"
    exit 1
  fi
  had_live=1
fi
if ! sudo -n mv "$RESTORE" "$LIVE"; then
  echo "FAIL: could not move $RESTORE to $LIVE" >&2
  if [ "$had_live" = 1 ] && [ ! -e "$LIVE" ]; then sudo -n mv "$SWAP" "$LIVE" && echo "live put back from $SWAP" >&2; fi
  leftover_out "$RESTORE"
  exit 1
fi
if ! sudo -n test -f "$LIVE/index.html"; then
  echo "FAIL: live has no index.html after swap, putting the previous version back" >&2
  sudo -n mv "$LIVE" "$RESTORE" || true
  if [ "$had_live" = 1 ] && [ ! -e "$LIVE" ]; then sudo -n mv "$SWAP" "$LIVE" || true; fi
  leftover_out "$RESTORE"
  exit 1
fi
echo "restored $B -> $LIVE"

# 5) move the replaced v2 out of the webroot
if [ "$had_live" = 1 ]; then
  if sudo -n mv "$SWAP" "$FAILED"; then
    echo "replaced version kept in $FAILED"
  else
    echo "WARNING: could not move $SWAP to $FAILED; it is still in the webroot, move it by hand" >&2
  fi
fi

# 6) remove the zlatnik cron line (idempotent, other lines kept; no crontab -r)
current=$(crontab -l 2>/dev/null || true)
kept=$(printf '%s\n' "$current" | grep -vF '/var/www/html/zlatnik/fetch.php' | grep -vF 'cd /var/www/html/zlatnik && /usr/bin/php fetch.php' | sed -e '/^$/d' || true)
if [ "$kept" != "$(printf '%s\n' "$current" | sed -e '/^$/d')" ]; then
  if [ -n "$kept" ]; then
    printf '%s\n' "$kept" | crontab -
  else
    # the crontab held only the zlatnik line(s): rewrite it as a comment, so no "crontab -" with empty input clears anything
    printf '# zlatnik fetcher removed by rollback.sh, no other cron lines were present\n' | crontab -
  fi
fi
n=$(crontab -l 2>/dev/null | grep -cE '(/var/www/html/zlatnik/fetch\.php|cd /var/www/html/zlatnik && /usr/bin/php fetch\.php)' || true)
echo "zlatnik cron lines left: $n"
