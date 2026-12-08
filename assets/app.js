/* Ski Monitor v2 — "Kam dnes na lyže". Plain JS, no build step.
   Reads data/resorts.json (static list) and data/data.json (written by fetch.php via cron).
   URL params for testing: ?mode=day|evening  ?now=2026-12-08T18:30  ?offline=1 (no live Transitous calls) */
(() => {
  'use strict';

  const TZ = 'Europe/Prague';
  const DAYS = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
  const DAYS_LONG = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
  const DAYS_ON = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
  const TRANSITOUS = 'https://api.transitous.org/api/v6/plan';
  const ICONS = 'assets/icons.svg';
  const params = new URLSearchParams(location.search);
  const OFFLINE = params.has('offline');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name) => `<svg class="ic" aria-hidden="true"><use href="${ICONS}#i-${name}"/></svg>`;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const num = (n, d = 0) => {
    if (n == null || Number.isNaN(Number(n))) return '–';
    const f = 10 ** d;
    const r = Math.round(Number(n) * f) / f;
    return (Object.is(r, -0) ? 0 : r).toLocaleString('cs-CZ', { maximumFractionDigits: d }).replace('-', '−');
  };
  const plural = (n, one, few, many) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);

  /* ---------- Prague clock ---------- */
  function pragueNow() {
    const fake = params.get('now'); // Prague wall time, e.g. 2026-12-08T18:30 (testing / screenshots)
    if (fake && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(fake)) {
      const date = fake.slice(0, 10);
      const dow = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
      return { date, hm: fake.slice(11, 16), dow, real: new Date(`${fake.slice(0, 16)}:00+01:00`) };
    }
    const d = new Date();
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(d).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, dow: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday), real: d };
  }
  const toMin = (hm) => { if (!hm) return null; const [h, m] = hm.split(':').map(Number); return h * 60 + (m || 0); };
  const fmtTime = (iso) => new Intl.DateTimeFormat('cs-CZ', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const fmtIsoDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const fmtDate = (iso) => new Intl.DateTimeFormat('cs-CZ', { timeZone: TZ, day: 'numeric', month: 'numeric' }).format(new Date(iso));

  /* ---------- state ---------- */
  const state = { cfg: null, data: null, now: pragueNow(), mode: 'day', filter: 'all', sort: 'score', models: [], open: new Set() };

  /* ---------- weather words ---------- */
  function wmo(code) {
    if (code == null) return '';
    if (code <= 1) return 'jasno';
    if (code === 2) return 'polojasno';
    if (code === 3) return 'zataženo';
    if (code === 45 || code === 48) return 'mlha';
    if (code >= 51 && code <= 57) return 'mrholení';
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'déšť';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'sněžení';
    if (code >= 95) return 'bouřky';
    return '';
  }

  /* ---------- evening logic ---------- */
  function eveningTonight(r, d) {
    const ev = r.evening || {};
    const dow = state.now.dow;
    const hours = ev.from || ev.to ? `${ev.from || '?'}–${ev.to || '?'}` : null;
    const live = d?.live;
    const closed = d?.status === 'closed';
    if (r.sources.live === 'bila_html' && live?.week?.evening) {
      const on = !!live.week.evening[dow];
      return { state: on ? 'yes' : 'no', hours: live.eveningHours || hours, why: on ? 'podle rozpisu na webu areálu' : 'areál na tento týden večer nevypsal', source: 'skibila.cz', week: live.week.evening };
    }
    const sameDay = state.data?.generatedAt && fmtIsoDate(state.data.generatedAt) === state.now.date;
    if (r.sources.live === 'karolinka_html' && live && !sameDay && Array.isArray(live.eveningWeekDays)) {
      const on = live.eveningWeekDays.includes(dow);
      return { state: on ? 'yes' : 'no', hours, why: on ? 'podle rozpisu na tento týden' : `tento týden jen ${live.text || ''}`.trim(), source: 'skikarolinka.cz', week: DAYS.map((_, i) => live.eveningWeekDays.includes(i)) };
    }
    if (r.sources.live === 'karolinka_html' && live && live.eveningTonight != null) {
      const week = live.eveningWeekDays ? DAYS.map((_, i) => live.eveningWeekDays.includes(i)) : null;
      return { state: live.eveningTonight ? 'yes' : 'no', hours, why: live.eveningTonight ? 'web areálu: dnes ano' : `web areálu: dnes ne${live.text ? ` (tento týden ${live.text})` : ''}`, source: 'skikarolinka.cz', week };
    }
    if (ev.offered === false) return { state: 'none', hours: null, why: ev.note || 'večer se nelyžuje' };
    if (ev.offered == null) return { state: 'unknown', hours: null, why: 'večerní provoz neověřen' };
    if (closed) return { state: 'no', hours, why: 'areál je zavřený' };
    if (Array.isArray(ev.days)) {
      const on = ev.days.includes(dow);
      return { state: on ? (d?.status === 'open' ? 'yes' : 'maybe') : 'no', hours, why: on ? 'podle obvyklého rozpisu' : `obvykle jen ${ev.days.map((i) => DAYS[i]).join(', ')}`, week: DAYS.map((_, i) => ev.days.includes(i)) };
    }
    return { state: 'maybe', hours, why: 'areál večer svítí, dny neuvádí' };
  }

  /* ---------- bus ---------- */
  function busInfo(r) {
    const t = state.data?.transit;
    const live = t && t.date === state.now.date ? t.resorts?.[r.id] : null;
    if (live && !live.error && (live.best || live.first)) {
      return { ok: true, today: true, first: live.first, best: live.best || live.first, last: live.lastBack, stop: live.stopName || r.bus?.stopName };
    }
    const b = r.bus?.baseline;
    if (b) {
      return { ok: true, today: false, best: { minutes: b.minutes, transfers: b.transfers, dep: b.firstDep, arr: null, lines: '' }, first: null, last: b.lastBack ? { dep: b.lastBack } : null, stop: r.bus.stopName };
    }
    return { ok: false, stop: r.bus?.stopName || null };
  }

  /* ---------- scoring ---------- */
  function score(r, d, mode) {
    const why = [];
    const warn = [];
    let total = 0;
    const status = d?.status || 'unknown';
    const hi = d?.holidayinfo;
    const ev = eveningTonight(r, d);
    const bus = busInfo(r);
    let eligible = status === 'open';

    // provoz 35
    let op = 0;
    if (status === 'open') {
      const ratio = hi?.liftsTotal ? hi.liftsOpen / hi.liftsTotal : 0.6;
      op = 35 * (0.45 + 0.55 * ratio);
      why.push({ i: 'cable-car', t: hi?.liftsTotal ? `V provozu ${hi.liftsOpen} z ${hi.liftsTotal} ${plural(hi.liftsTotal, 'vleku', 'vleků', 'vleků')}${hi.slopesKmOpen != null ? `, ${num(hi.slopesKmOpen, 1)} km sjezdovek` : ''}` : 'Areál hlásí provoz' });
    }
    if (mode === 'evening') {
      const k = { yes: 1, maybe: 0.5, unknown: 0.3 }[ev.state] ?? 0;
      op *= k;
      if (ev.state === 'none' || ev.state === 'no') eligible = false;
      if (ev.state === 'yes') { total += 5; why.push({ i: 'moon', t: `Večerní lyžování dnes${ev.hours ? ` ${ev.hours}` : ''}${r.evening?.litSlopes?.length ? `, svítí ${r.evening.litSlopes.slice(0, 3).join(', ')}` : ''}` }); }
      if (ev.state === 'maybe') warn.push({ i: 'info', t: `Večer: ${ev.why}` });
    }
    total += op;

    // sníh 20
    const snow = hi?.snowMax ?? d?.lyzovani?.snowCm ?? null;
    const fresh = hi?.newSnowCm ?? d?.lyzovani?.newSnowCm ?? 0;
    total += snow == null ? 6 : Math.min(20, 20 * clamp(snow / 60) + clamp(fresh / 10) * 3);
    if (snow) why.push({ i: 'snowflake', t: `${hi?.snowMin != null && hi.snowMin !== hi.snowMax ? `${hi.snowMin}–${hi.snowMax}` : snow} cm sněhu${hi?.snowType || d?.lyzovani?.snowType ? `, ${hi?.snowType || d.lyzovani.snowType}` : ''}${fresh ? `, nový ${fresh} cm` : ''}` });

    // počasí 10 + vítr 10
    const w = d?.weather?.today?.[mode === 'evening' ? 'evening' : 'day'];
    if (w) {
      let ws = 10;
      const word = wmo(w.code);
      if (word === 'déšť' || word === 'mrholení') ws = w.tempMax > 0.5 ? 2 : 5;
      else if (word === 'mlha') ws = 5;
      else if (word === 'zataženo') ws = 8;
      else if (word === 'sněžení') ws = w.snowfallSum > 3 ? 7 : 9;
      if (w.tempMin < -15) ws -= 3;
      total += clamp(ws, 0, 10);
      const g = w.gustMax ?? 0;
      total += 10 * clamp((65 - g) / 35);
      if (g >= 50) warn.push({ i: 'wind', t: `Silný vítr, nárazy až ${num(g)} km/h, lanovky můžou stát` });
      if (word === 'déšť' && w.tempMax > 0.5) warn.push({ i: 'triangle-alert', t: `Hrozí déšť (${num(w.precipSum, 1)} mm)` });
    } else {
      total += 10;
    }

    // autobus 20
    const endHm = mode === 'evening' ? (ev.hours?.split('–')[1] || r.evening?.to || '21:00') : '16:00';
    if (bus.ok && bus.best?.minutes != null) {
      let bs = 20 * clamp((180 - bus.best.minutes) / 135) - 2 * (bus.best.transfers || 0);
      const lastDep = bus.last?.dep;
      if (lastDep && toMin(lastDep) < toMin(endHm) && toMin(lastDep) > 6 * 60) {
        bs *= 0.25;
        warn.push({ i: 'bus', t: `Poslední spoj zpět jede v ${lastDep}, dřív než konec lyžování (${endHm})` });
        if (mode === 'evening') eligible = false;
      }
      total += clamp(bs, 0, 20);
      why.push({ i: 'bus', t: `Autobusem ${bus.best.minutes} min, ${bus.best.transfers ? `${bus.best.transfers} ${plural(bus.best.transfers, 'přestup', 'přestupy', 'přestupů')}` : 'bez přestupu'}${lastDep ? `, zpět nejpozději v ${lastDep}` : ''}` });
    } else {
      warn.push({ i: 'bus', t: 'Spojení autobusem z F-M nemám ověřené' });
      eligible = false;
    }

    return { score: Math.round(clamp(total, 0, 100)), eligible, why, warn, ev, bus, endHm };
  }

  function buildModels() {
    const D = state.data?.resorts || {};
    state.models = state.cfg.resorts.map((r) => {
      const d = D[r.id] || null;
      return { r, d, s: score(r, d, state.mode) };
    });
  }

  /* ---------- rendering helpers ---------- */
  function statusBadge(d) {
    const st = d?.status || 'unknown';
    if (st === 'open') return '<span class="badge badge--open">V provozu</span>';
    if (st === 'closed') return '<span class="badge badge--closed">Zavřeno</span>';
    return '<span class="badge">Bez hlášení</span>';
  }
  function eveBadge(ev) {
    switch (ev.state) {
      case 'yes': return `<span class="badge badge--night">${icon('moon')}Dnes ${esc(ev.hours ? ev.hours.replace(/:00/g, '') : '')}</span>`;
      case 'maybe': return '<span class="badge badge--warn">Možná</span>';
      case 'no': return '<span class="badge">Dnes ne</span>';
      case 'none': return '<span class="badge">Nesvítí</span>';
      default: return '<span class="badge">Neověřeno</span>';
    }
  }
  function snowText(d) {
    const hi = d?.holidayinfo; const lz = d?.lyzovani;
    if (hi?.snowMax != null) return { v: hi.snowMin !== hi.snowMax ? `${hi.snowMin}–${hi.snowMax} cm` : `${hi.snowMax} cm`, s: hi.snowType || '' };
    if (lz?.snowCm) return { v: `${lz.snowCm} cm`, s: [lz.snowType, lz.reportedDate ? fmtDate(lz.reportedDate) : ''].filter(Boolean).join(' · ') };
    return { v: '–', s: lz?.reportedDate ? `hlášení ${fmtDate(lz.reportedDate)}` : '' };
  }
  function liftsText(d) {
    const hi = d?.holidayinfo;
    if (hi?.liftsTotal) return `${hi.liftsOpen}/${hi.liftsTotal} vleků`;
    return '';
  }
  function weatherText(d) {
    const w = d?.weather?.today?.[state.mode === 'evening' ? 'evening' : 'day'];
    if (!w) return { v: '–', s: '' };
    const t = (w.tempMin + w.tempMax) / 2;
    return { v: `${num(t)} °C${wmo(w.code) ? ` · ${wmo(w.code)}` : ''}`, s: w.gustMax != null ? `nárazy ${num(w.gustMax)} km/h` : '' };
  }
  function busText(s) {
    const b = s.bus;
    if (!b.ok || !b.best) return { v: '–', s: 'spoj neověřen' };
    return { v: `${b.best.minutes} min · ${b.best.transfers ? `${b.best.transfers} př.` : 'přímo'}`, s: b.last?.dep ? `zpět nejpozději ${b.last.dep}` : '' };
  }
  const idosLink = (stop) => `https://idos.cz/vlakyautobusy/spojeni/?f=${encodeURIComponent('Frýdek-Místek')}&fc=1&t=${encodeURIComponent(stop || '')}`;
  const mapLink = (r) => `https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=14/${r.lat}/${r.lon}`;

  /* ---------- stamp & banner ---------- */
  function renderStamp() {
    const D = state.data;
    const el = $('#stamp');
    if (!D) { el.textContent = 'Data o provozu teď nejsou k dispozici.'; return; }
    const hiAt = D.sources?.holidayinfo?.reportedAt;
    el.innerHTML = `Aktualizováno ${esc(fmtTime(D.generatedAt))}${hiAt ? ` · hlášení holidayinfo z ${esc(fmtTime(hiAt))}` : ''} · ${esc(DAYS_LONG[state.now.dow])} ${esc(fmtDate(state.now.date + 'T12:00:00'))}`;
    const ageMin = (Date.now() - new Date(D.generatedAt)) / 60000; // real clock, not ?now=
    const failed = Object.entries(D.sources || {}).filter(([, v]) => v && v.ok === false).map(([k]) => k);
    const msgs = [];
    if (ageMin > 120) msgs.push(`Data jsou stará ${ageMin > 2880 ? `${Math.round(ageMin / 1440)} dní` : `${Math.round(ageMin / 60)} h`}, stahování na serveru asi neběží.`);
    if (failed.length) msgs.push(`Některé zdroje se teď nepodařilo načíst (${failed.join(', ')}); ukazuju poslední známé hodnoty.`);
    if (D.transit?.date !== state.now.date) msgs.push('Spoje jsou orientační (ne pro dnešní den), ověř je v IDOS.');
    const b = $('#banner');
    b.hidden = !msgs.length;
    b.innerHTML = msgs.length ? `${icon('triangle-alert')}<span>${msgs.map(esc).join(' ')}</span>` : '';
  }
  function renderMissing() {
    const b = $('#banner');
    b.hidden = false;
    b.innerHTML = `${icon('triangle-alert')}<span>Soubor s daty (data/data.json) se nepodařilo načíst. Ukazuju jen seznam areálů a orientační spoje.</span>`;
  }

  /* ---------- pick ---------- */
  function renderPick() {
    const el = $('#pick');
    const ranked = state.models.filter((m) => m.s.eligible).sort((a, b) => b.s.score - a.s.score);
    const evening = state.mode === 'evening';
    if (!ranked.length) {
      const anyOpen = state.models.filter((m) => m.d?.status === 'open').map((m) => m.r.name);
      const tonight = state.models.filter((m) => m.s.ev.state === 'yes' && m.d?.status === 'open');
      let head; let body;
      if (evening && !tonight.length) {
        head = 'Dnes večer se v okolí nelyžuje';
        body = 'Žádný otevřený areál nemá na dnešní večer potvrzené večerní lyžování.';
        const next = nextEvenings();
        if (next.length) body += ` Nejbližší: ${next.map(esc).join('; ')}.`;
        if (anyOpen.length) body += ` Přes den jede ${esc(anyOpen.join(', '))}.`;
      } else if (evening) {
        head = 'Dnes večer to autobusem nevychází';
        body = `Večer se lyžuje (${esc(tonight.map((m) => m.r.name).join(', '))}), ale poslední spoj zpět do Frýdku-Místku jede dřív, než provoz skončí.`;
      } else {
        head = 'Dnes nic, co by dávalo smysl';
        body = anyOpen.length ? 'Otevřené areály nemají rozumné spojení autobusem tam i zpět. Podívej se do seznamu níž.' : 'Podle hlášení dnes v okolí nic nejede. Zkus to zítra.';
      }
      el.innerHTML = `<div class="none card">
        <p class="label">${evening ? 'Dnešní večer' : 'Dnešek'}</p>
        <h2>${head}</h2>
        <p>${body}</p>
      </div>`;
      return;
    }
    const [top, ...rest] = ranked;
    el.innerHTML = mainCard(top, evening) + (rest.length ? `<div class="pick-alt">${rest.slice(0, 2).map(altCard).join('')}</div>` : '');
    el.classList.toggle('pick--solo', !rest.length);
    $$('.alt', el).forEach((a) => a.addEventListener('click', () => openRow(a.dataset.id)));
    wireNext(el);
    if (!OFFLINE) loadNext(top.r, $('[data-next]', el));
    animateScore($('.score-big .num', el), top.s.score);
  }

  // Upcoming evenings this week (from live week grids or fixed schedules) for open resorts.
  function nextEvenings() {
    const out = [];
    for (const m of state.models) {
      if (m.d?.status !== 'open' || !m.s.ev.week) continue;
      for (let i = state.now.dow + 1; i < 7; i++) {
        if (m.s.ev.week[i]) {
          const when = i === state.now.dow + 1 ? `zítra (${DAYS_LONG[i]})` : DAYS_ON[i];
          out.push(`${m.r.name} ${when}${m.r.evening?.from ? ` ${m.r.evening.from}–${m.r.evening.to}` : ''}`);
          break;
        }
      }
    }
    return out.slice(0, 3);
  }

  function mainCard(m, evening) {
    const { r, d, s } = m;
    const hi = d?.holidayinfo;
    const sn = snowText(d);
    const w = d?.weather?.today?.[evening ? 'evening' : 'day'];
    const b = s.bus;
    const facts = `
      <div class="fact"><span class="label">Provoz</span><span class="v">${hi?.liftsTotal ? `${hi.liftsOpen} / ${hi.liftsTotal} vleků` : 'V provozu'}</span><span class="s">${hi?.slopesKmTotal ? `${num(hi.slopesKmOpen, 1)} z ${num(hi.slopesKmTotal, 1)} km tratí` : esc(sourceName(d))}</span></div>
      <div class="fact"><span class="label">Sníh</span><span class="v">${esc(sn.v)}</span><span class="s">${esc(sn.s || '')}${hi?.newSnowCm ? `, nový ${hi.newSnowCm} cm` : ''}</span></div>
      <div class="fact"><span class="label">${evening ? 'Počasí večer' : 'Počasí přes den'}</span><span class="v">${w ? `${num(w.tempMin)} až ${num(w.tempMax)} °C` : '–'}</span><span class="s">${w ? esc(wmo(w.code) || '–') : ''}</span></div>
      <div class="fact"><span class="label">Vítr</span><span class="v">${w?.gustMax != null ? `${num(w.gustMax)} km/h` : '–'}</span><span class="s">nárazy${w ? `, ${w.snowfallSum ? `sněžení ${num(w.snowfallSum, 1)} cm` : 'bez sněžení'}` : ''}</span></div>`;
    const there = b.today ? (evening ? pickEveningOut(b) : b.best) : b.best;
    const legs = `
      <div class="leg"><span class="label">${evening ? 'Cesta tam' : 'Tam'}</span><span class="v">${there?.dep && there?.arr ? `${there.dep} → ${there.arr}` : `${there?.minutes ?? '–'} min`}</span>
        <span class="s">${there ? `${there.minutes} min, ${there.transfers ? `${there.transfers} ${plural(there.transfers, 'přestup', 'přestupy', 'přestupů')}` : 'přímý spoj'}${there.lines ? ` · ${esc(there.lines)}` : ''}` : ''}</span></div>
      <div class="leg"><span class="label">Zpět nejpozději</span><span class="v">${b.last?.dep ? `${b.last.dep}${b.last.arr ? ` → ${b.last.arr}` : ''}` : '–'}</span>
        <span class="s">${b.last?.lines ? `${esc(b.last.lines)}, ` : ''}ze zastávky ${esc(b.stop || '–')}</span></div>
      <div class="leg" data-next="${esc(r.id)}"><span class="label">Nejbližší spoj teď</span><span class="v">–</span>
        <span class="s">${OFFLINE ? 'živé hledání vypnuto' : 'hledám…'}</span></div>`;
    const evLine = evening && s.ev.state !== 'none' ? '' : '';
    return `<article class="pick-main card" data-id="${esc(r.id)}">
      <div class="pick-head">
        <div>
          <p class="label">${evening ? 'Na dnešní večer' : 'Na dnešek'} doporučuju</p>
          <h2 class="pick-name">${esc(r.name)}</h2>
          <p class="pick-place">${esc(r.place)} · ${num(r.kmFromFM)} km od F-M · ${esc(r.area)}</p>
        </div>
        <div class="score-big"><span class="num">${s.score}</span><span class="of">SKÓRE / 100</span></div>
      </div>
      <div class="facts">${facts}</div>
      <ul class="reasons">${s.why.map((x) => `<li>${icon(x.i)}<span>${esc(x.t)}</span></li>`).join('')}${s.warn.map((x) => `<li class="warn">${icon(x.i)}<span>${esc(x.t)}</span></li>`).join('')}</ul>
      ${evLine}
      <div class="trip">${legs}</div>
      <div class="actions">
        ${r.web ? `<a class="btn btn--primary" href="${esc(r.web)}" target="_blank" rel="noopener">Web areálu ${icon('arrow-up-right')}</a>` : ''}
        <a class="btn" href="${esc(idosLink(b.stop))}" target="_blank" rel="noopener">${icon('bus')}Spojení v IDOS</a>
        <a class="btn" href="${esc(mapLink(r))}" target="_blank" rel="noopener">${icon('map-pin')}Mapa</a>
      </div>
    </article>`;
  }
  // Morning departures say nothing about an evening trip, so in evening mode show only duration and transfers.
  function pickEveningOut(b) { return b.best ? { minutes: b.best.minutes, transfers: b.best.transfers, lines: b.best.lines } : null; }
  function sourceName(d) {
    return { holidayinfo: 'holidayinfo.cz', lyzovani: 'lyzovani.cz', web: 'web areálu' }[d?.statusSource] || '';
  }

  function altCard(m) {
    const { r, d, s } = m;
    const sn = snowText(d);
    const bt = busText(s);
    return `<button type="button" class="alt card" data-id="${esc(r.id)}">
      <span class="alt-top"><span class="alt-name">${esc(r.name)}</span><span class="alt-score">${s.score}</span></span>
      <span class="alt-line">${icon('cable-car')}<span>${esc(liftsText(d) || 'v provozu')}${sn.v !== '–' ? ` · ${esc(sn.v)}` : ''}</span></span>
      ${state.mode === 'evening' && s.ev.state === 'yes' ? `<span class="alt-line">${icon('moon')}<span>večer ${esc(s.ev.hours || '')}</span></span>` : ''}
      <span class="alt-line">${icon('bus')}<span>${esc(bt.v)}${bt.s ? `, ${esc(bt.s)}` : ''}</span></span>
      ${s.warn[0] ? `<span class="alt-line">${icon('triangle-alert')}<span>${esc(s.warn[0].t)}</span></span>` : ''}
    </button>`;
  }

  /* ---------- list ---------- */
  function filtered() {
    let list = state.models.slice();
    if (state.filter === 'open') list = list.filter((m) => m.d?.status === 'open');
    if (state.filter === 'evening') list = list.filter((m) => m.s.ev.state === 'yes' || m.s.ev.state === 'maybe');
    if (state.filter === 'bus') list = list.filter((m) => m.s.bus.ok && m.s.bus.best?.minutes <= 75);
    const key = {
      score: (m) => -(m.s.score + (m.s.eligible ? 1000 : 0) + (m.d?.status === 'open' ? 500 : 0)),
      km: (m) => m.r.kmFromFM,
      bus: (m) => (m.s.bus.ok && m.s.bus.best?.minutes != null ? m.s.bus.best.minutes : 9999),
      snow: (m) => -(m.d?.holidayinfo?.snowMax ?? m.d?.lyzovani?.snowCm ?? -1),
    }[state.sort];
    return list.sort((a, b) => key(a) - key(b) || a.r.kmFromFM - b.r.kmFromFM);
  }

  function renderList() {
    const ol = $('#rows');
    const tpl = $('#tpl-row');
    const list = filtered();
    ol.textContent = '';
    $('#empty').hidden = list.length > 0;
    for (const m of list) {
      const { r, d, s } = m;
      const li = tpl.content.firstElementChild.cloneNode(true);
      li.dataset.id = r.id;
      li.dataset.status = d?.status || 'unknown';
      li.dataset.dim = d?.status === 'open' ? '0' : '1';
      $('.r-name', li).textContent = r.name + (r.country !== 'CZ' ? ` (${r.country})` : '');
      $('.r-place', li).textContent = `${r.place} · ${num(r.kmFromFM)} km`;
      $('.r-status', li).outerHTML = statusBadge(d);
      $('.r-lifts', li).textContent = liftsText(d);
      const sn = snowText(d); $('.r-snow', li).textContent = sn.v; $('.r-snow-sub', li).textContent = sn.s;
      const w = weatherText(d); $('.r-temp', li).textContent = w.v; $('.r-wind', li).textContent = w.s;
      const bt = busText(s); $('.r-bus', li).textContent = bt.v; $('.r-bus-sub', li).textContent = bt.s;
      $('.r-eve', li).outerHTML = eveBadge(s.ev);
      $('.r-score', li).textContent = d?.status === 'open' ? s.score : '–';
      const btn = $('.row-main', li);
      btn.setAttribute('aria-controls', `d-${r.id}`);
      $('.row-detail', li).id = `d-${r.id}`;
      btn.addEventListener('click', () => toggleRow(li, m));
      if (state.open.has(r.id)) toggleRow(li, m, true);
      ol.appendChild(li);
    }
  }

  function toggleRow(li, m, force) {
    const det = $('.row-detail', li);
    const btn = $('.row-main', li);
    const show = force ?? det.hidden;
    if (show) { det.innerHTML = detailHtml(m); wireNext(det); state.open.add(m.r.id); } else state.open.delete(m.r.id);
    det.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    if (show && !reduceMotion && window.gsap && force === undefined) gsap.from(det, { opacity: 0, y: -6, duration: 0.35, ease: 'power3.out' });
  }

  function openRow(id) {
    state.filter = 'all'; syncChips();
    renderList();
    const li = $(`.row[data-id="${CSS.escape(id)}"]`);
    if (!li) return;
    const m = state.models.find((x) => x.r.id === id);
    if ($('.row-detail', li).hidden) toggleRow(li, m);
    li.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  function detailHtml(m) {
    const { r, d, s } = m;
    const hi = d?.holidayinfo; const lz = d?.lyzovani;
    const ev = s.ev; const e = r.evening || {};
    const b = s.bus;
    const week = ev.week ? `<p class="mono">${DAYS.map((x, i) => (ev.week[i] ? `<strong>${x}</strong>` : `<span class="muted">${x}</span>`)).join(' ')}</p>` : '';
    const provoz = [
      hi ? `<p>${hi.open ? 'V provozu' : 'Zavřeno'}${hi.liftsTotal ? `, ${hi.liftsOpen}/${hi.liftsTotal} vleků` : ''}${hi.slopesKmTotal ? `, ${num(hi.slopesKmOpen, 1)} z ${num(hi.slopesKmTotal, 1)} km` : ''}.</p>` : '',
      hi?.snowMax != null ? `<p>Sníh ${hi.snowMin !== hi.snowMax ? `${hi.snowMin}–${hi.snowMax}` : hi.snowMax} cm${hi.snowType ? `, ${esc(hi.snowType)}` : ''}${hi.tempC != null ? `, ${num(hi.tempC)} °C` : ''}.</p>` : '',
      lz ? `<p>lyzovani.cz (${lz.reportedDate ? fmtDate(lz.reportedDate) : '?'}): ${lz.running ? 'vleky jedou' : 'vleky nejedou'}${lz.snowCm ? `, ${lz.snowCm} cm` : ''}.</p>` : '',
      !hi && !lz ? '<p class="muted">Areál nehlásí stav online. Ověř na webu nebo telefonem.</p>' : '',
      r.note ? `<p class="muted">${esc(r.note)}</p>` : '',
    ].join('');
    const vecer = [
      ev.state === 'yes' ? `<p><strong>Dnes ano</strong>${ev.hours ? `, ${esc(ev.hours)}` : ''}.</p>` : ev.state === 'no' ? `<p>Dnes ne (${esc(ev.why)}).</p>` : ev.state === 'none' ? `<p>${esc(ev.why)}</p>` : ev.state === 'maybe' ? `<p>Možná: ${esc(ev.why)}.</p>` : '<p class="muted">Večerní provoz neověřen.</p>',
      week,
      e.offered && (e.from || e.to) && ev.state !== 'yes' ? `<p>Obvykle ${esc(e.from || '?')}–${esc(e.to || '?')}.</p>` : '',
      e.litSlopes?.length ? `<p>Osvětleno: ${esc(e.litSlopes.join(', '))}.</p>` : '',
      e.note && e.offered ? `<p class="muted">${esc(e.note)}</p>` : '',
    ].join('');
    const bus = b.ok ? [
      `<p>Zastávka <strong>${esc(b.stop || r.bus?.stopName || '–')}</strong>${r.bus?.walkKm ? `, ${num(r.bus.walkKm, 1)} km pěšky` : ''}.</p>`,
      b.first?.dep ? `<p>První ráno: ${b.first.dep} → ${b.first.arr} (${b.first.minutes} min${b.first.lines ? `, ${esc(b.first.lines)}` : ''}).</p>` : '',
      b.best ? `<p>Nejrychlejší: ${b.best.dep ? `${b.best.dep} → ${b.best.arr}, ` : ''}${b.best.minutes} min, ${b.best.transfers ? `${b.best.transfers} př.` : 'přímo'}${b.best.lines ? ` (${esc(b.best.lines)})` : ''}.</p>` : '',
      b.last?.dep ? `<p>Poslední zpět: <strong>${b.last.dep}</strong>${b.last.arr ? ` → ${b.last.arr} ve F-M` : ''}.</p>` : '',
      !b.today ? '<p class="muted">Orientačně podle soboty 12. 12., dnešní jízdní řád zatím nemám.</p>' : '',
      `<p data-next="${esc(r.id)}"><button type="button" class="btn btn--small" data-next-btn>${icon('clock')}Najít nejbližší spoj</button> <span class="s"></span></p>`,
    ].join('') : `<p class="muted">Spojení z F-M nemám ověřené${r.note ? `. ${esc(r.note)}` : ''}.</p>`;
    const src = [d?.statusSource ? `Stav: ${sourceName(d)}` : '', ev.source ? `večer: ${ev.source}` : e.source ? `večer: ${e.source}` : ''].filter(Boolean).join(' · ');
    return `<div><h4 class="label">Provoz a sníh</h4>${provoz}</div>
      <div><h4 class="label">Večerní lyžování</h4>${vecer}</div>
      <div><h4 class="label">Autobus z F-M</h4>${bus}</div>
      <div class="actions">
        ${r.web ? `<a class="btn" href="${esc(r.web)}" target="_blank" rel="noopener">Web areálu ${icon('arrow-up-right')}</a>` : ''}
        ${b.ok ? `<a class="btn" href="${esc(idosLink(b.stop))}" target="_blank" rel="noopener">${icon('bus')}IDOS</a>` : ''}
        <a class="btn" href="${esc(mapLink(r))}" target="_blank" rel="noopener">${icon('map-pin')}Mapa</a>
      </div>
      ${src ? `<p class="src">${esc(src)}</p>` : ''}`;
  }

  /* ---------- live next departure (Transitous, on demand, cached) ---------- */
  function wireNext(root) {
    $$('[data-next-btn]', root).forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const holder = btn.closest('[data-next]');
      const r = state.cfg.resorts.find((x) => x.id === holder.dataset.next);
      loadNext(r, holder);
    }));
  }

  async function loadNext(r, holder) {
    if (!holder || !r?.bus?.stopId) return;
    const out = $('.s', holder);
    const v = $('.v', holder);
    const key = `zl-next-${r.id}`;
    const set = (main, sub) => { if (v) { v.textContent = main; if (out) out.textContent = sub; } else if (out) out.textContent = `${main}${sub ? `, ${sub}` : ''}`; };
    try {
      const c = JSON.parse(localStorage.getItem(key) || 'null');
      if (c && Date.now() - c.t < 10 * 60 * 1000 && new Date(c.dep) > new Date()) { show(c); return; }
    } catch (_) { /* ignore */ }
    if (OFFLINE) { set('–', 'živé hledání vypnuto'); return; }
    set('…', 'hledám spoj');
    try {
      const q = new URLSearchParams({ fromPlace: state.cfg.origin.stopId, toPlace: r.bus.stopId, time: new Date().toISOString(), numItineraries: '3' });
      const res = await fetch(`${TRANSITOUS}?${q}`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(res.status);
      const j = await res.json();
      const it = (j.itineraries || []).filter((x) => (x.legs || []).some((l) => l.mode !== 'WALK')).sort((a, b) => a.startTime.localeCompare(b.startTime))[0];
      if (!it) { set('–', 'dnes už nic nejede'); return; }
      const legs = it.legs.filter((l) => l.mode !== 'WALK');
      const c = { t: Date.now(), dep: it.startTime, arr: it.endTime, tr: it.transfers ?? legs.length - 1, lines: legs.map((l) => l.routeShortName || l.mode).join('+') };
      try { localStorage.setItem(key, JSON.stringify(c)); } catch (_) { /* ignore */ }
      show(c);
    } catch (e) {
      set('–', 'vyhledávání spojů teď nejde');
    }
    function show(c) { set(`${fmtTime(c.dep)} → ${fmtTime(c.arr)}`, `${c.lines}, ${c.tr ? `${c.tr} př.` : 'přímo'}`); }
  }

  /* ---------- motion ---------- */
  function animateScore(el, to) {
    if (!el || reduceMotion || !window.gsap) return;
    const o = { v: 0 };
    gsap.to(o, { v: to, duration: 0.9, ease: 'power3.out', onUpdate: () => { el.textContent = Math.round(o.v); } });
  }
  function intro() {
    if (reduceMotion || !window.gsap) return;
    gsap.from('.hero > *', { opacity: 0, y: 14, duration: 0.7, ease: 'power3.out', stagger: 0.06 });
    gsap.from('#pick > *, #pick .alt', { opacity: 0, y: 18, duration: 0.7, ease: 'power3.out', stagger: 0.08, delay: 0.1 });
    gsap.from('#rows > .row:nth-child(-n+10)', { opacity: 0, y: 8, duration: 0.5, ease: 'power2.out', stagger: 0.03, delay: 0.25 });
  }
  function swapPick() {
    if (reduceMotion || !window.gsap) { renderPick(); return; }
    gsap.to('#pick', { opacity: 0, y: 6, duration: 0.15, ease: 'power2.in', onComplete: () => { renderPick(); gsap.to('#pick', { opacity: 1, y: 0, duration: 0.4, ease: 'power3.out' }); } });
  }

  /* ---------- controls ---------- */
  function syncChips() { $$('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.filter === state.filter))); }
  function setMode(mode, animate = true) {
    state.mode = mode;
    $$('.seg-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
    buildModels();
    animate ? swapPick() : renderPick();
    renderList();
    const u = new URL(location.href); u.searchParams.set('mode', mode); history.replaceState(null, '', u);
  }
  function wire() {
    $$('.seg-btn').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $$('.chip').forEach((c) => c.addEventListener('click', () => { state.filter = c.dataset.filter; syncChips(); renderList(); }));
    $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; renderList(); });
  }

  /* ---------- boot ---------- */
  async function getJson(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res.json();
  }
  async function boot() {
    wire();
    try {
      state.cfg = await getJson('data/resorts.json');
    } catch (e) {
      $('#pick').innerHTML = '<div class="none card"><h2>Seznam areálů se nenačetl</h2><p>Zkus stránku obnovit.</p></div>';
      return;
    }
    try { state.data = await getJson('data/data.json'); } catch (_) { state.data = null; }
    const m = params.get('mode');
    const auto = toMin(state.now.hm) >= 15 * 60 + 30 ? 'evening' : 'day';
    state.mode = m === 'day' || m === 'evening' ? m : auto;
    $$('.seg-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === state.mode)));
    state.data ? renderStamp() : (renderMissing(), $('#stamp').textContent = 'Bez aktuálních dat');
    buildModels();
    renderPick();
    renderList();
    intro();
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
