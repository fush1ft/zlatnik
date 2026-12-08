<?php
// Offline parser tests: php tests/fetch_test.php  (uses tests/fixtures/*, no network)
require __DIR__ . '/../fetch.php';

$n = 0; $fail = 0;
function check(string $what, $got, $want): void
{
    global $n, $fail;
    $n++;
    if ($got !== $want) { $fail++; fwrite(STDERR, "FAIL $what: got " . json_encode($got, JSON_UNESCAPED_UNICODE) . ', want ' . json_encode($want, JSON_UNESCAPED_UNICODE) . "\n"); }
}
$fx = __DIR__ . '/fixtures/';

$hi = parse_holidayinfo(file_get_contents($fx . 'holidayinfo_snowinfo.html'));
$b = $hi['rows']['bila'] ?? [];
check('hi bila open', $b['open'] ?? null, true);
check('hi bila lifts', [$b['liftsOpen'] ?? null, $b['liftsTotal'] ?? null], [5, 7]);
check('hi bila snow', [$b['snowMin'] ?? null, $b['snowMax'] ?? null], [30, 60]);
check('hi bila km', [$b['slopesKmOpen'] ?? null, $b['slopesKmTotal'] ?? null], [3.4, 5.6]);
check('hi bila temp', $b['tempC'] ?? null, -5.0);
check('hi raliska closed', $hi['rows']['raliska']['open'] ?? null, false);
check('hi reportedAt', substr((string) $hi['reportedAt'], 0, 16), '2026-12-08T11:56');

$lz = parse_lyzovani(file_get_contents($fx . 'lyzovani_snehove.html'));
check('lz karolinka running', $lz['Karolinka']['running'] ?? null, true);
check('lz karolinka snow', $lz['Karolinka']['snowCm'] ?? null, 40);
check('lz zlatnik closed', $lz['Biocel - Zlatník']['running'] ?? null, false);
check('lz zlatnik date', $lz['Biocel - Zlatník']['reportedDate'] ?? null, '2026-12-06');
check('lz rows', count($lz) > 100, true);

$bila = parse_bila(file_get_contents($fx . 'skibila_stav.html'));
check('bila day', $bila['week']['day'], array_fill(0, 7, true));
check('bila evening', $bila['week']['evening'], array_fill(0, 7, false));
check('bila hours', $bila['eveningHours'], '18:00–21:00');
check('bila updated', substr((string) $bila['updatedAt'], 0, 16), '2026-12-08T10:36');

$k = parse_karolinka(file_get_contents($fx . 'skikarolinka.html'));
check('karolinka tonight', $k['eveningTonight'], false);
check('karolinka days', $k['eveningWeekDays'], [2, 4]);
check('karolinka open', $k['open'], true);

if ($fail) { fwrite(STDERR, "$fail of $n assertions failed\n"); exit(1); }
echo "OK $n assertions\n";
