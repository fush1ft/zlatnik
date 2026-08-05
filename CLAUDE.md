# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Spuštění

PHP projekt — nasadit na webserver s PHP. Frontend je `index.html` + `script.js` + `style.css`.

## Co to dělá

Webová stránka zobrazující aktuální stav sjezdovek (Ski Zlatník, Ski Bílá, Skipark Gruň). PHP backend (`api.php`) scrapuje weby resortů, analyzuje provoz pomocí AI a výsledek cachuje do `status.json` (TTL 15 minut).

## Architektura

- `api.php` — scraper + AI analýza + cache logika; čte `.env` pro API klíče
- `status.json` — cache soubor (automaticky generovaný)
- `script.js` — frontend volá `api.php`, zobrazuje stav resortů
- Timezone: `Europe/Prague`

Cache soubor `status.json` je verzován v repozitáři jako fallback při výpadku API.
