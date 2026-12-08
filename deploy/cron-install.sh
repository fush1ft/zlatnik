#!/usr/bin/env bash
# Install the Ski Monitor cron line for the CURRENT user (admin on node1). Idempotent: running it twice leaves one line.
# Removes only earlier zlatnik fetcher lines (new form "/var/www/html/zlatnik/fetch.php", old form "cd /var/www/html/zlatnik && /usr/bin/php fetch.php").
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
line=$(grep -E '^\*/30 ' "$here/crontab.txt")
[ -n "$line" ] || { echo "FAIL: no */30 line in $here/crontab.txt"; exit 1; }

current=$(crontab -l 2>/dev/null || true)
kept=$(printf '%s\n' "$current" | grep -vF '/var/www/html/zlatnik/fetch.php' | grep -vF 'cd /var/www/html/zlatnik && /usr/bin/php fetch.php' || true)
{ [ -z "$kept" ] || printf '%s\n' "$kept"; printf '%s\n' "$line"; } | crontab -

n=$(crontab -l 2>/dev/null | grep -E '(/var/www/html/zlatnik/fetch\.php|cd /var/www/html/zlatnik && /usr/bin/php fetch\.php)' | grep -vcE '^[[:space:]]*#' || true)
if [ "$n" = "1" ]; then echo "OK: exactly 1 zlatnik cron line for user $(id -un)"; else echo "FAIL: $n zlatnik cron lines for user $(id -un)"; exit 1; fi
