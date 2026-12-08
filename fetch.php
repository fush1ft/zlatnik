<?php
/**
 * Ski Monitor – Beskydy: data fetcher (PHP 8.1+ CLI, ext: curl, dom, mbstring, json).
 *
 * Cron runs this every 30 minutes. It collects resort status (holidayinfo.cz,
 * lyzovani.cz, two resort websites), weather (Open-Meteo) and once a day the
 * bus connections from Frýdek-Místek (Transitous), and writes data/data.json
 * which the static page reads. No API keys, no secrets.
 *
 *   php fetch.php [--out=PATH] [--fixtures=DIR] [--no-transit] [--force-transit] [--quiet]
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); exit; }

date_default_timezone_set('Europe/Prague');

const UA = 'fushift-ski-monitor/2.0 (+https://fushift.fun/zlatnik/; fushift@gmail.com)';
const TRANSITOUS = 'https://api.transitous.org/api/v6/plan';
const DAY_NAMES = [
    'pondeli' => 0, 'utery' => 1, 'streda' => 2, 'ctvrtek' => 3,
    'patek' => 4, 'sobota' => 5, 'nedele' => 6,
];

$GLOBALS['QUIET'] = false;

function logln(string $msg, bool $err = false): void
{
    $line = '[' . date('Y-m-d H:i:s') . '] ' . $msg . PHP_EOL;
    if ($err) { fwrite(STDERR, $line); return; }
    if (!$GLOBALS['QUIET']) fwrite(STDOUT, $line);
}

function now_iso(): string { return date('c'); }

/* ------------------------------------------------------------------ HTTP */

function http_get(string $url, int $tries = 2): string
{
    $lastErr = '';
    for ($i = 0; $i < $tries; $i++) {
        if ($i > 0) sleep(2);
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 4,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_USERAGENT => UA,
            CURLOPT_ENCODING => '',
            CURLOPT_HTTPHEADER => ['Accept-Language: cs,en;q=0.5'],
        ]);
        $body = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        if ($body !== false && $code >= 200 && $code < 300 && $body !== '') return $body;
        $lastErr = $err !== '' ? $err : "HTTP $code";
    }
    throw new RuntimeException($lastErr);
}

/* --------------------------------------------------------------- helpers */

function load_dom(string $html): DOMXPath
{
    libxml_use_internal_errors(true);
    $doc = new DOMDocument();
    $doc->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NOWARNING | LIBXML_NOERROR | LIBXML_NONET);
    libxml_clear_errors();
    return new DOMXPath($doc);
}

function txt(?DOMNode $n): string
{
    if (!$n) return '';
    $t = html_entity_decode($n->textContent, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $t = str_replace("\u{00A0}", ' ', $t);
    return trim(preg_replace('/\s+/u', ' ', $t));
}

function plain_text(string $html): string
{
    $html = preg_replace('#<(script|style|noscript)\b.*?</\1>#is', ' ', $html);
    $t = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $t = str_replace("\u{00A0}", ' ', $t);
    return trim(preg_replace('/\s+/u', ' ', $t));
}

function to_int(?string $s): ?int
{
    if ($s === null) return null;
    return preg_match('/-?\d+/', $s, $m) ? (int) $m[0] : null;
}

function to_float(?string $s): ?float
{
    if ($s === null) return null;
    return preg_match('/-?\d+(?:[.,]\d+)?/', $s, $m) ? (float) str_replace(',', '.', $m[0]) : null;
}

function cz_datetime(string $s): ?string
{
    // "8.12.2026 11:56" or "08.12.2026 10:36" or "8.12.2026"
    if (!preg_match('/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/', $s, $m)) return null;
    $dt = DateTimeImmutable::createFromFormat(
        'Y-n-j H:i',
        sprintf('%d-%d-%d %02d:%02d', $m[3], $m[2], $m[1], $m[4] ?? 0, $m[5] ?? 0)
    );
    return $dt ? $dt->format('c') : null;
}

function ascii_fold(string $s): string
{
    $s = mb_strtolower($s, 'UTF-8');
    return strtr($s, ['á'=>'a','č'=>'c','ď'=>'d','é'=>'e','ě'=>'e','í'=>'i','ň'=>'n','ó'=>'o','ř'=>'r','š'=>'s','ť'=>'t','ú'=>'u','ů'=>'u','ý'=>'y','ž'=>'z']);
}

/* --------------------------------------------------------------- parsers */

/** holidayinfo.cz/cs/snowinfo → [alias => row], plus reportedAt. */
function parse_holidayinfo(string $html): array
{
    $xp = load_dom($html);
    $out = [];
    foreach ($xp->query('//tr[contains(@onclick, "handleLocSel(")]') as $tr) {
        if (!preg_match("/handleLocSel\\('([^']+)'\\)/", $tr->getAttribute('onclick'), $m)) continue;
        $alias = $m[1];
        $cell = fn(int $n) => $xp->query('./td[contains(concat(" ", normalize-space(@class), " "), " hol3_snowinfo_col' . $n . ' ")]', $tr)->item(0);

        $st = $xp->query('.//div[contains(@class, "hol3_snowinfo_loc_st_")]', $cell(1) ?? $tr)->item(0);
        $code = ($st && preg_match('/loc_st_(\d+)/', $st->getAttribute('class'), $sm)) ? (int) $sm[1] : null;

        $snow = txt($cell(4));
        $snowMin = $snowMax = null;
        if (preg_match('/(\d+)\s*-\s*(\d+)/', $snow, $sm)) { $snowMin = (int) $sm[1]; $snowMax = (int) $sm[2]; }
        elseif (preg_match('/(\d+)/', $snow, $sm)) { $snowMin = $snowMax = (int) $sm[1]; }

        $lifts = txt($cell(7));
        $liftsOpen = $liftsTotal = null;
        if (preg_match('/(\d+)\s*\/\s*(\d+)/', $lifts, $lm)) { $liftsOpen = (int) $lm[1]; $liftsTotal = (int) $lm[2]; }

        $km = txt($cell(8));
        $kmOpen = $kmTotal = null;
        if (preg_match('/([\d.,]+)\s*km\s*z\s*([\d.,]+)/u', $km, $km2)) {
            $kmOpen = (float) str_replace(',', '.', $km2[1]);
            $kmTotal = (float) str_replace(',', '.', $km2[2]);
        }
        $type = txt($cell(5));
        $temp = txt($cell(3));
        $new = txt($cell(6));

        $out[$alias] = [
            'name' => txt($cell(2)),
            'statusCode' => $code,
            'open' => $code === 3 || ($liftsOpen ?? 0) > 0,
            'tempC' => ($temp === '' || $temp === '-') ? null : to_float($temp),
            'snowMin' => $snowMin,
            'snowMax' => $snowMax,
            'snowType' => ($type === '' || $type === '-') ? null : $type,
            'newSnowCm' => ($new === '' || $new === '-') ? null : to_int($new),
            'liftsOpen' => $liftsOpen,
            'liftsTotal' => $liftsTotal,
            'slopesKmOpen' => $kmOpen,
            'slopesKmTotal' => $kmTotal,
        ];
    }
    $reportedAt = preg_match('/informace z\s+([\d.\s:]+)/u', plain_text($html), $m) ? cz_datetime($m[1]) : null;
    return ['rows' => $out, 'reportedAt' => $reportedAt];
}

/** lyzovani.cz/snehove-podminky.asp → [name => row]. */
function parse_lyzovani(string $html): array
{
    $xp = load_dom($html);
    $out = [];
    foreach ($xp->query('//tr[td/a[@class="y2"]]') as $tr) {
        $tds = $xp->query('./td', $tr);
        if ($tds->length < 6) continue;
        $a = $xp->query('./td/a[@class="y2"]', $tr)->item(0);
        $name = txt($a);
        $date = cz_datetime(txt($tds->item(5)));
        $snow = txt($tds->item(1));
        $new = txt($tds->item(2));
        $type = txt($tds->item(3));
        $out[$name] = [
            'url' => $a->getAttribute('href'),
            'snowCm' => $snow === '' ? null : to_int($snow),
            'newSnowCm' => $new === '' ? null : to_int($new),
            'snowType' => $type === '' ? null : $type,
            'running' => mb_stripos(txt($tds->item(4)), 'v provozu') !== false,
            'reportedDate' => $date ? substr($date, 0, 10) : null,
        ];
    }
    return $out;
}

/** skibila.cz/zima/aktualni-stav/ → weekly day/evening grid (Mon..Sun). */
function parse_bila(string $html): array
{
    $xp = load_dom($html);
    $rows = [];
    $hours = null;
    foreach (['Sever - den', 'Sever - večer', 'Jih - den', 'Jih - večer'] as $label) {
        $h3 = $xp->query('//h3[normalize-space(.)="' . $label . '"]')->item(0);
        if (!$h3) continue;
        $tr = $h3;
        while ($tr && $tr->nodeName !== 'tr') $tr = $tr->parentNode;
        if (!$tr) continue;
        $week = [];
        foreach ($xp->query('./td[contains(@class, "c-state-detail__")]', $tr) as $td) {
            $week[] = str_contains($td->getAttribute('class'), 'c-state-detail__open');
        }
        $rows[$label] = array_slice(array_pad($week, 7, false), 0, 7);
        if (str_contains($label, 'večer') && $hours === null) {
            $tip = txt($xp->query('.//div[contains(@class, "c-tooltip__content")]', $tr)->item(0));
            if (preg_match('/(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2}):(\d{2})/', $tip, $m)) {
                $hours = sprintf('%02d:%02d–%02d:%02d', $m[1], $m[2] !== '' ? $m[2] : 0, $m[3], $m[4]);
            }
        }
    }
    if (!$rows) throw new RuntimeException('Bílá: table not found');
    $north = $rows['Sever - večer'] ?? array_fill(0, 7, false);
    $south = $rows['Jih - večer'] ?? array_fill(0, 7, false);
    $dayN = $rows['Sever - den'] ?? array_fill(0, 7, false);
    $dayS = $rows['Jih - den'] ?? array_fill(0, 7, false);
    $text = plain_text($html);
    $updated = preg_match('/Aktualizováno\s+([\d.]+\s+\d{1,2}:\d{2})/u', $text, $m) ? cz_datetime($m[1]) : null;
    $note = preg_match('/Nejvíc TOP sjezdovky v Beskydech\s+(.{5,160}?)\s+Pondělí/u', $text, $m) ? trim($m[1]) : null;
    $or = fn(array $a, array $b) => array_map(fn($x, $y) => $x || $y, $a, $b);
    return [
        'week' => [
            'day' => $or($dayN, $dayS),
            'evening' => $or($north, $south),
            'eveningNorth' => $north,
            'eveningSouth' => $south,
        ],
        'eveningHours' => $hours,
        'note' => $note,
        'updatedAt' => $updated,
    ];
}

/** skikarolinka.cz homepage → tonight flag, this week's evening days, open flag. */
function parse_karolinka(string $html): array
{
    $t = plain_text($html);
    $tonight = null;
    if (preg_match('/Večerní lyžování\s+DNES\s+(NENÍ|NE|JE|ANO)\b/iu', $t, $m)) {
        $tonight = in_array(mb_strtoupper($m[1], 'UTF-8'), ['JE', 'ANO'], true);
    }
    $days = null; $text = null;
    if (preg_match('/Večerní lyžování\s+tento týden\s+(.{3,80}?)(?=\s+[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][a-záčďéěíňóřšťúůýž]|\s*$)/u', $t, $m)) {
        $text = trim($m[1]);
        $days = [];
        foreach (preg_split('/[\s,]+/u', ascii_fold($text)) as $w) {
            if (isset(DAY_NAMES[$w])) $days[] = DAY_NAMES[$w];
        }
        sort($days);
    }
    $open = preg_match('/Skiareál v provozu\s+(ANO|NE)\b/iu', $t, $m) ? (mb_strtoupper($m[1]) === 'ANO') : null;
    return ['eveningTonight' => $tonight, 'eveningWeekDays' => $days, 'open' => $open, 'text' => $text];
}

/* --------------------------------------------------------------- weather */

function weather_for(array $resorts, ?string $fixtureJson): array
{
    if ($fixtureJson !== null) {
        $json = $fixtureJson;
    } else {
        $q = http_build_query([
            'latitude' => implode(',', array_map(fn($r) => $r['lat'], $resorts)),
            'longitude' => implode(',', array_map(fn($r) => $r['lon'], $resorts)),
            'hourly' => 'temperature_2m,precipitation,snowfall,wind_gusts_10m,weather_code',
            'daily' => 'snowfall_sum',
            'timezone' => 'Europe/Prague',
            'forecast_days' => 2,
        ]);
        $json = http_get('https://api.open-meteo.com/v1/forecast?' . $q);
    }
    $data = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
    if (isset($data['hourly'])) $data = [$data];
    $out = [];
    foreach (array_values($resorts) as $i => $r) {
        $d = $data[$i] ?? null;
        if (!$d || !isset($d['hourly']['time'])) continue;
        $h = $d['hourly'];
        $dates = array_values(array_unique(array_map(fn($t) => substr($t, 0, 10), $h['time'])));
        $one = [];
        foreach (['today' => 0, 'tomorrow' => 1] as $key => $idx) {
            if (!isset($dates[$idx])) continue;
            $one[$key] = [
                'date' => $dates[$idx],
                'day' => summarize_window($h, $dates[$idx], 9, 15),
                'evening' => summarize_window($h, $dates[$idx], 17, 20),
            ];
        }
        $one['snowfall24h'] = $d['daily']['snowfall_sum'][0] ?? null;
        $out[$r['id']] = $one;
    }
    return $out;
}

function summarize_window(array $h, string $date, int $fromHour, int $toHour): ?array
{
    $t = []; $g = []; $p = 0.0; $s = 0.0; $codes = [];
    foreach ($h['time'] as $i => $time) {
        if (substr($time, 0, 10) !== $date) continue;
        $hour = (int) substr($time, 11, 2);
        if ($hour < $fromHour || $hour > $toHour) continue;
        if (isset($h['temperature_2m'][$i])) $t[] = $h['temperature_2m'][$i];
        if (isset($h['wind_gusts_10m'][$i])) $g[] = $h['wind_gusts_10m'][$i];
        $p += (float) ($h['precipitation'][$i] ?? 0);
        $s += (float) ($h['snowfall'][$i] ?? 0);
        if (isset($h['weather_code'][$i])) $codes[] = (int) $h['weather_code'][$i];
    }
    if (!$t) return null;
    return [
        'tempMin' => round(min($t), 1),
        'tempMax' => round(max($t), 1),
        'gustMax' => $g ? round(max($g)) : null,
        'precipSum' => round($p, 1),
        'snowfallSum' => round($s, 1),
        'code' => $codes ? max($codes) : null,
    ];
}

/* --------------------------------------------------------------- transit */

function prague_to_utc(string $date, string $hm): string
{
    $dt = new DateTimeImmutable("$date $hm:00", new DateTimeZone('Europe/Prague'));
    return $dt->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');
}

function hm(string $iso): string
{
    return (new DateTimeImmutable($iso))->setTimezone(new DateTimeZone('Europe/Prague'))->format('H:i');
}

function itineraries(string $from, string $to, string $timeUtc, bool $arriveBy, int $n): array
{
    $q = ['fromPlace' => $from, 'toPlace' => $to, 'time' => $timeUtc, 'numItineraries' => $n];
    if ($arriveBy) $q['arriveBy'] = 'true';
    $d = json_decode(http_get(TRANSITOUS . '?' . http_build_query($q), 1), true, 64, JSON_THROW_ON_ERROR);
    $out = [];
    foreach ($d['itineraries'] ?? [] as $it) {
        $legs = array_values(array_filter($it['legs'] ?? [], fn($l) => ($l['mode'] ?? '') !== 'WALK'));
        if (!$legs) continue;
        $out[] = [
            'dep' => hm($it['startTime']),
            'arr' => hm($it['endTime']),
            'depIso' => $it['startTime'],
            'minutes' => intdiv((int) $it['duration'], 60),
            'transfers' => (int) ($it['transfers'] ?? max(0, count($legs) - 1)),
            'lines' => implode('+', array_map(fn($l) => (string) ($l['routeShortName'] ?? $l['mode']), $legs)),
            'stopName' => $legs[count($legs) - 1]['to']['name'] ?? null,
        ];
    }
    return $out;
}

function transit_for(array $resorts, string $origin): array
{
    $today = date('Y-m-d');
    $res = [];
    $ok = 0;
    foreach ($resorts as $r) {
        if (empty($r['bus']['stopId'])) continue;
        try {
            $outb = itineraries($origin, $r['bus']['stopId'], prague_to_utc($today, '06:00'), false, 6);
            usleep(1200000);
            $back = itineraries($r['bus']['stopId'], $origin, prague_to_utc($today, '23:59'), true, 4);
            usleep(1200000);
            $strip = function (?array $x) { if ($x) unset($x['depIso']); return $x; };
            $first = $outb ? array_reduce($outb, fn($c, $x) => (!$c || $x['depIso'] < $c['depIso']) ? $x : $c) : null;
            $best = $outb ? array_reduce($outb, fn($c, $x) => (!$c || [$x['minutes'], $x['transfers']] < [$c['minutes'], $c['transfers']]) ? $x : $c) : null;
            $last = $back ? array_reduce($back, fn($c, $x) => (!$c || $x['depIso'] > $c['depIso']) ? $x : $c) : null;
            // A "last bus back" in the morning is a sign the day's last link is not real — still report it, frontend judges.
            $res[$r['id']] = [
                'first' => $strip($first),
                'best' => $strip($best),
                'lastBack' => $strip($last),
                'stopName' => $best['stopName'] ?? null,
            ];
            if ($first || $last) $ok++;
        } catch (Throwable $e) {
            $res[$r['id']] = ['error' => substr($e->getMessage(), 0, 120)];
        }
    }
    return ['date' => $today, 'fetchedAt' => now_iso(), 'resorts' => $res, 'okCount' => $ok];
}

/* ------------------------------------------------------------------ main */

function read_source(string $name, ?string $fixtures, string $file, string $url): string
{
    if ($fixtures !== null) {
        $p = rtrim($fixtures, '/') . '/' . $file;
        if (!is_file($p)) throw new RuntimeException("fixture missing: $file");
        return file_get_contents($p);
    }
    return http_get($url);
}

function build(array $cfg, array $prev, array $opts): array
{
    $resorts = $cfg['resorts'];
    $fx = $opts['fixtures'];
    $sources = [];
    $parsed = [];

    $jobs = [
        'holidayinfo' => ['holidayinfo_snowinfo.html', 'https://www.holidayinfo.cz/cs/snowinfo', 'parse_holidayinfo'],
        'lyzovani' => ['lyzovani_snehove.html', 'https://www.lyzovani.cz/snehove-podminky.asp', 'parse_lyzovani'],
        'bila' => ['skibila_stav.html', 'https://www.skibila.cz/zima/aktualni-stav/', 'parse_bila'],
        'karolinka' => ['skikarolinka.html', 'https://www.skikarolinka.cz/', 'parse_karolinka'],
    ];
    foreach ($jobs as $name => [$file, $url, $fn]) {
        $t0 = microtime(true);
        try {
            $parsed[$name] = $fn(read_source($name, $fx, $file, $url));
            $count = $name === 'holidayinfo' ? count($parsed[$name]['rows']) : ($name === 'lyzovani' ? count($parsed[$name]) : 1);
            if ($count === 0) throw new RuntimeException('parsed 0 rows (layout changed?)');
            $sources[$name] = ['ok' => true, 'fetchedAt' => now_iso(), 'count' => $count];
            if ($name === 'holidayinfo') $sources[$name]['reportedAt'] = $parsed[$name]['reportedAt'];
            logln(sprintf('%s ok %d (%.1f s)', $name, $count, microtime(true) - $t0));
        } catch (Throwable $e) {
            $parsed[$name] = null;
            $sources[$name] = ['ok' => false, 'fetchedAt' => now_iso(), 'error' => substr($e->getMessage(), 0, 160),
                'stale' => !empty($prev['resorts'])]; // per-resort values below are carried over from the previous run
            logln("$name FAILED: " . $e->getMessage(), true);
        }
    }

    // Weather
    $weather = null;
    try {
        $t0 = microtime(true);
        $wfix = null;
        if ($fx !== null) {
            $p = rtrim($fx, '/') . '/openmeteo.json';
            if (!is_file($p)) throw new RuntimeException('no weather fixture');
            $wfix = file_get_contents($p);
        }
        $weather = weather_for($resorts, $wfix);
        $sources['weather'] = ['ok' => true, 'fetchedAt' => now_iso(), 'count' => count($weather)];
        logln(sprintf('weather ok %d (%.1f s)', count($weather), microtime(true) - $t0));
    } catch (Throwable $e) {
        $sources['weather'] = ['ok' => false, 'fetchedAt' => now_iso(), 'error' => substr($e->getMessage(), 0, 160)];
        logln('weather FAILED: ' . $e->getMessage(), $fx === null);
    }

    // Transit: once per Prague day
    $transit = $prev['transit'] ?? null;
    if ($opts['noTransit'] || $fx !== null) {
        $sources['transit'] = ['ok' => $transit !== null, 'skipped' => true, 'date' => $transit['date'] ?? null];
    } elseif ($opts['forceTransit'] || ($transit['date'] ?? null) !== date('Y-m-d')) {
        $t0 = microtime(true);
        try {
            $new = transit_for($resorts, $cfg['origin']['stopId']);
            if ($new['okCount'] === 0) throw new RuntimeException('no connection found for any resort');
            $transit = $new;
            $sources['transit'] = ['ok' => true, 'fetchedAt' => now_iso(), 'count' => $new['okCount'], 'date' => $new['date']];
            logln(sprintf('transit ok %d (%.1f s)', $new['okCount'], microtime(true) - $t0));
        } catch (Throwable $e) {
            $sources['transit'] = ['ok' => false, 'fetchedAt' => now_iso(), 'error' => substr($e->getMessage(), 0, 160), 'date' => $transit['date'] ?? null];
            logln('transit FAILED: ' . $e->getMessage(), true);
        }
    } else {
        $sources['transit'] = $prev['sources']['transit'] ?? ['ok' => true, 'date' => $transit['date']];
        logln('transit cached for ' . $transit['date']);
    }

    // Per-resort merge
    $today = date('Y-m-d');
    $out = [];
    foreach ($resorts as $r) {
        $id = $r['id'];
        $old = $prev['resorts'][$id] ?? [];
        $hi = null;
        if ($r['sources']['holidayinfo']) {
            $hi = $parsed['holidayinfo'] !== null
                ? ($parsed['holidayinfo']['rows'][$r['sources']['holidayinfo']] ?? null)
                : ($old['holidayinfo'] ?? null);
        }
        $lz = null;
        if ($r['sources']['lyzovani']) {
            if ($parsed['lyzovani'] !== null) {
                foreach ($r['sources']['lyzovani'] as $nm) {
                    $row = $parsed['lyzovani'][$nm] ?? null;
                    if ($row && (!$lz || ($row['reportedDate'] ?? '') > ($lz['reportedDate'] ?? ''))) $lz = $row + ['name' => $nm];
                }
            } else {
                $lz = $old['lyzovani'] ?? null;
            }
        }
        $live = null;
        if ($r['sources']['live'] === 'bila_html') $live = $parsed['bila'] ?? ($old['live'] ?? null);
        if ($r['sources']['live'] === 'karolinka_html') $live = $parsed['karolinka'] ?? ($old['live'] ?? null);

        $status = 'unknown'; $src = null;
        if ($hi) {
            $status = $hi['open'] ? 'open' : 'closed'; $src = 'holidayinfo';
        } elseif ($live && isset($live['open']) && $live['open'] !== null) {
            $status = $live['open'] ? 'open' : 'closed'; $src = 'web';
        } elseif ($lz && $lz['reportedDate']) {
            $age = (strtotime($today) - strtotime($lz['reportedDate'])) / 86400;
            if ($age <= 10) { $status = $lz['running'] ? 'open' : 'closed'; $src = 'lyzovani'; }
        }
        $out[$id] = [
            'status' => $status,
            'statusSource' => $src,
            'holidayinfo' => $hi,
            'lyzovani' => $lz,
            'live' => $live,
            'weather' => $weather[$id] ?? ($old['weather'] ?? null),
        ];
    }

    return [
        'version' => 2,
        'generatedAt' => now_iso(),
        'sources' => $sources,
        'resorts' => $out,
        'transit' => $transit,
        'attribution' => [
            'Sněhové zpravodajství: zdroj dat www.holidayinfo.cz, (c) Sitour CZ',
            'Sněhové podmínky: lyzovani.cz',
            'Počasí: Open-Meteo.com (CC BY 4.0)',
            'Spojení: Transitous (transitous.org), data dopravců a © přispěvatelé OpenStreetMap',
        ],
    ];
}

function main(array $argv): int
{
    $opts = ['out' => __DIR__ . '/data/data.json', 'fixtures' => null, 'noTransit' => false, 'forceTransit' => false];
    foreach (array_slice($argv, 1) as $a) {
        if (str_starts_with($a, '--out=')) $opts['out'] = substr($a, 6);
        elseif (str_starts_with($a, '--fixtures=')) $opts['fixtures'] = substr($a, 11);
        elseif ($a === '--no-transit') $opts['noTransit'] = true;
        elseif ($a === '--force-transit') $opts['forceTransit'] = true;
        elseif ($a === '--quiet') $GLOBALS['QUIET'] = true;
        else { fwrite(STDERR, "unknown option $a\n"); return 2; }
    }

    $lock = fopen(sys_get_temp_dir() . '/zlatnik-fetch.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { logln('another run is in progress, skipping'); return 0; }

    $cfg = json_decode((string) file_get_contents(__DIR__ . '/data/resorts.json'), true, 64, JSON_THROW_ON_ERROR);
    $prev = is_file($opts['out']) ? (json_decode((string) file_get_contents($opts['out']), true) ?: []) : [];

    $data = build($cfg, $prev, $opts);
    if (!($data['sources']['holidayinfo']['ok'] ?? false) && !($data['sources']['lyzovani']['ok'] ?? false)) {
        logln('no status source succeeded, keeping previous data.json', true);
        return 1;
    }

    $dir = dirname($opts['out']);
    if (!is_dir($dir) && !mkdir($dir, 0755, true)) { logln("cannot create $dir", true); return 1; }
    $tmp = $opts['out'] . '.tmp';
    $json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    if (file_put_contents($tmp, $json . "\n") === false || !rename($tmp, $opts['out'])) {
        logln('write failed: ' . $opts['out'], true);
        return 1;
    }
    @chmod($opts['out'], 0644);
    logln('wrote ' . $opts['out'] . ' (' . strlen($json) . ' B)');
    return 0;
}

if (realpath($argv[0] ?? '') === __FILE__) exit(main($argv));
