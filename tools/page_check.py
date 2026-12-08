#!/usr/bin/env python3
"""Headless check + screenshots for the Ski Monitor page.

usage: page_check.py BASE_URL [--shots DIR] [--now 2026-12-08T11:00] [--evening-now 2026-12-08T18:30]
Loads the page in light + dark, day + evening and mobile 390 px with ?offline=1 (no live Transitous calls),
fails on console errors, page errors, failed same-origin requests or missing content.
"""
import argparse, json, os, sys

PY_CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('base')
    ap.add_argument('--shots')
    ap.add_argument('--now', default=None)
    ap.add_argument('--evening-now', default=None)
    a = ap.parse_args()
    from playwright.sync_api import sync_playwright

    views = [
        ('light-day-1280', 'light', 'day', a.now, 1280, 900),
        ('dark-day-1280', 'dark', 'day', a.now, 1280, 900),
        ('light-evening-1280', 'light', 'evening', a.evening_now or a.now, 1280, 900),
        ('dark-evening-1280', 'dark', 'evening', a.evening_now or a.now, 1280, 900),
        ('light-day-390', 'light', 'day', a.now, 390, 844),
        ('dark-evening-390', 'dark', 'evening', a.evening_now or a.now, 390, 844),
    ]
    resorts = json.load(open(os.path.join(os.path.dirname(__file__), '..', 'data', 'resorts.json')))['resorts']
    problems = []
    with sync_playwright() as p:
        kw = {'executable_path': PY_CHROME} if os.path.exists(PY_CHROME) else {}
        br = p.chromium.launch(**kw)
        for name, theme, mode, now, w, h in views:
            ctx = br.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 600 else 1,
                                 color_scheme=theme, locale='cs-CZ', timezone_id='Europe/Prague')
            page = ctx.new_page()
            errs = []
            page.on('console', lambda m, errs=errs: errs.append(f'console.{m.type}: {m.text}') if m.type == 'error' else None)
            page.on('pageerror', lambda e, errs=errs: errs.append(f'pageerror: {e}'))
            page.on('requestfailed', lambda r, errs=errs: errs.append(f'requestfailed: {r.url}'))
            page.on('response', lambda r, errs=errs: errs.append(f'HTTP {r.status}: {r.url}') if r.status >= 400 else None)
            q = f'?offline=1&mode={mode}' + (f'&now={now}' if now else '')
            page.goto(a.base + q, wait_until='networkidle')
            page.evaluate(f"document.documentElement.setAttribute('data-theme', '{theme}')")
            page.wait_for_timeout(1400)  # let GSAP intro + count-up finish
            rows = page.locator('#rows > li').count()
            pick = page.locator('#pick .pick-main, #pick .none').count()
            if rows != len(resorts):
                errs.append(f'expected {len(resorts)} rows, got {rows}')
            if pick != 1:
                errs.append('recommendation block missing')
            if page.locator('text=undefined').count() or page.locator('text=NaN').count():
                errs.append('"undefined"/"NaN" rendered on page')
            if a.shots:
                os.makedirs(a.shots, exist_ok=True)
                page.screenshot(path=os.path.join(a.shots, f'{name}.png'), full_page=True)
            status = 'ok' if not errs else 'FAIL'
            print(f'{status:4} {name}: rows={rows} pick={pick}')
            problems += [f'{name}: {e}' for e in errs]
            ctx.close()
        br.close()
    for x in problems:
        print('  ' + x, file=sys.stderr)
    sys.exit(1 if problems else 0)

if __name__ == '__main__':
    main()
