#!/usr/bin/env bash
# Roll back Ski Monitor on node1 to the backup recorded in /home/admin/backups/zlatnik.last (user admin, sudo -n).
# Order: check backup -> remove cron line -> move v2 aside (hidden dot dir) -> copy backup back. Nothing is deleted.
set -euo pipefail
LAST=/home/admin/backups/zlatnik.last
LIVE=/var/www/html/zlatnik

[ -s "$LAST" ] || { echo "FAIL: $LAST not found or empty, nothing changed"; exit 1; }
B=$(cat "$LAST")
[ -d "$B" ] || { echo "FAIL: backup missing: $B, nothing changed"; exit 1; }
case "$B" in /var/www/html/*) echo "FAIL: backup is inside the webroot: $B, nothing changed"; exit 1;; esac

TS=$(date +%Y%m%d-%H%M%S)-$$   # seconds + pid: unique even for two runs in the same second

# 1) remove the cron line (idempotent; keeps every other line, also when there is no crontab)
current=$(crontab -l 2>/dev/null || true)
kept=$(printf '%s\n' "$current" | grep -vF '/var/www/html/zlatnik/fetch.php' | grep -vF 'cd /var/www/html/zlatnik && /usr/bin/php fetch.php' || true)
if [ "$kept" != "$current" ]; then
  # If only the zlatnik line was there, kept is empty: replace the crontab with an empty one via an empty pipe (no crontab -r).
  if [ -n "$kept" ]; then printf '%s\n' "$kept" | crontab -; else printf "" | crontab -; fi
fi
n=$(crontab -l 2>/dev/null | grep -cE '(/var/www/html/zlatnik/fetch\.php|cd /var/www/html/zlatnik && /usr/bin/php fetch\.php)' || true)
echo "zlatnik cron lines left: $n"

# 2) swap: move v2 aside, then restore the backup (cp -a keeps owner, modes and setgid)
if [ -e "$LIVE" ]; then
  sudo -n mv "$LIVE" "/var/www/html/.zlatnik.failed-$TS"
fi
sudo -n cp -a "$B" "$LIVE"
echo "restored $B -> $LIVE (failed version kept in /var/www/html/.zlatnik.failed-$TS)"
