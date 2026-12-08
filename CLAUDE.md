# CLAUDE.md

Ski Monitor v2 for fushift.fun/zlatnik ("Kam dnes na lyže"). The UI is in Czech only.

## Layout
- `index.html`, `assets/app.css` and `assets/app.js` make up the static page. It is plain JS with no build step and uses the shared site theme at `/css/fushift-theme.css` and `/js/fushift-theme.js`.
- `data/resorts.json` is the static list of resorts within 60 km of Frýdek-Místek. It holds coordinates, source keys, night-skiing schedules and the bus stop IDs. Weekdays are 0 = Monday.
- `fetch.php` is the PHP CLI fetcher. Cron runs it every 30 minutes and it writes `data/data.json`, which is gitignored. See `deploy/`.
- `tests/fetch_test.php` holds offline parser tests against `tests/fixtures/`.
- `./verify check` runs lint, the tests, an offline fetch and a headless page check. `./verify shots DIR` saves screenshots.

## Rules
- Design and UI code is written by hand and follows ~/DESIGN.md: warm monochrome, Instrument Serif, light and dark themes, no emojis, no gradients.
- No API keys and no secrets.
- Keep Transitous usage low: the server calls it once per day, and the browser calls it only for the recommended resort or when a user clicks.
- Show attribution for every source, as listed in the page footer.
