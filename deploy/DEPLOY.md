# Deploy: Ski Monitor v2 on node1

Nothing here has been run on node1. Every step needs František's yes and a Checker pass first.

- Server: `ssh admin@node1`. The app is served from `/var/www/html/zlatnik/` at https://fushift.fun/zlatnik/.
- The shared theme files `/var/www/html/css/fushift-theme.css` and `/var/www/html/js/fushift-theme.js` already exist and are not changed.
- **Requirements:** PHP 8.1+ CLI with the `curl`, `dom`, `mbstring` and `json` extensions. node1 has `/usr/bin/php` with all four (checked read-only on 8. 12. 2026).
- No API keys and no `.env`. The old Gemini-based `api.php` is retired.

## 1. Back up the current app

```bash
ssh admin@node1
TS=$(date +%Y%m%d-%H%M); echo $TS          # keep this value for the rollback
sudo cp -a /var/www/html/zlatnik /var/www/html/zlatnik.bak-$TS
ls -la /var/www/html/zlatnik
```

## 2. Copy the files (runtime only, no tests or tools)

Run this on the box, from a checkout of the merged branch:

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
sudo rsync -a /tmp/zlatnik-v2/ /var/www/html/zlatnik/
# retire the old backend (the step-1 backup keeps a copy)
sudo rm -f /var/www/html/zlatnik/{api.php,script.js,style.css,status.json}
rm -rf /tmp/zlatnik-v2
```

## 3. Permissions

The cron job runs as `admin` and writes `data/data.json`. The web server only reads it.

```bash
sudo chown -R admin:www-data /var/www/html/zlatnik
sudo find /var/www/html/zlatnik -type d -exec chmod 755 {} +
sudo find /var/www/html/zlatnik -type f -exec chmod 644 {} +
```

`fetch.php` refuses to run over HTTP and returns 403, so it can stay in the web root.

## 4. First run by hand

```bash
mkdir -p /home/admin/logs
cd /var/www/html/zlatnik && php fetch.php       # about 2 min: the daily bus lookup paces ~64 requests
ls -la data/data.json                            # -rw-r--r-- admin, about 100 kB
curl -s https://fushift.fun/zlatnik/data/data.json | head -c 200
```

Open https://fushift.fun/zlatnik/ and check three things: the recommendation, a list of 40 resorts, and an "Aktualizováno HH:MM" time that is current.

## 5. Install the cron job (user admin)

```bash
( crontab -l 2>/dev/null; echo '*/30 * * * * cd /var/www/html/zlatnik && /usr/bin/php fetch.php --quiet >> /home/admin/logs/zlatnik-fetch.log 2>&1' ) | crontab -
crontab -l | grep zlatnik
```

This is the same line as in `deploy/crontab.txt`. With `--quiet`, the log only gets errors: a failed source, or a run that kept the old data. The next day, check that `data.json` has today's date and that the log stays small.

## 6. Rollback

```bash
crontab -l | grep -v 'zlatnik && /usr/bin/php fetch.php' | crontab -
sudo rm -rf /var/www/html/zlatnik
sudo mv /var/www/html/zlatnik.bak-$TS /var/www/html/zlatnik
```

## What the job does

| Every run (30 min) | Once a day (first run after midnight) |
|---|---|
| holidayinfo.cz snow report, lyzovani.cz, skibila.cz evening grid, skikarolinka.cz, Open-Meteo (1 request for all resorts) | Transitous: first and fastest connection from Frýdek-Místek and the last one back, 2 requests per resort, 1.2 s apart |

- **If one source fails:** the job keeps that source's previous values and marks them `stale`. The page then shows a notice.
- **If both snow sources fail:** `data.json` stays untouched and the job exits with code 1.
- **Page traffic:** visitors' browsers call Transitous only once per page view, for the recommended resort, cached for 10 minutes. Other lookups happen only when the user clicks "Najít nejbližší spoj".
