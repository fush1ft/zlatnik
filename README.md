# Ski Monitor – Beskydy: „Kam dnes na lyže“

Stránka [fushift.fun/zlatnik](https://fushift.fun/zlatnik/) doporučuje, kam dnes vyrazit na lyže. Pokrývá 40 lyžařských areálů do 60 km od Frýdku-Místku (Česko, Slovensko, Polsko).

- **Doporučení na den i večer:** počítá se z provozu a otevřených vleků, sněhu, počasí, větru a spojení autobusem z Frýdku-Místku, včetně posledního spoje zpět.
- **Večerní lyžování:** u každého areálu je, jestli se dnes večer lyžuje, ve které dny, v kolik hodin a které sjezdovky jsou osvětlené.
- **Data:** stahuje je `fetch.php`, malý PHP skript, který na serveru spouští cron každých 30 minut. Skript zapisuje `data/data.json`, ze kterého čte statická stránka.

Nasazení a rollback popisuje [deploy/DEPLOY.md](deploy/DEPLOY.md). Nic z toho zatím nenasazeno.

## Zdroje dat

- **holidayinfo.cz:** zdroj dat [www.holidayinfo.cz](https://www.holidayinfo.cz), (c) Sitour CZ
- **lyzovani.cz:** sněhové podmínky, [www.lyzovani.cz](https://www.lyzovani.cz)
- **Open-Meteo:** počasí, [open-meteo.com](https://open-meteo.com), CC BY 4.0
- **Transitous / MOTIS:** spojení veřejnou dopravou, [transitous.org](https://transitous.org)
- **OpenStreetMap:** data © přispěvatelé OpenStreetMap, [ODbL](https://www.openstreetmap.org/copyright)

Knihovny a fonty třetích stran jsou uvedené v [LICENSES.md](LICENSES.md).

## Licence

Kód je pod licencí [MIT](LICENSE), Copyright (c) 2026 František Ubík. Na data ze zdrojů výše se vztahují podmínky jejich provozovatelů.
