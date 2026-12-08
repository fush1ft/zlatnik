#!/usr/bin/env bash
# Roll back Ski Monitor on node1 to the backup recorded in /home/admin/backups/zlatnik.last (user admin, sudo -n).
#
# All staging lives OUTSIDE the webroot, in /home/admin/backups. On node1 /var/www/html and /home/admin/backups are on
# the same filesystem, so the renames between them are atomic. Nothing named .zlatnik.* is ever created in /var/www/html.
#
# Order:
#   1. guards: recorded backup exists, is a directory, has index.html, is outside the webroot;
#      /var/www/html and /home/admin/backups are on the same filesystem (stat -c %d)
#   2. cp -a backup -> RESTORE=/home/admin/backups/zlatnik.restore-$TS
#   3. check RESTORE has index.html; otherwise stop, live untouched
#   4. two renames: live -> SWAP=/home/admin/backups/zlatnik.failed-$TS, then RESTORE -> live
#      if the second fails, SWAP -> live (live put back)
#   5. check: live has index.html
#   6. only after a fully clean swap: remove the zlatnik cron line.
# Every failure exits non-zero and leaves the cron line in place. Nothing is deleted by this script.
set -euo pipefail
LAST=/home/admin/backups/zlatnik.last
BACKUPS=/home/admin/backups
WEBROOT=/var/www/html
LIVE=$WEBROOT/zlatnik

die() { echo "FAIL: $*, nothing changed" >&2; exit 1; }
fail() { echo "FAIL: $*; the cron line was NOT removed" >&2; exit 1; }

# 1) guards
[ -s "$LAST" ] || die "$LAST not found or empty"
B=$(tr -d '\r' < "$LAST" | sed -e 's/[[:space:]]*$//')
[ -n "$B" ] || die "$LAST is empty"
[ -d "$B" ] || die "backup missing: $B"
[ -f "$B/index.html" ] || die "backup has no index.html: $B"
case "$B" in "$WEBROOT"/*) die "backup is inside the webroot: $B";; esac
[ -d "$BACKUPS" ] || die "$BACKUPS missing"
[ -d "$WEBROOT" ] || die "$WEBROOT missing"
fs_web=$(stat -c %d "$WEBROOT")
fs_bak=$(stat -c %d "$BACKUPS")
[ "$fs_web" = "$fs_bak" ] || die "$WEBROOT and $BACKUPS are on different filesystems, renames would not be atomic"

webdots=$(sudo -n find "$WEBROOT" -mindepth 1 -maxdepth 1 -name '.zlatnik.*' -print 2>/dev/null | sort | tr '\n' ' ' || true)
[ -z "$webdots" ] || die "unexpected .zlatnik.* in the webroot (move it to $BACKUPS by hand before the rollback): $webdots"

TS=${TS:-$(date +%Y%m%d-%H%M%S)-$$}   # seconds + pid: unique even for two runs in the same second; may be preset
RESTORE=$BACKUPS/zlatnik.restore-$TS
SWAP=$BACKUPS/zlatnik.failed-$TS
if [ -e "$RESTORE" ] || [ -e "$SWAP" ]; then die "target path already exists ($RESTORE or $SWAP)"; fi

# 2) restore into a temp dir in backups (outside the webroot)
if ! sudo -n cp -a "$B" "$RESTORE"; then
  fail "copying backup to $RESTORE failed, live untouched"
fi

# 3) the restore dir must be a complete site
if ! sudo -n test -f "$RESTORE/index.html"; then
  fail "restored copy $RESTORE has no index.html, live untouched"
fi

# 4) swap with two renames (same filesystem -> atomic)
had_live=0
if [ -e "$LIVE" ]; then
  if ! sudo -n mv "$LIVE" "$SWAP"; then
    if [ -e "$LIVE" ]; then
      fail "could not move live $LIVE aside to $SWAP; live is still in place"
    fi
    fail "could not move live $LIVE aside to $SWAP and $LIVE is missing; put it back with: sudo -n mv $SWAP $LIVE"
  fi
  had_live=1
fi
if ! sudo -n mv "$RESTORE" "$LIVE"; then
  echo "FAIL: could not move $RESTORE to $LIVE" >&2
  if [ "$had_live" = 1 ] && [ ! -e "$LIVE" ]; then
    if sudo -n mv "$SWAP" "$LIVE"; then echo "live put back from $SWAP" >&2; else echo "ERROR: could not put live back; run: sudo -n mv $SWAP $LIVE" >&2; fi
  fi
  if [ ! -e "$LIVE" ]; then echo "ERROR: $LIVE is missing. Recovery: see deploy/DEPLOY.md, section 9 (RESTORE=$RESTORE, SWAP=$SWAP)" >&2; fi
  fail "swap did not complete (RESTORE=$RESTORE, SWAP=$SWAP)"
fi

# 5) the swap must be fully clean
if ! sudo -n test -f "$LIVE/index.html"; then
  echo "FAIL: live has no index.html after swap, putting the previous version back" >&2
  sudo -n mv "$LIVE" "$RESTORE" || true
  if [ "$had_live" = 1 ] && [ ! -e "$LIVE" ]; then sudo -n mv "$SWAP" "$LIVE" || true; fi
  fail "live is not a complete site (RESTORE=$RESTORE, SWAP=$SWAP)"
fi
left=$(sudo -n find "$BACKUPS" -mindepth 1 -maxdepth 1 -name 'zlatnik.restore-*' -print 2>/dev/null || true)
if [ -n "$left" ]; then
  echo "NOTE: restore dir(s) in $BACKUPS left from an earlier failed or killed rollback (harmless, outside the webroot): $(printf '%s' "$left" | tr '\n' ' ')" >&2
fi
echo "restored $B -> $LIVE"
if [ "$had_live" = 1 ]; then echo "replaced version kept in $SWAP"; fi

# 6) only now remove the zlatnik cron line (idempotent, other lines kept; no crontab -r)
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
