# Deploy: Ski Monitor v2 on node1

Nothing here has been run on node1. Every step needs František's yes and a Checker pass first.

- Server: `ssh admin@node1`. The app is served from `/var/www/html/zlatnik/` at https://fushift.fun/zlatnik/.
- Run every step as the user **admin**, never with `sudo crontab`. Use `sudo -n` only for the file operations shown with it.
- The shared theme files `/var/www/html/css/fushift-theme.css` and `/var/www/html/js/fushift-theme.js` already exist and are not changed.
- **Requirements:** PHP 8.1+ CLI with the `curl`, `dom`, `mbstring` and `json` extensions. node1 has `/usr/bin/php` with all four.
- No API keys and no `.env`. The old Gemini-based `api.php` is retired.
- This document never deletes a directory. The only removals are four retired files in step 2 and a temporary staging copy.

Files in `deploy/`:

| File | Purpose |
|---|---|
| `crontab.txt` | the one cron line |
| `cron-install.sh` | installs the cron line idempotently and checks there is exactly one |
| `post-deploy-check.sh` | checks the page (200), `fetch.php` over the web (403) and that `data.json` is fresh |
| `rollback.sh` | restores the recorded backup, staging in `/home/admin/backups` and swapping with two renames; the cron line is removed only after a fully clean swap |

## 1. Back up the current app (outside the webroot)

The backup goes to `/home/admin/backups/`, not under `/var/www/html/`. Old copies inside the webroot are served publicly on node1. The backup path is recorded in `/home/admin/backups/zlatnik.last`, so the rollback finds it even from a new ssh session.

```bash
ssh admin@node1
set -euo pipefail
TS=$(date +%Y%m%d-%H%M%S)
B=/home/admin/backups/zlatnik.bak-$TS
mkdir -p /home/admin/backups
chmod 750 /home/admin/backups
sudo -n cp -a /var/www/html/zlatnik "$B"
[ -f "$B/index.html" ] || { echo "FAIL: backup incomplete: $B"; exit 1; }
echo "$B" > /home/admin/backups/zlatnik.last
cat /home/admin/backups/zlatnik.last          # must print /home/admin/backups/zlatnik.bak-<timestamp>
ls -la "$B" /var/www/html/zlatnik             # same files, owner and modes
```

Copy the deploy scripts **outside the webroot**, so the rollback and the checks never depend on `/var/www/html/zlatnik/deploy/` and nothing from `deploy/` is served publicly:

```bash
# on the box, from the checkout of the merged branch
rsync -a deploy/ admin@node1:/home/admin/backups/zlatnik-deploy/
# on node1
ls -l /home/admin/backups/zlatnik-deploy/     # DEPLOY.md, cron-install.sh, crontab.txt, post-deploy-check.sh, rollback.sh
```

## 2. Copy the files (runtime only, no tests or tools)

Run this on the box, from a checkout of the merged branch. Only runtime files are sent: `deploy/`, tests, tools and docs are not included, so nothing from `deploy/` reaches the webroot.

```bash
rsync -av --delete \
  --include='/index.html' --include='/fetch.php' \
  --include='/assets/***' --include='/vendor/***' \
  --include='/data/' --include='/data/resorts.json' \
  --exclude='*' \
  ./ admin@node1:/tmp/zlatnik-v2/
```

Then on node1:

```bash
sudo -n rsync -a /tmp/zlatnik-v2/ /var/www/html/zlatnik/
# retire the old backend (the step-1 backup keeps a copy)
sudo -n rm -f /var/www/html/zlatnik/api.php /var/www/html/zlatnik/script.js /var/www/html/zlatnik/style.css /var/www/html/zlatnik/status.json
# the staging copy /tmp/zlatnik-v2 is left in place (nothing is deleted)
```

## 3. Permissions

The cron job runs as `admin` and writes `data/data.json`. The web server only reads it.

```bash
sudo -n chown -R admin:www-data /var/www/html/zlatnik
sudo -n find /var/www/html/zlatnik -type d -exec chmod 755 {} +
sudo -n find /var/www/html/zlatnik -type f -exec chmod 644 {} +
sudo -n find /var/www/html/zlatnik -maxdepth 1 -name 'deploy'   # must print nothing: deploy/ is not shipped
```

`fetch.php` refuses to run over HTTP and returns 403 (CLI guard on its first line), so it can stay in the web root. Step 6 checks this after the deploy.

## 4. First run by hand

```bash
mkdir -p /home/admin/logs
cd /var/www/html/zlatnik && /usr/bin/php fetch.php       # about 2 min: the daily bus lookup paces ~64 requests
ls -la data/data.json                                    # -rw-r--r-- admin, about 100 kB
```

## 5. Install the cron job (user admin, idempotent)

```bash
bash /home/admin/backups/zlatnik-deploy/cron-install.sh
```

The script removes any earlier zlatnik fetcher line and then adds the line from `deploy/crontab.txt`:

```
*/30 * * * * /usr/bin/php /var/www/html/zlatnik/fetch.php --quiet >> /home/admin/logs/zlatnik-fetch.log 2>&1
```

It finishes with `OK: exactly 1 zlatnik cron line for user admin`, or exits 1. Running it twice still leaves one line. Equivalent by hand:

```bash
# drops earlier zlatnik fetcher lines in both forms (new "/var/www/html/zlatnik/fetch.php", old "cd /var/www/html/zlatnik && /usr/bin/php fetch.php")
D=/home/admin/backups/zlatnik-deploy
( crontab -l 2>/dev/null | grep -vF '/var/www/html/zlatnik/fetch.php' | grep -vF 'cd /var/www/html/zlatnik && /usr/bin/php fetch.php'; grep -E '^\*/30 ' "$D/crontab.txt" ) | crontab -
crontab -l | grep -cE '(/var/www/html/zlatnik/fetch\.php|cd /var/www/html/zlatnik && /usr/bin/php fetch\.php)'     # must be 1
```

With `--quiet`, the log only gets errors: a failed source, or a run that kept the old data.

## 6. Post-deploy check

```bash
bash /home/admin/backups/zlatnik-deploy/post-deploy-check.sh
```

It checks three things and ends with `POST-DEPLOY OK` or `POST-DEPLOY FAILED` (exit 1):

- `curl -sI https://fushift.fun/zlatnik/` returns **200**.
- `curl -sI https://fushift.fun/zlatnik/fetch.php` returns **403**. Anything else means the CLI guard did not apply: roll back (step 8) or add the optional nginx rule (step 7).
- `https://fushift.fun/zlatnik/data/data.json` returns 200 and its `generatedAt` is at most 60 minutes old (`MAX_AGE_MIN=60`).

Then open https://fushift.fun/zlatnik/ and check three things: the recommendation, a list of 40 resorts, and an "Aktualizováno HH:MM" time that is current.

## 7. OPTIONAL: nginx rule for fetch.php (defense in depth)

Skip this step unless František wants it. The CLI guard already returns 403. It changes the nginx config for the whole fushift.fun site, so it needs its own yes.

Add this inside the `server { ... }` block of `/etc/nginx/sites-enabled/fushift.fun`:

```nginx
location = /zlatnik/fetch.php { deny all; }
```

Then test the config and reload only if the test passes:

```bash
sudo -n nginx -t && sudo -n systemctl reload nginx
curl -sI https://fushift.fun/zlatnik/fetch.php | head -1     # 403
curl -sI https://fushift.fun/ | head -1                      # 200, the rest of the site still works
```

To undo it, remove that one line and run `sudo -n nginx -t && sudo -n systemctl reload nginx` again.

## 8. Rollback

The deploy scripts are already outside the webroot, in `/home/admin/backups/zlatnik-deploy/` (step 1). For a rollback:

```bash
bash /home/admin/backups/zlatnik-deploy/rollback.sh
```

What `rollback.sh` does, in this order:

```bash
# 1) guards: stop BEFORE changing anything
[ -s /home/admin/backups/zlatnik.last ] || exit 1
B=$(cat /home/admin/backups/zlatnik.last)       # trailing whitespace / CR stripped
[ -d "$B" ] || exit 1                          # backup missing
[ -f "$B/index.html" ] || exit 1               # backup incomplete
case "$B" in /var/www/html/*) exit 1;; esac    # backup inside the webroot
# /var/www/html and /home/admin/backups must be on the same filesystem
[ "$(stat -c %d /var/www/html)" = "$(stat -c %d /home/admin/backups)" ] || exit 1
# no leftover .zlatnik.* (from an older rollback version) in the webroot

# 2) restore into a temp dir in backups, OUTSIDE the webroot; live untouched
sudo -n cp -a "$B" /home/admin/backups/zlatnik.restore-$TS

# 3) the restore dir must be a complete site
sudo -n test -f /home/admin/backups/zlatnik.restore-$TS/index.html || exit 1

# 4) swap with two renames (same filesystem, atomic)
sudo -n mv /var/www/html/zlatnik /home/admin/backups/zlatnik.failed-$TS
sudo -n mv /home/admin/backups/zlatnik.restore-$TS /var/www/html/zlatnik
#    if the second rename fails, the script renames zlatnik.failed-$TS back to live

# 5) check: live has index.html

# 6) only after a fully clean swap: remove the zlatnik cron line (both forms, other lines kept; no crontab -r)
```

- `$TS` is `YYYYmmdd-HHMMSS-<pid>`, so two runs in the same second never collide. It can be preset, e.g. `TS=test1 bash rollback.sh`.
- **Nothing is staged in the webroot.** On node1 `/var/www/html` and `/home/admin/backups` are on the same filesystem (Checker gate 3: both on `/dev/mmcblk0p2`, `stat -c %d` = 45826), so a rename between them is atomic. The restore copy (`zlatnik.restore-$TS`) and the replaced v2 (`zlatnik.failed-$TS`) both live in `/home/admin/backups`. The script never creates `.zlatnik.*` in `/var/www/html`, and the guard stops it if the two paths are ever on different filesystems.
- **Every failure exits non-zero, and the cron line is not removed.** The cron line is removed only after a fully clean swap. Restore dirs left in backups by an earlier failed or killed run are only reported as a `NOTE`; they are outside the webroot.
- The backup is copied with `cp -a`, which keeps owner, modes and setgid.
- If the crontab held only the zlatnik line, step 6 rewrites it as a comment line instead of writing an empty crontab.
- Nothing is deleted by the rollback.

After the rollback, check that the old page is back:

```bash
curl -sI https://fushift.fun/zlatnik/ | head -1        # 200
ls -A /var/www/html | grep zlatnik                     # only "zlatnik", no .zlatnik.*
ls -d /home/admin/backups/zlatnik.*                    # backup, zlatnik.failed-<TS> (replaced v2), maybe zlatnik.restore-<TS> from a failed run
crontab -l 2>/dev/null | grep -cE '(/var/www/html/zlatnik/fetch\.php|cd /var/www/html/zlatnik && /usr/bin/php fetch\.php)'   # 0
```

## 9. Recovery if the rollback is killed between the two renames

If `rollback.sh` is killed (ssh drop, Ctrl-C, OOM) **after** `mv live SWAP` and **before** `mv RESTORE live`, the site is down: `/var/www/html/zlatnik` is missing. Nothing was deleted, and the cron line is still there. Both copies are in backups:

| Path | What it is |
|---|---|
| `/var/www/html/zlatnik` | **missing** (this is live) |
| `/home/admin/backups/zlatnik.failed-$TS` (`SWAP`) | the **failed v2** that was live just before |
| `/home/admin/backups/zlatnik.restore-$TS` (`RESTORE`) | the **good backup copy** (the old site) |
| `/home/admin/backups/zlatnik.bak-*` (path in `zlatnik.last`) | the original backup, untouched |

1. Look at the state:

```bash
ls -A /var/www/html | grep zlatnik                          # "zlatnik" missing
ls -d /home/admin/backups/zlatnik.failed-* /home/admin/backups/zlatnik.restore-*
ls /home/admin/backups/zlatnik.failed-*/ /home/admin/backups/zlatnik.restore-*/
#   zlatnik.failed-*  = v2 (has fetch.php)
#   zlatnik.restore-* = old site (has api.php, script.js, style.css)
```

The two dirs of one killed run share the same suffix: `zlatnik.failed-<TS>` and `zlatnik.restore-<TS>` have the same `<TS>` (`YYYYmmdd-HHMMSS-<pid>`).

2. **Recommended, safe default: rerun the rollback script (2c).** It needs no `$TS`:

```bash
bash /home/admin/backups/zlatnik-deploy/rollback.sh
```

   With live missing it skips the first rename, copies the recorded backup to its own restore dir in backups, moves that copy to live, and then removes the cron line. It ends with `restored ...` and `zlatnik cron lines left: 0`, exit 0. The `zlatnik.restore-<TS>` and `zlatnik.failed-<TS>` dirs of the killed run stay in backups (the restore dir is reported as a `NOTE`); they are outside the webroot and nothing is deleted.

3. **Manual fallbacks (only if 2c cannot run).** First set `TS` to the suffix of the newest pair and check that both dirs exist:

```bash
BK=/home/admin/backups
ls -1dt "$BK"/zlatnik.failed-* "$BK"/zlatnik.restore-* 2>/dev/null   # newest first; the pair of the killed run shares one <TS>
newest=$(ls -1dt "$BK"/zlatnik.failed-* "$BK"/zlatnik.restore-* 2>/dev/null | head -n 1)
TS=${newest##*/}; TS=${TS#zlatnik.failed-}; TS=${TS#zlatnik.restore-}
echo "TS=$TS"
if [ -n "$TS" ] && [ -d "$BK/zlatnik.failed-$TS" ] && [ -d "$BK/zlatnik.restore-$TS" ]; then
  echo "OK: pair found"
else
  echo "STOP: no complete failed/restore pair for TS=$TS, do not continue with 3a/3b"
fi
```

   Continue only after `OK: pair found`. If several runs left dirs, check the listing and set `TS=<suffix>` by hand to the right pair.

3a. **Put live back as it was (v2)**, ending the rollback:

```bash
sudo -n mv /home/admin/backups/zlatnik.failed-$TS /var/www/html/zlatnik
```

3b. **Or finish the rollback** and put the old site live:

```bash
sudo -n mv /home/admin/backups/zlatnik.restore-$TS /var/www/html/zlatnik
```

   After 3b the cron line is still installed. Remove only the zlatnik line, keeping every other line (no `crontab -r`). If that line is the only one in the crontab, this leaves it in place; remove it with `crontab -e` after František's OK:

```bash
kept=$(crontab -l 2>/dev/null | grep -vF '/var/www/html/zlatnik/fetch.php' | grep -vF 'cd /var/www/html/zlatnik && /usr/bin/php fetch.php')
[ -n "$kept" ] && printf '%s\n' "$kept" | crontab -
```

4. Check:

```bash
curl -sI https://fushift.fun/zlatnik/ | head -1        # 200
```

Never run 3a and 3b together: the second `mv` would move its source *into* the existing live directory.

## What the job does

| Every run (30 min) | Once a day (first run after midnight) |
|---|---|
| holidayinfo.cz snow report, lyzovani.cz, skibila.cz evening grid, skikarolinka.cz, Open-Meteo (1 request for all resorts) | Transitous: first and fastest connection from Frýdek-Místek and the last one back, 2 requests per resort, 1.2 s apart |

- **If one source fails:** the job keeps that source's previous values and marks them `stale`. The page then shows a notice.
- **If both snow sources fail:** `data.json` stays untouched and the job exits with code 1.
- **Page traffic:** visitors' browsers call Transitous only once per page view, for the recommended resort, cached for 10 minutes. Other lookups happen only when the user clicks "Najít nejbližší spoj".
