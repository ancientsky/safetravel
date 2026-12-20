// SafeTravel TW — trip.html (出國前旅遊安全查詢) smoke test (Playwright + Chromium).
//
// Usage:   node tests/trip-smoke.mjs [pageURL]      (default http://localhost:8080/trip.html)
// Env:     SHOTS_DIR      screenshot directory            (default ./tests/shots)
//          CHROMIUM_PATH  optional chromium/headless_shell binary to use instead of the
//                         Playwright-managed browser
//          HEADED=1       run with a visible browser window
//
// This script starts nothing. Serve the site first:  python -m http.server -d web 8080
// Exit code: 0 when every check passes, 1 otherwise (a summary is printed).

import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { declaredAlerts, staleLiftedAlerts, codeOnlyAlerts, CDC_LEVELS_URL } from './global-declared.mjs';

const PAGE_URL = new URL(process.argv[2] || 'http://localhost:8080/trip.html').href;
const SHOTS_DIR = path.resolve(process.env.SHOTS_DIR || path.join('tests', 'shots'));
const MAP_PATHS = '[data-testid="map"] path.ct';
const CARD = '[data-testid="card"]';
const TABLE_ROWS = '[data-testid="dest-table"] tbody tr';
const WX = '[data-testid="weather"]';
const WX_CITY = `${WX} [data-testid="wx-city"]:not([hidden])`;
const CJK = /[\u3400-\u9fff]/;

const results = [];
const warnings = [];
const consoleErrors = [];

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

// ONLY=<regex> (env) runs just the checks whose name matches (some checks rely on earlier ones; skipped = not recorded)
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function check(name, fn) {
  if (ONLY && !ONLY.test(name)) return true;
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : '');
    return true;
  } catch (err) {
    record(name, false, (err && err.message ? err.message : String(err)).split('\n')[0]);
    return false;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** Cells of one line of the exported CSV (every cell is quoted, "" inside a cell). */
const csvCells = (line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'));
/** Exported CSV file → { head, rows, col: name → index } (BOM stripped, CRLF lines). */
function readCsv(file) {
  const lines = readFileSync(file).toString('utf8').replace(/^\uFEFF/, '').trim().split(/\r\n/);
  const head = csvCells(lines[0]);
  return { head, rows: lines.slice(1).map(csvCells), col: Object.fromEntries(head.map((k, i) => [k, i])) };
}

const visibleRows = (page) => page.locator(`${TABLE_ROWS}:not([hidden])`).count();

// ---- phone layout (screens up to 760 px): short lists with "show all", sticky section chips, back to top ----
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const PHONE_FIRST = { cl: 6, wx: 6, t: 8 }; // items before "show all": trip-clinics.js, trip-weather.js, trip-table.js
const WIDE_FIRST = { cl: 12, wx: 24, t: 40 }; // the same on wider screens
const VIEW_OF = { cl: 'clinics', wx: 'weather', t: 'all' }; // the tab (js/trip-views.js) each list is on
const LISTS = [
  { key: 'cl', item: '[data-testid="cl-card"]', btn: '[data-testid="cl-more"]', host: '#cl-list' },
  { key: 'wx', item: '[data-testid="wx-city"]:not([hidden])', btn: '[data-testid="wx-more"]', host: '#wx-panel' },
  { key: 't', item: '#dest-table tbody tr:not([hidden])', btn: '[data-testid="t-more"]', host: '#dest-table' },
];
/** A fresh phone-sized page on trip.html (`tail` = query + hash), loaded with its clinics and weather in. */
async function openPhone(context, tail = '', opts = {}) {
  const ctx = await context.browser().newContext({ ...PHONE, ...opts });
  const p = await ctx.newPage();
  p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  p.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}${tail}`, { waitUntil: 'load' });
  await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
  await p.waitForSelector('[data-testid="cl-card"]', { state: 'attached', timeout: 15000 });
  return { ctx, p };
}
/** Open one of the four section tabs; `expand`: also press its list's "show all". */
async function showView(p, view, { expand = false, tap = false } = {}) {
  const tab = p.locator(`[data-testid="view-${view}"]`);
  if (tap) await tab.tap(); else await tab.click();
  const btn = { clinics: 'cl-more', weather: 'wx-more', all: 't-more' }[view];
  if (expand && btn && await p.$eval(`[data-testid="${btn}"]`, (b) => !b.hidden && b.getAttribute('aria-expanded') === 'false')) {
    await p.locator(`[data-testid="${btn}"]`).click();
  }
}
/** [rendered (laid out), all] elements matching `sel`. */
const shownOf = (p, sel) => p.$$eval(sel, (els) => [els.filter((e) => e.offsetParent !== null).length, els.length]);
const isShown = (p, sel) => p.$eval(sel, (e) => !e.hidden && getComputedStyle(e).display !== 'none');
const scrollY = (p) => p.evaluate(() => Math.round(window.scrollY));
const cardOpen = (p) => p.$eval('#card', (c) => !c.hidden);
// visible city cards (a card or its region group may be hidden)
const wxCities = (page) => page.$$eval(`${WX} [data-testid="wx-city"]`, (els) => els.filter((e) => e.offsetParent !== null).length);

async function main() {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const browser = await chromium.launch({
    headless: !process.env.HEADED,
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

  try {
    await run(page, context);
  } finally {
    await browser.close();
    finish();
  }
}

async function run(page, context) {
  await check('page loads without console errors', async () => {
    const resp = await page.goto(PAGE_URL, { waitUntil: 'load' });
    assert(resp && resp.ok(), `HTTP ${resp && resp.status()}`);
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    const title = await page.title();
    assert(title.includes('出國前旅遊安全查詢'), `unexpected title "${title}"`);
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    assert(theme === 'light', `default theme should be light, got ${theme}`);
    assert(consoleErrors.length === 0, `${consoleErrors.length} console error(s): ${consoleErrors[0]}`);
    return title;
  });

  await check('map renders > 150 country paths', async () => {
    const n = await page.locator(MAP_PATHS).count();
    assert(n > 150, `only ${n} paths`);
    return `${n} paths`;
  });

  await check('switching map tabs changes fills', async () => {
    const fills = () => page.$$eval(MAP_PATHS, (els) => els.map((e) => getComputedStyle(e).fill).join('|'));
    const before = await fills();
    const kh1 = await page.$eval('[data-testid="map"] path.ct[data-iso="KH"]', (e) => getComputedStyle(e).fill);
    await page.locator('[data-testid="tab-cdc"]').click();
    const after = await fills();
    const kh2 = await page.$eval('[data-testid="map"] path.ct[data-iso="KH"]', (e) => getComputedStyle(e).fill);
    assert(await page.locator('[data-testid="tab-cdc"]').getAttribute('aria-selected') === 'true', 'tab not selected');
    assert(before !== after, 'fills unchanged');
    assert(kh1 !== kh2, `Cambodia fill unchanged (${kh1})`);
    await page.locator('[data-testid="tab-mofa"]').click();
    return `KH ${kh1} → ${kh2}`;
  });

  await check('search 柬埔寨 opens the card with 第三級 and a 第四級 area', async () => {
    const input = page.locator('[data-testid="search"]');
    await input.fill('柬埔寨');
    await page.locator('#q-list [role="option"]').first().waitFor({ timeout: 4000 });
    await input.press('Enter');
    await page.locator(CARD).waitFor({ state: 'visible', timeout: 4000 });
    const title = await page.locator('#card-title').textContent();
    assert(title.includes('柬埔寨'), `card title "${title}"`);
    const mofa = await page.locator(`${CARD} .rate-mofa .big`).textContent();
    assert(mofa.includes('第三級'), `MOFA badge "${mofa}"`);
    const areas = await page.locator(`${CARD} .area`).allTextContents();
    assert(areas.some((a) => a.includes('第四級')), 'no area with 第四級');
    const hash = await page.evaluate(() => location.hash);
    assert(hash === '#KH', `hash ${hash}`);
    // lazy full text + epidemics
    await page.locator(`${CARD} .rate-mofa > details.more summary`).click();
    await page.waitForFunction(() => document.querySelector('#card .rate-mofa > details.more .fulltext')?.dataset.loaded === '1', null, { timeout: 6000 });
    await page.waitForFunction(() => !document.querySelector('#card .epi-list')?.hasAttribute('aria-busy'), null, { timeout: 8000 });
    return `${areas.length} area(s), hash ${hash}`;
  });

  await check('deep link trip.html#JP opens the card on load', async () => {
    const p2 = await context.newPage();
    p2.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    await p2.goto(`${PAGE_URL.split('#')[0]}#JP`, { waitUntil: 'load' });
    await p2.locator(CARD).waitFor({ state: 'visible', timeout: 8000 });
    const title = await p2.locator('#card-title').textContent();
    await p2.close();
    assert(title.includes('日本'), `card title "${title}"`);
    return title;
  });

  await check('the four sections below the map are tabs: one at a time, arrow keys, header chips, ?view= and #weather', async () => {
    const shown = () => page.evaluate(() => ['clinics', 'weather', 'changes', 'all'].filter((id) => !document.getElementById(id).hidden).join());
    const first = await shown();
    await page.locator('[data-testid="view-weather"]').click();
    const wx = await shown();
    const sel = await page.locator('[data-testid="view-weather"]').getAttribute('aria-selected');
    await page.keyboard.press('ArrowRight');
    const right = await shown();
    const focused = await page.evaluate(() => document.activeElement?.dataset.testid);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.jump a[href="#all"]').click();
    await page.waitForTimeout(300);
    const chip = await shown();
    const top = await page.$eval('#all', (e) => Math.round(e.getBoundingClientRect().top));
    assert(first === 'clinics' && wx === 'weather' && sel === 'true', `start ${first}, after click ${wx} (${sel})`);
    assert(right === 'changes' && focused === 'view-changes', `ArrowRight → ${right}, focus ${focused}`);
    assert(chip === 'all' && top >= 40 && top < 140, `chip #all → ${chip}, section top at ${top}px`);
    const base = PAGE_URL.split('#')[0].split('?')[0];
    const out = [];
    for (const [tail, want] of [['?view=changes', 'changes'], ['#weather', 'weather'], ['?view=bogus', 'clinics']]) {
      const p2 = await context.newPage();
      p2.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
      await p2.goto(`${base}${tail}`, { waitUntil: 'load' });
      await p2.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      const got = await p2.evaluate(() => ['clinics', 'weather', 'changes', 'all'].filter((id) => !document.getElementById(id).hidden).join());
      await p2.close();
      assert(got === want, `${tail} shows ${got}, expected ${want}`);
      out.push(`${tail} → ${got}`);
    }
    await showView(page, 'all', { expand: true });
    return out.join(', ');
  });

  await check('table has > 150 rows and 「需特別注意」 reduces it', async () => {
    const total = await visibleRows(page);
    assert(total > 150, `only ${total} rows`);
    await page.locator('[data-testid="preset-attention"]').click();
    const filtered = await visibleRows(page);
    assert(filtered > 0 && filtered < total, `preset gave ${filtered} of ${total}`);
    await page.locator('[data-testid="preset-attention"]').click();
    const back = await visibleRows(page);
    assert(back === total, `toggle off gave ${back}`);
    return `${total} → ${filtered}`;
  });

  await check('sorting a column sets aria-sort', async () => {
    await page.locator('[data-testid="dest-table"] th[data-key="name"] button').click();
    const s = await page.locator('[data-testid="dest-table"] th[data-key="name"]').getAttribute('aria-sort');
    assert(s === 'ascending', `aria-sort=${s}`);
    await page.locator('[data-testid="dest-table"] th[data-key="mofa"] button').click();
    return s;
  });

  await check('CSV export: BOM + CRLF, ASCII column names + schema version, levels per scope, CDC fetch time (#46)', async () => {
    await page.locator('[data-testid="preset-attention"]').click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 6000 }),
      page.locator('[data-testid="export-csv"]').click(),
    ]);
    const file = path.join(SHOTS_DIR, 'trip-export.csv');
    await download.saveAs(file);
    await page.locator('[data-testid="preset-attention"]').click();
    const buf = readFileSync(file);
    assert(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, 'missing BOM');
    const text = buf.toString('utf8').slice(1);
    assert(text.endsWith('\r\n') && !/[^\r]\n/.test(text), 'not CRLF');
    const { head, rows, col } = readCsv(file);
    assert(head.every((c) => /^[a-z][a-z0-9_]*$/.test(c)) && head[0] === 'schema_version' && head[1] === 'iso2', `header ${head.slice(0, 6).join('|')}`);
    assert(rows.length > 10, `${rows.length} rows`);
    assert(rows.every((r) => r.length === head.length), 'a row has a different number of cells');
    assert(new Set(rows.map((r) => r[col.schema_version])).size === 1 && /^safetravel-trip-csv\/\d+$/.test(rows[0][col.schema_version]), 'schema version');
    assert(rows.every((r) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(r[col.cdc_fetched_at])), `fetch time "${rows[0][col.cdc_fetched_at]}"`);
    const lv = (r, k) => +r[col[k]];
    assert(rows.every((r) => ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'].every((k) => /^[0-3]$/.test(r[col[k]]))
      && lv(r, 'cdc_level_max') === Math.max(lv(r, 'cdc_level_national'), lv(r, 'cdc_level_area_max'), lv(r, 'cdc_level_global_background'))),
    `levels ${rows.slice(0, 3).map((r) => r.slice(col.cdc_level_max, col.cdc_level_max + 4).join('/')).join(' ')}`);
    assert(rows.every((r) => ['ok', 'not_listed'].includes(r[col.cdc_status]) && r[col.cdc_freshness] === 'current'), 'status / freshness');
    const isos = rows.map((r) => r[col.iso2]);
    assert(isos.join() === [...isos].sort().join(), 'rows not sorted by ISO code');
    return `${download.suggestedFilename()} · ${rows.length} rows · ${head.length} columns · fetched ${rows[0][col.cdc_fetched_at]}`;
  });

  // #46: not obtained. alerts.json missing (404) or malformed (truncated), warnings.json missing: the affected columns
  // stay empty with status "unavailable" and a reason code, never 0.
  await check('CSV "not obtained": alerts.json 404 / truncated, warnings.json 404 → empty cells + status + reason, never 0 (#46)', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const cut = { ...real, countries: Object.fromEntries(Object.entries(real.countries).filter(([k]) => ['JP', 'TH'].includes(k))) };
    const cases = [
      ['alerts-404', '**/data/alerts.json*', (r) => r.fulfill({ status: 404, body: 'missing' }), 'alerts_load_failed'],
      ['alerts-cut', '**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(cut) }), 'alerts_malformed'],
      ['warnings-404', '**/data/warnings.json*', (r) => r.fulfill({ status: 404, body: 'missing' }), 'warnings_load_failed'],
    ];
    const out = [];
    for (const [name, glob, handler, reason] of cases) {
      const pa = await context.newPage();
      await pa.route(glob, handler);
      await pa.goto(PAGE_URL.split('#')[0], { waitUntil: 'load' });
      await pa.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await showView(pa, 'all');
      const [download] = await Promise.all([pa.waitForEvent('download', { timeout: 6000 }), pa.locator('[data-testid="export-csv"]').click()]);
      const file = path.join(SHOTS_DIR, `trip-export-${name}.csv`);
      await download.saveAs(file);
      await pa.close();
      const { rows, col } = readCsv(file);
      assert(rows.length > (name === 'warnings-404' ? 100 : 100), `${name}: ${rows.length} rows`);
      const p = name.startsWith('alerts') ? 'cdc' : 'mofa';
      const cells = p === 'cdc' ? ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background', 'cdc_fetched_at', 'cdc_effective']
        : ['mofa_level', 'mofa_level_max', 'mofa_source', 'mofa_updated'];
      const bad = rows.filter((r) => r[col[`${p}_status`]] !== 'unavailable' || r[col[`${p}_reason`]] !== reason || cells.some((k) => r[col[k]] !== ''));
      assert(!bad.length, `${name}: ${bad.length} rows wrong, e.g. ${bad[0] && cells.map((k) => `${k}=${bad[0][col[k]]}`).join(' ')} status=${bad[0]?.[col[`${p}_status`]]}`);
      out.push(`${name} → ${reason} (${rows.length} rows)`);
    }
    return out.join(' · ');
  });
  await check('#41 an alerts.json that loads but is incomplete counts as missing: notice, card says "cannot be determined", not "no notice"', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    // cut off after 2 countries while the file declares all of them (country_count, #41): truncated, not "few notices"
    const cut = { ...real, countries: Object.fromEntries(Object.entries(real.countries).filter(([k]) => ['JP', 'TH'].includes(k))), country_count: Object.keys(real.countries).length };
    const pa = await context.newPage();
    await pa.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(cut) }));
    await pa.goto(`${PAGE_URL.split('#')[0]}#JP`, { waitUntil: 'load' });
    await pa.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await pa.waitForSelector('#card .rate-cdc', { timeout: 10000 });
    const r = await pa.evaluate(() => ({ cdc: document.querySelector('#card .rate-cdc').textContent, page: document.body.textContent }));
    await pa.close();
    assert(/等級無法判定/.test(r.cdc) && !/目前無針對性建議/.test(r.cdc), `CDC block: ${r.cdc.slice(0, 120)}`);
    assert(/疾管署旅遊疫情建議資料暫時無法載入/.test(r.page), 'no "CDC data unavailable" notice');
    return 'truncated file (2 of the declared countries) → notice + "cannot be determined" on the JP card';
  });

  // #46: research CSV on synthetic data, exported from the Chinese AND the English page. JP: global background only;
  // US: nationwide L1 + one area L2 (area higher than national) + global L1; CN: L2 in areas + global L1, rated by
  // the MAC; NZ/IS/NO: not listed by CDC (true zero); KR: only some areas rated by MOFA. meta.json says the last CDC
  // refresh failed (ok:false) and when it was attempted. The two files must be byte-identical.
  await check('CSV: zh and en exports byte-identical; area > national, global-only, true zero, MAC, areas-only, stale CDC refresh (#46)', async () => {
    const files = {};
    for (const lang of ['zh', 'en']) {
      const pa = await context.newPage();
      await pa.route('**/data/alerts.json*', async (r) => {
        const res = await r.fetch();
        const a = await res.json();
        const g = { disease: '新冠併發重症', level: 1, effective: '2023-11-01', area_zh: '', area_en: '', iso_sub: '', global: true };
        a.generated_at = '2026-12-19T12:00:00+08:00'; // the export time: must never show up as the CDC time
        // the file's own copy of the download record says the same as meta.json's (the pipeline writes both)
        a.source = { ...a.source, ok: false, fetched_at: '2026-12-01T03:04:05+08:00', attempted_at: '2026-12-19T16:46:00+08:00' };
        a.countries = { // keep the real countries and override three
          ...a.countries,
          JP: { name_zh: '日本', name_en: 'Japan', max_level: 1, alerts: [g] },
          US: { name_zh: '美國', name_en: 'United States', max_level: 2, alerts: [
            { disease: '麻疹', level: 1, effective: '2026-11-17', area_zh: '', area_en: '', iso_sub: '' },
            { disease: '新型A型流感', level: 2, effective: '2026-05-19', area_zh: '內布拉斯加州', area_en: 'Nebraska', iso_sub: 'US-NE' }, g] },
          CN: { name_zh: '中國大陸', name_en: 'China (mainland)', max_level: 2, alerts: [
            { disease: '新型A型流感', level: 2, effective: '2026-12-04', area_zh: '內蒙古自治區', area_en: 'Inner Mongolia', iso_sub: 'CN-15' },
            { disease: '新型A型流感', level: 2, effective: '2026-10-27', area_zh: '遼寧省', area_en: 'Liaoning', iso_sub: 'CN-21' }, g] },
        };
        for (const iso of ['NZ', 'IS', 'NO']) delete a.countries[iso]; // not listed by CDC → level 0 rows (#62)
        a.country_count = Object.keys(a.countries).length; // the declared count must match, or the file counts as cut off (#41)
        await r.fulfill({ response: res, json: a });
      });
      await pa.route('**/data/warnings.json*', async (r) => {
        const res = await r.fetch();
        const w = await res.json();
        w.countries.CN = { ...w.countries.CN, source: 'mac', level: 3, max_level: 3 };
        w.countries.JP = { ...w.countries.JP, source: 'mofa', level: 1, max_level: 1 };
        w.countries.KR = { ...w.countries.KR, source: 'mofa', level: null, max_level: 2 }; // only some areas rated
        await r.fulfill({ response: res, json: w });
      });
      await pa.route('**/data/meta.json*', async (r) => {
        const res = await r.fetch();
        const m = await res.json();
        m.sources.alerts = { ...m.sources.alerts, ok: false, fetched_at: '2026-12-01T03:04:05+08:00', attempted_at: '2026-12-19T16:46:00+08:00' };
        await r.fulfill({ response: res, json: m });
      });
      await pa.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}`, { waitUntil: 'load' });
      await pa.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await showView(pa, 'all');
      // a different table order per language (name sort) must not change the file
      await pa.locator('[data-testid="dest-table"] th[data-key="name"] button').click();
      const [download] = await Promise.all([pa.waitForEvent('download', { timeout: 6000 }), pa.locator('[data-testid="export-csv"]').click()]);
      files[lang] = path.join(SHOTS_DIR, `trip-export-research-${lang}.csv`);
      await download.saveAs(files[lang]);
      await pa.close();
    }
    const zhBuf = readFileSync(files.zh);
    const enBuf = readFileSync(files.en);
    assert(zhBuf.equals(enBuf), `zh and en exports differ (${zhBuf.length} vs ${enBuf.length} bytes)`);
    const { rows, col } = readCsv(files.zh);
    const by = Object.fromEntries(rows.map((r) => [r[col.iso2], r]));
    const get = (iso, ks) => ks.map((k) => by[iso]?.[col[k]]).join('|');
    const L = ['cdc_status', 'cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background', 'cdc_max_scope', 'cdc_effective'];
    assert(get('US', L) === 'ok|2|1|2|1|area|2026-05-19', `US ${get('US', L)}`);
    assert(get('US', ['cdc_diseases_national', 'cdc_diseases_area', 'cdc_diseases_global']) === '麻疹|新型A型流感|新冠併發重症', `US diseases ${get('US', ['cdc_diseases_national', 'cdc_diseases_area', 'cdc_diseases_global'])}`);
    assert(get('JP', L) === 'ok|1|0|0|1|global|2023-11-01', `JP ${get('JP', L)}`);
    assert(get('CN', L) === 'ok|2|0|2|1|area|2026-10-27', `CN ${get('CN', L)}`);
    assert(['NZ', 'IS', 'NO'].every((iso) => get(iso, L) === 'not_listed|0|0|0|0||'), `true zero ${get('NZ', L)}`);
    const M = ['mofa_status', 'mofa_source', 'mofa_level', 'mofa_level_max', 'mofa_scope'];
    assert(get('CN', M) === 'ok|mac|3|3|national' && get('KR', M) === 'ok|mofa||2|areas_only', `CN ${get('CN', M)} KR ${get('KR', M)}`);
    const S = ['cdc_freshness', 'cdc_reason', 'cdc_fetched_at', 'cdc_attempted_at'];
    assert(rows.every((r) => S.map((k) => r[col[k]]).join('|') === 'stale|refresh_failed|2026-12-01T03:04:05+08:00|2026-12-19T16:46:00+08:00'), `stale ${get('US', S)}`);
    assert(!zhBuf.toString('utf8').includes('2026-12-19T12:00'), 'alerts.json export time used as the CDC time');
    assert(/北美地區/.test(get('US', ['region_zh'])) && get('US', ['region_en']) === 'North America' && get('US', ['cdc_level_max_en']) === 'Level 2: Alert', `labels ${get('US', ['region_zh', 'region_en', 'cdc_level_max_en'])}`);
    return `${rows.length} rows, ${zhBuf.length} bytes identical; US ${get('US', L)}; JP ${get('JP', L)}`;
  });
  await check('Taiwan CDC download failed: the CDC stamp warns with the time of the kept data (#56)', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const src = { ...real.sources.alerts, fetched_at: '2026-01-02T03:04:00+08:00', ok: false, reason: 'HTTP 503' };
    const meta = { ...real, generated_at: new Date().toISOString(), sources: { ...real.sources, alerts: src, epidemics: src } };
    const out = {};
    for (const lang of ['zh', 'en']) {
      const pm = await context.newPage();
      await pm.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      await pm.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}`, { waitUntil: 'load' });
      await pm.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      out[lang] = await pm.locator('[data-testid="stamp-cdc-failed"]').textContent({ timeout: 3000 });
      await pm.close();
    }
    assert(out.zh === '疾管署資料更新失敗，顯示 2026-01-02 03:04 的資料', `zh "${out.zh}"`);
    assert(out.en === 'Taiwan CDC data could not be refreshed; showing data from 2026-01-02 03:04', `en "${out.en}"`);
    const normal = await page.locator('[data-testid="stamp-cdc-failed"]').count();
    assert(normal === 0, 'the normal page shows the warning');
    return out.zh;
  });

  // #46/#56 round 4: an OLD CDC snapshot must not be exported as current. meta.json says the last download succeeded
  // (ok:true) at F; the page is opened 2 h later (fake clock, Taipei) and left open. At 2 h the CSV is current; 25 h
  // later, without a reload, the stamp warns and the CSV (cells + file name) says stale / fetch_too_old.
  await check('CSV + stamp: ok:true but old CDC download, page left open 25 h → stale, never current (#46, #56)', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const F = '2026-12-18T09:00:00+08:00';
    const src = (s) => ({ ...s, fetched_at: F, attempted_at: F, ok: true, degraded: false, error: undefined, reason: undefined });
    const meta = { ...real, generated_at: F, degraded: [], sources: { ...real.sources, alerts: src(real.sources.alerts), epidemics: src(real.sources.epidemics) } };
    const out = [];
    for (const [lang, width] of [['zh', 390], ['en', 320]]) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(Date.parse(F) + 2 * 3600e3) });
      await pc.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      // alerts.json of that same publish: its own copy of the download record is judged too (round 8)
      await pc.route('**/data/alerts.json*', async (r) => {
        const res = await r.fetch();
        const a = await res.json();
        await r.fulfill({ response: res, json: { ...a, generated_at: F, source: { fetched_at: F, attempted_at: F, ok: true, degraded: false } } });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await showView(pc, 'all', { tap: true });
      const grab = async (tag) => {
        const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
        const file = path.join(SHOTS_DIR, `trip-export-age-${lang}-${tag}.csv`);
        await dl.saveAs(file);
        const { rows, col } = readCsv(file);
        const st = new Set(rows.map((r) => `${r[col.cdc_freshness]}|${r[col.cdc_reason]}|${r[col.cdc_fetched_at]}`));
        return { name: dl.suggestedFilename(), st: [...st].join(' / '), zh: rows[0][col.cdc_status_zh], en: rows[0][col.cdc_status_en] };
      };
      const early = await grab('2h');
      const warnEarly = await pc.locator('[data-testid="stamp-cdc-failed"]').count();
      await pc.clock.fastForward('25:00:00');
      await pc.waitForSelector('[data-testid="stamp-cdc-failed"]', { timeout: 5000 });
      const warn = await pc.locator('[data-testid="stamp-cdc-failed"]').textContent();
      const late = await grab('27h');
      await ctx.close();
      assert(early.st === 'current||2026-12-18T09:00:00+08:00' && early.name.endsWith('-2026-12-18.csv') && !warnEarly, `${lang} at 2 h: ${early.st} ${early.name} warn=${warnEarly}`);
      assert(late.st === 'stale|fetch_too_old|2026-12-18T09:00:00+08:00', `${lang} at 27 h: ${late.st}`);
      assert(late.name.endsWith('-2026-12-19-cdc-stale.csv'), `${lang} file name ${late.name}`);
      assert(/超過 26 小時/.test(late.zh) && /more than 26 hours/.test(late.en), `labels ${late.zh} | ${late.en}`);
      assert(lang === 'zh' ? /疾管署資料更新失敗，顯示 12\/18 09:00|2026-12-18 09:00/.test(warn) : /could not be refreshed/.test(warn), `${lang} stamp "${warn}"`);
      out.push(`${lang}@${width}: ${early.name} → ${late.name}`);
    }
    return out.join(' · ');
  });

  // #41 r5 (with #46, #56): a CDC download record that does not positively confirm the download, or whose time is
  // later than the device clock, is never exported or labelled as current. Fake clock (Taipei) at T; records relative
  // to T; alerts.json is the file on disk without its own `source` (its rows only), or emptied.
  await check('#41 r5 header + CSV: future / unconfirmed CDC record → stamp says why (not "CDC failed"), CSV cdc_freshness unknown + reason, file name -cdc-unknown; empty file → CDC unavailable, no 0; confirmed → current', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const T = Date.parse('2026-12-20T12:00:00+08:00');
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const rec = (patch = {}) => ({ url: real.sources.alerts.url, rows: 1, fetched_at: t8(T - 3600e3), attempted_at: t8(T - 3600e3 - 4000), ok: true, degraded: false, ...patch });
    const fut = { fetched_at: t8(T + 2 * 3600e3), attempted_at: t8(T + 2 * 3600e3) };
    const CASES = [
      ['future +2 h', 'zh', 390, rec(fut), false, 'unknown|fetch_time_future', /晚於本裝置時鐘/],
      ['future +2 h', 'en', 320, rec(fut), false, 'unknown|fetch_time_future', /later than this device’s clock/],
      ['ok "true"', 'zh', 390, rec({ ok: 'true' }), false, 'unknown|download_unconfirmed', /無法確認疾管署資料是否下載成功/],
      ['ok missing', 'en', 390, (() => { const r = rec(); delete r.ok; return r; })(), false, 'unknown|download_unconfirmed', /Cannot confirm that the Taiwan CDC data was downloaded/],
      ['future +3 days, empty file', 'zh', 390, rec({ fetched_at: t8(T + 72 * 3600e3), attempted_at: t8(T + 72 * 3600e3) }), true, 'unavailable', /晚於本裝置時鐘/],
      ['confirmed (control)', 'zh', 390, rec(), false, 'current|', null],
    ];
    const out = [];
    const bad = [];
    for (const [label, lang, width, alertsRec, empty, want, stampRe] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      const meta = { ...real, generated_at: t8(T - 30 * 60e3), degraded: [], sources: { ...real.sources, alerts: alertsRec, epidemics: rec() } };
      await pc.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      await pc.route('**/data/alerts.json*', async (r) => {
        const res = await r.fetch();
        const a = await res.json();
        delete a.source;
        if (empty) { a.countries = {}; a.country_count = 0; }
        await r.fulfill({ response: res, json: a });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      const stamp = await pc.locator('[data-testid="stamp-cdc-failed"]').textContent({ timeout: 3000 }).catch(() => '');
      const notices = (await pc.locator('#notices').textContent().catch(() => '')) || '';
      await showView(pc, 'all', { tap: true });
      const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
      const file = path.join(SHOTS_DIR, `trip-export-r5-${out.length}.csv`);
      await dl.saveAs(file);
      const { rows, col } = readCsv(file);
      const wide = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const st = [...new Set(rows.map((r) => (empty ? `${r[col.cdc_status]}${r[col.cdc_level_max] ? `:${r[col.cdc_level_max]}` : ''}` : `${r[col.cdc_freshness]}|${r[col.cdc_reason]}`)))].join(' / ');
      const name = dl.suggestedFilename();
      const okName = want.startsWith('current') ? /-2026-12-20\.csv$/.test(name) : /-cdc-unknown\.csv$/.test(name) || (empty && /-cdc-(unknown|stale)\.csv$/.test(name));
      const okStamp = stampRe ? stampRe.test(stamp) && !/更新失敗|could not be refreshed/.test(stamp) : !stamp;
      const okNotice = !empty || /疾管署旅遊疫情建議資料暫時無法載入/.test(notices);
      if (st !== want || !okName || !okStamp || !okNotice || wide) bad.push({ label, lang, width, st, name, stamp, notices: notices.slice(0, 80), wide });
      out.push(`${label}/${lang}@${width}: ${st} ${name.replace(/^.*?-(2026)/, '$1')}`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // #41 r6 (with #46): a full alerts.json whose download record shows no successful download (ok missing, a time later
  // than the device clock) is no evidence that a place WITHOUT a row (NZ removed here) has no notice: the destination
  // card says "cannot be determined", the table / search chip reads "–", the CSV writes status "unknown" with empty
  // level cells (never 0). A record that shows a past successful download (ok:false) dates the zero; a confirmed one
  // is a real 0. alerts.json failing → every CDC chip "–", never "0 no notice".
  await check('#41 r6 destination check + table + CSV: unconfirmed record + full file → NZ (no row) "cannot be determined", chip "–", CSV status unknown / empty levels; ok:false → dated 0; confirmed → 0; alerts.json 500 → chips "–"', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const T = Date.parse('2026-12-20T12:00:00+08:00');
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const rec = (patch = {}) => ({ url: real.sources.alerts.url, rows: 1, fetched_at: t8(T - 3600e3), attempted_at: t8(T - 3600e3 - 4000), ok: true, degraded: false, ...patch });
    const noOk = () => { const r = rec(); delete r.ok; return r; };
    const CASES = [
      ['ok missing', 'zh', 390, noOk(), 'unknown'],
      ['future +2 h', 'en', 320, rec({ fetched_at: t8(T + 2 * 3600e3), attempted_at: t8(T + 2 * 3600e3) }), 'unknown'],
      ['ok false (dated)', 'zh', 390, rec({ ok: false, degraded: true, fetched_at: t8(T - 5 * 3600e3) }), 'dated'],
      ['confirmed', 'en', 390, rec(), 'none'],
      ['alerts.json 500', 'zh', 390, rec(), 'failed'],
    ];
    const out = [];
    const bad = [];
    for (const [label, lang, width, alertsRec, want] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      const meta = { ...real, generated_at: t8(T - 30 * 60e3), degraded: [], sources: { ...real.sources, alerts: alertsRec, epidemics: rec() } };
      await pc.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      await pc.route('**/data/alerts.json*', async (r) => {
        if (want === 'failed') { await r.fulfill({ status: 500, body: 'down' }); return; }
        const res = await r.fetch();
        const a = await res.json();
        delete a.source;
        delete a.countries.NZ;
        a.country_count = Object.keys(a.countries).length;
        await r.fulfill({ response: res, json: a });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}#NZ`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await pc.waitForSelector('.rate-cdc', { timeout: 10000 });
      const cardText = (await pc.locator('.rate-cdc').first().textContent()).replace(/\s+/g, ' ');
      const big = (await pc.locator('.rate-cdc .big-n').first().textContent()).trim();
      await pc.keyboard.press('Escape').catch(() => {});
      await showView(pc, 'all', { tap: true });
      const chip = (await pc.locator('#dest-table tbody tr[data-iso="NZ"] td.td-cdc .chip-n').first().textContent({ timeout: 5000 }).catch(() => '?')).trim();
      const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
      const file = path.join(SHOTS_DIR, `trip-export-r6-${out.length}.csv`);
      await dl.saveAs(file);
      const { rows, col } = readCsv(file);
      const nz = rows.find((r) => r[col.iso2] === 'NZ');
      // the "needs extra care" preset keeps a place whose CDC level cannot be determined (unknown is not "no need")
      await pc.locator('[data-testid="preset-attention"]').click();
      const kept = await pc.locator('#dest-table tbody tr[data-iso="NZ"]:not([hidden])').count() > 0;
      const wide = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const lv = ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'].map((k) => nz[col[k]]).join(',');
      const csv = `${nz[col.cdc_status]}[${lv}]`;
      const ok = {
        unknown: big === '–' && /等級無法判定|Level cannot be determined/.test(cardText) && !/未列出此地|lists no travel health notice|does not list/.test(cardText) && chip === '–' && csv === 'unknown[,,,]' && kept,
        dated: big === '0' && /舊資料中無建議/.test(cardText) && /的資料，疾管署未列出此地/.test(cardText) && chip === '0' && csv === 'not_listed[0,0,0,0]' && !kept,
        none: big === '0' && /does not list a travel health notice/.test(cardText) && chip === '0' && csv === 'not_listed[0,0,0,0]' && !kept,
        failed: big === '–' && chip === '–' && csv === 'unavailable[,,,]' && kept,
      }[want];
      if (!ok || wide) bad.push({ label, lang, width, big, chip, csv, kept, card: cardText.slice(0, 200), wide });
      out.push(`${label}/${lang}@${width}: big ${big}, chip ${chip}, CSV ${csv}, care preset ${kept ? 'keeps' : 'drops'} NZ`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // #46 r7: a download time that is not a real moment (02-30, 24:00) is not a download time. The browser's own date
  // reader rolls it over to a real one, so at the right moment such a record looked an hour old: every place without
  // a row was exported "not_listed", level 0, freshness "current". Each case runs at the very clock where that
  // happened. Likewise a record of a download LATER than the alerts.json on screen was published (an old file next to
  // a fresh meta.json) does not vouch for that file. The control (a real time at the same clock) is still a true 0.
  await check('#46 r7 CSV download: fetched_at 02-30 / 24:00 / an old alerts.json under a fresh record → NZ (no row) status unknown, empty levels, file name -cdc-unknown; a real time at the same clock → not_listed 0, current', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const MAR = Date.parse('2026-03-02T12:00:00+08:00');
    const DEC = Date.parse('2026-12-21T00:30:00+08:00');
    const rec = (at, att = at) => ({ url: real.sources.alerts.url, rows: 1, fetched_at: at, attempted_at: att, ok: true, degraded: false });
    // [label, lang, width, clock, record, alerts.json publish time, expected]
    const CASES = [
      ['fetched_at 2026-02-30T11:00', 'zh', 390, MAR, rec('2026-02-30T11:00:00+08:00'), t8(MAR - 30 * 60e3), 'unknown/fetch_time_unknown'],
      ['fetched_at 2026-12-20T24:00', 'en', 320, DEC, rec('2026-12-20T24:00:00+08:00'), t8(DEC - 10 * 60e3), 'unknown/fetch_time_unknown'],
      ['attempted_at 2026-02-30T11:00', 'en', 390, MAR, rec(t8(MAR - 3600e3), '2026-02-30T11:00:00+08:00'), t8(MAR - 30 * 60e3), 'unknown/download_unconfirmed'],
      ['alerts.json three days older than the record', 'zh', 320, MAR, rec(t8(MAR - 3600e3), t8(MAR - 3600e3 - 4000)), t8(MAR - 72 * 3600e3), 'unknown/download_unconfirmed'],
      ['control: a real time, one publish', 'zh', 390, MAR, rec(t8(MAR - 3600e3), t8(MAR - 3600e3 - 4000)), t8(MAR - 30 * 60e3), 'current/'],
    ];
    const out = [];
    const bad = [];
    for (const [label, lang, width, T, alertsRec, gen, want] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      const meta = { ...real, generated_at: t8(T - 5 * 60e3), degraded: [], sources: { ...real.sources, alerts: alertsRec, epidemics: rec(t8(T - 3600e3)) } };
      await pc.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      await pc.route('**/data/alerts.json*', async (r) => {
        const res = await r.fetch();
        const a = await res.json();
        delete a.source;
        delete a.countries.NZ;
        a.country_count = Object.keys(a.countries).length;
        a.generated_at = gen;
        await r.fulfill({ response: res, json: a });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}#NZ`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await pc.waitForSelector('.rate-cdc', { timeout: 10000 });
      const cardText = (await pc.locator('.rate-cdc').first().textContent()).replace(/\s+/g, ' ');
      const big = (await pc.locator('.rate-cdc .big-n').first().textContent()).trim();
      await pc.keyboard.press('Escape').catch(() => {});
      await showView(pc, 'all', { tap: true });
      const chip = (await pc.locator('#dest-table tbody tr[data-iso="NZ"] td.td-cdc .chip-n').first().textContent({ timeout: 5000 }).catch(() => '?')).trim();
      const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
      const name = dl.suggestedFilename();
      const file = path.join(SHOTS_DIR, `trip-export-r7-${out.length}.csv`);
      await dl.saveAs(file);
      const { rows, col } = readCsv(file);
      const nz = rows.find((r) => r[col.iso2] === 'NZ');
      const wide = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const lv = ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'].map((k) => nz[col[k]]).join(',');
      const csv = `${nz[col.cdc_status]}[${lv}] ${nz[col.cdc_freshness]}/${nz[col.cdc_reason]}`;
      const fetched = nz[col.cdc_fetched_at];
      const ok = want === 'current/'
        ? big === '0' && chip === '0' && csv === 'not_listed[0,0,0,0] current/' && fetched === alertsRec.fetched_at && /-2026-03-02\.csv$/.test(name)
        : big === '–' && /等級無法判定|Level cannot be determined/.test(cardText) && chip === '–' && csv === `unknown[,,,] ${want}` && /-cdc-unknown\.csv$/.test(name)
          && !/02-30|T24:/.test(fetched) && (want === 'unknown/fetch_time_unknown' ? fetched === '' : true); // never the rolled-over time
      if (!ok || wide) bad.push({ label, lang, width, big, chip, csv, fetched, name, card: cardText.slice(0, 160), wide });
      out.push(`${label}/${lang}@${width}: big ${big}, chip ${chip}, CSV ${csv}, fetched "${fetched}", ${name}`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // The MOFA columns follow the same rule through warnings.json's own download record (sources.mofa): a place without
  // an entry (Greenland) is "not_listed" only when a successful download is on record — with the reason when it is
  // not the latest — and "unknown" otherwise; it used to be "not_listed" whatever the record said. A place with an
  // entry (Japan) keeps the level the file gives.
  await check('#46 CSV download, MOFA columns: Greenland (no entry) → not_listed with a download on record (reason when old / failed), unknown when the record shows none (02-30, ok "true", a file older than its record); Japan keeps its level', async () => {
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const T = Date.parse('2026-03-02T12:00:00+08:00');
    const H = 3600e3;
    const rec = (at, ok = true) => ({ url: 'https://www.boca.gov.tw/sp-trwa-list-1.html', rss: 'https://www.boca.gov.tw/sp-trwa-rss-1.xml', fetched_at: at, items: 260, ok });
    // [label, lang, width, record, warnings.json publish time, expected status/reason, expected mofa_source_checked_at]
    const CASES = [
      ['control: downloaded an hour ago, one publish', 'zh', 390, rec(t8(T - H)), t8(T - 30 * 60e3), 'not_listed/', t8(T - H)],
      ['last successful download 30 h ago', 'en', 320, rec(t8(T - 30 * H)), t8(T - 30 * H + 60e3), 'not_listed/fetch_too_old', t8(T - 30 * H)],
      ['latest update failed, data of 5 h ago kept', 'zh', 320, rec(t8(T - 5 * H), false), t8(T - 30 * 60e3), 'not_listed/refresh_failed', t8(T - 5 * H)],
      ['fetched_at 2026-02-30T11:00', 'en', 390, rec('2026-02-30T11:00:00+08:00'), t8(T - 30 * 60e3), 'unknown/fetch_time_unknown', ''],
      ['ok is the string "true"', 'zh', 390, rec(t8(T - H), 'true'), t8(T - 30 * 60e3), 'unknown/download_unconfirmed', t8(T - H)],
      ['warnings.json three days older than its record', 'en', 320, rec(t8(T - H)), t8(T - 72 * H), 'unknown/download_unconfirmed', t8(T - H)],
    ];
    const out = [];
    const bad = [];
    for (const [label, lang, width, mofaRec, gen, want, checked] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      let jpLevel = null;
      await pc.route('**/data/warnings.json*', async (r) => {
        const res = await r.fetch();
        const w = await res.json();
        delete w.countries.GL;
        w.sources = { ...w.sources, mofa: mofaRec };
        w.generated_at = gen;
        jpLevel = w.countries.JP.level;
        await r.fulfill({ response: res, json: w });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await showView(pc, 'all', { tap: true });
      const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
      const file = path.join(SHOTS_DIR, `trip-export-mofa-${out.length}.csv`);
      await dl.saveAs(file);
      const { rows, col } = readCsv(file);
      const gl = rows.find((r) => r[col.iso2] === 'GL');
      const jp = rows.find((r) => r[col.iso2] === 'JP');
      const wide = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const csv = gl ? `${gl[col.mofa_status]}/${gl[col.mofa_reason]}` : 'no GL row';
      const lv = gl ? ['mofa_source', 'mofa_level', 'mofa_level_max', 'mofa_scope'].map((k) => gl[col[k]]).join(',') : '?';
      const at = gl ? gl[col.mofa_source_checked_at] : '?';
      const labelOk = gl && (want.startsWith('unknown')
        ? /^無法判定（資料中沒有此地，但無法確認下載成功）：/.test(gl[col.mofa_status_zh]) && /^Cannot be determined/.test(gl[col.mofa_status_en])
        : /^已取得，未列入/.test(gl[col.mofa_status_zh]) && (want === 'not_listed/' ? !/：/.test(gl[col.mofa_status_zh]) : /：/.test(gl[col.mofa_status_zh])));
      const jpOk = jp && jp[col.mofa_status] === 'ok' && jp[col.mofa_reason] === '' && jp[col.mofa_level] === String(jpLevel);
      if (csv !== want || lv !== ',,,' || at !== checked || !labelOk || !jpOk || wide) bad.push({ label, lang, width, csv, lv, at, zh: gl?.[col.mofa_status_zh], jp: jp && `${jp[col.mofa_status]}/${jp[col.mofa_reason]}/${jp[col.mofa_level]}`, wide });
      out.push(`${label}/${lang}@${width}: GL ${csv}, checked "${at}"`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // The card and the chips say the same as the CSV: "not listed by MOFA" only with a successful MOFA download on
  // record; an older one is dated; none on record, or no warnings.json at all, is "cannot be determined".
  await check('MOFA card and chips for a place without an entry (Greenland): not listed / dated with the time / cannot be determined (unconfirmed, device clock, file not loaded); Japan keeps its level', async () => {
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const T = Date.parse('2026-03-02T12:00:00+08:00');
    const H = 3600e3;
    const rec = (at, ok = true) => ({ url: 'https://www.boca.gov.tw/sp-trwa-list-1.html', rss: 'https://www.boca.gov.tw/sp-trwa-rss-1.xml', fetched_at: at, items: 260, ok });
    // [label, lang, width, record (null = warnings.json fails), publish time, note test id, big text, note text, chip text]
    const CASES = [
      ['control: downloaded an hour ago', 'zh', 390, rec(t8(T - H)), t8(T - 30 * 60e3), 'card-mofa-none', /^外交部未列出此地$/, /^外交部國外旅遊警示分級表未列出此地。$/, '未列入'],
      ['control, English', 'en', 320, rec(t8(T - H)), t8(T - 30 * 60e3), 'card-mofa-none', /^Not listed by MOFA$/, /is not listed in the MOFA travel warning table/, 'Not listed'],
      ['last successful download 30 h ago', 'zh', 320, rec(t8(T - 30 * H)), t8(T - 30 * H + 60e3), 'card-mofa-dated', /^舊資料中未列出$/, /^依 2026-03-01 06:00 的資料，外交部國外旅遊警示分級表未列出此地；資料不是最新/, '未列入'],
      ['latest update failed, data of 5 h ago kept', 'en', 390, rec(t8(T - 5 * H), false), t8(T - 30 * 60e3), 'card-mofa-dated', /^Not listed in older data$/, /^In the data of 2026-03-02 07:00, the MOFA travel warning table does not list/, 'Not listed'],
      ['fetched_at 2026-02-30T11:00', 'zh', 390, rec('2026-02-30T11:00:00+08:00'), t8(T - 30 * 60e3), 'card-mofa-unconfirmed', /^無法判定（無法確認資料下載成功）$/, /無法確認這份資料下載成功，不代表未列入或沒有警示/, '無法判定'],
      ['ok is the string "true"', 'en', 320, rec(t8(T - H), 'true'), t8(T - 30 * 60e3), 'card-mofa-unconfirmed', /^Cannot be determined \(the download cannot be confirmed\)$/, /does not mean it is not listed or has no warning/, 'Cannot be determined'],
      ['warnings.json three days older than its record', 'zh', 320, rec(t8(T - H)), t8(T - 72 * H), 'card-mofa-unconfirmed', /^無法判定（無法確認資料下載成功）$/, /無法確認這份資料下載成功/, '無法判定'],
      ['download time 2 h ahead of the device clock', 'zh', 390, rec(t8(T + 2 * H)), t8(T + 2 * H + 60e3), 'card-mofa-unconfirmed', /^無法判定（無法確認資料下載成功）$/, /晚於本裝置時鐘.*請檢查裝置時間/, '無法判定'],
      ['warnings.json does not load', 'zh', 390, null, '', 'card-mofa-nodata', /^無法判定$/, /^外交部旅遊警示資料暫時無法載入。$/, '無法判定'],
    ];
    const out = [];
    const bad = [];
    for (const [label, lang, width, mofaRec, gen, id, bigRe, noteRe, chipText] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei' });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      await pc.route('**/data/warnings.json*', async (r) => {
        if (!mofaRec) return r.fulfill({ status: 503, body: 'x' });
        const res = await r.fetch();
        const w = await res.json();
        delete w.countries.GL;
        w.sources = { ...w.sources, mofa: mofaRec };
        w.generated_at = gen;
        return r.fulfill({ response: res, json: w });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}#GL`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await pc.waitForSelector('.rate-mofa', { timeout: 10000 });
      const bigN = (await pc.locator('.rate-mofa .big-n').first().textContent()).trim();
      const bigT = (await pc.locator('.rate-mofa .big-t').first().textContent()).trim();
      const notes = await pc.locator('.rate-mofa [data-testid^="card-mofa-"]').evaluateAll((els) => els.map((e) => `${e.dataset.testid}|${e.textContent.trim()}`));
      const link = await pc.locator('.rate-mofa a.rate-link').first().getAttribute('href');
      const wideCard = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      // a listed place on the same data keeps its level (not with the file missing: every place is unknown then)
      let jp = 'n/a';
      if (mofaRec) {
        await pc.evaluate(() => { location.hash = '#JP'; });
        await pc.waitForFunction(() => /\d/.test(document.querySelector('.rate-mofa .big-n')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
        jp = (await pc.locator('.rate-mofa .big-n').first().textContent()).trim();
      }
      await pc.keyboard.press('Escape').catch(() => {});
      await showView(pc, 'all', { tap: true });
      const chip = (await pc.locator('#dest-table tbody tr[data-iso="GL"] td .mchip .chip-t').first().textContent({ timeout: 5000 }).catch(() => '?')).trim();
      const chipN = (await pc.locator('#dest-table tbody tr[data-iso="GL"] td .mchip .chip-n').first().textContent({ timeout: 5000 }).catch(() => '?')).trim();
      const wide = wideCard || await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const ok = bigN === '–' && bigRe.test(bigT) && notes.length === 1 && notes[0].startsWith(`${id}|`) && noteRe.test(notes[0].slice(id.length + 1))
        && /^https:\/\/www\.boca\.gov\.tw\//.test(link || '') && chip === chipText && chipN === '–' && (mofaRec ? /^[0-4]$/.test(jp) : true) && !/02-30|03-02 11:00/.test(id === 'card-mofa-unconfirmed' ? notes[0] : '');
      if (!ok || wide) bad.push({ label, lang, width, bigN, bigT, notes, link, chip, chipN, jp, wide });
      out.push(`${label}/${lang}@${width}: "${bigT}", chip "${chip}", JP ${jp}`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // Round 8 (#41 #46): Hong Kong / Macao / mainland China are rated by the Mainland Affairs Council. Without the MAC
  // entry the card said "Not listed by MOFA" under MOFA's kicker and the CSV wrote mofa_status "not_listed" by MOFA's
  // download record. It is a gap in the MAC list: MAC's kicker, "cannot be determined", MAC's link, CSV "unknown" /
  // mac_entry_missing / source "mac". MOFA's record is perfect in every case here.
  await check('#41 r8 trip: Hong Kong / Macao / mainland China without their MAC entry → MAC kicker, "cannot be determined", MAC link, chip "cannot be determined", CSV unknown / mac_entry_missing / mac; with the entry → MAC level', async () => {
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const T = Date.parse('2026-03-02T12:00:00+08:00');
    // [iso, lang, width, how the entry is damaged]
    const CASES = [['HK', 'zh', 390, 'missing'], ['HK', 'en', 320, 'missing'], ['MO', 'zh', 320, 'other-source'], ['CN', 'en', 390, 'missing'], ['HK', 'zh', 390, 'intact']];
    const out = [];
    const bad = [];
    for (const [iso, lang, width, mode] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      let level = null;
      await pc.route('**/data/warnings.json*', async (r) => {
        const res = await r.fetch();
        const w = await res.json();
        level = w.countries[iso].level;
        if (mode === 'missing') delete w.countries[iso];
        else if (mode === 'other-source') w.countries[iso] = { ...w.countries[iso], source: 'mofa', level: 0, max_level: 0 };
        w.sources = { ...w.sources, mofa: { ...w.sources.mofa, fetched_at: t8(T - 3600e3), ok: true } };
        w.generated_at = t8(T - 30 * 60e3);
        return r.fulfill({ response: res, json: w });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}#${iso}`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await pc.waitForSelector('.rate-mofa', { timeout: 10000 });
      const kicker = (await pc.locator('.rate-mofa .rate-kicker').first().textContent()).trim();
      const bigN = (await pc.locator('.rate-mofa .big-n').first().textContent()).trim();
      const bigT = (await pc.locator('.rate-mofa .big-t').first().textContent()).trim();
      const notes = await pc.locator('.rate-mofa [data-testid^="card-m"]').evaluateAll((els) => els.map((e) => `${e.dataset.testid}|${e.textContent.trim()}`));
      const link = await pc.locator('.rate-mofa a.rate-link').first().getAttribute('href').catch(() => '');
      const cardText = (await pc.locator('.rate-mofa').first().textContent()).replace(/\s+/g, ' ');
      const wideCard = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await pc.keyboard.press('Escape').catch(() => {});
      await showView(pc, 'all', { tap: true });
      const row = pc.locator(`#dest-table tbody tr[data-iso="${iso}"]`);
      const chip = (await row.locator('td .mchip .chip-t').first().textContent({ timeout: 5000 }).catch(() => '?')).trim();
      const chipN = (await row.locator('td .mchip .chip-n').first().textContent({ timeout: 5000 }).catch(() => '?')).trim();
      const cellLabel = await row.locator('td.td-mofa').first().getAttribute('data-label').catch(() => '');
      const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
      const file = path.join(SHOTS_DIR, `trip-export-mac-${out.length}.csv`);
      await dl.saveAs(file);
      const { rows, col } = readCsv(file);
      const r = rows.find((x) => x[col.iso2] === iso);
      const csv = ['mofa_status', 'mofa_reason', 'mofa_source', 'mofa_level', 'mofa_level_max', 'mofa_scope'].map((k) => r[col[k]]).join('|');
      const jp = rows.find((x) => x[col.iso2] === 'JP');
      const gl = rows.find((x) => x[col.iso2] === 'GL');
      const wide = wideCard || await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const others = jp[col.mofa_status] === 'ok' && jp[col.mofa_source] === 'mofa' && gl[col.mofa_status] === 'not_listed' && gl[col.mofa_reason] === '';
      const ok = mode === 'intact'
        ? /陸委會|MAC/.test(kicker) && bigN === String(level) && !notes.some((n) => n.startsWith('card-mac-missing')) && chipN === String(level) && csv === `ok||mac|${level}|${level}|national`
        : /陸委會|MAC/.test(kicker) && bigN === '–' && /^(無法判定|Cannot be determined)$/.test(bigT) && notes.length === 1 && notes[0].startsWith('card-mac-missing|')
          && /陸委會的旅遊警示資料中缺少此地，無法判定燈號（不代表沒有警示）|Mainland Affairs Council travel warning data has no entry for this destination/.test(notes[0])
          && !/外交部|MOFA/.test(cardText) && /^https:\/\/www\.mac\.gov\.tw\//.test(link || '') && chip !== '?' && /^(無法判定|Cannot be determined)$/.test(chip) && chipN === '–'
          && /陸委會|MAC/.test(cellLabel || '') && csv === 'unknown|mac_entry_missing|mac|||'
          && /^無法判定：陸委會資料中缺少此地/.test(r[col.mofa_status_zh]) && /^Cannot be determined: no entry in the Mainland Affairs Council data/.test(r[col.mofa_status_en]) && r[col.mofa_source_checked_at] === '';
      if (!ok || !others || wide) bad.push({ iso, lang, width, mode, kicker, bigN, bigT, notes, link, chip, chipN, cellLabel, csv, zh: r[col.mofa_status_zh], others, wide });
      out.push(`${iso} ${mode}/${lang}@${width}: "${bigT}", chip "${chip}", CSV ${csv}`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // Round 8 (#46 #56): a simulated Taiwan CDC degradation that reaches only one of the two copies of the download
  // record (meta.json sources.alerts + `degraded`, alerts.json `source`) was judged by the other copy alone: New
  // Zealand (no row) was exported "not_listed", level 0, freshness "current". The copy that vouches for less decides.
  await check('#46 r8 CSV download under a simulated CDC degradation (only alerts.json\'s own record degraded; meta.json `degraded` as a string / without a record; own record ok "true") → never "current": stale 0 of the older download, or unknown and empty; control: one consistent publish → current 0', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
    const T = Date.parse('2026-03-02T12:00:00+08:00');
    const H = 3600e3;
    const good = () => ({ url: real.sources.alerts.url, rows: 1, fetched_at: t8(T - H), attempted_at: t8(T - H - 4000), ok: true, degraded: false });
    const own = (r) => ({ fetched_at: r.fetched_at, attempted_at: r.attempted_at, ok: r.ok, degraded: r.degraded });
    const badRec = () => ({ ...good(), fetched_at: t8(T - 72 * H), attempted_at: t8(T - H), ok: false, degraded: true });
    // [label, lang, width, meta.json sources.alerts (null = none), meta.json degraded, alerts.json source, expected]
    const CASES = [
      ['control: one consistent publish', 'zh', 390, good(), [], own(good()), 'not_listed[0,0,0,0] current/'],
      ['only alerts.json carries the degraded record', 'en', 320, good(), [], own(badRec()), 'not_listed[0,0,0,0] stale/refresh_failed'],
      ['alerts.json source.degraded true, meta.json fine', 'zh', 320, good(), [], { ...own(good()), degraded: true }, 'not_listed[0,0,0,0] stale/refresh_failed'],
      ['meta.json degraded is the string "alerts"', 'en', 390, good(), 'alerts', own(good()), 'not_listed[0,0,0,0] stale/refresh_failed'],
      ['meta.json lists alerts but has no record of it', 'zh', 390, null, ['alerts'], own(good()), 'not_listed[0,0,0,0] stale/refresh_failed'],
      ['alerts.json source.ok is "true", meta.json fine', 'en', 320, good(), [], { ...own(good()), ok: 'true' }, 'unknown[,,,] unknown/download_unconfirmed'],
    ];
    const out = [];
    const bad = [];
    for (const [label, lang, width, rec, degraded, source, want] of CASES) {
      const ctx = await context.browser().newContext({ ...PHONE, viewport: { width, height: width === 320 ? 640 : 844 }, timezoneId: 'Asia/Taipei', acceptDownloads: true });
      const pc = await ctx.newPage();
      await pc.clock.install({ time: new Date(T) });
      const sources = { ...real.sources, epidemics: good() };
      if (rec) sources.alerts = rec; else delete sources.alerts;
      const meta = { ...real, generated_at: t8(T - 5 * 60e3), degraded, sources };
      await pc.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      await pc.route('**/data/alerts.json*', async (r) => {
        const res = await r.fetch();
        const a = await res.json();
        delete a.countries.NZ;
        a.country_count = Object.keys(a.countries).length;
        a.generated_at = t8(T - 30 * 60e3);
        a.source = source;
        await r.fulfill({ response: res, json: a });
      });
      await pc.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}#NZ`, { waitUntil: 'load' });
      await pc.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await pc.waitForSelector('.rate-cdc', { timeout: 10000 });
      const cardText = (await pc.locator('.rate-cdc').first().textContent()).replace(/\s+/g, ' ');
      const big = (await pc.locator('.rate-cdc .big-n').first().textContent()).trim();
      const bigT = (await pc.locator('.rate-cdc .big-t').first().textContent()).trim();
      await pc.keyboard.press('Escape').catch(() => {});
      await showView(pc, 'all', { tap: true });
      const [dl] = await Promise.all([pc.waitForEvent('download', { timeout: 6000 }), pc.locator('[data-testid="export-csv"]').click()]);
      const name = dl.suggestedFilename();
      const file = path.join(SHOTS_DIR, `trip-export-r8-${out.length}.csv`);
      await dl.saveAs(file);
      const { rows, col } = readCsv(file);
      const nz = rows.find((r) => r[col.iso2] === 'NZ');
      const wide = await pc.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await ctx.close();
      const lv = ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'].map((k) => nz[col[k]]).join(',');
      const csv = `${nz[col.cdc_status]}[${lv}] ${nz[col.cdc_freshness]}/${nz[col.cdc_reason]}`;
      const page1 = want.endsWith('current/') ? big === '0' && !/舊資料|older data|無法判定|cannot be determined/i.test(bigT + cardText) && /-2026-03-02\.csv$/.test(name)
        : want.startsWith('unknown') ? big === '–' && /等級無法判定|Level cannot be determined/.test(cardText) && /-cdc-unknown\.csv$/.test(name)
          : big === '0' && /舊資料中無建議|No notice in older data/.test(bigT) && /-cdc-stale\.csv$/.test(name);
      if (csv !== want || !page1 || wide) bad.push({ label, lang, width, csv, big, bigT, name, card: cardText.slice(0, 140), wide });
      out.push(`${label}/${lang}@${width}: card "${bigT}", CSV ${csv}, ${name}`);
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  await check('weather section renders 80 city cards with CWA provenance', async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await showView(page, 'weather', { expand: true });
    const n = await wxCities(page);
    assert(n === 80, `${n} city cards`);
    const sub = await page.locator(`${WX} .wx-sub`).textContent();
    assert(/中央氣象署 \d{4}-\d{2}-\d{2} \d{2}:\d{2} 發布/.test(sub), `provenance "${sub}"`);
    assert(sub.includes('臺灣日期'), 'no Taiwan-date note');
    const stamps = await page.locator('#stamps').textContent();
    assert(stamps.includes('氣象署預報'), `stamps "${stamps}"`);
    const foot = await page.locator('footer a.foot-cwa').getAttribute('href');
    assert(foot.startsWith('https://opendata.cwa.gov.tw/'), `footer href ${foot}`);
    const nav = await page.locator('.jump a[href="#weather"]').count();
    assert(nav === 1, 'no #weather link in the jump nav');
    const named = await page.$$eval(`${WX} .wx-days svg.wxi`, (els) => els.every((e) => e.getAttribute('role') === 'img' && e.getAttribute('aria-label')));
    assert(named, 'a day icon has no accessible name');
    return `${n} cards`;
  });

  await check('weather region tabs filter (歐洲、非洲 → 22) and follow arrow keys', async () => {
    await page.locator('[data-testid="wx-tab-europe"]').click();
    const eu = await wxCities(page);
    const label = await page.locator('[data-testid="wx-tab-europe"]').textContent();
    assert(label.includes('歐洲、非洲') && label.includes('22'), `tab "${label}"`);
    assert(eu === 22, `${eu} cards for 歐洲、非洲`);
    await page.locator('[data-testid="wx-tab-europe"]').press('Home');
    const focused = await page.evaluate(() => document.activeElement?.dataset.testid);
    assert(focused === 'wx-tab-all', `Home focused ${focused}`);
    await page.keyboard.press('ArrowRight');
    const asia = await wxCities(page);
    const sel = await page.locator('[data-testid="wx-tab-asia"]').getAttribute('aria-selected');
    assert(sel === 'true' && asia === 24, `ArrowRight → asia selected=${sel}, ${asia} cards`);
    const panel = await page.locator('#wx-panel').getAttribute('aria-labelledby');
    assert(panel === 'wx-tab-asia', `tabpanel labelled by ${panel}`);
    await page.locator('[data-testid="wx-tab-all"]').click();
    return `europe ${eu}, asia ${asia}`;
  });

  await check('weather text filter matches city, country and ISO', async () => {
    const f = page.locator('[data-testid="wx-filter"]');
    await f.fill('美國');
    const us = await wxCities(page);
    await f.fill('jp');
    const jp = await wxCities(page);
    await f.fill('London');
    const ldn = await wxCities(page);
    await f.fill('zzzz');
    const none = await wxCities(page);
    const empty = await page.locator(`${WX} .wx-empty`).isVisible();
    await f.fill('');
    const all = await wxCities(page);
    assert(us === 9, `美國 → ${us}`);
    assert(jp === 2, `jp → ${jp}`);
    assert(ldn === 1, `London → ${ldn}`);
    assert(none === 0 && empty, `zzzz → ${none}, empty message ${empty}`);
    assert(all === 80, `cleared → ${all}`);
    return `美國 ${us}, jp ${jp}, London ${ldn}`;
  });

  await check('°F toggle converts temperatures and is remembered', async () => {
    const hi = page.locator(`${WX} .wx-city[data-iso="JP"] .wx-now-hi`).first();
    const c = parseInt((await hi.textContent()).replace(/\D+/g, ''), 10);
    await page.locator('[data-testid="wx-unit-f"]').click();
    const f = parseInt((await hi.textContent()).replace(/\D+/g, ''), 10);
    const stored = await page.evaluate(() => localStorage.getItem('safetravel.trip.unit'));
    const pressed = await page.locator('[data-testid="wx-unit-f"]').getAttribute('aria-pressed');
    await page.locator('[data-testid="wx-unit-c"]').click();
    const back = parseInt((await hi.textContent()).replace(/\D+/g, ''), 10);
    assert(f === Math.round((c * 9) / 5 + 32), `${c}°C → ${f}°F`);
    assert(stored === 'F' && pressed === 'true', `stored ${stored}, aria-pressed ${pressed}`);
    assert(back === c, `back to °C gave ${back}`);
    return `Tokyo ${c}°C = ${f}°F`;
  });

  await check('activating a city card opens its destination card with local weather', async () => {
    await page.locator(`${WX} .wx-city[data-iso="JP"] .wx-open`).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#JP', null, { timeout: 4000 });
    const title = await page.locator('#card-title').textContent();
    assert(title.includes('日本'), `card title "${title}"`);
    const block = page.locator(`${CARD} [data-testid="card-weather"]`);
    await block.waitFor({ state: 'visible', timeout: 4000 });
    const head = await block.locator('h3').textContent();
    const rows = await block.locator('tbody tr').allTextContents();
    assert(head.includes('當地天氣預報'), `block heading "${head}"`);
    assert(rows.length === 2 && rows[0].includes('東京') && rows[1].includes('大阪'), `rows ${rows.length}: ${rows.map((r) => r.slice(0, 4))}`);
    // a pointer click anywhere on a card (here: over its 7-day strip) opens it too
    const fr = page.locator(`${WX} .wx-city[data-iso="FR"]`);
    const box = await fr.boundingBox();
    await fr.click({ position: { x: box.width / 2, y: box.height - 40 } });
    await page.waitForFunction(() => location.hash === '#FR', null, { timeout: 4000 });
    const frRows = await page.locator(`${CARD} [data-testid="card-weather"] tbody tr`).count();
    assert(frRows === 1, `France block has ${frRows} rows`);
    // a country without a CWA city gets no block
    await page.evaluate(() => { location.hash = '#KH'; });
    await page.waitForFunction(() => document.querySelector('#card')?.dataset.iso === 'KH', null, { timeout: 4000 });
    const kh = await page.locator(`${CARD} [data-testid="card-weather"]`).isVisible();
    assert(!kh, 'Cambodia shows a weather block');
    return `JP: ${rows.length} cities`;
  });

  await check('map tabs: arrow keys cycle through 3 tabs; weather tab shows 80 city markers', async () => {
    await page.locator('[data-testid="tab-mofa"]').focus();
    const seen = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowRight');
      seen.push(await page.evaluate(() => document.activeElement?.dataset.tab));
    }
    assert(seen.join() === 'cdc,wx,mofa', `ArrowRight order ${seen}`);
    await page.keyboard.press('End');
    const r = await page.evaluate(() => ({
      tab: document.querySelector('[data-testid="tab-wx"]').getAttribute('aria-selected'),
      focused: document.activeElement?.dataset.tab,
      markers: document.querySelectorAll('[data-testid="wx-marker"]').length,
      shown: [...document.querySelectorAll('[data-testid="wx-marker"]')].filter((e) => e.getBoundingClientRect().width > 0).length,
      full: document.querySelectorAll('[data-testid="wx-marker"].is-full').length,
      named: [...document.querySelectorAll('[data-testid="wx-marker"]')].every((e) => /°/.test(e.getAttribute('aria-label') || '')),
      legend: document.querySelector('#legend')?.textContent || '',
      bar: !document.querySelector('[data-testid="wxm-bar"]').hidden,
      role: document.querySelector('#tmap').getAttribute('role'),
    }));
    assert(r.tab === 'true' && r.focused === 'wx', `End → selected ${r.tab}, focus ${r.focused}`);
    assert(r.markers === 80 && r.shown === 80, `${r.markers} markers, ${r.shown} shown`);
    assert(r.full > 10 && r.full < 80, `${r.full} full markers at world zoom`);
    assert(r.named, 'a marker lacks an accessible name with a temperature');
    assert(r.legend.includes('最高溫') && r.legend.includes('發布') && r.legend.includes('臺灣日期'), `legend "${r.legend.slice(0, 60)}"`);
    assert(r.bar && r.role === 'group', `day bar ${r.bar}, svg role ${r.role}`);
    return `${r.markers} markers, ${r.full} full`;
  });

  await check('weather map: day selector, °F and tooltip update the Tokyo marker', async () => {
    const tokyo = page.locator('[data-testid="wx-marker"][data-city="47662"]');
    const exp = await page.evaluate(async () => {
      const d = await (await fetch('data/weather.json')).json();
      return d.cities.find((c) => c.id === '47662').days.map((x) => x.max);
    });
    const temp = async () => (await tokyo.locator('.wxm-t').textContent()).replace('−', '-');
    const d1 = await temp();
    await page.locator('[data-testid="wxm-day-1"]').click();
    const d2 = await temp();
    const label2 = await tokyo.getAttribute('aria-label');
    assert(d1 === `${exp[0]}°` && d2 === `${exp[1]}°`, `day 1 ${d1} / day 2 ${d2}, expected ${exp[0]}° / ${exp[1]}°`);
    assert(label2.startsWith('東京') && label2.includes(`${exp[1]}°`), `label "${label2}"`);
    await page.locator('[data-testid="wx-unit-f"]').click();
    const f = await temp();
    await page.locator('[data-testid="wx-unit-c"]').click();
    assert(f === `${Math.round((exp[1] * 9) / 5 + 32)}°`, `°F marker ${f}`);
    await page.locator('[data-testid="wxm-day-0"]').click();
    await page.locator('#map-sec').scrollIntoViewIfNeeded();
    const box = await tokyo.locator('.wxm-dot').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('#tip:not([hidden]) .wxt-d').first().waitFor({ timeout: 3000 });
    const tip = await page.evaluate(() => ({ n: document.querySelectorAll('#tip .wxt-d').length, text: document.querySelector('#tip').textContent }));
    await page.mouse.move(2, 2);
    assert(tip.n === 7 && tip.text.includes('東京') && tip.text.includes('Tokyo'), `tooltip ${tip.n} days "${tip.text.slice(0, 30)}"`);
    return `day 1 ${d1}, day 2 ${d2}, ${f}`;
  });

  await check('weather map: keyboard and click on a marker open the destination card', async () => {
    const tokyo = page.locator('[data-testid="wx-marker"][data-city="47662"]');
    await tokyo.focus();
    await page.keyboard.press('ArrowRight');
    const moved = await page.evaluate(() => document.activeElement?.dataset.city);
    assert(moved && moved !== '47662', `arrow key focus ${moved}`);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#JP', null, { timeout: 4000 });
    await page.locator('#map-sec').scrollIntoViewIfNeeded();
    const london = page.locator('[data-testid="wx-marker"][data-city="3770"] .wxm-dot');
    const b = await london.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForFunction(() => location.hash === '#GB', null, { timeout: 4000 });
    const title = await page.locator('#card-title').textContent();
    await page.locator('[data-testid="tab-mofa"]').click();
    const hidden = await page.evaluate(() => getComputedStyle(document.querySelector('.wxm')).display === 'none');
    assert(title.includes('英國'), `card "${title}"`);
    assert(hidden, 'markers still shown on the warning tab');
    return `#JP then #GB (${title})`;
  });

  await check('weather map on a 390 px phone: no overflow, tap shows the forecast, second tap opens the card', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const phone = await ctx.newPage();
    const errs = [];
    phone.on('pageerror', (err) => errs.push(err.message));
    phone.on('console', (msg) => { if (msg.type() === 'error') errs.push(msg.text()); });
    await phone.goto(PAGE_URL.split('#')[0], { waitUntil: 'load' });
    await phone.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await phone.locator('[data-testid="tab-wx"]').tap();
    await phone.locator('#map-sec').scrollIntoViewIfNeeded();
    const m = await phone.evaluate(() => ({
      sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      markers: [...document.querySelectorAll('[data-testid="wx-marker"]')].filter((e) => e.getBoundingClientRect().width > 0).length,
    }));
    const dot = await phone.locator('[data-testid="wx-marker"][data-city="47662"] .wxm-dot').boundingBox();
    await phone.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await phone.locator('#tip:not([hidden]) .wxt-d').first().waitFor({ timeout: 3000 });
    const hash1 = await phone.evaluate(() => location.hash);
    await phone.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await phone.waitForFunction(() => location.hash === '#JP', null, { timeout: 4000 });
    await ctx.close();
    assert(m.sw <= m.cw, `scrollWidth ${m.sw} > clientWidth ${m.cw}`);
    assert(m.markers === 80, `${m.markers} markers`);
    assert(hash1 === '', `first tap navigated to ${hash1}`);
    assert(!errs.length, `error: ${errs[0]}`);
    return `${m.sw}px wide, ${m.markers} markers`;
  });

  await check('English toggle switches headings', async () => {
    await page.locator('[data-testid="lang-toggle"]').click();
    const h1 = await page.locator('h1').textContent();
    const h2 = await page.locator('#all-h').textContent();
    const lang = await page.evaluate(() => document.documentElement.lang);
    assert(lang === 'en', `lang=${lang}`);
    assert(/Pre-trip/.test(h1) && /All destinations/.test(h2), `headings "${h1}" / "${h2}"`);
    const zhLabel = await page.locator(`${CARD} .zh-label`).count();
    assert(zhLabel > 0, 'no "Chinese original" label on BOCA text');
    await page.locator('[data-testid="lang-toggle"]').click();
    const h1b = await page.locator('h1').textContent();
    assert(h1b.includes('出國前'), `back to zh: "${h1b}"`);
    return h1;
  });

  await check('English mode shows CWA English phrases in the weather section', async () => {
    await page.locator('[data-testid="lang-toggle"]').click();
    const r = await page.evaluate(() => ({
      phrases: [...document.querySelectorAll('[data-testid="weather"] .wx-now-ph')].map((e) => e.textContent),
      labels: [...document.querySelectorAll('[data-testid="weather"] .wx-days svg.wxi')].slice(0, 20).map((e) => e.getAttribute('aria-label')),
      wd: document.querySelector('[data-testid="weather"] .wx-dw')?.textContent,
      sub: document.querySelector('[data-testid="weather"] .wx-sub')?.textContent || '',
      tab: document.querySelector('[data-testid="wx-tab-europe"]')?.textContent || '',
      h2: document.querySelector('#wx-h')?.textContent,
    }));
    await page.locator('[data-testid="lang-toggle"]').click();
    assert(r.h2 === 'World city weather', `heading "${r.h2}"`);
    assert(r.phrases.length === 80 && r.phrases.every((p) => p && !CJK.test(p)), `phrases ${r.phrases.slice(0, 3)}`);
    assert(r.phrases.some((p) => /Rain|Cloudy|Overcast|Sunny|Showers/.test(p)), 'no known English phrase');
    assert(r.labels.every((l) => l && !CJK.test(l)), `icon labels ${r.labels.slice(0, 3)}`);
    assert(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/.test(r.wd), `weekday "${r.wd}"`);
    assert(/Issued by CWA/.test(r.sub) && /Taiwan dates/.test(r.sub), `sub "${r.sub}"`);
    assert(r.tab.includes('Europe & Africa'), `tab "${r.tab}"`);
    return r.phrases.slice(0, 3).join(', ');
  });

  await check('phone width 390 has no horizontal overflow', async () => {
    const phone = await context.newPage();
    phone.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(`${PAGE_URL.split('#')[0]}#KH`, { waitUntil: 'load' });
    await phone.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    const m = await phone.evaluate(() => ({
      sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      paths: document.querySelectorAll('[data-testid="map"] path.ct').length,
    }));
    await phone.close();
    assert(m.sw <= m.cw, `scrollWidth ${m.sw} > clientWidth ${m.cw}`);
    assert(m.paths > 150, `phone map has ${m.paths} paths`);
    return `${m.sw}px wide, ${m.paths} paths (110m)`;
  });

  await check('without warnings.json the CDC side and a notice still render', async () => {
    const p3 = await context.newPage();
    const errs = [];
    p3.on('pageerror', (err) => errs.push(err.message));
    await p3.route('**/data/warnings.json', (route) => route.fulfill({ status: 404, body: 'missing' }));
    await p3.goto(`${PAGE_URL.split('#')[0]}#KH`, { waitUntil: 'load' });
    await p3.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    const r = await p3.evaluate(() => ({
      notice: document.querySelector('#notices')?.textContent || '',
      tab: document.querySelector('[data-testid="tab-cdc"]')?.getAttribute('aria-selected'),
      cdc: document.querySelector('#card .rate-cdc .big')?.textContent || '',
      rows: document.querySelectorAll('[data-testid="dest-table"] tbody tr').length,
    }));
    await p3.close();
    assert(!errs.length, `page error: ${errs[0]}`);
    assert(r.notice.includes('外交部'), 'no notice');
    assert(r.tab === 'true', 'CDC tab not selected');
    assert(/第.級/.test(r.cdc), `CDC block "${r.cdc}"`);
    assert(r.rows > 150, `${r.rows} rows`);
    return `${r.rows} rows, CDC "${r.cdc}"`;
  });

  await check('phone width 390: weather section and a local-weather card do not overflow', async () => {
    const phone = await context.newPage();
    phone.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(`${PAGE_URL.split('#')[0]}#US`, { waitUntil: 'load' });
    await phone.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await showView(phone, 'weather');
    await phone.locator(WX).scrollIntoViewIfNeeded();
    const m = await phone.evaluate(() => {
      const strip = document.querySelector('[data-testid="wx-city"] .wx-days');
      return {
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        cards: document.querySelectorAll('[data-testid="wx-city"]').length,
        local: document.querySelectorAll('#card [data-testid="card-weather"] tbody tr').length,
        strip: strip ? strip.scrollWidth - strip.clientWidth : -1,
      };
    });
    await phone.close();
    assert(m.sw <= m.cw, `scrollWidth ${m.sw} > clientWidth ${m.cw}`);
    assert(m.cards === 80, `${m.cards} city cards`);
    assert(m.local === 9, `US card lists ${m.local} cities`);
    assert(m.strip === 0, `7-day strip overflows by ${m.strip}px`);
    return `${m.sw}px wide, US block ${m.local} cities`;
  });

  await check('without weather.json the section shows a notice and the page still works', async () => {
    const p4 = await context.newPage();
    const errs = [];
    p4.on('pageerror', (err) => errs.push(err.message));
    // the browser itself logs the 404 resource load; anything else is ours
    p4.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errs.push(msg.text()); });
    await p4.route('**/data/weather.json', (route) => route.fulfill({ status: 404, body: 'missing' }));
    await p4.goto(`${PAGE_URL.split('#')[0]}#JP`, { waitUntil: 'load' });
    await p4.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await p4.locator('[data-testid="tab-wx"]').click();
    const r = await p4.evaluate(() => ({
      legend: document.querySelector('#legend')?.textContent || '',
      markers: document.querySelectorAll('[data-testid="wx-marker"]').length,
      bar: document.querySelector('[data-testid="wxm-bar"]').hidden,
      failed: document.querySelector('[data-testid="wx-failed"]')?.textContent || '',
      cards: document.querySelectorAll('[data-testid="wx-city"]').length,
      tools: document.querySelector('.wx-tools')?.hidden,
      block: !!document.querySelector('#card [data-testid="card-weather"]:not([hidden])'),
      title: document.querySelector('#card-title')?.textContent || '',
      rows: document.querySelectorAll('[data-testid="dest-table"] tbody tr').length,
      paths: document.querySelectorAll('[data-testid="map"] path.ct').length,
      stamps: document.querySelector('#stamps')?.textContent || '',
    }));
    await p4.close();
    assert(!errs.length, `error: ${errs[0]}`);
    assert(r.failed.includes('無法載入'), `notice "${r.failed}"`);
    assert(r.cards === 0 && r.tools === true, `${r.cards} cards, tools hidden ${r.tools}`);
    assert(!r.block && r.title.includes('日本'), `card "${r.title}", weather block ${r.block}`);
    assert(r.rows > 150 && r.paths > 150, `${r.rows} rows, ${r.paths} paths`);
    assert(r.stamps.includes('氣象署預報') && r.stamps.includes('未知'), `stamps "${r.stamps}"`);
    assert(r.legend.includes('無法載入') && r.markers === 0 && r.bar, `weather tab: legend "${r.legend}", ${r.markers} markers`);
    return 'notice shown, table + map + card fine, weather tab explains';
  });

  await check('kiosk self-reload: new site code / new data reload only after 5 min without input', async () => {
    const pr = await context.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    let code = 'aaaa1111';
    let gen = '2026-01-01T11:00:00+08:00';
    await pr.route('**/version.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ code }) }));
    await pr.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ generated_at: gen }) }));
    await pr.clock.install();
    await pr.goto(`${PAGE_URL.split('#')[0]}?refreshEvery=1#JP`, { waitUntil: 'load' });
    await pr.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await pr.evaluate(() => { window.__marker = 1; });
    await pr.waitForTimeout(2500);
    assert(await pr.evaluate(() => !document.documentElement.dataset.reloadPending), 'reload pending without any change');
    code = 'bbbb2222';
    await pr.waitForFunction(() => document.documentElement.dataset.reloadPending === 'code', null, { timeout: 8000 });
    await pr.mouse.move(40, 40); // someone is using the page
    await pr.clock.fastForward('04:00');
    await pr.waitForTimeout(1500);
    assert(await pr.evaluate(() => window.__marker === 1), 'reloaded within 5 min of input');
    const reloaded = pr.waitForEvent('load', { timeout: 15000 });
    await pr.clock.fastForward('02:00');
    await reloaded;
    await pr.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    const after = await pr.evaluate(() => ({ marker: window.__marker, hash: location.hash, title: document.querySelector('#card-title')?.textContent || '' }));
    assert(after.marker === undefined && after.hash === '#JP' && after.title.includes('日本'), `after reload: ${JSON.stringify(after)}`);
    await pr.waitForTimeout(2500); // let the reloaded page read its new baseline first
    gen = '2026-01-01T21:00:00+08:00'; // a data refresh is detected too
    await pr.waitForFunction(() => document.documentElement.dataset.reloadPending === 'data', null, { timeout: 8000 });
    await pr.close();
    assert(!errs.length, errs[0]);
    return 'code change: waits for 5 idle minutes, reloads with #JP kept; data change detected';
  });

  await check('search by airport / city: NRT and 曼谷 open Japan / Thailand', async () => {
    const pr = await context.newPage();
    await pr.goto(PAGE_URL.split('#')[0], { waitUntil: 'load' });
    await pr.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    const input = pr.locator('input[role="combobox"]').first();
    const pick = async (q, want) => {
      await input.fill(q);
      await pr.waitForFunction(() => document.querySelector('[role="listbox"] .opt-place'), null, { timeout: 8000 });
      const first = await pr.$eval('[role="listbox"] [role="option"]', (l) => l.textContent.replace(/\s+/g, ' ').trim());
      await input.press('Enter');
      await pr.waitForFunction((h) => location.hash === h, want, { timeout: 5000 });
      return first;
    };
    const a = await pick('NRT', '#JP');
    const b = await pick('曼谷', '#TH');
    await pr.close();
    return `NRT → ${a}; 曼谷 → ${b}`;
  });

  await check('search ranking: everyday names (uk, korea, america) and "jap" / "ind" list the country first; NRT still the airport', async () => {
    const pr = await context.newPage();
    await pr.goto(`${PAGE_URL.split('#')[0]}?lang=en`, { waitUntil: 'load' });
    await pr.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    const input = pr.locator('input[role="combobox"]').first();
    await input.fill('NRT');
    await pr.waitForFunction(() => document.querySelector('[role="listbox"] .opt-place'), null, { timeout: 8000 });
    const first = async (q) => {
      await input.fill(q);
      await pr.waitForFunction(() => document.querySelector('[role="listbox"] [role="option"]'), null, { timeout: 5000 });
      return pr.$eval('[role="listbox"] [role="option"]', (l) => ({
        place: l.classList.contains('opt-place'), name: l.querySelector('.opt-name').textContent.trim(),
      }));
    };
    const want = { uk: 'United Kingdom', korea: 'Korea', america: 'United States', jap: 'Japan', ind: 'Indonesia' };
    const got = [];
    for (const [q, name] of Object.entries(want)) {
      const r = await first(q);
      assert(!r.place && r.name.includes(name), `"${q}" → ${r.place ? 'place ' : ''}${r.name}`);
      got.push(`${q} → ${r.name}`);
    }
    const nrt = await first('NRT');
    assert(nrt.place && /Narita/.test(nrt.name), `NRT → ${nrt.name}`);
    await pr.close();
    return `${got.join('; ')}; NRT → ${nrt.name}`;
  });

  await check('phone 390 at the largest text: the header stays inside the screen in both languages', async () => {
    const out = [];
    for (const lang of ['zh', 'en']) {
      const { ctx, p } = await openPhone(context, `?lang=${lang}&text=xl`);
      const m = await p.evaluate(() => ({
        doc: document.documentElement.scrollWidth, vw: window.innerWidth,
        right: Math.round(document.querySelector('.toggles').getBoundingClientRect().right),
        back: Math.round(document.querySelector('.back').getBoundingClientRect().width),
      }));
      assert(m.doc <= m.vw && m.right <= m.vw, `${lang}: page ${m.doc}px wide, buttons end at ${m.right}px on ${m.vw}px`);
      assert(m.back >= 44, `${lang}: back link ${m.back}px`);
      out.push(`${lang} ${m.doc}px, back link ${m.back}px`);
      await ctx.close();
    }
    return out.join('; ');
  });

  await check('malaria medicine in the card: unofficial timing table where CDC asks for a doctor\'s assessment, link to the calculator, absent elsewhere', async () => {
    const pr = await context.newPage();
    const open = async (q, iso) => {
      await pr.goto(`${PAGE_URL.split('#')[0].split('?')[0]}${q}#${iso}`, { waitUntil: 'load' });
      await pr.reload({ waitUntil: 'load' });
      await pr.waitForSelector('[data-testid="med"] .med-place', { timeout: 15000 });
      return pr.evaluate(() => {
        const m = document.querySelector('[data-testid="med-malaria"]');
        if (!m) return null;
        return {
          tag: m.querySelector('.mal-tag').textContent, rows: [...m.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent.trim())),
          out: [...m.querySelectorAll('tbody tr.is-out th span')].map((x) => x.textContent), href: m.querySelector('[data-testid="med-malaria-link"]').getAttribute('href'),
          disc: m.querySelector('.mal-disc').textContent, src: m.querySelector('.mal-disc a').href, after: m.previousElementSibling?.querySelector('[data-testid="med-vax"]') != null,
        };
      });
    };
    const th = await open('?lang=zh', 'TH');
    assert(th && th.tag === '非官方' && th.rows.length === 3 && th.after, `Thailand block: ${JSON.stringify(th)}`);
    assert(th.rows[0].slice(1, 4).join('|') === '每天一次|抵達前 1–2 天|再吃 7 天', `Malarone row: ${th.rows[0]}`);
    assert(th.rows[1].slice(1, 4).join('|') === '每天一次|抵達前 1–2 天|再吃 4 週', `doxycycline row: ${th.rows[1]}`);
    assert(th.rows[2].slice(1, 4).join('|') === '每週一次（同一天）|抵達前 2–3 週|再吃 4 週', `mefloquine row: ${th.rows[2]}`);
    assert(th.out.join() === '美爾奎寧' && /抗藥/.test(th.rows[2][4]), `mefloquine marked for Thailand: ${th.out} / ${th.rows[2][4]}`);
    assert(th.href === 'malaria.html?c=TH&from=trip' && /不是疾管署的官方服務/.test(th.disc) && /醫師評估後處方/.test(th.disc) && /cdc\.gov\.tw/.test(th.src), `link and notice: ${th.href} / ${th.disc}`);
    const ke = await open('?lang=en', 'KE');
    assert(ke && ke.tag === 'Unofficial' && !ke.out.length && ke.href === 'malaria.html?c=KE&from=trip&lang=en' && /not a Taiwan CDC service/.test(ke.disc), `Kenya (en): ${JSON.stringify(ke)}`);
    const jp = await open('?lang=zh', 'JP');
    const kr = await open('?lang=zh', 'KR');
    assert(jp === null && kr === null, 'no block for Japan (no risk) or South Korea (mosquito protection only)');
    // the link opens the calculator with the country filled in and its own unofficial notice
    await open('?lang=zh', 'TH');
    await Promise.all([pr.waitForURL(/malaria\.html\?c=TH/, { timeout: 10000 }), pr.click('[data-testid="med-malaria-link"]')]);
    await pr.waitForFunction(() => /泰國/.test(document.querySelector('select')?.selectedOptions?.[0]?.textContent || ''), null, { timeout: 10000 });
    const banner = await pr.evaluate(() => document.body.textContent.includes('不是疾管署的官方服務'));
    assert(banner, 'the calculator says it is not an official service');
    await pr.close();
    return `TH: 3 drugs, mefloquine marked resistant, → ${th.href}; KE (en) → ${ke.href}; JP, KR: none`;
  });

  await check('travel prescription in the card: vaccines, traveller-group notes on demand (never stored), emergency tel links', async () => {
    const pr = await context.newPage();
    // picks stored by an older version (or a previous visitor) are not restored, and are removed (#59)
    await pr.addInitScript(() => { try { localStorage.setItem('safetravel.trip.groups', '["pregnancy","chronic"]'); } catch {} });
    await pr.goto(`${PAGE_URL.split('#')[0]}#TH`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med"] [data-testid="med-vax"]', { timeout: 15000 });
    const names = await pr.$$eval('[data-testid="med-vax"] .med-vax-name', (els) => els.map((e) => e.textContent));
    assert(names.length >= 5 && names.some((n) => n.includes('黃熱病疫苗')), `vaccines: ${names.join('、')}`);
    const yf = pr.locator('[data-testid="med-vax"]', { hasText: '黃熱病疫苗' });
    await yf.locator('summary').click();
    const hiddenNote = await yf.locator('.med-ln[data-g="pregnancy"]').first().isVisible();
    assert(!hiddenNote, 'pregnancy note visible before the group was picked');
    const pressed = () => pr.$$eval('[data-testid^="med-group-"]', (bs) => bs.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.g));
    assert(!(await pressed()).length, `old stored picks restored: ${await pressed()}`);
    await pr.click('[data-testid="med-group-pregnancy"]');
    assert(await yf.locator('.med-ln[data-g="pregnancy"]').first().isVisible(), 'pregnancy note did not appear');
    const stored = await pr.evaluate(() => Object.keys(localStorage).filter((k) => /group/i.test(k) || /pregnancy/.test(localStorage.getItem(k) || '')));
    assert(!stored.length, `health picks written to storage: ${stored}`);
    await pr.reload({ waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med-group-pregnancy"]', { timeout: 15000 });
    assert(!(await pressed()).length, `picks survived a reload: ${await pressed()}`);
    const tel = await pr.$$eval('[data-testid="med"] a.med-tel', (as) => as.map((a) => a.getAttribute('href')));
    assert(tel.includes('tel:+66816664006') && tel.includes('tel:0800085095'), `tel links: ${tel.join(' ')}`);
    const chips = await pr.$$eval('.med-dis-vector .med-chips li', (els) => els.map((e) => e.textContent));
    assert(chips.some((c) => c.includes('登革熱')), `vector-borne: ${chips.join('、')}`);
    await pr.close();
    return `${names.length} vaccines; tel ${tel.length}`;
  });

  await check('#59: traveller-group picks last one destination view: cleared on another destination, close + reopen, the clear button and the kiosk reset', async () => {
    const ctx = await context.browser().newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pr = await ctx.newPage();
    pr.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    const pressed = () => pr.$$eval('[data-testid="med"] [data-testid^="med-group-"]', (bs) => bs.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.g));
    const shown = () => pr.evaluate(() => [...(document.querySelector('[data-testid="med"]')?.classList || [])].filter((c) => c.startsWith('show-')));
    const openHash = async (iso) => {
      await pr.evaluate((x) => { location.hash = `#${x}`; }, iso);
      await pr.waitForFunction((x) => document.querySelector('#card:not([hidden])') && location.hash === `#${x}`
        && document.querySelector('[data-testid="med"] [data-testid="med-group-pregnancy"]'), iso, { timeout: 15000 });
    };
    const pick = async (g) => { await pr.click(`[data-testid="med"] [data-testid="med-group-${g}"]:not([disabled])`); };
    await pr.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?osk=1#TH`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med"] [data-testid="med-group-pregnancy"]', { timeout: 15000 });
    const out = {};
    // visitor 1 on TH: two picks; the clear button is enabled; the note says they are not kept
    await pick('pregnancy');
    await pick('chronic');
    out.th = await pressed();
    out.note = await pr.$eval('[data-testid="med"] .med-groups-note', (e) => e.textContent);
    out.clearOn = await pr.$eval('[data-testid="med-groups-clear"]', (b) => !b.disabled);
    // same tab, another destination: nothing carried over
    await openHash('KE');
    out.ke = await pressed();
    out.keShow = await shown();
    // back to TH: a new view of TH, also clean
    await openHash('TH');
    out.thAgain = await pressed();
    // close the card and reopen the same destination: clean
    await pick('pregnancy');
    await pr.locator('#card button', { hasText: '×' }).first().click();
    await pr.waitForFunction(() => document.querySelector('#card')?.hidden === true, null, { timeout: 8000 });
    await openHash('TH');
    out.reopen = await pressed();
    // the clear button
    await pick('pregnancy');
    await pr.click('[data-testid="med-groups-clear"]');
    out.cleared = await pressed();
    out.clearedShow = await shown();
    out.clearOff = await pr.$eval('[data-testid="med-groups-clear"]', (b) => b.disabled);
    // kiosk reset back to the start page (same address: only the hash, no reload)
    await pick('immuno').catch(() => pick('pregnancy'));
    out.beforeReset = await pressed();
    await pr.evaluate(() => { location.hash = '#TH'; });
    await pr.click('[data-testid="kiosk-reset"]');
    await pr.click('[data-testid="kiosk-reset"]');
    await pr.waitForTimeout(800);
    await pr.waitForSelector('[data-testid="med"] [data-testid="med-group-pregnancy"]', { timeout: 15000 });
    out.reset = await pressed();
    const stored = await pr.evaluate(() => Object.keys(localStorage).concat(Object.keys(sessionStorage)).filter((k) => {
      const v = localStorage.getItem(k) ?? sessionStorage.getItem(k) ?? '';
      return /group/i.test(k) || /pregnan|chronic|immuno/.test(v);
    }));
    await ctx.close();
    const j = JSON.stringify(out);
    assert(out.th.join() === 'pregnancy,chronic' && out.clearOn && /不會儲存/.test(out.note), `TH picks ${j}`);
    assert(!out.ke.length && !out.keShow.length, `carried to KE ${j}`);
    assert(!out.thAgain.length, `back on TH ${j}`);
    assert(!out.reopen.length, `close + reopen ${j}`);
    assert(!out.cleared.length && !out.clearedShow.length && out.clearOff, `clear button ${j}`);
    assert(out.beforeReset.length && !out.reset.length, `kiosk reset ${j}`);
    assert(!stored.length, `stored: ${stored}`);
    return 'KE, TH again, reopen, clear, kiosk reset: no picks left';
  });

  await check('travel prescription in English: unofficial translation, labelled, no Chinese left; Chinese UI unchanged', async () => {
    const pr = await context.newPage();
    await pr.goto(`${PAGE_URL.split('#')[0]}?lang=en#TH`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med"] [data-testid="med-vax"]', { timeout: 15000 });
    const yf = pr.locator('[data-testid="med-vax"]', { hasText: 'Yellow fever' });
    await yf.locator('summary').click();
    const en = await yf.evaluate((det) => {
      const box = det.querySelector('[data-testid="med-en"]');
      const lines = [...det.querySelectorAll('.med-ln')].filter((p) => p.offsetParent).map((p) => p.textContent);
      return { lang: box?.getAttribute('lang'), label: box?.querySelector('.zh-label')?.textContent || '', lines,
        zhLeft: [...det.querySelectorAll('.med-ln[lang="zh-Hant"]')].length, pre: det.querySelector('.med-vax-pre')?.textContent || '' };
    });
    assert(en.lang === 'en' && /Unofficial translation/.test(en.label), `block ${JSON.stringify(en).slice(0, 300)}`);
    assert(en.lines.length && !en.lines.some((t) => /[\u4e00-\u9fff]/.test(t)) && !en.zhLeft, `Chinese left: ${en.lines.join(' | ').slice(0, 300)}`);
    assert(/[a-z]/.test(en.pre), `summary preview: ${en.pre}`);
    await pr.locator('[data-testid="med"] .med-before summary').click();
    const before = await pr.$eval('[data-testid="med"] .med-before', (d) => d.textContent);
    assert(/travel medicine clinic/.test(before), `before: ${before.slice(0, 200)}`);
    const sos = await pr.$$eval('[data-testid="med"] .med-sos-x', (els) => els.map((e) => e.textContent).join(' '));
    assert(!/[\u4e00-\u9fff]/.test(sos), `hotline labels: ${sos}`);
    // the Chinese UI shows CDC's text and no translation note
    await pr.goto(`${PAGE_URL.split('#')[0]}?lang=zh#TH`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med"] [data-testid="med-vax"]', { timeout: 15000 });
    const zh = await pr.$$eval('[data-testid="med"] .med-ln', (ps) => ps.slice(0, 3).map((p) => p.textContent).join(''));
    const notes = await pr.locator('[data-testid="med-en"]').count();
    await pr.close();
    assert(/[\u4e00-\u9fff]/.test(zh) && notes === 0, `Chinese UI: ${zh.slice(0, 80)} (${notes} translation blocks)`);
    return `${en.lines.length} English lines in the yellow fever row`;
  });

  await check('travel prescription: a country split by CDC (Portugal) offers its island areas', async () => {
    const pr = await context.newPage();
    await pr.goto(`${PAGE_URL.split('#')[0]}#PT`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med"] .med-places .med-pbtn', { timeout: 15000 });
    const tabs = await pr.$$eval('.med-places .med-pbtn', (bs) => bs.map((b) => b.textContent));
    assert(tabs.length === 3 && tabs.some((x) => x.includes('亞速')), `areas: ${tabs.join(' / ')}`);
    await pr.close();
    return tabs.join(' / ');
  });

  await check('clinic finder: 33 clinics with week grids; city and M痘 filters; card button jumps here', async () => {
    const pr = await context.newPage();
    await pr.goto(`${PAGE_URL.split('#')[0]}#JP`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="cl-card"]', { timeout: 15000 });
    const all = await pr.locator('[data-testid="cl-card"]').count();
    assert(all >= 30, `only ${all} clinics`);
    const cells = await pr.locator('[data-testid="cl-card"]').first().locator('.cl-wk-x').count();
    assert(cells === 21, `week grid has ${cells} cells`);
    await pr.selectOption('[data-testid="cl-city"]', '臺北市');
    const tp = await pr.locator('[data-testid="cl-card"]').count();
    assert(tp > 0 && tp < all, `臺北市 → ${tp}`);
    const cities = await pr.$$eval('[data-testid="cl-card"] .cl-meta span:first-child', (els) => [...new Set(els.map((e) => e.textContent))]);
    assert(cities.length === 1 && cities[0] === '臺北市', `cities after filter: ${cities}`);
    await pr.selectOption('[data-testid="cl-city"]', '');
    await pr.click('[data-testid="cl-mpox"]');
    const mp = await pr.locator('[data-testid="cl-card"]').count();
    const badges = await pr.locator('[data-testid="cl-card"] .cl-b-mpox').count();
    assert(mp > 0 && mp < all && badges === mp, `M痘 filter → ${mp} (badges ${badges})`);
    await pr.click('[data-testid="cl-mpox"]');
    const tel = await pr.locator('[data-testid="cl-card"] a[href^="tel:"]').count();
    assert(tel >= 30, `${tel} call buttons`);
    // website links that are still http carry the "not encrypted" note, https ones do not
    const web = await pr.$$eval('[data-testid="cl-card"] a.cl-act[target="_blank"]', (as) => as.filter((a) => /^https?:/.test(a.getAttribute('href')) && !/google\.[a-z.]+\/maps|maps\.google|\/maps\//.test(a.href))
      .map((a) => ({ http: a.href.startsWith('http:'), note: !!a.querySelector('[data-testid="cl-plain"]'), tip: !!a.title })));
    const wrong = web.filter((w) => w.http !== w.note || w.http !== w.tip).length;
    assert(web.length >= 30 && wrong === 0, `website links ${web.length}, note mismatch ${wrong}`);
    await pr.waitForSelector('[data-testid="med-find-clinic"]', { timeout: 15000 });
    await pr.click('[data-testid="med-find-clinic"]');
    await pr.waitForFunction(() => document.activeElement?.id === 'cl-h', null, { timeout: 5000 });
    // the "now" filter and card label only claim the published session, and the note asks to check holidays (#44)
    const nowChip = await pr.$eval('[data-testid="cl-now"]', (b) => b.textContent);
    const note = await pr.evaluate(() => document.querySelector('#clinics')?.textContent || '');
    assert(nowChip === '依公告本時段有門診' && !/現在有門診/.test(note) && /國定假日請先確認/.test(note), `now chip “${nowChip}”`);
    await pr.close();
    return `${all} clinics, 臺北市 ${tp}, M痘 ${mp}`;
  });

  await check('phone width 390: travel prescription and clinic list do not overflow', async () => {
    const ctx = await context.browser().newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pr = await ctx.newPage();
    await pr.goto(`${PAGE_URL.split('#')[0]}#TH`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="med-vax"]', { timeout: 15000 });
    await pr.waitForSelector('[data-testid="cl-card"]', { timeout: 15000 });
    await pr.locator('[data-testid="med-vax"]').first().locator('summary').click();
    const over = await pr.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const mapHidden = await pr.$eval('.cl-map', (m) => m.hidden);
    await ctx.close();
    assert(over <= 0, `overflow ${over}px`);
    assert(mapHidden, 'locator map should stay hidden on phones');
    return 'no overflow';
  });

  await check('phone 390: #JP page is under 25,000 px tall in both languages, without horizontal overflow', async () => {
    const out = [];
    for (const lang of ['zh', 'en']) {
      const { ctx, p } = await openPhone(context, `?lang=${lang}#JP`);
      await p.waitForSelector('[data-testid="med"]', { timeout: 15000 });
      await p.waitForTimeout(800); // lazy parts of the card
      const m = await p.evaluate(() => ({
        h: document.documentElement.scrollHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        title: document.querySelector('#card-title')?.textContent || '',
      }));
      await ctx.close();
      assert(/日本|Japan/.test(m.title), `${lang}: card "${m.title}"`);
      assert(m.h < 25000, `${lang}: page is ${m.h}px tall`);
      assert(m.sw <= m.cw, `${lang}: scrollWidth ${m.sw} > clientWidth ${m.cw}`);
      out.push(`${lang} ${m.h}px`);
    }
    return out.join(', ');
  });

  await check('phone 390: clinics, weather and destinations show their first items and a “show all (n)” button that expands and collapses', async () => {
    const { ctx, p } = await openPhone(context, '?lang=zh');
    const out = [];
    for (const L of LISTS) {
      const n = PHONE_FIRST[L.key];
      await showView(p, VIEW_OF[L.key], { tap: true });
      const [shown, total] = await shownOf(p, L.item);
      assert(total > n && shown === n, `${L.key}: ${shown} of ${total} shown, expected ${n}`);
      const btn = p.locator(L.btn);
      assert(await isShown(p, L.btn), `${L.key}: no button`);
      const label = (await btn.textContent()).trim();
      assert(label === `顯示全部（${total}）`, `${L.key}: button "${label}", ${total} items`);
      assert(await btn.getAttribute('aria-expanded') === 'false', `${L.key}: aria-expanded before`);
      const box = await btn.boundingBox();
      assert(box.width >= 340 && box.height >= 44, `${L.key}: button ${Math.round(box.width)}×${Math.round(box.height)}`);
      await btn.tap();
      const [all] = await shownOf(p, L.item);
      const open = (await btn.textContent()).trim();
      assert(all === total, `${L.key}: ${all} of ${total} after “show all”`);
      assert(open === '收合' && await btn.getAttribute('aria-expanded') === 'true', `${L.key}: expanded button "${open}"`);
      await btn.scrollIntoViewIfNeeded();
      await btn.tap();
      const [back] = await shownOf(p, L.item);
      const top = await p.$eval(L.host, (e) => Math.round(e.getBoundingClientRect().top));
      const bar = await p.$eval('.jump', (e) => Math.round(e.getBoundingClientRect().bottom));
      assert(back === n, `${L.key}: ${back} shown after collapsing`);
      assert(top >= bar && top < bar + 60, `${L.key}: list top at ${top}px after collapsing (chip row ends at ${bar}px)`);
      out.push(`${L.key} ${n}/${total}`);
    }
    // English label; the expanded state survives a language switch
    await showView(p, 'weather', { tap: true });
    await p.locator('[data-testid="wx-more"]').tap();
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.locator('[data-testid="lang-toggle"]').tap();
    const en = await p.evaluate(() => ['cl-more', 'wx-more', 't-more'].map((id) => document.querySelector(`[data-testid="${id}"]`).textContent.trim()));
    const [wxAll, wxTotal] = await shownOf(p, LISTS[1].item);
    const tTotal = await p.locator('#dest-table tbody tr').count(); // listed destinations: follows the data, not a fixed count
    await ctx.close();
    assert(/^Show all \(\d+\)$/.test(en[0]) && en[1] === 'Show fewer' && en[2] === `Show all (${tTotal})`, `English labels: ${en.join(' | ')}`);
    assert(wxAll === wxTotal, `weather collapsed again by the language switch (${wxAll}/${wxTotal})`);
    return out.join(', ');
  });

  await check('phone 390: filters, search and sorting work on the whole list; a match after the first items stays reachable', async () => {
    const { ctx, p } = await openPhone(context, '?lang=zh');
    // weather: London is far beyond the first 6 cities
    await showView(p, 'weather', { tap: true });
    const london = `${WX} .wx-city[data-iso="GB"]`;
    assert(!(await p.$eval(london, (e) => e.offsetParent !== null)), 'London shown before filtering');
    const f = p.locator('[data-testid="wx-filter"]');
    await f.fill('London');
    assert(await p.$eval(london, (e) => e.offsetParent !== null), 'London not shown by the filter');
    assert(!(await isShown(p, '[data-testid="wx-more"]')), 'button shown for 1 match');
    await f.fill('美國');
    const [us, usAll] = await shownOf(p, LISTS[1].item);
    const usBtn = (await p.locator('[data-testid="wx-more"]').textContent()).trim();
    assert(usAll === 9 && us === PHONE_FIRST.wx && usBtn === '顯示全部（9）', `美國: ${us}/${usAll} shown, button "${usBtn}"`);
    await p.locator('[data-testid="wx-more"]').tap();
    const [usOpen] = await shownOf(p, LISTS[1].item);
    assert(usOpen === 9, `美國 expanded: ${usOpen}`);
    await p.locator('[data-testid="wx-more"]').tap();
    await f.fill('');
    await p.locator('[data-testid="wx-tab-europe"]').tap();
    const [eu, euAll] = await shownOf(p, LISTS[1].item);
    const euBtn = (await p.locator('[data-testid="wx-more"]').textContent()).trim();
    assert(euAll === 22 && eu === PHONE_FIRST.wx && euBtn === '顯示全部（22）', `歐洲、非洲: ${eu}/${euAll}, button "${euBtn}"`);

    // destinations: Japan is not among the first 8 (sorted by warning level); name filter, preset and sort
    await showView(p, 'all', { tap: true });
    const jp = '#dest-table tbody tr[data-iso="JP"]';
    assert(!(await p.$eval(jp, (e) => e.offsetParent !== null)), 'Japan row shown before filtering');
    await p.locator('#f-text').fill('日本');
    assert(await p.$eval(jp, (e) => e.offsetParent !== null), 'Japan row not shown by the name filter');
    assert(!(await isShown(p, '[data-testid="t-more"]')), 'button shown for a single destination');
    await p.locator('#f-text').fill('');
    await p.locator('[data-testid="preset-attention"]').tap();
    const [att, attAll] = await shownOf(p, LISTS[2].item);
    const attBtn = (await p.locator('[data-testid="t-more"]').textContent()).trim();
    assert(attAll > PHONE_FIRST.t && attAll < 248 && att === PHONE_FIRST.t && attBtn === `顯示全部（${attAll}）`, `需特別注意: ${att}/${attAll}, button "${attBtn}"`);
    await p.locator('[data-testid="preset-attention"]').tap();
    await p.locator('#dest-table th[data-key="name"] button').tap();
    const first = await p.$$eval('#dest-table tbody tr:not([hidden])', (els) => els.slice(0, 9).map((e) => e.offsetParent !== null).join());
    assert(first === 'true,true,true,true,true,true,true,true,false', `after sorting by name the first rows are ${first}`);

    // clinics: the last clinic in the list is hidden; filtering by its city makes it shown or one tap away
    await showView(p, 'clinics', { tap: true });
    const last = await p.$$eval('[data-testid="cl-card"]', (els) => {
      const e = els[els.length - 1];
      return { id: e.dataset.id, shown: e.offsetParent !== null };
    });
    assert(!last.shown, 'last clinic shown before filtering');
    const city = await p.evaluate(async (id) => {
      const d = await (await fetch('data/travelmed.json')).json();
      return d.clinics.find((c) => String(c.id) === id).city;
    }, last.id);
    await p.selectOption('[data-testid="cl-city"]', city);
    const [cl, clAll] = await shownOf(p, LISTS[0].item);
    const sel = `[data-testid="cl-card"][data-id="${last.id}"]`;
    assert(cl === Math.min(clAll, PHONE_FIRST.cl), `${city}: ${cl}/${clAll} shown`);
    assert(await isShown(p, '[data-testid="cl-more"]') === (clAll > PHONE_FIRST.cl), `${city}: button with ${clAll} clinics`);
    if (!(await p.$eval(sel, (e) => e.offsetParent !== null))) await p.locator('[data-testid="cl-more"]').tap();
    assert(await p.$eval(sel, (e) => e.offsetParent !== null), 'filtered clinic not reachable');
    await ctx.close();
    return `London 1, 美國 ${us}/${usAll}, 歐洲 ${eu}/${euAll}, 需特別注意 ${att}/${attAll}, ${city} ${cl}/${clAll}`;
  });

  await check('phone 390: section chips stay in one row at the top while scrolling; a chip jump shows the heading and marks the chip', async () => {
    const out = [];
    for (const lang of ['zh', 'en']) {
      const { ctx, p } = await openPhone(context, `?lang=${lang}#JP`);
      await p.evaluate(() => window.scrollTo(0, 3000));
      await p.waitForTimeout(300);
      const bar = await p.evaluate(() => {
        const nav = document.querySelector('[data-testid="jump"]');
        const r = nav.getBoundingClientRect();
        const cs = getComputedStyle(nav);
        const tops = [...nav.querySelectorAll('a')].map((a) => Math.round(a.getBoundingClientRect().top));
        const mid = document.elementFromPoint(20, r.top + r.height / 2);
        return {
          top: Math.round(r.top), bottom: Math.round(r.bottom), rows: new Set(tops).size, scrolls: nav.scrollWidth > nav.clientWidth,
          bg: cs.backgroundColor, onTop: !!mid && nav.contains(mid), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
          clipped: [...nav.querySelectorAll('a')].filter((a) => a.scrollWidth > a.clientWidth + 1 || a.getBoundingClientRect().height > 48).length,
        };
      });
      assert(bar.top >= 0 && bar.top <= 1 && bar.bottom <= 64, `${lang}: chip row at ${bar.top}–${bar.bottom}px after scrolling`);
      assert(bar.rows === 1 && bar.scrolls && !bar.clipped, `${lang}: ${bar.rows} row(s), scrolls ${bar.scrolls}, ${bar.clipped} clipped chip(s)`);
      assert(/^rgb\(/.test(bar.bg) && bar.onTop, `${lang}: chip row background ${bar.bg}, on top ${bar.onTop}`);
      assert(bar.sw <= bar.cw, `${lang}: page overflows (${bar.sw} > ${bar.cw})`);
      for (const [id, h2] of [['changes', 'chg-h'], ['clinics', 'cl-h'], ['all', 'all-h'], ['weather', 'wx-h']]) {
        await p.locator(`[data-testid="jump"] a[href="#${id}"]`).tap();
        await p.waitForFunction((href) => document.querySelector('[data-testid="jump"] a[aria-current]')?.getAttribute('href') === href, `#${id}`, { timeout: 4000 });
        const j = await p.evaluate(([hid]) => {
          const h = document.getElementById(hid).getBoundingClientRect();
          const nav = document.querySelector('[data-testid="jump"]');
          const n = nav.getBoundingClientRect();
          const cur = nav.querySelector('a[aria-current]').getBoundingClientRect();
          const hit = document.elementFromPoint(h.left + 10, h.top + h.height / 2);
          return {
            top: Math.round(h.top), bar: Math.round(n.bottom), navTop: Math.round(n.top), hit: !!hit && !!hit.closest(`#${hid}`),
            current: nav.querySelectorAll('a[aria-current]').length, chipIn: cur.left >= n.left - 1 && cur.right <= n.right + 1,
          };
        }, [h2]);
        assert(j.navTop <= 1 && j.top >= j.bar && j.top < 260 && j.hit, `${lang} #${id}: heading at ${j.top}px, chip row ends at ${j.bar}px, hit ${j.hit}`);
        assert(j.current === 1 && j.chipIn, `${lang} #${id}: ${j.current} current chip(s), inside the row ${j.chipIn}`);
      }
      // the card has no chip: nothing is marked while it is being read; opening it lands below the chip row
      await p.evaluate(() => { location.hash = '#KH'; });
      await p.waitForFunction(() => document.querySelector('#card')?.dataset.iso === 'KH', null, { timeout: 4000 });
      await p.waitForFunction(() => {
        const t = document.querySelector('#card-title').getBoundingClientRect().top;
        return t > 40 && t < 200 && !document.querySelector('[data-testid="jump"] a[aria-current]');
      }, null, { timeout: 6000 });
      await ctx.close();
      out.push(`${lang}: row ${bar.top}–${bar.bottom}px`);
    }
    return out.join(', ');
  });

  await check('phone 390: back-to-top appears after 1.5 screens, stays clear of the kiosk reset button and the footer, and returns to the top', async () => {
    const { ctx, p } = await openPhone(context, '?osk=1&lang=en#JP');
    await p.waitForSelector('[data-testid="kiosk-reset"]', { timeout: 10000 });
    const btn = '[data-testid="to-top"]';
    assert(!(await isShown(p, btn)), 'shown at the top of the page');
    await p.evaluate(() => window.scrollTo(0, 900));
    await p.waitForTimeout(250);
    assert(!(await isShown(p, btn)), 'shown after about one screen');
    await p.evaluate(() => window.scrollTo(0, 2600));
    await p.waitForFunction((s) => !document.querySelector(s).hidden, btn, { timeout: 4000 });
    const m = await p.evaluate((s) => {
      const b = document.querySelector(s);
      const r = b.getBoundingClientRect();
      const k = document.querySelector('[data-testid="kiosk-reset"]').getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        w: r.width, h: r.height, right: Math.round(window.innerWidth - r.right), bottom: Math.round(window.innerHeight - r.bottom),
        label: b.getAttribute('aria-label'), title: b.title, hit: hit === b || b.contains(hit),
        apart: r.left >= k.right || r.top >= k.bottom || r.bottom <= k.top,
      };
    }, btn);
    assert(m.w >= 44 && m.h >= 44, `button is ${m.w}×${m.h}px`);
    assert(m.label === 'Back to top' && m.title === 'Back to top', `label "${m.label}", title "${m.title}"`);
    assert(m.right >= 8 && m.right <= 24 && m.bottom >= 8 && m.bottom <= 24 && m.hit, `at right ${m.right}px / bottom ${m.bottom}px, on top ${m.hit}`);
    assert(m.apart, 'overlaps the kiosk reset button');
    await p.locator('[data-testid="lang-toggle"]').evaluate((b) => b.click());
    const zh = await p.$eval(btn, (b) => `${b.getAttribute('aria-label')}|${b.title}`);
    assert(zh === '回到頁面頂端|回到頁面頂端', `Chinese label "${zh}"`);
    // at the end of the page the button rides above the footer
    await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForFunction((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      const f = document.querySelector('.foot').getBoundingClientRect();
      const more = document.querySelector('[data-testid="t-more"]').getBoundingClientRect();
      return f.top < window.innerHeight && r.bottom <= f.top && r.top >= more.bottom && r.top > 70;
    }, btn, { timeout: 4000 });
    await p.locator(btn).tap();
    await p.waitForFunction(() => window.scrollY === 0, null, { timeout: 8000 });
    await p.waitForFunction((s) => document.querySelector(s).hidden, btn, { timeout: 4000 });
    await ctx.close();
    // prefers-reduced-motion: no animated scroll
    const r = await openPhone(context, '#JP', { reducedMotion: 'reduce' });
    await r.p.evaluate(() => window.scrollTo(0, 6000));
    await r.p.waitForFunction((s) => !document.querySelector(s).hidden, btn, { timeout: 4000 });
    await r.p.locator(btn).tap();
    const y = await r.p.evaluate(() => new Promise((res) => requestAnimationFrame(() => res(window.scrollY))));
    await r.ctx.close();
    assert(y === 0, `reduced motion: at ${y}px one frame after the tap`);
    return `${m.w}×${m.h}px, ${m.right}px from the right, ${m.bottom}px from the bottom`;
  });

  await check('Back closes the destination card and stays on trip.html (search, table row, after a chip jump); switching destinations adds no entry', async () => {
    const { ctx, p } = await openPhone(context, '?lang=zh');
    const here = () => p.evaluate(() => `${location.pathname.split('/').pop()}${location.hash}`);
    await p.evaluate(() => { window.__same = 1; });
    const len0 = await p.evaluate(() => history.length);
    // search → card → Back
    await p.locator('[data-testid="search"]').fill('日本');
    await p.locator('#q-list [role="option"]').first().waitFor({ timeout: 4000 });
    await p.locator('#q-list [role="option"]').first().tap();
    await p.locator(CARD).waitFor({ state: 'visible', timeout: 4000 });
    assert(await here() === 'trip.html#JP', `after choosing: ${await here()}`);
    assert(await p.evaluate(() => history.length) === len0 + 1, 'choosing a destination added no history entry');
    await p.goBack();
    await p.waitForFunction(() => document.querySelector('#card').hidden, null, { timeout: 4000 });
    assert(await here() === 'trip.html' && await p.evaluate(() => window.__same === 1), `after Back: ${await here()}`);
    // Forward opens it again; another destination replaces the entry; one Back closes
    await p.goForward();
    await p.locator(CARD).waitFor({ state: 'visible', timeout: 4000 });
    await p.locator(`${WX} .wx-city[data-iso="KR"] .wx-open`).first().evaluate((b) => b.click());
    await p.waitForFunction(() => location.hash === '#KR' && document.querySelector('#card').dataset.iso === 'KR', null, { timeout: 4000 });
    assert(await p.evaluate(() => history.length) === len0 + 1, 'switching destinations added a history entry');
    await p.goBack();
    await p.waitForFunction(() => document.querySelector('#card').hidden, null, { timeout: 4000 });
    assert(await here() === 'trip.html', `after Back from the second destination: ${await here()}`);
    // chip jump, scroll on, tap a row, Back: card closed, same place in the list, still on trip.html#all
    await p.locator('[data-testid="jump"] a[href="#all"]').tap();
    const row = p.locator('#dest-table tbody tr:not([hidden]) .rowbtn').nth(3);
    const iso = await row.evaluate((b) => b.closest('tr').dataset.iso);
    await row.evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await p.waitForTimeout(400);
    const y0 = await scrollY(p);
    await row.tap();
    await p.waitForFunction((want) => location.hash === `#${want}` && !document.querySelector('#card').hidden, iso, { timeout: 4000 });
    await p.goBack();
    await p.waitForFunction(() => document.querySelector('#card').hidden, null, { timeout: 4000 });
    await p.waitForFunction((y) => Math.abs(window.scrollY - y) <= 2, y0, { timeout: 4000 });
    assert(await here() === 'trip.html#all' && await p.evaluate(() => window.__same === 1), `after Back to the list: ${await here()}`);
    // the card's own close button goes back the same way (no entries pile up), and Escape too
    await row.tap();
    await p.locator(CARD).waitFor({ state: 'visible', timeout: 4000 });
    const len1 = await p.evaluate(() => history.length);
    await p.locator(`${CARD} .card-actions button`).last().tap();
    await p.waitForFunction(() => document.querySelector('#card').hidden && location.hash === '#all', null, { timeout: 4000 });
    await row.tap();
    await p.locator(CARD).waitFor({ state: 'visible', timeout: 4000 });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => document.querySelector('#card').hidden && location.hash === '#all', null, { timeout: 4000 });
    assert(await p.evaluate(() => history.length) === len1, `history grew from ${len1} to ${await p.evaluate(() => history.length)} entries`);
    await ctx.close();
    return `search, Forward, switch, row ${iso}: Back closes the card; scroll position kept (${y0}px)`;
  });

  await check('a direct #JP load opens Japan without an extra history entry; closing clears the hash; a reload keeps the card', async () => {
    const { ctx, p } = await openPhone(context, '?lang=zh#JP');
    const s = await p.evaluate(() => ({ open: !document.querySelector('#card').hidden, title: document.querySelector('#card-title')?.textContent || '', len: history.length, state: history.state }));
    assert(s.open && s.title.includes('日本'), `card "${s.title}"`);
    assert(s.state === null, `history state ${JSON.stringify(s.state)} on a direct load`);
    await p.locator(`${CARD} .card-actions button`).last().tap();
    await p.waitForFunction(() => document.querySelector('#card').hidden, null, { timeout: 4000 });
    const closed = await p.evaluate(() => `${location.pathname.split('/').pop()}${location.search}${location.hash}|${history.length}`);
    assert(closed === `trip.html?lang=zh|${s.len}`, `after closing: ${closed} (${s.len} entries before)`);
    // chosen in the page, then reloaded (kiosk self-reload): the card comes back, and Back still closes it
    await p.locator('#dest-table tbody tr:not([hidden]) .rowbtn').first().evaluate((b) => b.click());
    await p.locator(CARD).waitFor({ state: 'visible', timeout: 4000 });
    const hash = await p.evaluate(() => location.hash);
    await p.reload({ waitUntil: 'load' });
    await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    assert(await cardOpen(p) && await p.evaluate(() => location.hash) === hash, `after reload: card ${await cardOpen(p)}, ${await p.evaluate(() => location.hash)}`);
    await p.goBack();
    await p.waitForFunction(() => document.body.dataset.ready === '1' && document.querySelector('#card').hidden && !location.hash, null, { timeout: 15000 });
    const end = await p.evaluate(() => location.pathname.split('/').pop());
    await ctx.close();
    assert(end === 'trip.html', `Back after the reload left the page (${end})`);
    return `${s.title}; reload kept ${hash}`;
  });

  await check('phone 390: the new controls are legible in both themes (contrast ≥ 4.5) and at the largest text size', async () => {
    const out = [];
    for (const theme of ['light', 'dark']) {
      const ctx = await context.browser().newContext(PHONE);
      await ctx.addInitScript((th) => { try { localStorage.setItem('safetravel.trip.theme', th); } catch {} }, theme);
      const p = await ctx.newPage();
      p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
      await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=en&text=xl#JP`, { waitUntil: 'load' });
      await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await p.waitForSelector('[data-testid="cl-card"]', { state: 'attached', timeout: 15000 });
      await p.locator('[data-testid="jump"] a[href="#weather"]').tap();
      await p.waitForFunction(() => document.querySelector('[data-testid="jump"] a[aria-current]') && !document.querySelector('[data-testid="to-top"]').hidden, null, { timeout: 4000 });
      const r = await p.evaluate(() => {
        const lum = (c) => {
          const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (el) => {
          const cs = getComputedStyle(el);
          const [a, b] = [lum(cs.color), lum(cs.backgroundColor)].sort((x, y) => y - x);
          const alpha = cs.backgroundColor.match(/[\d.]+/g)[3];
          return { ratio: Math.round(((a + 0.05) / (b + 0.05)) * 10) / 10, solid: alpha === undefined || Number(alpha) === 1 };
        };
        const q = (s) => document.querySelector(s);
        const more = q('[data-testid="wx-more"]');
        const nav = q('[data-testid="jump"]');
        return {
          theme: document.documentElement.dataset.theme, ts: document.documentElement.dataset.ts,
          more: ratio(more), top: ratio(q('[data-testid="to-top"]')), cur: ratio(nav.querySelector('a[aria-current]')), chip: ratio(nav.querySelector('a:not([aria-current])')),
          moreFits: more.scrollWidth <= more.clientWidth && more.getBoundingClientRect().height < 80,
          navTop: Math.round(nav.getBoundingClientRect().top), rows: new Set([...nav.querySelectorAll('a')].map((a) => Math.round(a.getBoundingClientRect().top))).size,
          headTop: Math.round(q('#wx-h').getBoundingClientRect().top), barBottom: Math.round(nav.getBoundingClientRect().bottom),
        };
      });
      await ctx.close();
      assert(r.theme === theme && r.ts === 'xl', `theme ${r.theme}, text size ${r.ts}`);
      for (const k of ['more', 'top', 'cur', 'chip']) assert(r[k].ratio >= 4.5 && r[k].solid, `${theme}: ${k} contrast ${r[k].ratio}, solid ${r[k].solid}`);
      assert(r.moreFits && r.rows === 1 && r.navTop <= 1, `${theme}: button fits ${r.moreFits}, ${r.rows} chip row(s) at ${r.navTop}px`);
      assert(r.headTop >= r.barBottom, `${theme}: heading at ${r.headTop}px under a chip row ending at ${r.barBottom}px`);
      out.push(`${theme}: ${r.more.ratio} / ${r.top.ratio} / ${r.cur.ratio}`);
    }
    return out.join('; ');
  });

  await check('desktop 1440×900: one section tab at a time, longer first lists with “show all”; no sticky chip row, no back-to-top', async () => {
    const p = await context.newPage();
    p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    await p.goto(`${PAGE_URL.split('#')[0]}#JP`, { waitUntil: 'load' });
    await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await p.waitForSelector('[data-testid="cl-card"]', { timeout: 15000 });
    const height = await p.evaluate(() => document.documentElement.scrollHeight);
    const counts = {};
    for (const L of LISTS) {
      await showView(p, VIEW_OF[L.key]);
      const [shown, total] = await shownOf(p, L.item);
      await p.locator(L.btn).click();
      const [all] = await shownOf(p, L.item);
      counts[L.key] = [shown, all, total];
    }
    const top = await p.evaluate(() => ({ toTop: getComputedStyle(document.querySelector('[data-testid="to-top"]')).display }));
    await showView(p, 'clinics');
    await p.evaluate(() => window.scrollTo(0, document.getElementById('clinics').offsetTop + 1500));
    await p.waitForTimeout(400);
    const m = await p.evaluate(() => {
      const nav = document.querySelector('[data-testid="jump"]');
      const bar = document.querySelector('[data-testid="views"]').getBoundingClientRect();
      return {
        toTop: getComputedStyle(document.querySelector('[data-testid="to-top"]')).display, toTopHidden: document.querySelector('[data-testid="to-top"]').hidden,
        header: getComputedStyle(document.querySelector('.top')).position, navBottom: Math.round(nav.getBoundingClientRect().bottom),
        wrap: getComputedStyle(nav).flexWrap, current: nav.querySelectorAll('[aria-current]').length,
        pad: getComputedStyle(document.documentElement).scrollPaddingTop, vars: document.documentElement.getAttribute('style') || '',
        y: Math.round(window.scrollY), barTop: Math.round(bar.top),
      };
    });
    await p.close();
    for (const [k, [shown, all, total]] of Object.entries(counts)) {
      assert(shown === WIDE_FIRST[k] && all === total && total > WIDE_FIRST[k], `${k}: ${shown} then ${all} of ${total} rendered`);
    }
    assert(counts.wx[2] === 80 && counts.t[2] > 150 && counts.cl[2] >= 30, `counts ${JSON.stringify(counts)}`);
    assert(height < 15000, `#JP page is ${height}px tall`);
    assert(top.toTop === 'none' && m.toTop === 'none' && m.toTopHidden, `back-to-top display ${top.toTop} / ${m.toTop}`);
    assert(m.y > 1500 && m.barTop === 0, `after scrolling to ${m.y}px the tab bar is at ${m.barTop}px`);
    assert(m.header === 'static' && m.navBottom < 0 && m.wrap === 'wrap', `header ${m.header}, chip row bottom at ${m.navBottom}px, flex-wrap ${m.wrap}`);
    assert(m.current === 0 && m.pad === '12px' && !m.vars.includes('--jump'), `aria-current ${m.current}, scroll-padding ${m.pad}, style "${m.vars}"`);
    return `#JP ${height}px; clinics ${counts.cl[0]}/${counts.cl[2]}, cities ${counts.wx[0]}/${counts.wx[2]}, destinations ${counts.t[0]}/${counts.t[2]}`;
  });

  await check('#70: English clinic status "Session listed for this time (…, per published hours)" wraps: no page overflow at 320/390 × zh/en × normal/largest text', async () => {
    const out = [];
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        for (const text of ['', 'xl']) {
          const ctx = await context.browser().newContext({ viewport: { width, height: 640 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Taipei' });
          const p = await ctx.newPage();
          p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
          await p.clock.setFixedTime(new Date('2026-12-15T10:00:00+08:00')); // a Tuesday morning session
          await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}${text ? `&text=${text}` : ''}#clinics`, { waitUntil: 'load' });
          await p.waitForSelector('[data-testid="cl-status"].cl-st-now', { timeout: 15000 });
          const r = await p.evaluate(() => ({
            sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, ts: document.documentElement.dataset.ts,
            st: document.querySelector('[data-testid="cl-status"].cl-st-now').textContent,
          }));
          await ctx.close();
          assert(r.sw === r.cw, `${width} ${lang} ${text || 'm'}: scrollWidth ${r.sw} > ${r.cw} (${r.st})`);
          assert(lang === 'en' ? /per published hours/.test(r.st) : /依公告/.test(r.st), `#44 wording kept: ${r.st}`);
          if (text) assert(r.ts === 'xl', `text size ${r.ts}`);
          out.push(`${width}/${lang}/${text || 'm'}`);
        }
      }
    }
    return out.join(' ');
  });

  // #44: CDC lists only coarse sessions (上午／下午／晚上). A synthetic clinic with a morning session only (really opening
  // at 09:00), at 08:05 on a Tuesday: the label may only say a session is listed for this time per the published hours,
  // with "call first" — never "open now"; the next-session and no-hours wording stay "per published hours" / unknown.
  await check('#44: morning-only clinic at 08:05 is "listed per published hours, call first", never "open now" (zh + en)', async () => {
    const out = [];
    for (const lang of ['zh', 'en']) {
      const ctx = await context.browser().newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Taipei' });
      const p = await ctx.newPage();
      p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
      await p.route('**/data/travelmed.json*', async (r) => {
        const res = await r.fetch();
        const d = await res.json();
        const base = d.clinics[0];
        d.clinics = [
          { ...base, id: 'syn-am', name: '合成上午門診', name_en: 'Synthetic Morning Clinic', hours: ['100', '100', '100', '100', '100', '000', '000'] },
          { ...base, id: 'syn-none', name: '合成無時段', name_en: 'Synthetic No Hours', hours: ['000', '000', '000', '000', '000', '000', '000'] },
        ];
        await r.fulfill({ response: res, json: d });
      });
      await p.clock.setFixedTime(new Date('2026-12-15T08:05:00+08:00')); // Tuesday 08:05, before the real 09:00 opening
      await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}#clinics`, { waitUntil: 'load' });
      await p.waitForSelector('[data-testid="cl-card"][data-id="syn-am"] [data-testid="cl-status"]', { timeout: 15000 });
      const read = () => p.evaluate(() => ({
        am: document.querySelector('[data-testid="cl-card"][data-id="syn-am"] [data-testid="cl-status"]').textContent,
        none: document.querySelector('[data-testid="cl-card"][data-id="syn-none"] [data-testid="cl-status"]').textContent,
        chip: document.querySelector('[data-testid="cl-now"]').textContent,
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      }));
      const at805 = await read();
      await p.clock.setFixedTime(new Date('2026-12-15T13:00:00+08:00')); // afternoon: next listed session is tomorrow morning
      await p.reload({ waitUntil: 'load' });
      await p.waitForSelector('[data-testid="cl-card"][data-id="syn-am"] [data-testid="cl-status"]', { timeout: 15000 });
      const at1300 = await read();
      await p.clock.setFixedTime(new Date('2026-12-18T13:00:00+08:00')); // Friday afternoon: next is Monday
      await p.reload({ waitUntil: 'load' });
      await p.waitForSelector('[data-testid="cl-card"][data-id="syn-am"] [data-testid="cl-status"]', { timeout: 15000 });
      const fri = await read();
      await ctx.close();
      const j = JSON.stringify({ at805, at1300, fri });
      if (lang === 'en') {
        assert(!/in session now|open now|is open/i.test(at805.am + at805.chip) && /listed for this time/i.test(at805.am) && /per published hours/.test(at805.am) && /call first/.test(at805.am), `en 08:05 ${j}`);
        assert(/^Listed session: tomorrow morning \(per published hours\)$/.test(at1300.am), `en tomorrow ${j}`);
        assert(/^Next listed session: Mon morning \(per published hours\)$/.test(fri.am), `en next ${j}`);
        assert(/unknown/i.test(at805.none), `en no hours ${j}`);
      } else {
        assert(!/現在|正在/.test(at805.am + at805.chip) && /依公告/.test(at805.am) && /通常有門診/.test(at805.am) && /電話確認/.test(at805.am), `zh 08:05 ${j}`);
        assert(at1300.am === '依公告明天上午有門診' && fri.am === '依公告下次門診：週一上午', `zh next ${j}`);
        assert(/未知/.test(at805.none), `zh no hours ${j}`);
      }
      assert(at805.sw === at805.cw, `${lang} 320 px overflow ${at805.sw} > ${at805.cw}`);
      out.push(`${lang}: “${at805.am}”`);
    }
    return out.join(' · ');
  });

  await check('#71: the 5-minute clinic refresh keeps focus, scroll and nodes; "in session now" emptying moves focus to the heading and announces it', async () => {
    const ctx = await context.browser().newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Taipei' });
    const p = await ctx.newPage();
    p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    await p.clock.install({ time: new Date('2026-12-15T10:00:00+08:00') });
    await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=zh#clinics`, { waitUntil: 'load' });
    await p.waitForSelector('[data-testid="cl-card"] a[href^="tel:"]', { timeout: 15000 });
    await p.evaluate(() => {
      const a = document.querySelector('[data-testid="cl-card"] a[href^="tel:"]');
      a.scrollIntoView({ block: 'center' });
      a.focus();
      window.__tel = a;
      window.__card = a.closest('[data-testid="cl-card"]');
    });
    const y0 = await scrollY(p);
    await p.clock.fastForward('05:00');
    await p.waitForTimeout(200);
    const a = await p.evaluate(() => ({ same: document.activeElement === window.__tel, kept: window.__card.isConnected, tag: document.activeElement.tagName }));
    const y1 = await scrollY(p);
    assert(a.same && a.kept, `after 5 min: focus on ${a.tag}, same phone link ${a.same}, card node kept ${a.kept}`);
    assert(y1 === y0, `scrollY ${y0} → ${y1}`);
    // "in session now" on at 11:57: at 12:02 no morning session is left → list empties, focus goes to the heading, the count line says so
    await p.clock.setSystemTime(new Date('2026-12-15T11:57:00+08:00'));
    await p.click('[data-testid="cl-now"]');
    const before = await p.locator('[data-testid="cl-card"]').count();
    await p.evaluate(() => document.querySelector('[data-testid="cl-card"] a[href^="tel:"]').focus());
    await p.clock.fastForward('05:00');
    await p.waitForTimeout(200);
    const b = await p.evaluate(() => ({ n: document.querySelectorAll('[data-testid="cl-card"]').length, focus: document.activeElement.id, count: document.querySelector('.cl-count').textContent }));
    // focus outside the list is left alone
    await p.click('[data-testid="cl-now"]');
    await p.focus('[data-testid="cl-city"]');
    await p.clock.fastForward('05:00');
    await p.waitForTimeout(200);
    const c = await p.evaluate(() => document.activeElement.dataset.testid);
    await ctx.close();
    assert(before > 0 && b.n === 0 && b.focus === 'cl-h' && /時段已變動/.test(b.count), `open-now list ${before} → ${JSON.stringify(b)}`);
    assert(c === 'cl-city', `focus outside the list moved to ${c}`);
    return `phone link kept focus, scrollY ${y0}; open-now ${before} → 0, focus → #cl-h, "${b.count}"`;
  });

  await check('#67: ?lang=en follows internal links (trip → help; trip KE → malaria → back to the KE card) at 320 / 390; no ?lang= stays without', async () => {
    const out = [];
    for (const width of [320, 390]) {
      for (const lang of ['en', 'zh']) {
        const ctx = await context.browser().newContext({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true });
        const p = await ctx.newPage();
        p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
        // the stored language is the other one: only the address pins this visit's language
        await p.addInitScript((l) => { try { localStorage.setItem('safetravel.lang', l); } catch {} }, lang === 'en' ? 'zh-Hant' : 'en');
        const base = PAGE_URL.split('#')[0].split('?')[0];
        await p.goto(`${base}?lang=${lang}#KE`, { waitUntil: 'load' });
        await p.waitForSelector('[data-testid="med-malaria-link"]', { timeout: 15000 });
        await p.locator('[data-testid="med-malaria-link"]').tap();
        await p.waitForURL(/malaria\.html/, { timeout: 10000 });
        await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
        const m = await p.evaluate(() => ({ url: location.search, lang: document.documentElement.lang, c: document.querySelector('.ml-country').value }));
        assert(new URLSearchParams(m.url).get('lang') === lang && m.lang === (lang === 'en' ? 'en' : 'zh-Hant') && m.c === 'KE', `malaria ${JSON.stringify(m)}`);
        await p.locator('a.back').tap();
        await p.waitForURL(/trip\.html/, { timeout: 10000 });
        await p.waitForFunction(() => document.body.dataset.ready === '1' && !document.querySelector('#card').hidden, null, { timeout: 15000 });
        const back = await p.evaluate(() => ({ url: location.search + location.hash, lang: document.documentElement.lang, title: document.querySelector('#card-title').textContent }));
        assert(back.url === `?lang=${lang}#KE` && back.title.includes(lang === 'en' ? 'Kenya' : '肯亞'), `back on trip: ${JSON.stringify(back)}`);
        await p.locator('footer a[data-i18n="foot_help"]').tap();
        await p.waitForURL(/help\.html/, { timeout: 10000 });
        await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
        const help = await p.evaluate(() => ({ url: location.search, lang: document.documentElement.lang, en: !document.querySelector('[data-lang="en"]').hidden }));
        assert(help.url === `?lang=${lang}` && help.en === (lang === 'en'), `help ${JSON.stringify(help)}`);
        await ctx.close();
        out.push(`${width}/${lang}`);
      }
    }
    // stored language only (no ?lang=): links are left as they are; the malaria page opened standalone goes back to plain trip.html
    const ctx = await context.browser().newContext(PHONE);
    const p = await ctx.newPage();
    await p.goto(PAGE_URL.split('#')[0].split('?')[0], { waitUntil: 'load' });
    await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await p.hover('footer a[data-i18n="foot_help"]');
    const plain = await p.getAttribute('footer a[data-i18n="foot_help"]', 'href');
    await p.goto(`${PAGE_URL.split('#')[0].split('?')[0].replace(/trip\.html$/, '')}malaria.html?lang=en`, { waitUntil: 'load' });
    await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
    await p.hover('a.back');
    const solo = await p.getAttribute('a.back', 'href');
    await ctx.close();
    assert(plain === 'help.html', `no ?lang=: help link ${plain}`);
    assert(/^http.*\/trip\.html\?lang=en$/.test(solo), `standalone malaria back link ${solo}`);
    return `${out.join(' ')}; plain ${plain}; standalone → ${solo.replace(/^.*\//, '')}`;
  });

  await check('#57 r4: Export CSV has the "Sources and licences" link next to it (zh + en, 320 and 390 px phones) and the list opens', async () => {
    const out = [];
    for (const [w, h] of [[390, 844], [320, 640]]) {
      for (const lang of ['zh', 'en']) {
        const ctx = await context.browser().newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
        const p = await ctx.newPage();
        p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
        await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?view=all${lang === 'en' ? '&lang=en' : ''}`, { waitUntil: 'load' });
        await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
        const r = await p.evaluate(() => {
          const btn = document.querySelector('[data-testid="export-csv"]');
          const a = document.querySelector('[data-testid="csv-sources"]');
          if (!btn || !a) return null;
          const b = btn.getBoundingClientRect(); const l = a.getBoundingClientRect();
          return { href: a.getAttribute('href'), text: a.textContent.trim(), same: btn.parentElement === a.parentElement,
            visible: l.width > 0 && l.height > 0, near: Math.abs(l.top - b.bottom) < 120 || Math.abs(l.top - b.top) < 10,
            inside: l.right <= document.documentElement.clientWidth + 1, scrollX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
        });
        await ctx.close();
        assert(r && r.href === 'data/sources.html' && r.same && r.visible && r.near && r.inside && !r.scrollX, `${w} ${lang}: ${JSON.stringify(r)}`);
        assert(lang === 'zh' ? r.text === '資料來源與授權清單' : r.text === 'Sources and licences', `${w} ${lang}: "${r.text}"`);
        out.push(`${w} ${lang}`);
      }
    }
    const ps = await context.newPage();
    const resp = await ps.goto(new URL('data/sources.html', PAGE_URL).href, { waitUntil: 'load' });
    const ok = resp && resp.ok() && await ps.locator('[data-download="trip-csv"]').count() === 2;
    await ps.close();
    assert(ok, 'data/sources.html does not list the trip CSV in both languages');
    return `${out.join(', ')}; sources.html lists the CSV`;
  });

  await check('#57 r4: the malaria calculator\'s calendar download has the "Sources and licences" link next to it (zh + en, 390 px)', async () => {
    const out = [];
    for (const lang of ['zh-Hant', 'en']) {
      const ctx = await context.browser().newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const p = await ctx.newPage();
      p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
      await p.addInitScript((l) => { try { localStorage.setItem('safetravel.lang', l); } catch { /* */ } }, lang);
      await p.goto(new URL('malaria.html', PAGE_URL).href, { waitUntil: 'load' });
      await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      await p.selectOption('[data-testid="leg-country"] >> nth=-1', 'KE');
      await p.fill('[data-testid="leg-arrive"] >> nth=-1', '2026-12-10');
      await p.fill('[data-testid="leg-depart"] >> nth=-1', '2026-12-20');
      await p.locator('[data-testid="leg"]').last().locator('[data-testid="visit-yes"]').check();
      await p.fill('[data-testid="age"]', '35');
      await p.fill('[data-testid="weight"]', '70');
      await p.waitForSelector('[data-testid="ics-dox"]', { timeout: 8000 });
      const r = await p.evaluate(() => {
        const btn = document.querySelector('[data-testid="ics-dox"]');
        const a = document.querySelector('[data-testid="ics-sources-dox"]');
        return a && { href: a.getAttribute('href'), text: a.textContent.trim(), same: btn.closest('.ml-calb') === a.closest('.ml-calb') };
      });
      await ctx.close();
      assert(r && r.href === 'data/sources.html' && r.same, `${lang}: ${JSON.stringify(r)}`);
      assert(r.text === (lang === 'en' ? 'Sources and licences' : '資料來源與授權清單'), `${lang}: "${r.text}"`);
      out.push(`${lang}: ${r.text}`);
    }
    return out.join(' · ');
  });

  // #62: 新冠併發重症 L1 registered as worldwide from the CDC level page (apply_to_unlisted). alerts.json is mocked with
  // the declaration applied, so the check holds on the committed data and on re-exported data. PS is not in CDC's
  // country list: its card shows Level 1 with the worldwide note attributed to CDC's website and the "not in CDC's
  // country-by-country list" note, never "CDC lists no notice for this place"; DE (listed) has no such note.
  await check('#62: PS card shows the worldwide Level 1 notice "listed as worldwide on Taiwan CDC\'s website" + the unlisted note (zh/en, 320/390, dark/light, no overflow); DE has no unlisted note', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const body = JSON.stringify(declaredAlerts(real));
    const shots = process.env.GLOBAL_SHOTS_DIR;
    const out = [];
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        for (const theme of ['dark', 'light']) {
          const ctx = await context.browser().newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
          await ctx.addInitScript((th) => { try { localStorage.setItem('safetravel.trip.theme', th); } catch {} }, theme);
          await ctx.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body }));
          const p = await ctx.newPage();
          p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
          const r = {};
          for (const iso of ['PS', 'DE']) {
            await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}&v=${iso}#${iso}`, { waitUntil: 'load' });
            await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
            await p.waitForSelector('#card .rate-cdc [data-testid="card-global"]', { timeout: 10000 });
            r[iso] = await p.evaluate(() => {
              const c = document.querySelector('#card .rate-cdc');
              const q = (s) => c.querySelector(s);
              return {
                big: q('.big-n')?.textContent, cdc: c.textContent, global: q('[data-testid="card-global"]')?.textContent || '',
                link: q('[data-testid="card-global"] a')?.href || '', unlisted: q('[data-testid="card-unlisted"]')?.textContent || '',
                theme: document.documentElement.dataset.theme, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
                // the CDC block itself (the medicine section has an older 320 px overflow of its own in English)
                blockOver: c.scrollWidth > c.clientWidth || c.getBoundingClientRect().right > document.documentElement.clientWidth
                  || [...c.querySelectorAll('*')].some((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5),
              };
            });
            if (shots && iso === 'PS' && width === 390 && theme === 'dark') {
              await p.locator('#card .rate-cdc').screenshot({ path: path.join(shots, `ps-trip-card-${lang}-390.png`) });
            }
          }
          await ctx.close();
          const tag = `${width}/${lang}/${theme}`;
          const ps = r.PS;
          assert(ps.big === '1', `${tag}: PS level ${ps.big}`);
          assert(lang === 'en' ? /listed as worldwide on Taiwan CDC’s website/.test(ps.global) : /疾管署官網列為全球/.test(ps.global), `${tag}: attribution ${ps.global}`);
          assert(lang === 'en' ? /Global notice: .*L1.*\(all countries\)/.test(ps.global) : /全球性建議：新冠併發重症 .*適用所有國家/.test(ps.global), `${tag}: notice ${ps.global}`);
          assert(ps.link === CDC_LEVELS_URL, `${tag}: link ${ps.link}`);
          assert(lang === 'en' ? /not in CDC’s country-by-country list/.test(ps.unlisted) : /疾管署的逐國清單沒有列出此地/.test(ps.unlisted), `${tag}: unlisted note ${ps.unlisted}`);
          assert(!/疾管署未列出此地|does not list a travel health notice/i.test(ps.cdc), `${tag}: PS still reads "no notice": ${ps.cdc.slice(0, 160)}`);
          assert(r.DE.global && !r.DE.unlisted && /M痘|Mpox/i.test(r.DE.cdc), `${tag}: DE ${r.DE.cdc.slice(0, 160)}`);
          assert(ps.theme === theme, `${tag}: theme ${ps.theme}`);
          assert(ps.sw <= ps.cw, `${tag}: PS page overflow ${ps.sw} > ${ps.cw}`);
          assert(!ps.blockOver && !r.DE.blockOver, `${tag}: CDC block overflows (PS ${ps.blockOver}, DE ${r.DE.blockOver})`);
          out.push(tag);
        }
      }
    }
    return out.join(' ');
  });

  // #62 round 4: CDC lifted the worldwide notice and issued a new Level 1 notice of the same disease for JP / TH / US
  // only; the declaration (checked against the 2023-11-01 version) is stale. JP's card lists an ordinary Level 1 row
  // and no global note; PS (never in CDC's list) says "CDC lists no notice" again.
  await check('#62 r4 stale declaration: JP card shows an ordinary Level 1 row without the global note, PS no advisory (zh/en, 320/390)', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const body = JSON.stringify(staleLiftedAlerts(real));
    const out = [];
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        const ctx = await context.browser().newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
        await ctx.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body }));
        const p = await ctx.newPage();
        p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
        const r = {};
        for (const iso of ['JP', 'PS']) {
          await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}&v=r4${iso}#${iso}`, { waitUntil: 'load' });
          await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
          await p.waitForSelector('#card .rate-cdc', { timeout: 10000 });
          r[iso] = await p.evaluate(() => {
            const c = document.querySelector('#card .rate-cdc');
            return { big: c.querySelector('.big-n')?.textContent, cdc: c.textContent, advs: c.querySelectorAll('.advs .adv').length,
              global: !!c.querySelector('[data-testid="card-global"], [data-testid="card-unlisted"]'),
              over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
          });
        }
        await ctx.close();
        const tag = `${width}/${lang}`;
        assert(r.JP.big === '1' && r.JP.advs === 1 && /新冠併發重症|COVID-19/.test(r.JP.cdc), `${tag}: JP ${r.JP.big} ${r.JP.advs} ${r.JP.cdc.slice(0, 160)}`);
        assert(!r.JP.global && !/全球|worldwide|Global notice/i.test(r.JP.cdc), `${tag}: JP still global: ${r.JP.cdc.slice(0, 200)}`);
        assert(!r.PS.global && (lang === 'en' ? /does not list a travel health notice/ : /疾管署未列出此地/).test(r.PS.cdc), `${tag}: PS ${r.PS.cdc.slice(0, 200)}`);
        assert(!r.JP.over && !r.PS.over, `${tag}: overflow`);
        out.push(tag);
      }
    }
    return out.join(' ');
  });

  // #62 round 6: a local CDC notice with an area code but no area name (KH 登革熱 L3 for KH-12 only; the national row is
  // L2): the card lists it under "areas" as an unnamed area with its code, never as the whole country; the CSV scope is
  // "area" and the national level stays 2.
  await check('#62 r6 code-only local notice: KH card shows "unnamed area KH-12" (not whole country), CSV national level 2 (zh/en, 320/390)', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const body = JSON.stringify(codeOnlyAlerts(real));
    const out = [];
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        const ctx = await context.browser().newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
        await ctx.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body }));
        const p = await ctx.newPage();
        p.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
        await p.goto(`${PAGE_URL.split('#')[0].split('?')[0]}?lang=${lang}&v=r6#KH`, { waitUntil: 'load' });
        await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
        await p.waitForSelector('#card .rate-cdc .advs', { timeout: 10000 });
        const r = await p.evaluate(async () => {
          const c = document.querySelector('#card .rate-cdc');
          const first = c.querySelector('.advs .adv');
          const D = await import('./js/trip-data.js');
          const C = await import('./js/trip-csv.js');
          const row = { disease: '登革熱', level: 3, effective: '2026-12-21', area_zh: '', area_en: '', iso_sub: 'KH-12' };
          const nat = D.cdcNational([row, { ...row, level: 2, iso_sub: '' }]);
          return { big: c.querySelector('.big-n')?.textContent, first: first?.innerText || '', scope: C.cdcRowScope(row),
            nat, over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
        });
        await ctx.close();
        const tag = `${width}/${lang}`;
        const UN = lang === 'en' ? /Unnamed area KH-12/ : /未具名地區 KH-12/;
        const WHOLE = lang === 'en' ? /Whole country/ : /全境/;
        assert(r.big === '3' && UN.test(r.first) && !WHOLE.test(r.first), `${tag}: KH ${r.big} ${r.first.slice(0, 200)}`);
        assert(r.scope === 'area' && r.nat === 2, `${tag}: CSV scope ${r.scope}, national ${r.nat}`);
        assert(!r.over, `${tag}: overflow`);
        out.push(tag);
      }
    }
    return out.join(' ');
  });

  await check('no country card is wider than a 320 px screen (every country, zh + en): long phone lists and URLs wrap', async () => {
    const isos = Object.keys(JSON.parse(readFileSync(new URL('../web/data/countries.json', import.meta.url), 'utf8'))).filter((x) => /^[A-Z]{2}$/.test(x));
    const out = [];
    for (const lang of ['zh', 'en']) {
      const ctx = await context.browser().newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
      const p = await ctx.newPage();
      await p.goto(new URL(`?lang=${lang}#JP`, PAGE_URL).href, { waitUntil: 'load' });
      await p.waitForSelector(`${CARD} .med-sos, ${CARD} .rate`, { timeout: 15000 });
      await p.waitForTimeout(1500);
      const bad = [];
      for (const iso of isos) {
        await p.evaluate((i) => { location.hash = `#${i}`; }, iso);
        await p.waitForTimeout(200);
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 1) bad.push(`${iso}+${over}`);
      }
      await ctx.close();
      assert(!bad.length, `${lang}: ${bad.length} cards overflow at 320 px: ${bad.slice(0, 12).join(' ')}`);
      out.push(`${lang}: ${isos.length} cards fit`);
    }
    return out.join(' · ');
  });

  await check('card: "Open in quick check" leads to the same destination on m.html (zh/en, 320/390), note beside it, not printed; header link is the map page unless opened with ?from=m', async () => {
    const out = [];
    for (const [lang, width] of [['zh', 320], ['en', 390]]) {
      const ctx = await context.browser().newContext({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true });
      const p = await ctx.newPage();
      await p.goto(new URL(`?lang=${lang}#KH`, PAGE_URL).href, { waitUntil: 'load' });
      await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      const m = await p.evaluate(() => {
        const a = document.querySelector('#card [data-testid="card-quick"]');
        const r = a.getBoundingClientRect();
        const disc = document.querySelector('#card .card-disc');
        return { href: a.getAttribute('href'), text: a.textContent, note: a.parentElement.querySelector('.card-more-note')?.textContent || '', h: Math.round(r.height),
          before: !!(a.compareDocumentPosition(disc) & Node.DOCUMENT_POSITION_FOLLOWING), over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          back: document.querySelector('a.back').getAttribute('href') };
      });
      assert(m.href === 'm.html#/c/KH' && m.text === (lang === 'en' ? 'Open in quick check' : '在旅遊疫情快查開啟') && m.note.length > 10, `${lang}: ${JSON.stringify(m)}`);
      assert(m.h >= 40 && m.before && m.over <= 1 && /^index\.html/.test(m.back), `${lang}: ${JSON.stringify(m)}`);
      await p.emulateMedia({ media: 'print' });
      await p.evaluate(() => document.body.classList.add('print-card'));
      const printed = await p.evaluate(() => getComputedStyle(document.querySelector('#card .card-more')).display);
      assert(printed === 'none', `${lang}: printed card shows the link row (${printed})`);
      await p.emulateMedia({ media: 'screen' });
      await p.evaluate(() => document.body.classList.remove('print-card'));
      await p.goto(new URL(`?from=m&lang=${lang}#KH`, PAGE_URL).href, { waitUntil: 'load' });
      await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      const from = await p.evaluate(() => { const a = document.querySelector('a.back'); return { href: a.getAttribute('href'), text: a.textContent.trim() }; });
      await ctx.close();
      assert(/^m\.html(\?lang=\w+)?#\/c\/KH$/.test(from.href) && from.text === (lang === 'en' ? 'Quick check' : '旅遊疫情快查'), `${lang} ?from=m: ${JSON.stringify(from)}`);
      out.push(`${lang}@${width} ${m.href}, ?from=m → ${from.href}`);
    }
    return out.join(' · ');
  });

  await check('no console errors during the run', async () => {
    assert(consoleErrors.length === 0, `${consoleErrors.length}: ${consoleErrors[0]}`);
    return '';
  });
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log('\n──── summary ────');
  console.log(`checks: ${results.length}, passed: ${results.length - failed.length}, failed: ${failed.length}`);
  if (consoleErrors.length) {
    console.log('\nconsole errors:');
    for (const e of consoleErrors) console.log(`  - ${e}`);
  }
  if (warnings.length) {
    console.log('\nwarnings (non-fatal):');
    for (const w of warnings) console.log(`  - ${w}`);
  }
  if (failed.length) {
    console.log('\nFAILED:');
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
    process.exitCode = 1;
  } else {
    console.log('\nALL CHECKS PASSED');
    process.exitCode = 0;
  }
}

main().catch((err) => {
  console.error(`\ntrip smoke test crashed: ${err.stack || err.message}`);
  process.exitCode = 1;
});
