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
| `rollback.sh` | restores the recorded backup; stops before changing anything if the backup is missing |

## 1. Back up the current app (outside the webroot)

The backup goes to `/home/admin/backups/`, not under `/var/www/html/`. Old copies inside the webroot are served publicly on node1. The backup path is recorded in `/home/admin/backups/zlatnik.last`, so the rollback finds it even from a new ssh session.

```bash
ssh admin@node1
set -euo pipefail
TS=$(date +%Y%m%d-%H%M%S)
B=/home/admin/backups/zlatnik.bak-$TS
mkdir -p /home/admin/backups
sudo -n cp -a /var/www/html/zlatnik "$B"
[ -f "$B/index.html" ] || { echo "FAIL: backup incomplete: $B"; exit 1; }
echo "$B" > /home/admin/backups/zlatnik.last
cat /home/admin/backups/zlatnik.last          # must print /home/admin/backups/zlatnik.bak-<timestamp>
ls -la "$B" /var/www/html/zlatnik             # same files, owner and modes
```

## 2. Copy the files (runtime only, no tests or tools)

Run this on the box, from a checkout of the merged branch:

```bash
rsync -av --delete \
  --include='/index.html' --include='/fetch.php' \
  --include='/assets/***' --include='/vendor/***' \
  --include='/data/' --include='/data/resorts.json' \
  --include='/deploy/***' \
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
chmod 755 /var/www/html/zlatnik/deploy/*.sh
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
bash /var/www/html/zlatnik/deploy/cron-install.sh
```

The script removes any earlier zlatnik fetcher line and then adds the line from `deploy/crontab.txt`:

```
*/30 * * * * /usr/bin/php /var/www/html/zlatnik/fetch.php --quiet >> /home/admin/logs/zlatnik-fetch.log 2>&1
```

It finishes with `OK: exactly 1 zlatnik cron line for user admin`, or exits 1. Running it twice still leaves one line. Equivalent by hand:

```bash
( crontab -l 2>/dev/null | grep -vF '/var/www/html/zlatnik/fetch.php'; grep -E '^\*/30 ' /var/www/html/zlatnik/deploy/crontab.txt ) | crontab -
crontab -l | grep -cF '/var/www/html/zlatnik/fetch.php'     # must be 1
```

With `--quiet`, the log only gets errors: a failed source, or a run that kept the old data.

## 6. Post-deploy check

```bash
bash /var/www/html/zlatnik/deploy/post-deploy-check.sh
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

The rollback script must not live only inside `/var/www/html/zlatnik/`, because that directory is the one being replaced. Before step 2, copy the deploy scripts from the box checkout to a folder outside the webroot:

```bash
# on the box, from the checkout of the merged branch
rsync -a deploy/ admin@node1:/home/admin/backups/zlatnik-deploy/
```

Then on node1, for a rollback:

```bash
bash /home/admin/backups/zlatnik-deploy/rollback.sh
```

What `rollback.sh` does, in this order:

```bash
LAST=/home/admin/backups/zlatnik.last
[ -s "$LAST" ] || exit 1
B=$(cat "$LAST")
[ -d "$B" ] || exit 1                       # stops BEFORE changing anything if the backup is missing
# refuse a backup inside the webroot
case "$B" in /var/www/html/*) exit 1;; esac

# 1) remove the zlatnik cron line (idempotent, other lines kept)
# 2) TS=$(date +%Y%m%d-%H%M%S)-$$
sudo -n mv /var/www/html/zlatnik "/var/www/html/.zlatnik.failed-$TS" && sudo -n cp -a "$B" /var/www/html/zlatnik
```

- The failed v2 is moved aside into a hidden dot directory, not deleted. Nothing is removed.
- The backup is copied back with `cp -a`, which keeps owner, modes and setgid.
- The dot directory is not removed by this procedure.

After the rollback, check that the old page is back:

```bash
curl -sI https://fushift.fun/zlatnik/ | head -1        # 200
crontab -l 2>/dev/null | grep -cF '/var/www/html/zlatnik/fetch.php'   # 0
```

## What the job does

| Every run (30 min) | Once a day (first run after midnight) |
|---|---|
| holidayinfo.cz snow report, lyzovani.cz, skibila.cz evening grid, skikarolinka.cz, Open-Meteo (1 request for all resorts) | Transitous: first and fastest connection from Frýdek-Místek and the last one back, 2 requests per resort, 1.2 s apart |

- **If one source fails:** the job keeps that source's previous values and marks them `stale`. The page then shows a notice.
- **If both snow sources fail:** `data.json` stays untouched and the job exits with code 1.
- **Page traffic:** visitors' browsers call Transitous only once per page view, for the recommended resort, cached for 10 minutes. Other lookups happen only when the user clicks "Najít nejbližší spoj".
