// SafeTravel TW smoke test (Playwright + Chromium).
//
// Usage:   node tests/smoke.mjs [baseURL]        (default http://localhost:8080/)
// Env:     SHOTS_DIR      screenshot directory            (default ./tests/shots)
//          CHROMIUM_PATH  optional chromium/headless_shell binary to use instead of the
//                         Playwright-managed browser (e.g. when `playwright install` is unavailable)
//          HEADED=1       run with a visible browser window
//
// This script starts nothing. Serve the site first:  python -m http.server -d web 8080
// Exit code: 0 when every check passes, 1 otherwise (a summary is printed).

import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { declaredAlerts, undeclaredAlerts, staleLiftedAlerts, codeOnlyAlerts, REISSUED, CDC_LEVELS_URL } from './global-declared.mjs';

const BASE_URL = new URL(process.argv[2] || 'http://localhost:8080/').href;
const SHOTS_DIR = path.resolve(process.env.SHOTS_DIR || path.join('tests', 'shots'));
const MAP_SELECTOR = '[data-testid="map"] path.country';
function assert(cond, msg) { if (!cond) throw new Error(msg); }
const PANEL = '[data-testid="country-panel"]';
const LANG_TOGGLE = '[data-testid="lang-toggle"]';
const THEME_TOGGLE = '[data-testid="theme-toggle"]';
const FLIGHTS = '[data-testid="flights-layer"]';
const SPOTLIGHT = '[data-testid="spotlight"]';
const TARGET_ISO = 'CD';
const PANEL_TEXT_RE = /伊波拉|Ebola/;

const results = [];      // { name, ok, detail }
const warnings = [];     // non-fatal observations
const consoleErrors = []; // error-level console messages and uncaught page errors

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ''}`);
}

// Runs one named check. Errors are recorded and the remaining checks still run.
// ONLY=<regex> (env) runs just the checks whose name matches (the others are skipped, not recorded).
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function check(name, fn) {
  if (ONLY && !ONLY.test(name)) return true;
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : '');
    return true;
  } catch (err) {
    record(name, false, (err && err.message ? err.message : String(err)).split('\n')[0]);
    if (process.env.DEBUG_STACK) console.log(err?.stack);
    return false;
  }
}

async function shot(page, name) {
  const file = path.join(SHOTS_DIR, name);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

async function dataState(page) {
  return page.evaluate(() => ({
    theme: document.documentElement.dataset.theme || '',
    lang: document.documentElement.lang || '',
  }));
}

async function main() {
  mkdirSync(SHOTS_DIR, { recursive: true });

  const browser = await chromium.launch({
    headless: !process.env.HEADED,
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  try {
    await run(browser);
  } finally {
    await browser.close().catch(() => {});
  }
  finish();
}

async function run(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(`console.error: ${msg.text()} @ ${msg.location()?.url || '?'}`);
    }
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  // the weather overlay is off by default: nothing weather-related may be fetched until it is switched on
  const wxRequests = [];
  page.on('request', (req) => { if (/weather\.json|js\/weather\.js|wx-shared\.js/.test(req.url())) wxRequests.push(req.url()); });

  console.log(`SafeTravel TW smoke test → ${BASE_URL}`);
  console.log(`Screenshots → ${SHOTS_DIR}\n`);

  // 0. Load the page
  const loaded = await check('page loads', async () => {
    const resp = await page.goto(BASE_URL, { waitUntil: 'load', timeout: 30000 });
    if (!resp) throw new Error('no response');
    if (!resp.ok()) throw new Error(`HTTP ${resp.status()} — is the server running at ${BASE_URL}?`);
    return `HTTP ${resp.status()}`;
  });
  if (!loaded) return;

  // 1. Map renders with > 150 countries
  await check('map has > 150 country paths', async () => {
    await page.waitForFunction(
      (sel) => document.querySelectorAll(sel).length > 150,
      MAP_SELECTOR,
      { timeout: 30000, polling: 250 },
    );
    const n = await page.locator(MAP_SELECTOR).count();
    return `${n} paths`;
  });

  const initial = await dataState(page);
  await check('initial theme/lang recorded', async () => `theme=${initial.theme || '(unset)'} lang=${initial.lang || '(unset)'}`);
  await shot(page, `01-initial-${initial.theme || 'default'}-${initial.lang || 'default'}.png`);

  // 2. Open the country panel for CD (click, fall back to the debug API)
  const openedOk = await check(`open country panel for ${TARGET_ISO}`, async () => {
    const pathLoc = page.locator(`path.country[data-iso="${TARGET_ISO}"]`);
    if ((await pathLoc.count()) > 0) {
      try {
        await pathLoc.first().click({ timeout: 5000 });
        return 'via click';
      } catch {
        // element covered or off-screen: dispatch a click event directly
        await pathLoc.first().evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        return 'via dispatched click';
      }
    }
    const usedApi = await page.evaluate((iso) => {
      if (window.__safetravel && typeof window.__safetravel.openCountry === 'function') {
        window.__safetravel.openCountry(iso);
        return true;
      }
      return false;
    }, TARGET_ISO);
    if (!usedApi) throw new Error(`no path.country[data-iso="${TARGET_ISO}"] and no window.__safetravel.openCountry`);
    return 'via window.__safetravel.openCountry';
  });

  // 3. Panel visible and mentions Ebola / 伊波拉
  const panelOk = await check(`country panel visible with "伊波拉" or "Ebola"`, async () => {
    const panel = page.locator(PANEL);
    await panel.waitFor({ state: 'visible', timeout: 10000 });
    const text = (await panel.innerText()).trim();
    if (!PANEL_TEXT_RE.test(text)) {
      throw new Error(`panel text has no 伊波拉/Ebola (first 80 chars: ${text.slice(0, 80)})`);
    }
    return `${text.length} chars`;
  });
  if (panelOk) {
    await shot(page, `02-panel-open-${initial.theme || 'default'}-${initial.lang || 'default'}.png`);
  }

  // 4. Language toggle changes the panel text
  await check('lang toggle changes panel text', async () => {
    if (!openedOk) throw new Error('skipped: panel was not opened');
    const panel = page.locator(PANEL);
    const before = (await panel.innerText()).trim();
    const beforeLang = (await dataState(page)).lang;
    await page.locator(LANG_TOGGLE).first().click({ timeout: 5000 });
    await page.waitForFunction(
      ([sel, prev]) => {
        const el = document.querySelector(sel);
        return !!el && el.innerText.trim() !== prev;
      },
      [PANEL, before],
      { timeout: 5000, polling: 100 },
    ).catch(() => {});
    const after = (await panel.innerText()).trim();
    if (after === before) throw new Error('panel text did not change after lang toggle');
    const afterLang = (await dataState(page)).lang;
    return `lang "${beforeLang || '?'}" → "${afterLang || '?'}"`;
  });

  // 5. Theme toggle changes data-theme
  let themeAfterToggle = '';
  await check('theme toggle changes document.documentElement.dataset.theme', async () => {
    const before = (await dataState(page)).theme;
    await page.locator(THEME_TOGGLE).first().click({ timeout: 5000 });
    await page.waitForFunction(
      (prev) => (document.documentElement.dataset.theme || '') !== prev,
      before,
      { timeout: 5000, polling: 100 },
    ).catch(() => {});
    themeAfterToggle = (await dataState(page)).theme;
    if (themeAfterToggle === before) throw new Error(`theme stayed "${before || '(unset)'}"`);
    return `theme "${before || '(unset)'}" → "${themeAfterToggle}"`;
  });

  // 6. Flights layer exists
  await check('flights layer exists', async () => {
    const count = await page.locator(FLIGHTS).count();
    if (count < 1) throw new Error(`${FLIGHTS} not found`);
    return `${count} element(s)`;
  });

  // 7. Spotlight receives text within 12 s
  await check('spotlight has text within 12 s', async () => {
    await page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return !!el && el.textContent.trim().length > 0;
      },
      SPOTLIGHT,
      { timeout: 12000, polling: 250 },
    );
    const text = (await page.locator(SPOTLIGHT).first().textContent()).trim();
    return `"${text.slice(0, 60)}${text.length > 60 ? '…' : ''}"`;
  });

  // 8. Screenshot after toggles (light/en expected from dark/zh start)
  const finalState = await dataState(page);
  await shot(page, `03-${finalState.theme || 'default'}-${finalState.lang || 'default'}.png`);

  // Non-fatal: horizontal overflow at phone width
  try {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(BASE_URL, { waitUntil: 'load', timeout: 30000 });
    await phone.waitForFunction(
      (sel) => document.querySelectorAll(sel).length > 150,
      MAP_SELECTOR,
      { timeout: 30000, polling: 250 },
    ).catch(() => {});
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) warnings.push(`phone width 390px: page scrolls horizontally by ${overflow}px`);
    await shot(phone, `04-phone-${finalState.theme || 'default'}.png`);
    await phone.close();
  } catch (err) {
    warnings.push(`phone-width check skipped: ${err.message.split('\n')[0]}`);
  }

  // Console errors collected across the run
  record(
    'no console errors',
    consoleErrors.length === 0,
    consoleErrors.length === 0 ? '' : `${consoleErrors.length} error(s)`,
  );

  // 9. Inbound flights board (after the console check: data/arrivals.json is published outside git,
  //    so a local 404 is expected and only has to render a status message)
  await check('arrivals board opens and renders', async () => {
    await page.locator('[data-testid="arrivals-toggle"]').click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="arrivals"]');
      return !!el && !el.hidden && (el.querySelector('.arr-row, .arr-empty, .arr-summary') !== null);
    }, null, { timeout: 10000, polling: 250 });
    const rows = await page.locator('[data-testid="arrivals"] .arr-row').count();
    await shot(page, '05-arrivals.png');
    await page.locator('[data-testid="arrivals-toggle"]').click();
    if (!(await page.locator('[data-testid="arrivals"]').isHidden())) throw new Error('board did not close');
    return `${rows} flight row(s)`;
  });

  // 10. Outbreak route watch: menu switch draws the Irkutsk network and switching it off removes it
  await check('outbreak route watch (from the menu) toggles the map layer and marks the menu button', async () => {
    // keep the sets within their review date whatever today is (past review_by they cannot be switched on, #51)
    await page.route('**/data/watch.json*', async (r) => {
      const res = await r.fetch();
      const d = await res.json();
      // confirmed and reviewed (#51: only such a set is drawn)
      for (const s of d.sets) Object.assign(s, { review_by: '2999-12-31', status: 'confirmed', reviewed_by: 'Test Reviewer', reviewed_on: '2026-01-01' });
      await r.fulfill({ response: res, json: d });
    });
    await page.locator('[data-testid="menu-toggle"]').click();
    await page.locator('#phone-menu [data-proxy="watch-toggle"]').click();
    await page.locator('[data-testid="watch-menu"] .wt-switch').first().click();
    await page.waitForFunction(() => document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length > 10, null, { timeout: 8000, polling: 250 });
    const arcs = await page.locator('.wt-arc').count();
    assert(await page.evaluate(() => document.querySelector('[data-testid="menu-toggle"]').classList.contains('has-active')), 'no dot on the menu button');
    await shot(page, '06-watch.png');
    await page.locator('[data-testid="watch-menu"] .wt-switch').first().click();
    await page.waitForFunction(() => document.querySelector('.watch-layer')?.hidden === true, null, { timeout: 4000 });
    await page.locator('[data-testid="watch-menu"] .wt-close').click();
    return `${arcs} arcs`;
  });

  // 10b. Outbreak route watch: the outbreak's own source/date sits on its own line, apart from the route source;
  // a set past its review_by day is not drawn: its switch is disabled and the menu shows the review notice with the
  // source links, also when a ?watch= deep link asks for it (#51)
  await check('outbreak route watch: outbreak source line, missing source, past review_by not drawn (#51)', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
    const pw = await ctx.newPage();
    const errs = [];
    pw.on('pageerror', (e) => errs.push(e.message));
    await pw.route('**/data/watch.json*', async (r) => {
      const res = await r.fetch();
      const d = await res.json();
      for (const s of d.sets) {
        Object.assign(s, { status: 'confirmed', reviewed_by: 'Test Reviewer', reviewed_on: '2025-12-01' }); // reviewed (#51)
        if (s.id === 'irkutsk') s.review_by = '2026-01-01'; // review date passed
        else { s.review_by = '2999-12-31'; delete s.outbreak_url; s.outbreak_source_zh = ''; s.outbreak_source_en = ''; }
      }
      await r.fulfill({ response: res, json: d });
    });
    const u = new URL(BASE_URL);
    u.search = '?watch=irkutsk,kinshasa';
    await pw.goto(u.href, { waitUntil: 'load' });
    await pw.waitForFunction(() => document.querySelectorAll('.watch-layer:not([hidden]) .wt-hub').length >= 1, null, { timeout: 30000, polling: 250 });
    // the deep link names a set past its review date: the menu opens by itself with the notice
    await pw.waitForSelector('[data-testid="watch-menu"]:not([hidden]) .wt-review-note', { timeout: 8000 });
    const read = () => pw.evaluate(() => {
      const hubs = [...document.querySelectorAll('.watch-layer:not([hidden]) .wt-hub-label')].map((e) => e.textContent);
      const subs = [...document.querySelectorAll('.watch-layer:not([hidden]) .wt-hub-sub')].map((e) => e.textContent);
      const sets = [...document.querySelectorAll('[data-testid="watch-menu"] .wt-set')].map((sec) => ({
        id: sec.querySelector('.wt-switch')?.dataset.set,
        disabled: !!sec.querySelector('.wt-switch')?.disabled,
        checked: sec.querySelector('.wt-switch')?.getAttribute('aria-checked'),
        review: sec.querySelector('.wt-review')?.textContent || '',
        note: sec.querySelector('.wt-review-note')?.textContent || '',
        osrc: sec.querySelector('.wt-osrc')?.textContent || '',
        olink: sec.querySelector('.wt-osrc a')?.href || '',
        rsrc: [...sec.querySelectorAll('.wt-src:not(.wt-osrc)')].map((e) => e.textContent).join('|'),
        rlink: sec.querySelector('.wt-src:not(.wt-osrc) a')?.href || '',
      }));
      const legend = [...document.querySelectorAll('#legend .lg-watch small')].map((e) => e.textContent);
      return { hubs, subs, sets, legend };
    });
    const got = await read();
    const ikt = got.sets.find((s) => s.id === 'irkutsk') || {};
    const fih = got.sets.find((s) => s.id === 'kinshasa') || {};
    const j = JSON.stringify(got);
    assert(got.hubs.length === 1 && /FIH/.test(got.hubs[0]) && !got.hubs.some((h) => /IKT/.test(h)), `drawn hubs ${j}`);
    assert(ikt.disabled && ikt.checked === 'false' && ikt.review === '待複核' && /複核期限 2026-01-01/.test(ikt.note) && /不顯示於地圖/.test(ikt.note), `irkutsk notice ${j}`);
    assert(/who\.int\/.*DON620/.test(ikt.olink) && /疫情來源：.*2026-10-10/.test(ikt.osrc), `irkutsk outbreak source ${j}`);
    assert(!/FlightConnections/.test(ikt.osrc) && /航線來源：FlightConnections/.test(ikt.rsrc) && /flightconnections\.com/.test(ikt.rlink), `route vs outbreak source ${j}`);
    assert(!fih.review && !fih.disabled && fih.checked === 'true' && /疫情來源未附/.test(fih.osrc) && !fih.olink, `kinshasa menu ${j}`);
    assert(got.subs.length === 1 && /伊波拉/.test(got.subs[0]) && !got.subs.some((s) => /鼠疫|肺炎/.test(s)), `hub labels ${j}`);
    assert(got.legend.length === 1 && !got.legend.some((t) => /肺炎/.test(t)), `legend ${j}`);
    // clicking the stale entry (switch or name) does not draw it
    await pw.locator('[data-testid="watch-menu"] .wt-set.is-review .wt-name').click();
    await pw.locator('[data-testid="watch-menu"] .wt-set.is-review .wt-switch').click({ force: true });
    await pw.waitForTimeout(300);
    const after = await read();
    assert(after.hubs.length === 1 && !after.hubs.some((h) => /IKT/.test(h)), `drawn after click ${JSON.stringify(after.hubs)}`);
    // a deep link to the expired set alone: no network on the map at all, the notice instead
    u.search = '?watch=irkutsk&lang=en';
    await pw.goto(u.href, { waitUntil: 'load' });
    await pw.waitForSelector('[data-testid="watch-menu"]:not([hidden]) .wt-review-note', { timeout: 30000 });
    const solo = await pw.evaluate(() => ({
      layerHidden: document.querySelector('.watch-layer')?.hidden !== false,
      arcs: document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length,
      note: document.querySelector('.wt-review-note')?.textContent || '',
      on: document.body.classList.contains('watch-on'),
    }));
    await ctx.close();
    assert(solo.layerHidden && !solo.arcs && !solo.on && /Past its review date \(2026-01-01\)/.test(solo.note), `solo ${JSON.stringify(solo)}`);
    assert(!errs.length, errs[0]);
    return 'past review_by: not drawn, notice + sources in the menu';
  });

  // 10c. Outbreak route watch (#51): confirmation level, owner and reviewer are data shown in the menu; only a confirmed
  // AND reviewed set within review_by is drawn. Unconfirmed (Irkutsk, per WHO DON620) and unreviewed sets are never on
  // the map, in the legend, behind a ?watch= link or remembered from a past visit; an open page drops a set at the Taipei
  // midnight its review lapses (fake clock), and the route network is labelled as an estimate, not spread.
  // #51: the archive. A "historical" set is an event that is over: off by default and never remembered, but anyone may
  // open it (menu switch or ?watch= link) to look back; map, legend and menu then say it is a past event.
  await check('outbreak route watch archive: a past event is off by default (also when this browser remembered it), opens on request labelled "past event", is not remembered, and a ?watch= link opens it (#51)', async () => {
    const stub = async (r) => {
      const res = await r.fetch();
      const d = await res.json();
      for (const s of d.sets) {
        if (s.id === 'irkutsk') Object.assign(s, { status: 'historical', owner_zh: 'OASIS', owner_en: 'OASIS', reviewed_by: '', reviewed_on: '' });
        else Object.assign(s, { status: 'confirmed', reviewed_by: 'A Reviewer', reviewed_on: '2026-12-01', review_by: '2999-12-31' });
      }
      await r.fulfill({ response: res, json: d });
    };
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
    const pw = await ctx.newPage();
    const errs = [];
    pw.on('pageerror', (e) => errs.push(e.message));
    await pw.route('**/data/watch.json*', stub);
    const read = () => pw.evaluate(() => ({
      drawn: window.__safetravel.watch.drawn(),
      arcs: document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length,
      grey: document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc.is-archive').length,
      sub: document.querySelector('.watch-layer:not([hidden]) .wt-hub.is-archive .wt-hub-sub')?.textContent || '',
      legend: [...document.querySelectorAll('#legend .lg-watch.is-archive')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()).join(' | '),
      stored: localStorage.getItem('safetravel.watch') || '',
    }));
    // 1. a browser that remembered Irkutsk from when it was shown, and Kinshasa: only the current one comes back
    await pw.goto(BASE_URL, { waitUntil: 'load' });
    await pw.evaluate(() => localStorage.setItem('safetravel.watch', '["irkutsk","kinshasa"]'));
    await pw.reload({ waitUntil: 'load' });
    await pw.waitForFunction(() => window.__safetravel?.watch?.drawn().length === 1, null, { timeout: 30000 });
    const start = await read();
    assert(start.drawn.join() === 'kinshasa' && !start.grey && !start.legend, `remembered archive drawn ${JSON.stringify(start)}`);
    await pw.evaluate(() => window.__safetravel.watch.toggle('kinshasa'));
    // 2. the menu: its own heading, an enabled switch, the tag and the note
    await pw.locator('[data-testid="menu-toggle"]').click();
    await pw.locator('#phone-menu [data-proxy="watch-toggle"]').click();
    await pw.waitForSelector('[data-testid="watch-archive-heading"]', { timeout: 15000 });
    const menu = await pw.evaluate(() => {
      const sec = document.querySelector('[data-testid="watch-menu"] .wt-set.is-archive');
      return { heading: document.querySelector('[data-testid="watch-archive-heading"]').textContent, id: sec?.querySelector('.wt-switch')?.dataset.set,
        disabled: !!sec?.querySelector('.wt-switch')?.disabled, tag: sec?.querySelector('.wt-review')?.textContent || '',
        note: sec?.querySelector('[data-testid="watch-archive-note"]')?.textContent || '', meta: sec?.querySelector('.wt-meta')?.textContent || '',
        after: !!(document.querySelector('[data-testid="watch-archive-heading"]').compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING) };
    });
    assert(/歷史事件/.test(menu.heading) && menu.id === 'irkutsk' && !menu.disabled && menu.tag === '歷史事件' && /不是目前的疫情/.test(menu.note) && menu.after, `menu ${JSON.stringify(menu)}`);
    // 3. opened by hand: drawn grey and labelled, in the legend as a past event, not remembered
    await pw.click('[data-testid="watch-menu"] .wt-set.is-archive .wt-switch');
    await pw.waitForFunction(() => window.__safetravel.watch.drawn().includes('irkutsk'), null, { timeout: 15000 });
    const open = await read();
    assert(open.arcs > 0 && open.grey === open.arcs && /^歷史事件（非現況）/.test(open.sub) && /歷史事件（非現況）/.test(open.legend), `opened ${JSON.stringify(open)}`);
    assert(!/irkutsk/.test(open.stored), `archive remembered: ${open.stored}`);
    // a past event is still: no light runs along its lines
    assert(await pw.evaluate(() => !window.__safetravel.watch.comets.running()), 'the light runs on an archived event');
    const meta = await pw.$eval('[data-testid="watch-menu"] .wt-set.is-archive .wt-meta', (n) => n.textContent);
    assert(/確認程度：歷史事件/.test(meta) && /負責人：OASIS/.test(meta), `meta ${meta}`);
    // 4. after a reload it is off again
    await pw.reload({ waitUntil: 'load' });
    await pw.waitForFunction(() => !!window.__safetravel?.watch, null, { timeout: 30000 });
    await pw.waitForTimeout(1500);
    const again = await read();
    assert(!again.drawn.length && !again.arcs, `still on after reload ${JSON.stringify(again)}`);
    // 5. a link asks for it (a presentation): shown, in English labelled "Past event (not current)", still not remembered
    const u = new URL(BASE_URL);
    u.search = '?watch=irkutsk&lang=en';
    await pw.goto(u.href, { waitUntil: 'load' });
    await pw.waitForFunction(() => window.__safetravel?.watch?.drawn().includes('irkutsk'), null, { timeout: 30000 });
    const link = await read();
    assert(link.grey === link.arcs && link.arcs > 0 && /^Past event \(not current\)/.test(link.sub) && !/irkutsk/.test(link.stored), `link ${JSON.stringify(link)}`);
    assert(!errs.length, errs[0]);
    await ctx.close();
    return `remembered id dropped; opened by hand: ${open.arcs} grey arcs, labelled, not stored; off after reload; ?watch= link opens it (en label)`;
  });

  // 10c-2. Urumqi (MERS, WHO DON638): as shipped it is confirmed but not reviewed, so it is listed and not drawn.
  // Once reviewed (stubbed here; the reviewer and date are the maintainer's to fill in) the network is drawn: the
  // mainland transfer points, for which the route report states no frequency, are never shown as 0 flights.
  await check('outbreak route watch Urumqi: not drawn before review; reviewed: routes without a stated frequency are marked as such, not as 0 flights, and stay clear of the corner card', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1500, height: 950 } });
    const pw = await ctx.newPage();
    const errs = [];
    pw.on('pageerror', (e) => errs.push(e.message));
    let reviewed = false;
    await pw.route('**/data/watch.json*', async (r) => {
      const res = await r.fetch();
      const d = await res.json();
      const u = d.sets.find((s) => s.id === 'urumqi');
      if (!u) throw new Error('watch.json has no urumqi set');
      Object.assign(u, reviewed ? { reviewed_by: 'A Reviewer', reviewed_on: '2026-12-21', review_by: '2999-12-31' } : { reviewed_by: '', reviewed_on: '' });
      await r.fulfill({ response: res, json: d });
    });
    const u = new URL(BASE_URL);
    u.search = '?watch=urumqi';
    await pw.goto(u.href, { waitUntil: 'load' });
    await pw.waitForSelector('[data-testid="watch-menu"]:not([hidden]) .wt-set[data-standing="unreviewed"]', { timeout: 30000 });
    const before = await pw.evaluate(() => {
      const sec = [...document.querySelectorAll('[data-testid="watch-menu"] .wt-set')].find((n) => n.querySelector('[data-set="urumqi"]'));
      return { arcs: document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length, drawn: window.__safetravel.watch.drawn(),
        disabled: sec.querySelector('.wt-switch').disabled, tag: sec.querySelector('.wt-review')?.textContent || '', text: sec.innerText,
        olink: sec.querySelector('.wt-osrc a')?.href || '' };
    });
    assert(!before.arcs && !before.drawn.length && before.disabled && before.tag === '待審查', `drawn before review ${JSON.stringify(before)}`);
    assert(/MERS/.test(before.text) && /確診 3 例/.test(before.text) && /尚未審查/.test(before.text) && /who\.int\/.*DON638/.test(before.olink), `unreviewed card ${JSON.stringify(before)}`);
    reviewed = true;
    await pw.goto(u.href, { waitUntil: 'load' });
    await pw.waitForFunction(() => window.__safetravel?.watch?.drawn().includes('urumqi') && document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length === 36, null, { timeout: 30000, polling: 250 });
    await pw.waitForTimeout(2200); // the fit animation
    const map = await pw.evaluate(() => {
      const spot = document.querySelector('#spotlight').getBoundingClientRect();
      const hub = document.querySelector('.watch-layer .wt-hub-dot').getBoundingClientRect();
      const dests = [...document.querySelectorAll('.watch-layer .wt-dest')];
      const under = dests.filter((g) => { const b = g.querySelector('.wt-dot').getBoundingClientRect(); const x = b.x + b.width / 2; const y = b.y + b.height / 2; return x > spot.left && y > spot.top && y < spot.bottom; }).length;
      const un = dests.filter((g) => g.classList.contains('is-unknown'));
      return {
        unknownArcs: document.querySelectorAll('.watch-layer .wt-arc.is-unknown').length, idleArcs: document.querySelectorAll('.watch-layer .wt-arc.is-idle').length,
        solid: [...document.querySelectorAll('.watch-layer .wt-arc')].every((a) => getComputedStyle(a).strokeDasharray === 'none'),
        hollow: un.every((g) => { const c = getComputedStyle(g.querySelector('.wt-dot')); return c.fill !== c.stroke; }),
        turned: [...document.querySelectorAll('.watch-layer .wt-arc.is-tpe')].every((a) => { const id = /#([\w-]+)/.exec(a.style.stroke)?.[1]; return !!id && !!document.getElementById(id); }),
        plain: [...document.querySelectorAll('.watch-layer .wt-arc:not(.is-tpe)')].every((a) => !a.style.stroke),
        light: window.__safetravel.watch.comets.running() && window.__safetravel.watch.comets.live(),
        flights: +getComputedStyle(document.querySelector('.flights-canvas')).opacity,
        radii: [...new Set(un.map((g) => g.querySelector('.wt-dot').getAttribute('r')))].join(),
        widths: [...new Set([...document.querySelectorAll('.watch-layer .wt-arc.is-unknown')].map((a) => a.style.strokeWidth))].join(),
        tpe: dests.filter((g) => g.classList.contains('is-tpe')).map((g) => g.querySelector('.wt-label').textContent).sort().join(),
        hubClear: hub.x + hub.width / 2 < spot.left, under,
        legend: document.querySelector('[data-testid="legend-watch-unknown"]')?.textContent || '',
      };
    });
    assert(map.unknownArcs === 18 && map.idleArcs === 0, `unknown ${map.unknownArcs} idle ${map.idleArcs}`);
    assert(map.solid && map.hollow && map.radii === '3.2' && map.widths === '2.4', `unknown style ${JSON.stringify(map)}`);
    // set apart from the Taiwan flights: the light runs, lines to a TPE-linked stop turn cyan, the flights canvas is dimmed
    assert(map.light > 0 && map.turned && map.plain && map.flights <= 0.3, `route look ${JSON.stringify(map)}`);
    assert(/空心航點：來源未列班次/.test(map.legend), `legend ${map.legend}`);
    assert(map.hubClear && map.under === 0, `network under the corner card: hubClear ${map.hubClear}, ${map.under} stops under it`);
    assert(/HKG/.test(map.tpe), `cyan stops ${map.tpe}`); // cyan = a TPE route in today's flight data; Hong Kong always is
    // reduced motion: the light stops, the lines stay
    await pw.emulateMedia({ reducedMotion: 'reduce' });
    await pw.waitForFunction(() => !window.__safetravel.watch.comets.running() && document.querySelectorAll('.watch-layer .wt-arc').length === 36, null, { timeout: 5000 });
    // tooltip of a mainland stop: "not stated", never a number
    await pw.locator('.watch-layer .wt-dest.is-unknown').first().dispatchEvent('pointerenter', { clientX: 400, clientY: 400 });
    const tip = await pw.evaluate(() => document.querySelector('.wt-tip-n')?.textContent || '');
    assert(tip === '來源未列班次', `tooltip "${tip}"`);
    // menu: totals count only the stated figures and say so
    await pw.evaluate(() => document.querySelector('[data-testid="watch-toggle"]').click());
    await pw.waitForSelector('[data-testid="watch-menu"]:not([hidden]) [data-testid="watch-unknown"]', { timeout: 8000 });
    const menu = await pw.evaluate(() => {
      const sec = [...document.querySelectorAll('[data-testid="watch-menu"] .wt-set')].find((n) => n.querySelector('[data-set="urumqi"]'));
      const chips = [...sec.querySelectorAll('.wt-chips')][0];
      return { stats: [...sec.querySelectorAll('.wt-stats dd')].map((n) => n.textContent).join('/'),
        note: sec.querySelector('[data-testid="watch-unknown-note"]')?.textContent || '',
        cn: [...chips.querySelectorAll('li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()).filter((x) => /中國/.test(x)).join(),
        last: chips.querySelector('li:last-child').textContent.replace(/\s+/g, ' ').trim(),
        unknown: [...sec.querySelectorAll('[data-testid="watch-unknown"] li b')].map((n) => n.textContent).sort().join(),
        idle: sec.querySelectorAll('.wt-chips-idle li').length, top: sec.querySelector('.wt-top li')?.textContent.replace(/\s+/g, ' ').trim() || '',
        src: sec.querySelector('.wt-foot .wt-src:last-child')?.textContent || '', srcLink: !!sec.querySelector('.wt-foot .wt-src:last-child a') };
    });
    assert(menu.stats === '36/342/15' && /18 個航點來源未列班次，未計入每月航班/.test(menu.note), `stats ${JSON.stringify(menu)}`);
    assert(/—$/.test(menu.cn) && !/\d/.test(menu.cn) && menu.last === menu.cn, `mainland chip "${menu.cn}" (last "${menu.last}")`);
    assert(menu.unknown === 'CAN,CGO,CKG,CTU,FOC,HGH,NGB,NKG,PEK,PKX,PVG,SHA,SZX,TAO,TFU,WUH,XIY,XMN' && menu.idle === 0, `unknown list ${menu.unknown} idle ${menu.idle}`);
    assert(/阿拉木圖 ALA.*60 班／月/.test(menu.top), `top "${menu.top}"`);
    assert(/新疆機場與直飛航線報告/.test(menu.src) && /換算/.test(menu.src) && /2026-12-21/.test(menu.src) && !menu.srcLink, `route source ${JSON.stringify(menu)}`);
    // closed card (English): the hint says how many stops the monthly figure covers
    await pw.evaluate(() => window.__safetravel.watch.toggle('urumqi'));
    u.search = '?lang=en';
    await pw.goto(u.href, { waitUntil: 'load' });
    await pw.waitForFunction(() => !!window.__safetravel?.watch, null, { timeout: 30000 });
    await pw.evaluate(() => { localStorage.removeItem('safetravel.watch'); document.querySelector('[data-testid="watch-toggle"]').click(); });
    await pw.waitForSelector('[data-testid="watch-menu"]:not([hidden]) .wt-set', { timeout: 15000 });
    const hint = await pw.evaluate(() => [...document.querySelectorAll('[data-testid="watch-menu"] .wt-set')].find((n) => n.querySelector('[data-set="urumqi"]'))?.querySelector('.wt-hint')?.textContent || '');
    assert(/36 direct destinations/.test(hint) && /18 with a stated frequency/.test(hint) && /342 flights a month/.test(hint), `hint "${hint}"`);
    assert(!errs.length, errs[0]);
    await ctx.close();
    return `before review: listed, not drawn; reviewed: 36 arcs, 18 "not stated" (hollow stops), light running, totals ${menu.stats}, mainland "—", hub clear of the card; cyan: ${map.tpe}`;
  });

  await check('outbreak route watch: unconfirmed / unreviewed never current, owner + reviewer shown, lapses at Taipei midnight while open, transit ≠ spread (#51)', async () => {
    const out = [];
    const stub = (fn) => async (r) => {
      const res = await r.fetch();
      const d = await res.json();
      for (const s of d.sets) fn(s);
      await r.fulfill({ response: res, json: d });
    };
    // as in data/manual/watch/ today: Irkutsk unconfirmed, Kinshasa confirmed but nobody named as reviewer yet
    const asShipped = (s) => {
      Object.assign(s, { owner_zh: '', owner_en: '', reviewed_by: '', reviewed_on: '', review_by: '2999-12-31' });
      s.status = s.id === 'irkutsk' ? 'unconfirmed' : 'confirmed';
    };
    for (const [lang, vp] of [['zh', { width: 1280, height: 800 }], ['en', { width: 390, height: 844, isMobile: true, hasTouch: true }]]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch });
      const pw = await ctx.newPage();
      const errs = [];
      pw.on('pageerror', (e) => errs.push(e.message));
      await pw.route('**/data/watch.json*', stub(asShipped));
      // a past visit had both switched on (localStorage), and the link asks for both
      await pw.addInitScript(() => { try { localStorage.setItem('safetravel.watch', '["irkutsk","kinshasa"]'); } catch {} });
      const u = new URL(BASE_URL);
      u.search = `?watch=irkutsk,kinshasa${lang === 'en' ? '&lang=en' : ''}`;
      await pw.goto(u.href, { waitUntil: 'load' });
      await pw.waitForSelector('[data-testid="watch-menu"]:not([hidden]) .wt-review-note', { timeout: 30000 });
      const got = await pw.evaluate(() => ({
        arcs: document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length,
        legend: document.querySelectorAll('#legend .lg-watch').length,
        dot: document.querySelector('[data-testid="menu-toggle"]').classList.contains('has-active'),
        noCurrent: !!document.querySelector('[data-testid="watch-no-current"]'),
        heading: document.querySelector('.wt-past-h')?.textContent || '',
        sets: [...document.querySelectorAll('[data-testid="watch-menu"] .wt-set')].map((sec) => ({
          id: sec.querySelector('.wt-switch')?.dataset.set, standing: sec.dataset.standing, disabled: !!sec.querySelector('.wt-switch')?.disabled,
          tag: sec.querySelector('.wt-review')?.textContent || '', meta: sec.querySelector('.wt-meta')?.textContent || '',
          note: sec.querySelector('.wt-review-note')?.textContent || '', reason: sec.querySelector('.wt-reason')?.textContent || '',
        })),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      const ikt = got.sets.find((s) => s.id === 'irkutsk') || {};
      const fih = got.sets.find((s) => s.id === 'kinshasa') || {};
      const j = JSON.stringify(got);
      assert(!got.arcs && !got.legend && !got.dot && got.noCurrent, `${lang}: something drawn as current ${j}`);
      if (lang === 'zh') {
        assert(ikt.standing === 'unconfirmed' && ikt.disabled && ikt.tag === '未確認' && /未確認的疫情訊息，不列為現況/.test(ikt.note), `irkutsk ${j}`);
        assert(/確認程度：未確認/.test(ikt.meta) && /負責人：未指定/.test(ikt.meta) && /審查：尚未審查/.test(ikt.meta), `irkutsk meta ${j}`);
        assert(fih.standing === 'unreviewed' && fih.disabled && fih.tag === '待審查' && /尚未經負責人審查確認/.test(fih.note) && /確認程度：疫情已獲確認/.test(fih.meta), `kinshasa ${j}`);
        assert(/不列為現況/.test(got.heading), `heading ${got.heading}`);
      } else {
        assert(ikt.tag === 'Unconfirmed' && /Owner: not assigned/.test(ikt.meta) && /Review: not reviewed yet/.test(ikt.meta), `en irkutsk ${j}`);
        assert(fih.tag === 'Awaiting review' && /Confirmation: outbreak confirmed/.test(fih.meta), `en kinshasa ${j}`);
        assert(got.overflow <= 0, `390 px overflow ${got.overflow}`);
      }
      // switching them on from the menu does nothing
      await pw.evaluate(() => { window.__safetravel.watch.toggle('irkutsk'); window.__safetravel.watch.toggle('kinshasa'); });
      assert(!(await pw.evaluate(() => window.__safetravel.watch.drawn().length)), `${lang}: drawn after toggle`);
      assert(!errs.length, errs[0]);
      await ctx.close();
      out.push(`${lang}: irkutsk ${ikt.standing}, kinshasa ${fih.standing}, nothing drawn`);
    }
    // the page as a kiosk opens it (no ?watch=, nothing stored): nothing on
    {
      const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
      const pw = await ctx.newPage();
      await pw.goto(BASE_URL, { waitUntil: 'load' });
      await pw.waitForFunction(() => window.__safetravel?.watch, null, { timeout: 30000 });
      await pw.waitForTimeout(500);
      const on = await pw.evaluate(() => ({ on: window.__safetravel.watch.on(), layer: document.querySelector('.watch-layer')?.hidden !== false }));
      await ctx.close();
      assert(!on.on.length && on.layer, `default page: ${JSON.stringify(on)}`);
      out.push('default page: off');
    }
    // reviewed + confirmed Kinshasa is drawn; the open page drops it at the Taipei midnight after review_by
    {
      const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Taipei' });
      const pw = await ctx.newPage();
      await pw.clock.install({ time: new Date('2027-01-31T23:58:00+08:00') });
      await pw.route('**/data/watch.json*', stub((s) => {
        asShipped(s);
        if (s.id === 'kinshasa') Object.assign(s, { reviewed_by: 'Test Reviewer', reviewed_on: '2026-12-19', review_by: '2027-01-31', owner_zh: '測試單位', owner_en: 'Test unit' });
      }));
      const u = new URL(BASE_URL);
      u.search = '?watch=kinshasa';
      await pw.goto(u.href, { waitUntil: 'load' });
      await pw.waitForFunction(() => document.querySelectorAll('.watch-layer:not([hidden]) .wt-arc').length > 5, null, { timeout: 30000, polling: 250 });
      await pw.locator('[data-testid="menu-toggle"]').click();
      await pw.locator('#phone-menu [data-proxy="watch-toggle"]').click();
      await pw.waitForSelector('[data-testid="watch-menu"] .wt-set.is-on .wt-disc');
      const before = await pw.evaluate(() => ({
        legend: document.querySelectorAll('#legend .lg-watch').length,
        legendText: document.querySelector('#legend')?.textContent || '',
        dot: document.querySelector('[data-testid="menu-toggle"]').classList.contains('has-active'),
        disc: document.querySelector('.wt-set.is-on .wt-disc')?.textContent || '',
        meta: document.querySelector('.wt-set.is-on .wt-meta')?.textContent || '',
      }));
      assert(before.legend >= 1 && before.dot && /不代表疫情已傳到/.test(before.disc) && /不代表疫情已傳到當地/.test(before.legendText), `before ${JSON.stringify(before)}`);
      assert(/負責人：測試單位/.test(before.meta) && /審查：Test Reviewer（2026-12-19）/.test(before.meta), `meta ${before.meta}`);
      await pw.clock.fastForward('01:30'); // 23:59:30, still the review day
      assert(await pw.evaluate(() => window.__safetravel.watch.drawn().join()) === 'kinshasa', 'dropped before midnight');
      await pw.clock.fastForward('02:00'); // 00:01:30 on 2027-02-01
      await pw.waitForFunction(() => document.querySelector('.watch-layer')?.hidden === true, null, { timeout: 5000 });
      const after = await pw.evaluate(() => ({
        legend: document.querySelectorAll('#legend .lg-watch').length,
        dot: document.querySelector('[data-testid="menu-toggle"]').classList.contains('has-active'),
        tag: document.querySelector('[data-testid="watch-menu"] .wt-set[data-standing="expired"] .wt-review')?.textContent || '',
        body: document.body.classList.contains('watch-on'),
      }));
      await ctx.close();
      assert(!after.legend && !after.dot && !after.body && after.tag === '待複核', `after midnight ${JSON.stringify(after)}`);
      out.push('reviewed kinshasa drawn → gone at 2027-02-01 00:00 Taipei (legend, dot, layer)');
    }
    return out.join(' · ');
  });

  // 11. Map layer switch: MOFA/MAC travel warnings re-colour the map and add a panel section
  await check('travel-warning layer switch (MOFA/MAC)', async () => {
    const mofa = page.locator('[data-testid="layer-switch"] .seg-mofa');
    await page.waitForFunction(() => !document.querySelector('[data-testid="layer-switch"] .seg-mofa')?.disabled, null, { timeout: 8000, polling: 250 });
    await mofa.click();
    await page.waitForFunction(() => document.querySelectorAll('path.country.wl-4').length > 5, null, { timeout: 5000, polling: 250 });
    const red = await page.locator('path.country.wl-4').count();
    await page.evaluate(() => window.__safetravel.openCountry('CN'));
    await page.waitForSelector('#panel .psec-wl', { timeout: 5000 });
    const text = await page.locator('#panel .psec-wl').innerText();
    if (!/陸委會|MAC/.test(text)) throw new Error('MAC section missing for CN');
    await shot(page, '07-warnings.png');
    await page.evaluate(() => window.__safetravel.closePanel());
    await page.locator('[data-testid="layer-switch"] .seg-cdc').click();
    await page.waitForFunction(() => !document.querySelector('path.country.wl-4'), null, { timeout: 4000 });
    return `${red} red countries`;
  });

  // 12. Weather overlay (CWA world-city forecast): off by default, lazy, persistent, deep-linkable
  const WX_BTN = '[data-testid="weather-toggle"]';
  /** The weather and routes switches are in the menu: open it, press the item, close it. */
  const menuTap = async (p, proxy) => {
    await p.click('[data-testid="menu-toggle"]');
    await p.click(`#phone-menu [data-proxy="${proxy}"]`);
    await p.click('#phone-menu .pm-close');
  };
  const wxReady = (p) => p.waitForFunction(() => window.__safetravel?.weather?.status() === 'ready', null, { timeout: 15000, polling: 200 });
  const wxShown = (p) => p.evaluate(() => [...document.querySelectorAll('[data-testid="weather-marker"]')]
    .filter((e) => !e.closest('[hidden]') && getComputedStyle(e).display !== 'none').length);
  await check('weather overlay is off by default and fetches nothing', async () => {
    const r = await page.evaluate(() => ({
      pressed: document.querySelector('[data-testid="weather-toggle"]').getAttribute('aria-pressed'),
      markers: document.querySelectorAll('[data-testid="weather-marker"]').length,
      bar: document.querySelector('[data-testid="weather-bar"]').hidden,
      legend: !!document.querySelector('#legend .legend-wx'),
      foot: document.querySelector('.foot a[href*="opendata.cwa.gov.tw"]')?.getAttribute('href') || '',
    }));
    if (r.pressed !== 'false' || r.markers || !r.bar || r.legend) throw new Error(`not off: ${JSON.stringify(r)}`);
    if (wxRequests.length) throw new Error(`fetched while off: ${wxRequests[0]}`);
    if (!r.foot.startsWith('https://opendata.cwa.gov.tw/')) throw new Error('no CWA footer credit');
    return 'no markers, no weather requests';
  });

  await check('weather toggle shows 80 markers, the day bar and the legend block', async () => {
    await menuTap(page, 'weather-toggle');
    await wxReady(page);
    await page.locator('#zoom-reset').click();
    await page.waitForTimeout(1200);
    const r = await page.evaluate(() => ({
      pressed: document.querySelector('[data-testid="weather-toggle"]').getAttribute('aria-pressed'),
      markers: document.querySelectorAll('[data-testid="weather-marker"]').length,
      full: document.querySelectorAll('[data-testid="weather-marker"].is-full').length,
      bar: !document.querySelector('[data-testid="weather-bar"]').hidden,
      days: document.querySelectorAll('[data-testid="weather-bar"] [data-day]').length,
      legend: document.querySelector('#legend .legend-wx')?.textContent || '',
      stored: localStorage.getItem('safetravel.weather'),
      named: [...document.querySelectorAll('[data-testid="weather-marker"]')].every((e) => /°/.test(e.getAttribute('aria-label') || '')),
    }));
    if (r.pressed !== 'true' || r.markers !== 80) throw new Error(`pressed ${r.pressed}, ${r.markers} markers`);
    if (!r.bar || r.days !== 7) throw new Error(`day bar ${r.bar}, ${r.days} days`);
    if (!/CWA|中央氣象署/.test(r.legend) || !/°/.test(r.legend)) throw new Error(`legend "${r.legend.slice(0, 60)}"`);
    if (r.stored !== 'on') throw new Error(`stored ${r.stored}`);
    if (!r.named) throw new Error('a marker has no accessible name');
    if (r.full < 10) throw new Error(`only ${r.full} full markers`);
    await shot(page, '08-weather.png');
    return `${r.markers} markers (${r.full} full)`;
  });

  await check('weather day selector changes the Tokyo marker', async () => {
    const exp = await page.evaluate(async () => {
      const d = await (await fetch('data/weather.json')).json();
      return d.cities.find((c) => c.id === '47662').days.map((x) => x.max);
    });
    const temp = async () => (await page.locator('[data-testid="weather-marker"][data-city="47662"] .wxm-t').textContent()).replace('−', '-');
    const d0 = await temp();
    await page.locator('[data-testid="weather-day-1"]').click();
    const d1 = await temp();
    const pressed = await page.locator('[data-testid="weather-day-1"]').getAttribute('aria-pressed');
    await page.locator('[data-testid="weather-day-0"]').click();
    if (d0 !== `${exp[0]}°` || d1 !== `${exp[1]}°`) throw new Error(`Tokyo ${d0} → ${d1}, expected ${exp[0]}° → ${exp[1]}°`);
    if (pressed !== 'true') throw new Error('day 2 not pressed');
    return `Tokyo ${d0} → ${d1}`;
  });

  await check('activating a weather marker opens the country panel with local weather', async () => {
    await page.locator('#zoom-reset').click();
    await page.waitForTimeout(1000);
    const tokyo = page.locator('[data-testid="weather-marker"][data-city="47662"]');
    await tokyo.focus();
    await page.keyboard.press('ArrowRight');
    const moved = await page.evaluate(() => document.activeElement?.dataset.city);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#/country/JP', null, { timeout: 5000 });
    const sec = page.locator(`${PANEL} [data-testid="panel-weather"]`);
    await sec.waitFor({ state: 'visible', timeout: 5000 });
    const rows = await sec.locator('tbody tr').count();
    const letter = await sec.locator('.psec-idx').textContent();
    await shot(page, '09-weather-panel.png');
    await page.evaluate(() => window.__safetravel.closePanel());
    if (!moved || moved === '47662') throw new Error(`arrow key focus ${moved}`);
    if (rows !== 2) throw new Error(`${rows} cities for JP`);
    return `#/country/JP, section ${letter.trim()}, ${rows} cities`;
  });

  await check('weather choice persists across a reload', async () => {
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await wxReady(page);
    const n = await page.locator('[data-testid="weather-marker"]').count();
    const pressed = await page.locator(WX_BTN).getAttribute('aria-pressed');
    if (n !== 80 || pressed !== 'true') throw new Error(`${n} markers, pressed ${pressed}`);
    return `${n} markers after reload`;
  });

  await check('toggling the weather overlay off removes the markers and panel section', async () => {
    await menuTap(page, 'weather-toggle');
    await page.waitForTimeout(300);
    const shown = await wxShown(page);
    await page.evaluate(() => window.__safetravel.openCountry('JP'));
    await page.locator(PANEL).waitFor({ state: 'visible', timeout: 5000 });
    const sec = await page.locator(`${PANEL} [data-testid="panel-weather"]`).count();
    const r = await page.evaluate(() => ({
      bar: document.querySelector('[data-testid="weather-bar"]').hidden,
      legend: !!document.querySelector('#legend .legend-wx'),
      stored: localStorage.getItem('safetravel.weather'),
    }));
    await page.evaluate(() => window.__safetravel.closePanel());
    if (shown || sec || !r.bar || r.legend || r.stored !== 'off') throw new Error(`still on: ${shown} markers, section ${sec}, ${JSON.stringify(r)}`);
    return 'markers, bar, legend and panel section gone';
  });

  await check('?wx=1 turns the overlay on and ?wx=0 keeps it off', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
    const p1 = await ctx.newPage();
    const errs = [];
    p1.on('pageerror', (e) => errs.push(e.message));
    await p1.goto(`${BASE_URL}?wx=1`, { waitUntil: 'load' });
    await p1.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await wxReady(p1);
    const on = await p1.locator('[data-testid="weather-marker"]').count();
    // stored "on" + ?wx=0: the link wins and nothing is fetched
    const reqs = [];
    p1.on('request', (req) => { if (/weather\.json/.test(req.url())) reqs.push(req.url()); });
    await p1.goto(`${BASE_URL}?wx=0`, { waitUntil: 'load' });
    await p1.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await p1.waitForTimeout(800);
    const off = await p1.evaluate(() => ({
      markers: document.querySelectorAll('[data-testid="weather-marker"]').length,
      pressed: document.querySelector('[data-testid="weather-toggle"]').getAttribute('aria-pressed'),
    }));
    const offReqs = reqs.length; // counted before the click below, which switches the overlay on and fetches
    // the toggle keeps a shared ?wx= link in sync
    await menuTap(p1, 'weather-toggle');
    const url = await p1.evaluate(() => location.search);
    await ctx.close();
    if (on !== 80) throw new Error(`?wx=1 → ${on} markers`);
    if (off.markers || off.pressed !== 'false' || offReqs) throw new Error(`?wx=0 → ${JSON.stringify(off)}, ${offReqs} request(s)`);
    if (url !== '?wx=1') throw new Error(`URL after toggle ${url}`);
    if (errs.length) throw new Error(errs[0]);
    return `on: ${on} markers; off: no fetch; URL synced`;
  });

  await check('?lang=en pins English over a stored Chinese choice; the language button keeps ?lang in step', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('safetravel.lang', 'zh-Hant'); } catch {} });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    const u = new URL(BASE_URL);
    u.search = '?arr=TPE-ABCD&wx=1&text=m&months=6&full=1&lang=en';
    await pr.goto(u.href, { waitUntil: 'load' });
    await pr.waitForFunction(() => document.documentElement.lang === 'en' && !document.documentElement.classList.contains('i18n-pending'), null, { timeout: 15000 });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    const title = await pr.title();
    const stored = await pr.evaluate(() => localStorage.getItem('safetravel.lang'));
    await pr.click('[data-testid="lang-toggle"]');
    await pr.waitForFunction(() => document.documentElement.lang === 'zh-Hant', null, { timeout: 5000 });
    const search = await pr.evaluate(() => location.search);
    await ctx.close();
    // ?lang=tw (a natural guess) means Chinese too, over a stored English choice
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx2.addInitScript(() => { try { localStorage.setItem('safetravel.lang', 'en'); } catch {} });
    const pz = await ctx2.newPage();
    const tw = [];
    for (const v of ['tw', 'zh-TW', 'zh']) {
      await pz.goto(new URL(`?lang=${v}`, BASE_URL).href, { waitUntil: 'load' });
      await pz.waitForFunction(() => document.body.classList.contains('ready') || document.querySelector('#search-input')?.placeholder, null, { timeout: 15000 });
      await pz.waitForTimeout(300);
      tw.push(`${v}:${await pz.evaluate(() => `${document.documentElement.lang}/${document.querySelector('#search-input').placeholder.slice(0, 2)}`)}`);
    }
    await ctx2.close();
    if (tw.join() !== 'tw:zh-Hant/搜尋,zh-TW:zh-Hant/搜尋,zh:zh-Hant/搜尋') throw new Error(`Chinese by ?lang: ${tw}`);
    if (!/Radar/.test(title)) throw new Error(`title ${title}`);
    if (stored !== 'zh-Hant') throw new Error(`?lang must not be stored (${stored})`);
    if (!/[?&]lang=zh(&|$)/.test(search)) throw new Error(`URL after toggle ${search}`);
    if (errs.length) throw new Error(errs[0]);
    return `${title}; after toggle ${search}`;
  });

  await check('route box and footer: shown beside a left-docked board in landscape, figures inside the box; the footer shrinks back after XL', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1920, height: 1080 } });
    const pf = await ctx.newPage();
    await pf.addInitScript(() => { try { localStorage.setItem('safetravel.spotlight.autoopen', 'off'); localStorage.setItem('safetravel.textSize', 's'); } catch (e) { /* ignore */ } });
    await pf.goto(new URL('?lang=en&arr=TPE', BASE_URL).href, { waitUntil: 'load' });
    await pf.waitForFunction(() => !document.querySelector('#flight-hud').hidden && document.querySelector('#flight-hud .fh-stats b'), null, { timeout: 30000 });
    await pf.waitForTimeout(500);
    const geo = () => pf.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const hud = r('#flight-hud');
      const inside = [...document.querySelectorAll('#flight-hud .fh-stats b')].every((b) => b.getBoundingClientRect().right <= hud.right + 0.5);
      const lg = r('#legend');
      return { hud: { x: hud.left, w: hud.width, display: getComputedStyle(document.querySelector('#flight-hud')).display }, board: r('#arrivals').right, foot: r('.foot').height, inside, ts: document.documentElement.dataset.ts,
        aligned: Math.abs(lg.left - hud.left) < 1 && Math.abs(lg.width - hud.width) < 1, lg: `${lg.left.toFixed(1)}+${lg.width.toFixed(1)} vs ${hud.left.toFixed(1)}+${hud.width.toFixed(1)}` };
    });
    // the boxes move into place after the board has docked, later on a busy machine: wait for it (the asserts stay)
    for (let i = 0; i < 40; i++) { const g = await geo(); if (g.aligned && g.hud.x >= g.board) break; await pf.waitForTimeout(250); }
    const small = await geo();
    const sizes = [small.ts];
    const misaligned = [];
    for (let i = 0; i < 4; i++) {
      await pf.click('[data-testid="textsize-toggle"]'); await pf.waitForTimeout(350);
      const g = await geo();
      sizes.push(g.ts);
      if (!g.aligned || !g.inside) misaligned.push(`${g.ts}: ${g.lg}`);
    }
    const back = await geo(); // back at the first size after a full cycle (it passed XL)
    await pf.evaluate(() => localStorage.removeItem('safetravel.textSize'));
    await ctx.close();
    assert(small.hud.display !== 'none' && small.hud.w > 0 && small.hud.x >= small.board, `route box ${JSON.stringify(small.hud)} board right ${small.board}`);
    assert(small.inside, 'a route-box figure spills out of the box');
    assert(small.aligned && !misaligned.length, `route box and legend widths differ: ${small.aligned ? '' : small.lg} ${misaligned.join('; ')}`);
    assert(small.foot < 40, `footer ${small.foot}px`);
    assert(back.ts === small.ts && Math.abs(back.foot - small.foot) < 2, `footer after ${sizes.join('→')}: ${back.foot}px (was ${small.foot}px)`);
    return `route box at x ${Math.round(small.hud.x)} (board ends ${Math.round(small.board)}); footer ${Math.round(small.foot)} px, ${sizes.join('→')} → ${Math.round(back.foot)} px`;
  });

  await check('portrait wall 1080x1920: routes switch in the layer row, weather day bar in the toolbar beside an open panel, draggable and docked back; route box clear of the board', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1080, height: 1920 } });
    const pw = await ctx.newPage();
    const errs = [];
    pw.on('pageerror', (e) => errs.push(e.message));
    await pw.addInitScript(() => { try { localStorage.setItem('safetravel.spotlight.autoopen', 'off'); } catch (e) { /* ignore */ } });
    await pw.goto(new URL('?lang=en&wx=1&arr=TPE#/country/LK', BASE_URL).href, { waitUntil: 'load' });
    await pw.waitForSelector('[data-testid="weather-bar"]:not([hidden]) [data-day]', { timeout: 30000 });
    await pw.waitForTimeout(600);
    const box = (sel) => pw.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, vis: getComputedStyle(el).visibility, hidden: el.hidden }; });
    const bar = await box('[data-testid="weather-bar"]');
    const inToolbar = await pw.$eval('[data-testid="weather-bar"]', (el) => !!el.closest('.toolbar'));
    const panel = await box('#panel');
    const board = await box('#arrivals');
    const hud = await box('#flight-hud');
    // the toolbar keeps only the search box and the layer switch; weather and routes are menu items with their state
    const routesInRow = await pw.evaluate(() => document.querySelectorAll('.toolbar .wx-toggle').length === 0 && document.querySelectorAll('.layer-row > *').length === 1
      && !!document.querySelector('#phone-menu [data-proxy="routes-toggle"]') && !!document.querySelector('#phone-menu [data-proxy="weather-toggle"]'));
    // beside the open panel the zoom buttons must take taps (the toolbar's transparent box used to cover them)
    const zoomHit = await pw.evaluate(() => ['zoom-in', 'zoom-out', 'zoom-reset'].map((id) => { const r = document.getElementById(id).getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button')?.id === id; }));
    const sameCol = await pw.evaluate(() => { const h = document.querySelector('#flight-hud').getBoundingClientRect(); const l = document.querySelector('#legend').getBoundingClientRect();
      return Math.abs(h.left - l.left) < 1 && Math.abs(h.width - l.width) < 1 ? '' : `${h.left}+${h.width} vs ${l.left}+${l.width}`; });
    const oneLine = await pw.$$eval('#flight-hud .fh-title, #flight-hud .fh-stats b', (els) => els.every((el) => el.getClientRects().length === 1
      && el.getBoundingClientRect().right <= document.querySelector('#flight-hud').getBoundingClientRect().right + 0.5));
    // drag the bar by its grip, reload: it stays there; the dock button puts it back into the toolbar
    const grip = await box('.wxb-grip');
    await pw.mouse.move(grip.x + grip.w / 2, grip.y + grip.h / 2);
    await pw.mouse.down();
    await pw.mouse.move(400, 1500, { steps: 8 });
    await pw.mouse.up();
    const dragged = await box('[data-testid="weather-bar"]');
    await pw.reload({ waitUntil: 'load' });
    await pw.waitForSelector('[data-testid="weather-bar"]:not([hidden]) [data-day]', { timeout: 30000 });
    const kept = await box('[data-testid="weather-bar"]');
    await pw.click('[data-testid="weather-bar-dock"]', { timeout: 5000 }).catch((e) => { throw new Error(`dock click: ${e.message.split('\n').slice(0, 6).join(' | ')}`); });
    const docked = await pw.$eval('[data-testid="weather-bar"]', (el) => !!el.closest('.toolbar') && !el.classList.contains('is-floating'));
    await pw.click('[data-testid="menu-toggle"]');
    const menuState = async () => pw.$$eval('#phone-menu [data-proxy="routes-toggle"] .pm-state, #phone-menu [data-proxy="weather-toggle"] .pm-state', (els) => els.map((e) => e.textContent).join('/'));
    const before = await menuState();
    await pw.click('#phone-menu [data-proxy="routes-toggle"]');
    const after = await menuState();
    await pw.click('#phone-menu .pm-close');
    assert(before === 'On/On' && after === 'On/Off', `menu states weather/routes: ${before} → ${after}`);
    const off = await pw.evaluate(() => ({ hud: document.querySelector('#flight-hud').hidden, pressed: document.querySelector('[data-testid="routes-toggle"]').getAttribute('aria-pressed') }));
    await menuTap(pw, 'routes-toggle');
    await pw.evaluate(() => localStorage.removeItem('safetravel.wxbar.pos'));
    await ctx.close();
    assert(inToolbar && !bar.hidden && bar.vis === 'visible' && bar.r <= panel.x, `bar ${JSON.stringify(bar)} panel x ${panel.x}`);
    assert(routesInRow, 'weather / routes switches should be menu items, not toolbar buttons');
    assert(zoomHit.every(Boolean), `zoom buttons covered beside the open panel: ${zoomHit}`);
    assert(!sameCol, `route box and legend widths differ: ${sameCol}`);
    assert(hud.y >= board.b, `route box ${hud.y} over the board (bottom ${board.b})`);
    assert(oneLine, 'route box title or a figure wraps');
    assert(Math.abs(dragged.x - (400 - (grip.x + grip.w / 2 - bar.x))) < 12 && dragged.y > 1400, `dragged ${JSON.stringify(dragged)}`);
    assert(Math.abs(kept.x - dragged.x) < 2 && Math.abs(kept.y - dragged.y) < 2, `after reload ${JSON.stringify(kept)}`);
    assert(docked, 'dock button did not put the bar back');
    assert(off.hud && off.pressed === 'false', `routes off ${JSON.stringify(off)}`);
    assert(!errs.length, errs[0]);
    return `bar in toolbar (right edge ${Math.round(bar.r)} < panel ${Math.round(panel.x)}); dragged to ${Math.round(dragged.x)},${Math.round(dragged.y)} and back`;
  });

  await check('search ranking: a country beats a look-alike airport code, aliases work, a code in capitals still wins; m.html too', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
    const ps = await ctx.newPage();
    await ps.goto(new URL('?lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await ps.waitForSelector('#search-input');
    await ps.focus('#search-input');
    await ps.waitForFunction(() => window.__safetravel, null, { timeout: 30000 });
    await ps.waitForTimeout(1500); // the place index loads on first focus
    const first = async (q) => { await ps.fill('#search-input', q); await ps.waitForTimeout(200); return ps.$eval('#search [role="option"]', (li) => `${li.dataset.iso}${li.classList.contains('opt-place') ? '*' : ''}`).catch(() => 'none'); };
    const got = {};
    for (const q of ['jap', 'JAP', 'usa', 'uk', 'uae', 'england', 'ind', 'can', 'tur', 'korea', '南韓', 'NRT', 'nrt', '東京']) got[q] = await first(q);
    await ps.fill('#search-input', 'jap');
    await ps.press('#search-input', 'Enter');
    const opened = await ps.evaluate(() => location.hash);
    await ps.goto(new URL('m.html?role=public', BASE_URL).href, { waitUntil: 'load' });
    await ps.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    await ps.focus('#m-q');
    await ps.waitForTimeout(1500);
    const mfirst = async (q) => { await ps.fill('#m-q', q); await ps.waitForTimeout(250); return ps.$eval('#m-results li', (li) => li.dataset.iso).catch(() => 'none'); };
    const m = { jap: await mfirst('jap'), usa: await mfirst('usa'), uk: await mfirst('uk') };
    await ctx.close();
    const want = { jap: 'JP', JAP: 'CR*', usa: 'US', uk: 'GB', uae: 'AE', england: 'GB', can: 'CA', tur: 'TR', korea: 'KR', 南韓: 'KR', NRT: 'JP*', nrt: 'JP*', 東京: 'JP*' };
    for (const [q, w] of Object.entries(want)) assert(got[q] === w, `"${q}" → ${got[q]}, expected ${w}`);
    assert(['IN', 'ID'].includes(got.ind), `"ind" → ${got.ind}`);
    assert(opened === '#/country/JP', `Enter on "jap" opened ${opened}`);
    assert(m.jap === 'JP' && m.usa === 'US' && m.uk === 'GB', `m.html ${JSON.stringify(m)}`);
    return Object.entries(got).map(([q, r]) => `${q}→${r}`).join(' ');
  });

  await check('auto-open tour keeps a hand-opened country: no swap while it is held, the bar says why, "next" moves on', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    const pt = await ctx.newPage();
    await pt.addInitScript(() => { try { localStorage.setItem('safetravel.spotlightAutoOpen', 'on'); } catch (e) { /* ignore */ } });
    await pt.goto(new URL('?lang=zh&full=1', BASE_URL).href, { waitUntil: 'load' });
    await pt.waitForFunction(() => window.__safetravel?.spotlight, null, { timeout: 40000 });
    await pt.evaluate(() => window.__safetravel.openCountry('JP'));
    // jump the clock 40 s: two tour cycles' worth, still inside the 75 s hold
    await pt.evaluate(() => { const real = Date.now.bind(Date); const t0 = real(); Date.now = () => real() + 40000 + 0 * t0; });
    await pt.waitForTimeout(2500);
    const held = await pt.evaluate(() => ({ hash: location.hash, label: document.querySelector('.panel-autobar .pa-label').textContent.trim(), bar: !document.querySelector('.panel-autobar').hidden }));
    // past the hold: the tour takes over again
    await pt.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 80000; });
    await pt.waitForFunction(() => location.hash !== '#/country/JP', null, { timeout: 30000 }).catch(() => {});
    const after = await pt.evaluate(() => location.hash);
    await ctx.close();
    assert(held.hash === '#/country/JP' && held.bar && /無操作後繼續輪播/.test(held.label), `held ${JSON.stringify(held)}`);
    assert(after !== '#/country/JP' && after.startsWith('#/country/'), `after the hold: ${after}`);
    return `held on JP (“${held.label}”), then ${after}`;
  });

  await check('phone map: Back closes the country panel instead of leaving; the quick-check promo leaves when the panel opens', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const ph = await ctx.newPage();
    await ph.goto(new URL('help.html', BASE_URL).href, { waitUntil: 'load' }); // a previous page to fall back to
    await ph.goto(new URL('?lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await ph.waitForFunction(() => window.__safetravel, null, { timeout: 30000 });
    await ph.waitForSelector('[data-testid="m-promo"]', { timeout: 10000 });
    await ph.evaluate(() => window.__safetravel.openCountry('JP'));
    await ph.waitForTimeout(500);
    const opened = await ph.evaluate(() => ({ hash: location.hash, promo: !!document.querySelector('[data-testid="m-promo"]'), panel: document.body.classList.contains('panel-open') }));
    await ph.goBack();
    await ph.waitForTimeout(600);
    const back = await ph.evaluate(() => ({ path: location.pathname.split('/').pop(), hash: location.hash, panel: document.body.classList.contains('panel-open') }));
    // closing by hand leaves no extra history entry: one more Back leaves the map for the page before it
    await ph.evaluate(() => window.__safetravel.openCountry('TH'));
    await ph.waitForTimeout(300);
    await ph.evaluate(() => window.__safetravel.closePanel());
    await ph.waitForTimeout(600);
    await ph.goBack();
    await ph.waitForTimeout(600);
    const left = await ph.evaluate(() => location.pathname.split('/').pop());
    await ctx.close();
    assert(opened.hash === '#/country/JP' && opened.panel && !opened.promo, `open ${JSON.stringify(opened)}`);
    assert(back.path !== 'help.html' && back.hash === '' && !back.panel, `Back ${JSON.stringify(back)}`);
    assert(left === 'help.html', `after open + close + Back: ${left}`);
    return 'Back closes the panel and stays on the map; promo gone once the panel opened';
  });

  await check('touch screens wider than a phone: captions under header icons, finger-sized controls, nothing overlaps (portrait kiosk, tablet)', async () => {
    const out = [];
    for (const [w, h, q] of [[1080, 1920, '?lang=zh&osk=1&arr=TPE&wx=1#/country/JP'], [820, 1180, '?lang=en']]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h }, hasTouch: true });
      const pt = await ctx.newPage();
      await pt.goto(new URL(q, BASE_URL).href, { waitUntil: 'load' });
      await pt.waitForFunction(() => window.__safetravel && document.querySelectorAll('g.dest').length > 0, null, { timeout: 40000 });
      await pt.waitForTimeout(2500);
      const r = await pt.evaluate(() => {
        const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]'); };
        const R = (sel) => { const el = document.querySelector(sel); return el && vis(el) ? el.getBoundingClientRect() : null; };
        const ov = (a, b) => a && b && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        const small = [...document.querySelectorAll('.hud .toggles > .btn-icon, .zoom-ctrl .btn-icon, .seg-btn, .wx-toggle, .arr-actions .btn-icon, .arr-controls select, .arr-q, .pj, .panel-close, .wxb-day, .wxb-play, .lg-min')]
          .filter(vis).map((el) => ({ n: String(el.dataset.testid || el.className).slice(0, 24), h: Math.round(el.getBoundingClientRect().height) })).filter((x) => x.h < 40);
        const captions = [...document.querySelectorAll('.hud .toggles > .arr-toggle > span, .hud .toggles > .trip-link > span, .hud .toggles > .m-link > span, .hud .toggles > .menu-toggle > span')].filter(vis).map((x) => x.textContent.trim());
        const overlaps = [['#legend', '#flight-hud'], ['#flight-hud', '#arrivals'], ['#arrivals', '#panel'], ['.zoom-ctrl', '#arrivals'], ['.zoom-ctrl', '#panel'], ['#legend', '#spotlight'], ['.zoom-ctrl', '#search']].filter(([a, c]) => ov(R(a), R(c))).map((x) => x.join('×'));
        return { coarse: matchMedia('(pointer: coarse)').matches, small, captions, overlaps, overflowX: document.documentElement.scrollWidth - innerWidth };
      });
      await ctx.close();
      assert(r.coarse, `${w}px: the test browser does not report a coarse pointer`);
      assert(!r.small.length, `${w}px: small targets ${JSON.stringify(r.small)}`);
      assert(r.captions.length === 4, `${w}px: header captions ${JSON.stringify(r.captions)}`);
      assert(!r.overlaps.length && r.overflowX <= 0, `${w}px: overlaps ${r.overlaps} overflow ${r.overflowX}`);
      out.push(`${w}px: ${r.captions.join('/')}`);
    }
    return out.join('; ');
  });

  await check('details: map is one tab stop with arrow keys, menu traps Tab, whole tiles beside the panel, empty board shrinks and can widen, short phone title', async () => {
    const browser = page.context().browser();
    // keyboard on a desktop screen
    let ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let pd = await ctx.newPage();
    await pd.goto(new URL('?lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await pd.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    const stops = await pd.$$eval('path.country[tabindex="0"]', (ps) => ps.map((x) => x.dataset.iso));
    await pd.focus(`path.country[tabindex="0"]`);
    await pd.keyboard.press('ArrowRight');
    const moved = await pd.evaluate(() => ({ iso: document.activeElement?.dataset?.iso, stops: document.querySelectorAll('path.country[tabindex="0"]').length }));
    await pd.keyboard.press('Enter');
    const opened = await pd.evaluate(() => location.hash);
    await pd.evaluate(() => window.__safetravel.closePanel());
    await pd.click('[data-testid="menu-toggle"]');
    for (let i = 0; i < 40; i++) await pd.keyboard.press('Tab');
    const trapped = await pd.evaluate(() => !!document.activeElement.closest('#phone-menu'));
    await ctx.close();
    // portrait wall: tiles beside the open panel, empty board
    ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 } });
    pd = await ctx.newPage();
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const doc = { generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) }, refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 1, checkpoints: [] } },
      flights: [{ id: 'x', airport: 'TPE', flight: 'BR 1', airline: 'BR', codeshares: [], from: 'NRT', from_zh: '東京成田', from_en: 'Narita', country: 'JP', lat: 35.7, lon: 140.4, terminal: '2', gate: 'C1', checkpoint: 'C', apron: '',
        scheduled: iso(200), estimated: iso(200), actual: null, status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' }] }; // only one flight, 200 min ahead: outside ±60
    await pd.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pd.goto(new URL('?lang=zh&arr=TPE#/country/JP', BASE_URL).href, { waitUntil: 'load' });
    await pd.waitForSelector('[data-testid="arrivals-widen"]', { timeout: 30000 });
    await pd.waitForTimeout(600);
    const port = await pd.evaluate(() => {
      const panel = document.querySelector('#panel').getBoundingClientRect();
      const tiles = [...document.querySelectorAll('#stat-tiles .tile')].map((x) => x.getBoundingClientRect()).filter((r) => r.top < panel.top + 80);
      return { cut: tiles.filter((r) => r.right > panel.left - 1 && r.left < panel.right).length, shown: tiles.length, boardH: Math.round(document.querySelector('#arrivals').getBoundingClientRect().height) };
    });
    await pd.click('[data-testid="arrivals-widen"]');
    await pd.waitForSelector('#arrivals .arr-hit', { timeout: 5000 });
    const widened = await pd.evaluate(() => ({ rows: document.querySelectorAll('#arrivals .arr-hit').length, win: document.querySelector('#arrivals .arr-win')?.value, empty: document.querySelector('#arrivals').classList.contains('is-empty') }));
    await ctx.close();
    // phone title
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    pd = await ctx.newPage();
    await pd.goto(new URL('?lang=en', BASE_URL).href, { waitUntil: 'load' });
    await pd.waitForSelector('.brand h1');
    const title = await pd.$eval('.brand h1', (h) => ({ text: h.innerText.trim(), cut: h.scrollWidth > h.clientWidth + 1 }));
    await ctx.close();
    assert(stops.length === 1 && moved.stops === 1 && moved.iso && moved.iso !== stops[0], `tab stops ${stops.length} → ${JSON.stringify(moved)}`);
    assert(opened === `#/country/${moved.iso}`, `Enter opened ${opened}`);
    assert(trapped, 'Tab left the open menu');
    assert(port.cut === 0 && port.shown >= 3, `tiles beside the panel ${JSON.stringify(port)}`);
    assert(port.boardH < 400, `empty board is ${port.boardH}px tall`);
    assert(widened.rows === 1 && !widened.empty, `after widening ${JSON.stringify(widened)}`);
    assert(title.text === 'Health Radar' && !title.cut, `phone title ${JSON.stringify(title)}`);
    return `1 tab stop (${stops[0]} → ${moved.iso}); menu keeps focus; ${port.shown} whole tiles; empty board ${port.boardH}px → widened; phone title “${title.text}”`;
  });

  await check('kiosk stays on the site: external links, downloads and print show a notice; help / poster pages get the reset; normal visitors unaffected', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort()); // never leave the test host
    const pk = await ctx.newPage();
    const errs = [];
    pk.on('pageerror', (e) => errs.push(e.message));
    let downloads = 0;
    pk.on('download', () => { downloads += 1; });
    const note = () => pk.$eval('[data-testid="kiosk-ext"]', (n) => (n.hidden ? '' : n.textContent)).catch(() => '');
    // 1) map page in kiosk mode: an external footer link does nothing but explain itself
    await pk.goto(new URL('?osk=1&lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="kiosk-reset"]', { timeout: 15000 });
    await pk.click('.foot a[href^="https://www.cdc.gov.tw"]');
    await pk.waitForTimeout(400);
    const ext = { pages: ctx.pages().length, url: pk.url(), note: await note() };
    // 2) the help link stays in this tab, and the help page has the reset button and the same guard
    await pk.click('[data-testid="footer-help-link"]');
    await pk.waitForURL(/help\.html/, { timeout: 10000 });
    await pk.waitForSelector('[data-testid="kiosk-reset"]', { timeout: 10000 });
    await pk.click('a[href^="https://tdx.transportdata.tw"]');
    await pk.waitForTimeout(400);
    const help = { pages: ctx.pages().length, url: pk.url(), note: await note() };
    // 3) trip page: CSV export, print and a clinic's phone / website link
    // the CSV button sits on the "all destinations" tab (trip-views.js), so open that tab first
    await pk.goto(new URL('trip.html?view=all#JP', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="export-csv"]', { timeout: 20000 });
    await pk.click('[data-testid="export-csv"]');
    await pk.waitForTimeout(500);
    const csv = { downloads, note: await note() };
    const printed = await pk.evaluate(() => { let n = 0; const real = Window.prototype.print; Window.prototype.print = () => { n += 1; }; window.print(); Window.prototype.print = real; return n; });
    const tel = await pk.evaluate(() => { const a = document.querySelector('a[href^="tel:"]'); if (!a) return 'none'; const ev = new MouseEvent('click', { bubbles: true, cancelable: true }); a.dispatchEvent(ev); return ev.defaultPrevented; });
    // 4) poster page: reset button present
    await pk.goto(new URL('slide.html', BASE_URL).href, { waitUntil: 'load' });
    const slideReset = await pk.waitForSelector('[data-testid="kiosk-reset"]', { timeout: 10000 }).then(() => true, () => false);
    await ctx.close();
    // 5) ?reset=N alone guards too; a normal visitor's link still opens a new tab
    const ctx2 = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
    await ctx2.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort());
    const pr = await ctx2.newPage();
    await pr.goto(new URL('?reset=5', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('.foot a[href^="https://www.cdc.gov.tw"]');
    await pr.waitForTimeout(500);
    await pr.click('.foot a[href^="https://www.cdc.gov.tw"]');
    await pr.waitForTimeout(400);
    const resetOnly = { pages: ctx2.pages().length, note: await pr.$eval('[data-testid="kiosk-ext"]', (n) => (n.hidden ? '' : n.textContent)).catch(() => '') };
    await ctx2.close();
    const ctx3 = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
    await ctx3.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort());
    const pn = await ctx3.newPage();
    await pn.goto(BASE_URL, { waitUntil: 'load' });
    await pn.waitForSelector('.foot a[href^="https://www.cdc.gov.tw"]');
    await pn.waitForTimeout(500);
    const [popup] = await Promise.all([pn.waitForEvent('popup', { timeout: 5000 }).catch(() => null), pn.click('.foot a[href^="https://www.cdc.gov.tw"]')]);
    const normal = { popup: !!popup, guard: await pn.$('[data-testid="kiosk-ext"]') !== null };
    await ctx3.close();
    assert(ext.pages === 1 && /[?&]osk=1/.test(ext.url) && /展示機無法開啟外部網站/.test(ext.note) && ext.note.includes('www.cdc.gov.tw'), `external link ${JSON.stringify(ext)}`);
    assert(help.pages === 1 && /help\.html/.test(help.url) && /展示機無法開啟外部網站/.test(help.note), `help page ${JSON.stringify(help)}`);
    assert(csv.downloads === 0 && /無法下載或列印/.test(csv.note), `csv ${JSON.stringify(csv)}`);
    assert(printed === 0, 'window.print still reaches the browser');
    assert(tel === 'none' || tel === true, `tel link not blocked (${tel})`);
    assert(slideReset, 'no reset button on slide.html');
    assert(resetOnly.pages === 1 && /展示機無法開啟外部網站/.test(resetOnly.note), `?reset=5 ${JSON.stringify(resetOnly)}`);
    assert(normal.popup && !normal.guard, `normal visitor ${JSON.stringify(normal)}`);
    assert(!errs.length, errs[0]);
    return `blocked: ${ext.note}; help and posters have ↻; CSV / print / tel blocked; ?reset alone guards; normal visitor opens a new tab`;
  });

  await check('kiosk keyboard (?osk=1): ABC first on the Chinese page; 注音 kept while the visitor types, ABC again for the next one', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    const pk = await ctx.newPage();
    const errs = [];
    pk.on('pageerror', (e) => errs.push(e.message));
    await pk.goto(new URL('?osk=1&lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="osk"]', { state: 'attached', timeout: 15000 });
    const kb = () => pk.$eval('[data-testid="osk"]', (r) => ({ shown: !r.hidden, mode: r.querySelector('.osk-keys')?.classList.contains('osk-zh') ? 'zh' : 'en',
      modeKey: r.querySelector('.osk-mode')?.textContent.trim(),
      fontRatio: (() => { const k = r.querySelector('.osk-keys .osk-key:not(.osk-fn)'); return k ? +(parseFloat(getComputedStyle(k).fontSize) / k.offsetHeight).toFixed(2) : 0; })() }));
    await pk.focus('#search-input');
    const first = await kb();
    await pk.click('[data-testid="osk"] .osk-mode');
    const zh = await kb();
    await pk.evaluate(() => document.activeElement.blur());
    await pk.waitForFunction(() => document.querySelector('[data-testid="osk"]').hidden);
    await pk.focus('#search-input');
    const same = await kb(); // the same visitor: Zhuyin kept
    await pk.evaluate(() => document.activeElement.blur());
    await pk.waitForFunction(() => document.querySelector('[data-testid="osk"]').hidden);
    await pk.evaluate(() => { const real = Date.now; Date.now = () => real() + 3 * 60 * 1000; }); // 3 minutes later
    await pk.focus('#search-input');
    const next = await kb();
    await ctx.close();
    assert(first.shown && first.mode === 'en' && first.modeKey === '注音', `first ${JSON.stringify(first)}`);
    assert(first.fontRatio >= 0.5, `key glyphs too small: ${first.fontRatio} of the key height`);
    assert(zh.mode === 'zh' && same.mode === 'zh', `switch ${JSON.stringify(zh)} / ${JSON.stringify(same)}`);
    assert(next.mode === 'en', `next visitor ${JSON.stringify(next)}`);
    assert(!errs.length, errs[0]);
    return 'ABC → 注音 → kept → ABC after 3 idle minutes';
  });

  await check('kiosk power-saving motion: on by default with ?osk=1 / ?reset=, no decorative loop left, lights still run on a 15 fps clock, the board glides in even 1 px steps; ?fx=full and normal visitors keep every effect', async () => {
    const ctxF = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const look = async (search) => {
      const pf = await ctxF.newPage(); // a new tab = a new browser session
      const u = new URL(BASE_URL);
      u.search = search;
      await pf.addInitScript(() => { // frames the page asks for
        const raf = window.requestAnimationFrame.bind(window);
        window.__asked = new Set();
        window.requestAnimationFrame = (f) => raf((ts) => { window.__asked.add(ts); f(ts); });
      });
      await pf.goto(u.href, { waitUntil: 'load' });
      await pf.waitForFunction(() => window.__safetravel?.state?.fpsMode && document.querySelector('.fx-homeglow'), null, { timeout: 30000 });
      await pf.waitForTimeout(1500);
      const r = await pf.evaluate(async () => {
        const st = window.__safetravel.state;
        const f0 = st.frames;
        const t0 = performance.now();
        const a0 = window.__asked.size;
        let moving = 0; // samples with a CSS transition running (the progress bars once kept 60 fps going)
        for (let i = 0; i < 20; i++) {
          await new Promise((res) => { setTimeout(res, 100); });
          if (document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running')) moving++;
        }
        return { asked: Math.round((window.__asked.size - a0) * 1000 / (performance.now() - t0)), moving, fx: document.documentElement.dataset.fx || '', mode: st.fpsMode, fps: Math.round((st.frames - f0) * 1000 / (performance.now() - t0)),
          loops: document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getTiming().iterations === Infinity)
            .map((a) => `${a.animationName}:${a.effect.target.getAttribute('class')}`) };
      });
      await pf.close();
      return r;
    };
    const kiosk = await look('?osk=1&reset=5&arr=TPE-ABCD');
    const resetOnly = await look('?reset=5&watch=urumqi');
    // auto-scroll of the board: whole pixels, one a step two screen frames apart. A busy test machine drops frames and
    // the board then catches up with a larger step, so only steps that came in time (under 40 ms) have to be 1 px
    const pg = await ctxF.newPage();
    const ug = new URL(BASE_URL);
    ug.search = '?osk=1&reset=5&arr=TPE-ABCD&win=all';
    await pg.addInitScript(() => { // every step at the moment the page makes it, with the time of its frame
      window.__steps = [];
      const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      Object.defineProperty(Element.prototype, 'scrollTop', {
        configurable: true,
        get() { return d.get.call(this); },
        set(v) { const a = d.get.call(this); d.set.call(this, v); const z = d.get.call(this); if (z !== a && this.closest('#arrivals')) window.__steps.push([z - a, document.timeline.currentTime]); },
      });
    });
    await pg.goto(ug.href, { waitUntil: 'load' });
    await pg.waitForFunction(() => window.__steps.length > 5, null, { timeout: 25000 }).catch(() => {});
    const glide = await pg.evaluate(async () => {
      window.__steps.length = 0;
      await new Promise((r) => { setTimeout(r, 2500); });
      const all = window.__steps.map(([d, ts], i, a) => [d, i ? ts - a[i - 1][1] : Infinity]);
      const inTime = all.filter(([, gap]) => gap < 40);
      return { n: inTime.length, one: inTime.filter(([d]) => d === 1).length, all: all.length, whole: all.every(([d]) => Number.isInteger(d)), px: all.reduce((x, [d]) => x + d, 0) };
    });
    await pg.close();
    assert(glide.n >= 10 && glide.whole && glide.one >= glide.n * 0.95 && glide.px >= 45 && glide.px <= 95, `board glide ${JSON.stringify(glide)}`);
    const full = await look('?osk=1&fx=full');
    const plain = await look('');
    await ctxF.close();
    for (const k of [kiosk, resetOnly]) assert(k.fx === 'low' && k.mode === 15 && k.fps >= 5 && k.fps <= 20 && k.asked <= 36 && k.moving <= 8 && !k.loops.length, `kiosk ${JSON.stringify(k)}`);
    for (const k of [full, plain]) assert(k.fx === '' && k.mode >= 30 && k.loops.length > 3, `full ${JSON.stringify(k)}`);
    return `kiosk ${kiosk.fps} fps, ${kiosk.asked} frames/s asked for (normal page ${plain.asked}), board ${glide.one}/${glide.n} steps of 1 px, no loops; ?fx=full and normal: ${full.loops.length} / ${plain.loops.length} loops`;
  });

  await check('a computer that cannot keep up: the effects stop by themselves (not on a slow screen served in time, not with ?fx=full) and the panel glides on without double steps', async () => {
    const ctxW = await browser.newContext({ viewport: { width: 1707, height: 878 }, deviceScaleFactor: 2.25 });
    // frames handed out on a made-up screen: `gaps` ms apart, in turn
    const open = async (search, gaps) => {
      const pw = await ctxW.newPage();
      await pw.addInitScript((g) => {
        localStorage.setItem('safetravel.spotlightAutoOpen', 'on');
        const q = new Map();
        let id = 0;
        let i = 0;
        let ts = performance.now();
        window.requestAnimationFrame = (f) => { q.set(++id, f); return id; };
        window.cancelAnimationFrame = (n) => q.delete(n);
        const next = () => {
          ts += g[i++ % g.length];
          setTimeout(() => { const l = [...q.values()]; q.clear(); for (const f of l) { try { f(ts); } catch (e) { setTimeout(() => { throw e; }); } } next(); }, Math.max(0, ts - performance.now()));
        };
        next();
        window.__steps = [];
        const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        Object.defineProperty(Element.prototype, 'scrollTop', {
          configurable: true,
          get() { return d.get.call(this); },
          set(v) { const a = d.get.call(this); d.set.call(this, v); if (this.closest('#panel')) window.__steps.push([ts, d.get.call(this) - a]); },
        });
      }, gaps);
      const u = new URL(BASE_URL);
      u.search = search;
      await pw.goto(u.href, { waitUntil: 'load' });
      await pw.waitForFunction(() => window.__safetravel?.spotlight && window.__safetravel.fxWatch && window.__safetravel.state.epidemicsStatus === 'ready', null, { timeout: 45000 });
      await pw.evaluate(() => window.__safetravel.spotlight.next('CN'));
      return pw;
    };
    const look = (pw) => pw.evaluate(() => ({ fx: document.documentElement.dataset.fx || '', watch: { ...window.__safetravel.fxWatch },
      loops: document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getTiming().iterations === Infinity).length }));
    const slow = await open('', [130, 120, 140]); // the pace seen in a recording of a 4K screen
    const early = await look(slow);
    const wide = await open('?fx=full', [130, 120, 140]);
    const even = await open('', [250 / 6]); // 24 Hz, but in time: slow enough for a test machine to keep
    await slow.waitForFunction(() => document.documentElement.dataset.fx === 'low', null, { timeout: 45000 }).catch(() => {});
    const after = await look(slow);
    const full = await look(wide);
    // the glide on the slow screen: every step near the 30 px/s of its own frame gap
    const steps = await wide.evaluate(async () => { window.__steps.length = 0; await new Promise((r) => { setTimeout(r, 6000); }); return window.__steps.slice(1).map(([ts, d], i) => d / (0.03 * (ts - window.__steps[i][0]))); });
    const inTime = await look(even);
    await ctxW.close();
    assert(early.fx === '' && early.loops > 3, `start ${JSON.stringify(early)}`);
    assert(after.fx === 'low' && after.watch.auto && !after.loops, `slow ${JSON.stringify(after)}`);
    assert(full.fx === '' && full.loops > 3, `?fx=full ${JSON.stringify(full)}`);
    assert(inTime.fx === '', `in time ${JSON.stringify(inTime)}`);
    assert(steps.length >= 20 && Math.max(...steps) < 1.38 && Math.min(...steps) > 0.62, `panel steps ${steps.map((x) => x.toFixed(2)).join(' ')}`);
    return `effects off after ${after.watch.behind} late windows; ${steps.length} panel steps between ${Math.min(...steps).toFixed(2)} and ${Math.max(...steps).toFixed(2)} of an even one`;
  });

  await check('kiosk reset (?osk=1): two taps restore the start page and the stored settings', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    const home = new URL(BASE_URL);
    home.search = '?osk=1&lang=en&text=m';
    await pr.goto(home.href, { waitUntil: 'load' });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await pr.waitForSelector('[data-testid="kiosk-reset"]', { timeout: 10000 });
    const before = await pr.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('safetravel.') && k !== 'safetravel.osk').map((k) => [k, localStorage.getItem(k)])));
    // a visitor changes things and wanders off to another page
    await pr.evaluate(() => {
      localStorage.setItem('safetravel.layer', 'mofa');
      localStorage.setItem('safetravel.panel.pos', '{"landscape":{"x":40,"y":40,"w":500,"h":500}}');
      localStorage.setItem('safetravel.textSize', 'xl');
    });
    await pr.goto(new URL('trip.html', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="kiosk-reset"]', { timeout: 10000 });
    await pr.click('[data-testid="kiosk-reset"]');
    const armed = await pr.$eval('[data-testid="kiosk-reset"]', (b) => b.classList.contains('armed') && b.textContent.trim());
    if (!armed) throw new Error('first tap did not arm the button');
    await Promise.all([pr.waitForNavigation({ timeout: 15000 }), pr.click('[data-testid="kiosk-reset"]')]);
    const after = await pr.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('safetravel.') && k !== 'safetravel.osk').map((k) => [k, localStorage.getItem(k)])));
    const url = pr.url();
    await ctx.close();
    if (url !== home.href) throw new Error(`back at ${url}, expected ${home.href}`);
    for (const k of ['safetravel.layer', 'safetravel.panel.pos', 'safetravel.textSize']) {
      if (after[k] !== before[k]) throw new Error(`${k} = ${after[k]} (start: ${before[k]})`);
    }
    if (errs.length) throw new Error(errs[0]);
    return `armed: “${armed}”; back at the start page, settings restored`;
  });

  await check('?reset=N: idle auto-reset only after use, with a cancellable notice; untouched screens never reload', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pr = await ctx.newPage();
    let loads = 0;
    pr.on('load', () => { loads += 1; });
    const home = new URL(BASE_URL);
    home.search = '?reset=0.15&lang=en'; // 9 s idle, notice 4.5 s before
    await pr.goto(home.href, { waitUntil: 'load' });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await pr.waitForTimeout(12000); // untouched: no notice, no reload
    if (loads !== 1) throw new Error(`untouched screen reloaded (${loads} loads)`);
    // a visitor uses it and changes a setting
    await pr.evaluate(() => localStorage.setItem('safetravel.textSize', 'xl'));
    await pr.mouse.click(640, 700);
    await pr.waitForSelector('[data-testid="kiosk-idle"]:not([hidden])', { timeout: 12000 });
    const note = await pr.textContent('[data-testid="kiosk-idle"]');
    await pr.mouse.click(640, 700); // cancels
    await pr.waitForSelector('[data-testid="kiosk-idle"][hidden]', { state: 'attached', timeout: 2000 });
    await pr.waitForEvent('load', { timeout: 20000 }); // next idle period ends in a reset
    const size = await pr.evaluate(() => localStorage.getItem('safetravel.textSize'));
    const url = pr.url();
    await ctx.close();
    if (size === 'xl') throw new Error('setting not restored');
    if (url !== home.href) throw new Error(`reset to ${url}`);
    return `notice “${note.trim()}”; cancelled by a touch; reset after the next idle period`;
  });

  await check('search finds airports and cities (NRT, 成田, 曼谷 → BKK) and opens their country', async () => {
    const pr = await context.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.goto(BASE_URL, { waitUntil: 'load' });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    const opts = async (q) => {
      await pr.fill('[data-testid="search"]', q);
      await pr.waitForFunction(() => document.querySelectorAll('#search-list .opt-place').length > 0, null, { timeout: 8000 }).catch(() => {});
      return pr.$$eval('#search-list li[role="option"]', (ls) => ls.map((l) => l.textContent.replace(/\s+/g, ' ').trim()));
    };
    const nrt = await opts('nrt');
    const narita = await opts('成田');
    const bangkok = await opts('曼谷');
    await pr.fill('[data-testid="search"]', 'NRT');
    await pr.waitForTimeout(200);
    await pr.keyboard.press('Enter');
    await pr.waitForFunction(() => location.hash === '#/country/JP', null, { timeout: 5000 });
    await pr.close();
    assert(nrt[0]?.includes('NRT') && /日本|Japan/.test(nrt[0] || ''), `nrt → ${nrt[0]}`);
    assert(narita.some((o) => o.includes('NRT')), `成田 → ${narita.join(' | ')}`);
    assert(bangkok.some((o) => o.includes('BKK')) && bangkok.some((o) => o.includes('DMK')), `曼谷 → ${bangkok.join(' | ')}`);
    assert(!errs.length, errs[0]);
    return `nrt → ${nrt[0]}; 曼谷 → BKK, DMK; Enter opens #/country/JP`;
  });

  await check('text size: 特大 by default on desktop, the button cycles and is remembered, ?text= overrides, layout holds', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1600, height: 900 } });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    const state = () => pr.evaluate(() => {
      const r = (s) => document.querySelector(s)?.getBoundingClientRect();
      const tiles = r('#stat-tiles'); const tb = r('.toolbar'); const top = r('.hud-top'); const panel = r('#panel');
      return {
        ts: document.documentElement.dataset.ts, fs: parseFloat(getComputedStyle(document.body).fontSize),
        stored: localStorage.getItem('safetravel.textSize'), label: document.querySelector('[data-testid="textsize-toggle"]').getAttribute('aria-label'),
        toolbarBelowTiles: tb.top >= tiles.bottom - 4, panelBelowHeader: !panel || panel.height === 0 || panel.top >= top.bottom,
        scrollX: document.documentElement.scrollWidth - innerWidth,
      };
    });
    await pr.goto(`${BASE_URL}#/country/JP`, { waitUntil: 'load' });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await pr.waitForTimeout(800);
    const d = await state();
    const seen = [d.ts];
    const xl = d; // the default is the largest size: check the layout there, then cycle round
    for (let i = 0; i < 4; i++) { await pr.click('[data-testid="textsize-toggle"]'); await pr.waitForTimeout(400); seen.push((await state()).ts); }
    const after = await state();
    await pr.reload({ waitUntil: 'load' });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    const kept = await state();
    await pr.goto(`${BASE_URL}?text=s`, { waitUntil: 'load' });
    const q = await state();
    await ctx.close();
    assert(d.ts === 'xl' && Math.abs(d.fs - 14 * 1.4) < 0.1 && d.stored === null, `default ${JSON.stringify(d)}`);
    assert(seen.join('') === 'xlsmlxl' && after.stored === 'xl', `cycle ${seen} ${JSON.stringify(after)}`);
    assert(xl.toolbarBelowTiles && xl.panelBelowHeader && xl.scrollX === 0, `layout at xl ${JSON.stringify(xl)}`);
    assert(kept.ts === 'xl' && q.ts === 's' && q.stored === 'xl', `reload ${kept.ts}, ?text=s ${q.ts} (stored ${q.stored})`);
    assert(/特大|XL/.test(xl.label), `label ${xl.label}`);
    assert(!errs.length, errs[0]);
    return `default xl (body ${d.fs}px), cycles s → m → l → xl, kept after reload, ?text=s overrides`;
  });

  await check('arrivals board: flight search (JK202, jk-202, JK0202, codeshare BR2101) across checkpoints and a wider window', async () => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, flight, cs, cp, min, from = 'NRT', zh = '東京成田') => ({
      id, airport: 'TPE', flight, airline: flight.slice(0, 2), codeshares: cs, from, from_zh: zh, from_en: zh, country: 'JP', lat: 35.76, lon: 140.39,
      terminal: cp === 'A' || cp === 'B' ? '1' : '2', gate: `${cp}5`, checkpoint: cp, apron: '', carousel: '03',
      scheduled: iso(min), estimated: iso(min), actual: null, status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321',
    });
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: { month: '2026-11', calls_month: 1, cap_month: 4200, day: '2026-11-04', calls_day: 1 },
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 3, checkpoints: [{ id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }] } },
      flights: [fl('a', 'CI 101', ['BR 2101'], 'A', 10), fl('c', 'JK 202', [], 'C', 30, 'ICN', '首爾仁川'), fl('old', 'CI 777', [], 'A', -90)],
    };
    const pr = await context.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pr.goto(`${BASE_URL}?arr=TPE-A`, { waitUntil: 'load' });
    await pr.waitForFunction(() => document.querySelectorAll('#arrivals .arr-row').length > 0, null, { timeout: 30000 });
    const rows = () => pr.$$eval('#arrivals .arr-row .arr-flight', (ls) => ls.map((l) => l.textContent.trim()));
    const base = await rows();
    const res = {};
    for (const q of ['JK202', 'jk-202', 'JK0202', 'jk 2', 'BR2101', '首爾', 'CI 777', 'ZZ9']) {
      await pr.fill('[data-testid="arrivals-search"]', q);
      await pr.waitForTimeout(150);
      res[q] = await rows();
    }
    await pr.press('[data-testid="arrivals-search"]', 'Escape');
    await pr.waitForTimeout(150);
    const after = await rows();
    // several checkpoints at once (A + C), then back to all
    await pr.click('[data-testid="arrivals-cp"]');
    await pr.click('#arrivals .arr-cp-opt[data-cp="C"]');
    const ac = (await rows()).sort();
    const cpLabel = (await pr.textContent('[data-testid="arrivals-cp"]')).replace(/\s+/g, '');
    await pr.click('#arrivals .arr-cp-opt[data-cp="ALL"]');
    const all = (await rows()).sort();
    await pr.keyboard.press('Escape');
    const status = await pr.evaluate(() => ({ kicker: document.querySelector('#arrivals .arr-kicker').textContent, quota: document.querySelector('[data-arr-quota]')?.textContent || '' }));
    const belt = await pr.$eval('#arrivals .arr-belt', (e) => e.textContent.replace(/\s+/g, ''));
    // the page above is English ("A, C"); in Chinese the checkpoints are joined with the ideographic comma
    await pr.goto(`${BASE_URL}?arr=TPE-AC&lang=zh`, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="arrivals-cp"]:not([hidden])', { timeout: 10000 });
    const cpLabelZh = (await pr.textContent('[data-testid="arrivals-cp"] b')).trim();
    await pr.close();
    assert(base.join() === 'CI 101', `checkpoint A without search: ${base}`);
    for (const q of ['JK202', 'jk-202', 'JK0202', 'jk 2', '首爾']) assert(res[q].join() === 'JK 202', `${q} → ${res[q]}`);
    assert(res.BR2101.join() === 'CI 101', `codeshare → ${res.BR2101}`);
    assert(res['CI 777'].join() === 'CI 777', `90 min ago, outside ±60 → ${res['CI 777']}`);
    assert(res.ZZ9.length === 0 && after.join() === 'CI 101', `none ${res.ZZ9}, after Esc ${after}`);
    assert(/03/.test(belt), `carousel ${belt}`);
    assert(ac.join() === 'CI 101,JK 202' && /A,C/.test(cpLabel), `A + C: ${ac} (${cpLabel})`);
    assert(cpLabelZh === 'A、C', `Chinese checkpoint label: ${cpLabelZh}`);
    assert(all.join() === 'CI 101,JK 202', `all checkpoints: ${all}`);
    assert(!/MIN|±/.test(status.kicker) && /API/.test(status.quota), `status ${JSON.stringify(status)}`);
    assert(!errs.length, errs[0]);
    return 'all formats find JK 202 (other checkpoint), codeshare and −90 min flights found, Esc restores';
  });

  await check('arrivals: a Taoyuan flight without a baggage carousel says so; other airports, cancelled flights and old files show none', async () => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, airport, carousel, over = {}) => ({
      id, airport, flight: `JX ${id}`, airline: 'JX', codeshares: [], from: 'CGK', from_zh: '雅加達', from_en: 'Jakarta', country: 'ID', lat: -6.13, lon: 106.66,
      terminal: '2', gate: 'D10', checkpoint: airport === 'TPE' ? 'D' : null, apron: '', ...(carousel === undefined ? {} : { carousel }), scheduled: iso(20), estimated: iso(20), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321-252', ...over,
    });
    const cps = [{ id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }];
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) }, refresh_minutes: { day: 10, night: 30 }, quota: {},
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 4, checkpoints: cps }, KHH: { name_zh: '高雄', name_en: 'Kaohsiung', lat: 22.57, lon: 120.35, flights: 1, checkpoints: [] } },
      flights: [fl('1', 'TPE', ''), fl('2', 'TPE', '05'), fl('3', 'TPE', '', { status: 'cancelled', status_zh: '取消', status_en: 'CANCELLED' }), fl('4', 'TPE', undefined), fl('5', 'KHH', '')],
    };
    const run = async (path, w, h, row, belt) => {
      const pr = await context.newPage();
      const errs = [];
      pr.on('pageerror', (e) => errs.push(e.message));
      await pr.setViewportSize({ width: w, height: h });
      await pr.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
      await pr.goto(`${BASE_URL}${path}`, { waitUntil: 'load' });
      await pr.waitForSelector(row, { timeout: 30000 });
      const out = await pr.$$eval(row, (ls, b) => Object.fromEntries(ls.map((l) => {
        const e = l.querySelector(b);
        const r = e?.getBoundingClientRect();
        const st = l.querySelector('.arr-st, .f-st').getBoundingClientRect();
        const cut = !!r && (r.right > l.getBoundingClientRect().right + 1 || (r.right > st.left + 1 && r.bottom > st.top + 1 && r.top < st.bottom - 1));
        return [(l.dataset.id || l.dataset.fid), e ? { text: e.innerText.replace(/\s+/g, ' ').trim(), tbd: e.classList.contains('is-tbd'), cut } : null];
      })), belt);
      await pr.close();
      assert(!errs.length, errs[0]);
      return out;
    };
    const B = ['.arr-row', '.arr-belt'];
    const F = ['#view-flights .f-row', '.f-belt'];
    const [zh, en, wideZh, wideEn, khh, mZh, mEn] = await Promise.all([
      run('?arr=TPE&lang=zh', 1440, 900, ...B), run('?arr=TPE&lang=en', 1440, 900, ...B),
      run('arrivals.html?arr=TPE&lang=zh', 1920, 1080, ...B), run('arrivals.html?arr=TPE&lang=en', 1920, 1080, ...B), run('arrivals.html?arr=KHH&lang=zh', 1280, 800, ...B),
      run('m.html?role=officer&lang=zh#/flights', 390, 844, ...F), run('m.html?role=officer&lang=en#/flights', 390, 844, ...F),
    ]);
    const s = JSON.stringify;
    for (const [k, r, word] of [['map zh', zh, '未公布'], ['map en', en, 'TBA'], ['board zh', wideZh, '未公布'], ['board en', wideEn, 'TBA'], ['quick zh', mZh, '未公布'], ['quick en', mEn, 'TBA']]) {
      assert(r['1']?.tbd && r['1'].text.endsWith(word) && !r['1'].cut, `${k}: blank carousel ${s(r)}`);
      assert(r['2'] && !r['2'].tbd && /05$/.test(r['2'].text) && !r['2'].cut, `${k}: carousel 05 ${s(r)}`);
      assert(!r['3'] && !r['4'], `${k}: cancelled / no field ${s(r)}`);
    }
    assert('5' in khh && khh['5'] === null, `Kaohsiung ${s(khh)}`);
    return `${zh['1'].text} | ${en['1'].text} | quick check ${mZh['1'].text}`;
  });

  await check('arrivals board: disease chips ordered L3 → L2 → L1, a third chip only when the row has room', async () => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    // Bangladesh: two level-2 diseases and two level-1 ones in alerts.json
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: {},
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 1, checkpoints: [{ id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }] } },
      flights: [{
        id: 'bd', airport: 'TPE', flight: 'BS 999', airline: 'BS', codeshares: [], from: 'DAC', from_zh: '達卡', from_en: 'Dhaka', country: 'BD', lat: 23.84, lon: 90.4,
        terminal: '2', gate: 'B9', checkpoint: 'C', apron: '', carousel: '', scheduled: iso(15), estimated: iso(15), actual: null, status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: '',
      }],
    };
    const pr = await context.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pr.goto(`${BASE_URL}?arr=TPE&lang=zh`, { waitUntil: 'load' });
    await pr.waitForSelector('#arrivals .arr-row .arr-dz', { timeout: 30000 });
    const chips = () => pr.$$eval('#arrivals .arr-row .arr-dz', (ls) => ls.map((l) => ({ lvl: Number(l.className.match(/lvl-(\d)/)[1]), name: l.textContent.trim(), shown: !l.hidden && l.offsetWidth > 0 })));
    const setW = async (w) => { await pr.evaluate((px) => { document.querySelector('#arrivals .arr-body').style.width = px; }, w); await pr.waitForTimeout(500); };
    await setW('900px');
    const wide = await chips();
    await setW('170px');
    const narrow = await chips();
    await setW('');
    await pr.close();
    assert(wide.map((c) => c.lvl).join() === '2,2,1', `levels ${JSON.stringify(wide)}`);
    assert(wide.every((c) => c.shown), `wide row hides a chip: ${JSON.stringify(wide)}`);
    assert(narrow[0].shown && narrow[1].shown && !narrow[2].shown, `narrow row: ${JSON.stringify(narrow)}`);
    assert(!errs.length, errs[0]);
    return `${wide.map((c) => `L${c.lvl} ${c.name}`).join(' · ')}; third chip hidden in a narrow row`;
  });

  await check('arrivals.html: full-screen board, time window ±30/±60/all, "only L2+" filter, row opens trip.html', async () => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, flight, min, country, from) => ({
      id, airport: 'TPE', flight, airline: flight.slice(0, 2), codeshares: [], from, from_zh: from, from_en: from, country, lat: 20, lon: 110,
      terminal: '1', gate: 'A5', checkpoint: 'A', apron: '', scheduled: iso(min), estimated: iso(min), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321',
    });
    const l2 = await page.evaluate(() => Object.entries(window.__safetravel.state.data.alerts.countries).find(([, v]) => v.max_level === 2)?.[0]);
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 3, checkpoints: [{ id: 'A', terminal: '1' }] } },
      flights: [fl('a', 'CI 101', 10, 'JP', 'NRT'), fl('b', 'BR 384', 45, l2, 'XXA'), fl('c', 'CI 777', -100, 'JP', 'KIX')],
    };
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    pr.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await pr.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pr.goto(new URL('arrivals.html', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForFunction(() => document.querySelectorAll('#arrivals .arr-row').length > 0, null, { timeout: 15000 });
    const rows = () => pr.$$eval('#arrivals .arr-row .arr-flight', (ls) => ls.map((l) => l.textContent.trim()).sort());
    const r60 = await rows();
    await pr.selectOption('[data-testid="arrivals-window"]', '30');
    const r30 = await rows();
    await pr.selectOption('[data-testid="arrivals-window"]', '0');
    const rAll = await rows();
    await pr.click('#arrivals [data-risk]');
    const rRisk = await rows();
    const fills = await pr.evaluate(() => { const r = document.querySelector('#arrivals').getBoundingClientRect(); return r.width >= innerWidth - 2 && r.bottom >= innerHeight - 2; });
    await pr.click('#arrivals .arr-hit[data-iso]');
    await pr.waitForURL(/trip\.html#/, { timeout: 10000 });
    const url = pr.url();
    await ctx.close();
    assert(r60.join() === 'BR 384,CI 101', `±60: ${r60}`);
    assert(r30.join() === 'CI 101', `±30: ${r30}`);
    assert(rAll.join() === 'BR 384,CI 101,CI 777', `all: ${rAll}`);
    assert(rRisk.join() === 'BR 384', `only L2+: ${rRisk}`);
    assert(fills, 'the board does not fill the page');
    assert(url.endsWith(`trip.html#${l2}`), `row opened ${url}`);
    assert(!errs.length, errs[0]);
    return `windows 2/1/3 rows, L2+ filter keeps ${l2}, row → trip.html`;
  });

  await check('arrivals.html and the map name SafeTravel TW, not TW-CDC; the board header carries a short sources line (#61)', async () => {
    const out = [];
    for (const [w, h, lang] of [[1280, 800, 'zh'], [1920, 1080, 'en'], [1080, 1920, 'zh'], [390, 844, 'en']]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h } });
      const pr = await ctx.newPage();
      await pr.goto(new URL(`arrivals.html?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
      await pr.waitForFunction(() => document.documentElement.hasAttribute('data-booted') && !document.documentElement.classList.contains('i18n-pending'), null, { timeout: 15000 });
      await pr.waitForTimeout(300);
      const r = await pr.evaluate(() => {
        const d = document.querySelector('[data-testid="board-disclaimer"]');
        const b = d.getBoundingClientRect();
        const head = document.querySelector('.board-head').getBoundingClientRect();
        return { text: d.textContent, kicker: document.querySelector('.board-head .brand-kicker').textContent, vis: b.width > 0 && b.height > 0 && getComputedStyle(d).visibility === 'visible',
          inHead: b.top >= head.top && b.bottom <= head.bottom + 1, lines: Math.round(b.height / parseFloat(getComputedStyle(d).lineHeight)),
          boardTop: document.querySelector('#arrivals').getBoundingClientRect().top, headBottom: head.bottom, over: document.documentElement.scrollWidth > innerWidth };
      });
      await ctx.close();
      const want = lang === 'en' ? /^Sources: Taiwan CDC, MOFA, MOTC TDX · Official announcements prevail$/ : /^資料來源：疾管署、外交部、交通部 TDX・以各機關最新公告為準$/;
      assert(want.test(r.text) && r.kicker === 'SafeTravel TW // INBOUND BOARD', `${w}x${h} ${lang}: ${JSON.stringify(r)}`);
      assert(r.vis && r.inHead && r.lines <= (w < 760 ? 2 : 1) && r.boardTop >= r.headBottom - 1 && !r.over, `${w}x${h} ${lang} layout: ${JSON.stringify(r)}`);
      out.push(`${w}x${h}`);
    }
    const kicker = await page.evaluate(() => document.querySelector('[data-i18n="brand_kicker"]')?.textContent || '');
    assert(kicker === 'SafeTravel TW // GLOBAL HEALTH RADAR', `map kicker “${kicker}”`);
    return `${out.join(', ')}: in the header (one line; two on phones), board below it`;
  });

  await check('boot guard: a hung re-download ends in a readable fallback with official links, without reloading (#60)', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pr = await ctx.newPage();
    let loads = 0;
    pr.on('load', () => { loads += 1; });
    let calls = 0;
    // the entry module fails to link (as with a half-updated cache); its re-download then hangs
    await pr.route('**/js/m.js*', (r) => {
      calls += 1;
      if (calls === 1) r.fulfill({ contentType: 'text/javascript', body: 'import { noSuchExport } from "./util.js"; noSuchExport();' });
      // later requests: never answered
    });
    const t0 = Date.now();
    await pr.goto(new URL('m.html', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="boot-fallback"]', { timeout: 20000 });
    const secs = (Date.now() - t0) / 1000;
    const fb = await pr.evaluate(() => {
      const b = document.querySelector('[data-testid="boot-fallback"]');
      const r = b.getBoundingClientRect();
      return { role: b.getAttribute('role'), links: [...b.querySelectorAll('a')].map((a) => a.getAttribute('href')), text: b.textContent,
        cover: r.width >= innerWidth - 1 && r.height >= innerHeight - 1, tries: sessionStorage.getItem('safetravel.recover') };
    });
    await pr.waitForTimeout(1500);
    assert(fb.role === 'alert' && fb.links.includes('https://www.cdc.gov.tw/') && fb.links.includes('m.html') && fb.cover, `fallback ${JSON.stringify(fb)}`);
    assert(/無法載入/.test(fb.text) && /could not load/.test(fb.text), `text: ${fb.text}`);
    assert(loads === 1 && calls >= 2 && fb.tries === '1', `loads ${loads}, m.js requests ${calls}, tries ${fb.tries}`);
    assert(secs > 8 && secs < 15, `fallback after ${secs.toFixed(1)} s`);
    // after two recoveries the guard stops reloading and shows the fallback straight away
    const p2 = await ctx.newPage();
    await p2.addInitScript(() => { try { sessionStorage.setItem('safetravel.recover', '2'); } catch {} });
    await p2.route('**/js/m.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: 'import { noSuchExport } from "./util.js";' }));
    let loads2 = 0;
    p2.on('load', () => { loads2 += 1; });
    await p2.goto(new URL('m.html', BASE_URL).href, { waitUntil: 'load' });
    await p2.waitForSelector('[data-testid="boot-fallback"]', { timeout: 6000 });
    await p2.waitForTimeout(800);
    await ctx.close();
    assert(loads2 === 1, `reloaded ${loads2 - 1} time(s) after the second try`);
    return `fallback after ${secs.toFixed(1)} s, no reload; after 2 tries: fallback at once`;
  });

  await check('m.html quick check: first visit is the traveller search (no chooser), search → card, officer flights tab and flight search', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    pm.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 1, checkpoints: [] } },
      flights: [{ id: 'x', airport: 'TPE', flight: 'BR 384', airline: 'BR', codeshares: [], from: 'DAD', from_zh: '峴港', from_en: 'Da Nang', country: 'VN',
        lat: 16, lon: 108, terminal: '2', gate: 'B9', checkpoint: 'B', apron: '', scheduled: iso(20), estimated: iso(20), actual: null,
        status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' }],
    };
    await pm.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pm.goto(new URL('m.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const first = await pm.evaluate(() => ({ dialog: !!document.querySelector('dialog[open], #site-menu:not([hidden])'), role: document.documentElement.dataset.role, stored: localStorage.getItem('safetravel.role') }));
    assert(!first.dialog && first.role === 'public' && first.stored === null, `first visit ${JSON.stringify(first)}`);
    const pubFlightsHidden = await pm.locator('[data-testid="tab-flights"]').isHidden();
    await pm.fill('#m-q', '泰國');
    await pm.waitForSelector('#m-results li[data-iso="TH"]', { timeout: 5000 });
    await pm.press('#m-q', 'Enter');
    await pm.waitForSelector('[data-testid="country-card"][data-iso="TH"]', { timeout: 5000 });
    const card = await pm.locator('[data-testid="country-card"]').textContent();
    await pm.goto(new URL('m.html?role=officer', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    await pm.tap('[data-testid="tab-flights"]');
    await pm.waitForSelector('#view-flights .f-row', { timeout: 10000 });
    await pm.fill('#m-q', 'br384');
    await pm.waitForSelector('#m-results li[data-fid="x"]', { timeout: 5000 });
    await pm.tap('#m-results li[data-fid="x"]');
    await pm.waitForSelector('[data-testid="country-card"][data-iso="VN"] .f-row.is-hit', { timeout: 5000 });
    const over = await pm.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const role = await pm.evaluate(() => localStorage.getItem('safetravel.role'));
    await ctx.close();
    assert(pubFlightsHidden, 'travellers see the flights tab');
    assert(/疾管署/.test(card) && /外交部/.test(card), `card text: ${card.slice(0, 80)}`);
    assert(role === 'officer', `role stored ${role}`);
    assert(over <= 1, `horizontal overflow ${over}px`);
    assert(!errs.length, errs[0]);
    return 'traveller: 泰國 card; officer: flights tab, BR384 → Vietnam card with the flight highlighted';
  });

  await check('m.html role (#45, #43, #68): no chooser on the first visit, no role button for travellers; the role is switched in the Menu (kept open, focus kept, remembered); the staff view shows a tag that opens the Menu on the role row; nav marks the page with aria-current (zh 390, en 320)', async () => {
    const out = [];
    let nav = '';
    for (const [lang, width] of [['zh', 390], ['en', 320]]) {
      const tag = `${lang}@${width}`;
      const ctx = await page.context().browser().newContext({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
      const pm = await ctx.newPage();
      const errs = [];
      pm.on('pageerror', (e) => errs.push(e.message));
      await pm.goto(new URL(`m.html?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
      const head = () => pm.evaluate(() => {
        const h = document.querySelector('.m-h1');
        const tg = document.querySelector('[data-testid="role-tag"]');
        const r = tg.getBoundingClientRect();
        return { role: document.documentElement.dataset.role, tag: !tg.hidden && r.width > 0, tagText: tg.textContent.trim(), tagName: tg.getAttribute('aria-label') || '', tagW: Math.round(r.width), tagH: Math.round(r.height),
          cut: h.scrollWidth - h.clientWidth, old: !!document.querySelector('[data-testid="role-toggle"], #role-dialog'),
          open: !!document.querySelector('dialog[open], #site-menu:not([hidden])'), over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          flights: !document.querySelector('[data-tab="flights"]').hidden, staff: !!document.querySelector('[data-testid="staff-entry"]') };
      });
      const first = await head();
      assert(first.role === 'public' && !first.tag && !first.old && !first.open && first.cut <= 0 && first.over <= 1 && !first.flights && first.staff, `${tag} first visit ${JSON.stringify(first)}`);
      // the Menu: a role section between the pages and the display settings; the traveller view is the pressed one
      await pm.focus('[data-testid="menu-toggle"]');
      await pm.keyboard.press('Enter');
      await pm.waitForSelector('#site-menu:not([hidden])', { timeout: 3000 });
      const row = () => pm.evaluate(() => {
        const g = document.querySelector('[data-testid="sm-role"]');
        const bs = [...g.querySelectorAll('button')];
        const sheet = document.querySelector('.sm-sheet').getBoundingClientRect();
        return { name: document.getElementById(g.getAttribute('aria-labelledby'))?.textContent || '', opts: bs.map((x) => `${x.dataset.value}:${x.getAttribute('aria-pressed')}`).join(),
          labels: bs.map((x) => x.textContent).join('|'), h: Math.min(...bs.map((x) => Math.round(x.getBoundingClientRect().height))),
          inside: bs.every((x) => { const r = x.getBoundingClientRect(); return r.left >= sheet.left && r.right <= sheet.right + 1; }),
          note: document.querySelector('[data-testid="sm-role-note"]')?.textContent || '', focus: document.activeElement?.dataset.value || document.activeElement?.dataset.page || document.activeElement?.tagName,
          afterPages: !!(document.querySelector('[data-testid="sm-pages"]').compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING),
          beforeDisplay: !!(g.compareDocumentPosition(document.querySelector('[data-testid="sm-size"]')) & Node.DOCUMENT_POSITION_FOLLOWING) };
      });
      const r0 = await row();
      assert(r0.name === (lang === 'en' ? 'Role' : '身分') && r0.opts === 'public:true,officer:false' && r0.labels === (lang === 'en' ? 'Traveller|Quarantine staff' : '一般民眾|檢疫同仁'), `${tag} role row ${JSON.stringify(r0)}`);
      assert(r0.h >= 40 && r0.inside && r0.afterPages && r0.beforeDisplay && r0.note.length > 10, `${tag} role row layout ${JSON.stringify(r0)}`);
      // choose staff with the keyboard: the menu stays open on the same button, the page behind is the staff view
      await pm.focus('[data-testid="sm-role"] [data-value="officer"]');
      await pm.keyboard.press('Enter');
      await pm.waitForFunction(() => document.documentElement.dataset.role === 'officer', null, { timeout: 3000 });
      const r1 = await row();
      const stored = await pm.evaluate(() => localStorage.getItem('safetravel.role'));
      assert(r1.opts === 'public:false,officer:true' && r1.focus === 'officer' && r1.note !== r0.note && stored === 'officer', `${tag} after choosing staff ${JSON.stringify(r1)} stored ${stored}`);
      await pm.keyboard.press('Escape');
      await pm.waitForSelector('#site-menu', { state: 'hidden', timeout: 3000 });
      const afterEsc = await pm.evaluate(() => document.activeElement.dataset.testid || document.activeElement.tagName);
      const staff = await head();
      assert(afterEsc === 'menu-toggle', `${tag} Esc returned focus to ${afterEsc}`);
      assert(staff.role === 'officer' && staff.tag && staff.tagText === (lang === 'en' ? 'Staff' : '檢疫') && staff.tagName.length > 8 && staff.tagH >= 38 && staff.tagW >= 38 && staff.flights && !staff.staff && staff.over <= 1,
        `${tag} staff view ${JSON.stringify(staff)}`);
      assert(staff.cut <= 0, `${tag} staff view: the title is cut by ${staff.cut}px`);
      if (width <= 320) { // the other language at the narrowest width
        await pm.evaluate(() => document.querySelector('[data-testid="lang-toggle"]').click());
        const other = await head();
        await pm.evaluate(() => document.querySelector('[data-testid="lang-toggle"]').click());
        assert(other.cut <= 0 && other.over <= 1 && other.tag, `${tag} staff view in the other language ${JSON.stringify(other)}`);
      }
      // the tag opens the Menu on the role row; choosing traveller there, Esc returns to the menu button (the tag is gone)
      await pm.tap('[data-testid="role-tag"]');
      await pm.waitForSelector('#site-menu:not([hidden])', { timeout: 3000 });
      const r2 = await row();
      const seen = await pm.evaluate(() => { const b = document.querySelector('[data-testid="sm-role"] [aria-pressed="true"]').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; });
      assert(r2.focus === 'officer' && seen, `${tag} tag opened the menu with focus on ${r2.focus}, role row on screen ${seen}`);
      await pm.keyboard.press('Escape');
      const backToTag = await pm.evaluate(() => document.activeElement.dataset.testid || document.activeElement.tagName);
      assert(backToTag === 'role-tag', `${tag} Esc after the tag returned focus to ${backToTag}`);
      await pm.tap('[data-testid="role-tag"]');
      await pm.waitForSelector('#site-menu:not([hidden])', { timeout: 3000 });
      await pm.tap('[data-testid="sm-role"] [data-value="public"]');
      await pm.waitForFunction(() => document.documentElement.dataset.role === 'public', null, { timeout: 3000 });
      await pm.keyboard.press('Escape');
      const end = await pm.evaluate(() => ({ el: document.activeElement.dataset.testid || document.activeElement.tagName, stored: localStorage.getItem('safetravel.role'), tag: !document.querySelector('[data-testid="role-tag"]').hidden }));
      assert(end.el === 'menu-toggle' && end.stored === 'public' && !end.tag, `${tag} back to traveller ${JSON.stringify(end)}`);
      if (!nav) {
        const nav0 = await pm.evaluate(() => ({ roles: document.querySelectorAll('.m-tabs [role="tab"], .m-tabs[role="tablist"]').length,
          cur: [...document.querySelectorAll('.m-tabs [aria-current="page"]')].map((b) => b.dataset.tab).join() }));
        await pm.tap('[data-testid="tab-news"]');
        await pm.waitForSelector('#view-news:not([hidden])', { timeout: 3000 });
        const nav1 = await pm.evaluate(() => [...document.querySelectorAll('.m-tabs [aria-current="page"]')].map((b) => b.dataset.tab).join());
        assert(nav0.roles === 0 && nav0.cur === 'home' && nav1 === 'news', `nav ${JSON.stringify(nav0)} → ${nav1}`);
        nav = `${nav0.cur} → ${nav1}`;
      }
      assert(!errs.length, `${tag}: ${errs[0]}`);
      await ctx.close();
      out.push(`${tag} tag ${staff.tagW}×${staff.tagH}`);
    }
    // the other pages have no role section
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pt = await ctx.newPage();
    await pt.goto(new URL('help.html', BASE_URL).href, { waitUntil: 'load' });
    await pt.click('[data-testid="menu-toggle"]');
    await pt.waitForSelector('#site-menu:not([hidden])', { timeout: 3000 });
    const none = await pt.evaluate(() => !document.querySelector('[data-testid="sm-role"]'));
    await ctx.close();
    // a link's ?role= is applied, stored and taken out of the address, so a copied link does not carry the role;
    // a kiosk screen (?osk=1 / ?reset=N) keeps its start address as written
    const ctx2 = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pl = await ctx2.newPage();
    await pl.goto(new URL('m.html?role=officer#/c/JP', BASE_URL).href, { waitUntil: 'load' });
    await pl.waitForSelector('[data-testid="country-card"][data-iso="JP"]', { timeout: 10000 });
    const link = await pl.evaluate(() => ({ url: location.pathname.split('/').pop() + location.search + location.hash, role: document.documentElement.dataset.role, stored: localStorage.getItem('safetravel.role') }));
    await ctx2.close();
    const ctx3 = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pk = await ctx3.newPage();
    await pk.goto(new URL('m.html?role=officer&reset=5', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const kiosk = await pk.evaluate(() => ({ search: location.search, role: document.documentElement.dataset.role }));
    await ctx3.close();
    // a browser that cannot store the role keeps ?role= in the address, so a reload still opens the staff view
    const ctx4 = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pn = await ctx4.newPage();
    await pn.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error('blocked'); }; });
    await pn.goto(new URL('m.html?role=officer', BASE_URL).href, { waitUntil: 'load' });
    await pn.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    await pn.reload({ waitUntil: 'load' });
    await pn.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const blocked = await pn.evaluate(() => ({ search: location.search, role: document.documentElement.dataset.role }));
    await ctx4.close();
    assert(blocked.search === '?role=officer' && blocked.role === 'officer', `storage blocked ${JSON.stringify(blocked)}`);
    assert(none, 'help.html: the menu has a role section');
    assert(link.url === 'm.html#/c/JP' && link.role === 'officer' && link.stored === 'officer', `link with ?role= ${JSON.stringify(link)}`);
    assert(kiosk.search === '?role=officer&reset=5' && kiosk.role === 'officer', `kiosk start address ${JSON.stringify(kiosk)}`);
    return `${out.join(' · ')}; no chooser, role in the Menu, tag opens it; aria-current ${nav}`;
  });

  await check('m.html keyboard focus (#54): a chosen destination focuses the card heading; a flights refresh keeps the focused control', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, min) => ({ id, airport: 'TPE', flight: `VJ ${id}`, airline: 'VJ', codeshares: [], from: 'SGN', from_zh: '胡志明市', from_en: 'Ho Chi Minh City',
      country: 'VN', lat: 10.8, lon: 106.6, terminal: '1', gate: 'A5', checkpoint: 'A', apron: '', scheduled: iso(min), estimated: iso(min), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' });
    const doc = { generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) }, refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 2, checkpoints: [] } }, flights: [fl('1', 10), fl('2', 40)] };
    let calls = 0;
    await pm.route('**/data/arrivals.json*', (r) => { calls++; return r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }); });
    await pm.goto(new URL('m.html?role=public', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const live = await pm.evaluate(() => document.querySelector('#view-home').hasAttribute('aria-live'));
    await pm.focus('#m-q');
    await pm.keyboard.type('Thailand');
    await pm.waitForSelector('#m-results li[data-iso="TH"]', { timeout: 5000 });
    await pm.keyboard.press('Enter');
    await pm.waitForSelector('[data-testid="country-card"][data-iso="TH"]', { timeout: 5000 });
    const head = () => pm.evaluate(() => { const e = document.activeElement; return e.matches('#view-card .c-head h2') ? `h2:${e.textContent}` : `${e.tagName}#${e.id}`; });
    const h1 = await head();
    await pm.goto(new URL('m.html?role=officer#/flights', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-flights [data-fwin="120"]', { timeout: 10000 });
    await pm.evaluate(() => { const b = document.querySelector('[data-fwin="120"]'); b.dataset.old = '1'; b.focus(); });
    const before = calls;
    await pm.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // the same refresh the minute timer does
    await pm.waitForFunction(() => !document.querySelector('[data-fwin="120"][data-old]'), null, { timeout: 5000 });
    const kept = await pm.evaluate(() => document.activeElement.dataset.fwin ?? document.activeElement.tagName);
    await pm.keyboard.press('Enter'); // a filter pressed from the keyboard re-renders the view too
    const pressed = await pm.evaluate(() => ({ f: document.activeElement.dataset.fwin ?? document.activeElement.tagName, p: document.activeElement.getAttribute('aria-pressed') }));
    await pm.focus('#view-flights .f-row[data-iso="VN"]');
    await pm.keyboard.press('Enter');
    await pm.waitForSelector('[data-testid="country-card"][data-iso="VN"]', { timeout: 5000 });
    const h2 = await head();
    await pm.focus('#view-card [data-back]');
    await pm.keyboard.press('Enter');
    await pm.waitForSelector('#view-flights:not([hidden])', { timeout: 5000 });
    const back = await pm.evaluate(() => document.activeElement.id || document.activeElement.tagName);
    await ctx.close();
    assert(!live, '#view-home is still a live region');
    assert(/^h2:(泰國|Thailand)/.test(h1), `after Enter focus is on ${h1}`);
    assert(calls > before && kept === '120', `after the refresh (${before}→${calls} requests) focus is on ${kept}`);
    assert(pressed.f === '120' && pressed.p === 'true', `after Enter on the window button ${JSON.stringify(pressed)}`);
    assert(/^h2:(越南|Vietnam)/.test(h2), `flight row → card focus ${h2}`);
    assert(back !== 'BODY', `back left focus on ${back}`);
    assert(!errs.length, errs[0]);
    return `${h1}; refresh kept the 120-min button; flight row → ${h2}; back → #${back}`;
  });

  await check('place search (#47): a place file that failed loads again on a later search, without a reload or extra requests', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pm = await ctx.newPage();
    const n = { pl: 0, ap: 0 };
    await pm.route('**/data/places.json*', (r) => (++n.pl === 1 ? r.fulfill({ status: 503, body: '' }) : r.continue()));
    await pm.route('**/data/airports.json*', (r) => (++n.ap === 1 ? r.fulfill({ status: 503, body: '' }) : r.continue()));
    await pm.goto(new URL('m.html?role=public', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const airport = () => pm.$$eval('#m-results li[data-iso] .r-sub', (ss) => ss.some((s) => s.textContent.startsWith('NRT')));
    await pm.focus('#m-q');
    await pm.waitForTimeout(400);
    await pm.fill('#m-q', 'NRT');
    await pm.waitForSelector('#m-results:not([hidden])', { timeout: 3000 });
    const first = await airport();
    await pm.evaluate(() => document.activeElement.blur());
    await pm.waitForTimeout(4300); // places.js asks again at most every 4 s
    await pm.focus('#m-q');
    await pm.waitForFunction(() => [...document.querySelectorAll('#m-results li[data-iso] .r-sub')].some((s) => s.textContent.startsWith('NRT')), null, { timeout: 5000 });
    const after = { ...n };
    await pm.evaluate(() => document.activeElement.blur());
    await pm.waitForTimeout(300);
    await pm.focus('#m-q');
    await pm.waitForTimeout(400);
    await ctx.close();
    assert(!first, 'NRT found although both place files failed');
    assert(after.pl === 2 && after.ap === 2, `requests after the retry ${JSON.stringify(after)}`);
    assert(n.pl === 2 && n.ap === 2, `complete index fetched again ${JSON.stringify(n)}`);
    return 'first load failed (no NRT), the next search fetched both files once more and found NRT; no further requests';
  });

  await check('multi-country news (#58): tagged on the m.html and trip.html cards, the card country listed first, source link kept', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const src = 'https://www.cdc.gov.tw/TravelEpidemic/Detail/G3PSay_dafdAwjsYNm3CCA?epidemicId=test';
    const multi = { id: 'tmulti', date: today, disease_zh: '登革熱', disease_en: 'Dengue', headline_zh: '測試全球-登革熱', headline_en: 'Test global – Dengue',
      summary_zh: '美國佛州新增本土病例', summary_en: 'New local cases in Florida', countries: ['DO', 'TH', 'US', 'VU', 'VN'], url: `${src}1`, ai: true };
    const single = { ...multi, id: 'tsingle', headline_zh: '測試越南-登革熱', headline_en: 'Test Vietnam – Dengue', countries: ['VN'], url: `${src}2` };
    const add = async (r) => { const res = await r.fetch(); const j = await res.json(); j.items = [multi, single, ...(j.items || [])]; return r.fulfill({ response: res, json: j }); };
    await pm.route('**/data/epidemics-recent.json*', add);
    await pm.route('**/data/epidemics.json*', add);
    // the reminder is visible text inside the item (not a tooltip), on screen at phone widths (#58)
    // (pages have a strict CSP: no eval, so the visibility test is written out in each evaluator)
    const mItems = () => pm.$$eval('[data-testid="country-card"] .n-item', (lis) => { const seenF = (el) => { if (!el) return ''; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('.sr-only') ? el.textContent : ''; };
    return lis.slice(0, 2).map((li) => ({
      h: li.querySelector('h3').textContent, tag: seenF(li.querySelector('[data-testid="news-multi-note"]')),
      text: li.querySelector('[data-testid="news-multi"]')?.textContent || '',
      chips: [...li.querySelectorAll('.m-chip[data-iso]')].map((c) => c.dataset.iso).join(), src: !!li.querySelector('a[href*="cdc.gov.tw"]') })); });
    const tripItems = () => pm.$$eval('#card .epi-item', (lis) => { const seenF = (el) => { if (!el) return ''; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('.sr-only') ? el.textContent : ''; };
    return lis.slice(0, 2).map((li) => ({
      h: li.querySelector('.epi-title').textContent, tag: seenF(li.querySelector('[data-testid="epi-multi-note"]')), src: !!li.querySelector('a[href*="cdc.gov.tw"]') })); });
    // the reminder is read once it has settled on screen (a card that is still being laid out reads as "not visible");
    // a reminder that never shows still fails the assertions below
    const settled = () => pm.waitForFunction(() => { const n = document.querySelector('[data-testid="country-card"] .n-item [data-testid="news-multi-note"]'); if (!n) return false;
      const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1; }, null, { timeout: 4000 }).catch(() => {});
    await pm.setViewportSize({ width: 320, height: 640 });
    await pm.goto(new URL('m.html?role=public#/c/VN', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] .n-item', { timeout: 10000 });
    // found and scrolled to in one step: the card is drawn again as its later files arrive, so a handle on an item can go stale
    await pm.evaluate(() => document.querySelector('[data-testid="country-card"] .n-item')?.scrollIntoView({ block: 'nearest' }));
    await settled();
    const vn320 = await mItems();
    await pm.goto(new URL('trip.html?lang=en#VN', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#card .epi-list:not([aria-busy]) .epi-item', { timeout: 10000 });
    await pm.locator('#card .epi-item').first().scrollIntoViewIfNeeded();
    const trip320en = await tripItems();
    await pm.setViewportSize({ width: 390, height: 844 });
    await pm.goto(new URL('m.html?role=public#/c/VN', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] .n-item', { timeout: 10000 });
    await settled();
    const vn = await mItems();
    await pm.goto(new URL('m.html?role=public#/c/US', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] .n-item', { timeout: 10000 });
    await settled();
    const us = await mItems();
    await pm.click('[data-testid="lang-toggle"]');
    await pm.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 3000 });
    await settled();
    const usEn = await mItems();
    await pm.goto(new URL('trip.html?lang=zh-Hant#VN', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#card .epi-list:not([aria-busy]) .epi-item', { timeout: 10000 });
    await pm.locator('#card .epi-item').first().scrollIntoViewIfNeeded();
    const trip = await tripItems();
    await ctx.close();
    assert(/摘要不一定/.test(vn320[0]?.tag) && !vn320[1]?.tag, `m.html 320 px reminder ${JSON.stringify(vn320)}`);
    assert(/another country/.test(trip320en[0]?.tag) && !trip320en[1]?.tag, `trip.html 320 px en reminder ${JSON.stringify(trip320en)}`);
    assert(/測試全球/.test(vn[0]?.h) && /摘要不一定/.test(vn[0].tag) && vn[0].text.startsWith('多國報導') && vn[0].chips.startsWith('VN,') && vn[0].src, `VN multi ${JSON.stringify(vn[0])}`);
    assert(/測試越南/.test(vn[1]?.h) && !vn[1].tag && vn[1].chips === 'VN', `VN single ${JSON.stringify(vn[1])}`);
    assert(us[0]?.chips.startsWith('US,') && us[0].tag, `US ${JSON.stringify(us[0])}`);
    assert(usEn[0]?.text.startsWith('Multi-country report') && /another country/.test(usEn[0].tag), `US en ${JSON.stringify(usEn[0])}`);
    assert(/測試全球/.test(trip[0]?.h) && /摘要不一定/.test(trip[0].tag) && trip[0].src && /測試越南/.test(trip[1]?.h) && !trip[1].tag, `trip ${JSON.stringify(trip)}`);
    assert(!errs.length, errs[0]);
    return 'VN / US cards (zh, en) and trip.html#VN (320 / 390 px): multi-country tag + visible reminder only on the 5-country report, card country first, CDC link present';
  });

  // ---- reopened #41 #43 #47 #48 #40: synthetic data through page.route, no live sources ----
  const realAlerts = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
  const jsonRoute = (body) => (r) => r.fulfill({ contentType: 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body) });

  await check('#41 malformed / incomplete alerts.json = levels unknown (not 0): m.html card + news filter, map legend / tiles / panel, board', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const ten = Object.fromEntries(Object.entries(realAlerts.countries).slice(0, 10));
    const strip = (k) => { const a = structuredClone(realAlerts); delete a[k]; return a; };
    const badLevel = structuredClone(realAlerts);
    for (const v of Object.values(badLevel.countries)) v.max_level = String(v.max_level);
    const badMax = structuredClone(realAlerts); // a level 3 row under max_level 0
    badMax.countries.CD.max_level = 0;
    const variants = {
      'countries is a list': { ...realAlerts, countries: Object.values(realAlerts.countries) },
      'max_level not a number': badLevel,
      'max_level below its rows': badMax,
      'no levels': strip('levels'),
      'no generated_at': strip('generated_at'),
      'truncated (10 of the declared countries)': { ...realAlerts, countries: ten, country_count: Object.keys(realAlerts.countries).length },
      'country_count not an integer': { ...realAlerts, country_count: String(Object.keys(realAlerts.countries).length) },
      'not JSON': '{"generated_at": "2026-12-19T00:00:00+08:00", "countries": {',
    };
    let body = null;
    await pm.route('**/data/alerts.json*', (r) => jsonRoute(body)(r));
    const out = [];
    for (const [name, doc] of Object.entries(variants)) {
      body = doc;
      await pm.goto(new URL(`m.html?role=public&v=${out.length}#/c/JP`, BASE_URL).href, { waitUntil: 'load' }); // a new document each time
      await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
      const card = await pm.locator('[data-testid="country-card"]').textContent();
      const failed = await pm.locator('[data-testid="country-card"] [data-testid="levels-failed"]').count();
      out.push({ name, ok: failed === 1 && !/目前沒有針對此地/.test(card) });
    }
    // the outbreak filter "level 2+ countries": unknown levels → the failure notice, never "none right now"
    body = variants['max_level not a number'];
    await pm.goto(new URL('m.html?role=public#/news', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-news [data-nrisk="1"]', { timeout: 10000 });
    await pm.tap('#view-news [data-nrisk="1"]');
    const newsUnknown = await pm.locator('#view-news').textContent();
    const newsUnknownFail = await pm.locator('#view-news [data-testid="levels-failed"]').count();
    // news file failed (levels fine): the failure notice with a retry, under either filter
    body = realAlerts;
    let newsFail = true;
    await pm.route('**/data/epidemics-recent.json*', (r) => (newsFail ? r.fulfill({ status: 500, body: 'down' }) : r.continue()));
    await pm.goto(new URL('m.html?role=public&v=news#/news', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-news [data-testid="news-failed"]', { timeout: 10000 });
    await pm.tap('#view-news [data-nrisk="1"]');
    const newsFailed = await pm.locator('#view-news').textContent();
    newsFail = false;
    await pm.tap('#view-news [data-retry-news]');
    await pm.waitForSelector('#view-news .n-item', { timeout: 10000 });
    // map page: legend, level tiles, panel and the board, each with a malformed file
    body = variants['truncated (10 of the declared countries)'];
    await pm.setViewportSize({ width: 1280, height: 800 });
    await pm.goto(new URL('./', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="legend-levels-failed"]', { timeout: 20000 });
    const map = await pm.evaluate(() => ({
      tiles: [...document.querySelectorAll('[data-testid^="tile-"] .tile-val')].map((b) => b.textContent.trim()),
      legend: [...document.querySelectorAll('.legend-list:not(.legend-flights) b')].map((b) => b.textContent.trim()),
    }));
    await pm.evaluate(() => window.__safetravel.openCountry('CD'));
    await pm.waitForSelector('[data-testid="country-panel"] [data-testid="panel-levels-failed"]', { timeout: 10000 });
    const panel = await pm.locator('[data-testid="country-panel"]').textContent();
    await pm.goto(new URL('arrivals.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#arrivals .arr-row', { timeout: 15000 });
    const board = await pm.evaluate(() => document.querySelector('[data-testid="arrivals-levels-failed"]')?.hidden === false);
    await ctx.close();
    const bad = out.filter((o) => !o.ok).map((o) => o.name);
    assert(!bad.length, `card shows levels for: ${bad.join(', ')}`);
    assert(newsUnknownFail === 1 && !/目前沒有/.test(newsUnknown), `news L2+ with unknown levels: ${newsUnknown.slice(0, 120)}`);
    assert(/暫時無法載入/.test(newsFailed) && !/目前沒有/.test(newsFailed), `news failed: ${newsFailed.slice(0, 120)}`);
    assert(map.tiles.slice(0, 4).every((v) => v === '—'), `tiles ${map.tiles}`);
    assert(map.legend.length >= 4 && map.legend.every((v) => v === '—'), `legend ${map.legend}`);
    assert(/等級不明/.test(panel) && !/目前沒有針對此地|未發布針對性/.test(panel), `panel ${panel.slice(0, 160)}`);
    assert(board, 'board shows no "levels unknown" notice');
    assert(!errs.length, errs[0]);
    return `${out.length} malformed variants → unknown on the card; news filter + news failure + retry; map tiles/legend "—", panel unknown; board notice`;
  });

  await check('#43 m.html bottom bar: Enter / Space on a tab moves focus to the new view\'s heading (aria-current kept); a tap does not; a refresh keeps it; English too', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const where = () => pm.evaluate(() => {
      const e = document.activeElement;
      return { h: e.matches('h2') && !!e.closest('#m-main [data-view]:not([hidden])') ? e.textContent.trim() : '', tag: `${e.tagName}${e.dataset.testid ? `#${e.dataset.testid}` : ''}`,
        cur: document.querySelector('.m-tab[aria-current="page"]')?.dataset.tab || '' };
    });
    const press = async (tab, key) => { await pm.focus(`[data-testid="tab-${tab}"]`); await pm.keyboard.press(key); await pm.waitForTimeout(150); return where(); };
    const news = await press('news', 'Enter');
    await pm.waitForSelector('#view-news .n-item', { timeout: 10000 });
    const newsLater = await where(); // the view re-rendered when the news arrived
    const flights = await press('flights', ' ');
    await pm.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // the minute refresh re-renders the view
    await pm.waitForTimeout(800);
    const flightsLater = await where();
    const home = await press('home', 'Enter');
    await pm.tap('[data-testid="tab-news"]');
    await pm.waitForTimeout(200);
    const tapped = await where();
    await pm.click('[data-testid="lang-toggle"]');
    await pm.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 3000 });
    const en = await press('flights', 'Enter');
    await ctx.close();
    assert(news.h === '疫情快訊' && news.cur === 'news' && newsLater.h === '疫情快訊', `news: ${JSON.stringify([news, newsLater])}`);
    assert(flights.h === '入境航班' && flights.cur === 'flights' && flightsLater.h === '入境航班', `flights: ${JSON.stringify([flights, flightsLater])}`);
    assert(home.h && home.cur === 'home', `home: ${JSON.stringify(home)}`);
    assert(!tapped.h && tapped.cur === 'news', `tap moved focus: ${JSON.stringify(tapped)}`);
    assert(en.h === 'Arrivals' && en.cur === 'flights', `en: ${JSON.stringify(en)}`);
    assert(!errs.length, errs[0]);
    return `Enter → h2 "${news.h}", Space → "${flights.h}" (kept over a refresh), home → "${home.h}"; tap leaves focus; en → "${en.h}"`;
  });

  await check('#47 place search while the place index loads or failed: "loading" / "retrying", never "no results"; results fill in by themselves (m.html, map, trip.html)', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let release;
    let gate = new Promise((r) => { release = r; });
    let fail = 0; // the next n requests for places.json fail
    const n = { pl: 0 };
    await pm.route('**/data/places.json*', async (r) => { n.pl++; if (fail > 0) { fail--; return r.fulfill({ status: 503, body: '' }); } await gate; return r.continue(); });
    const status = (sel) => pm.evaluate((s) => ({ st: document.querySelector(`${s} [data-testid="places-status"]`)?.dataset.state || '', text: document.querySelector(s)?.textContent || '' }), sel);
    // m.html: still loading → "loading"; released → the airport shows up without another keystroke
    await pm.goto(new URL('m.html?role=public', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    await pm.focus('#m-q');
    await pm.keyboard.type('成田');
    await pm.waitForSelector('#m-results [data-testid="places-status"]', { timeout: 3000 });
    const mLoading = await status('#m-results');
    release();
    await pm.waitForFunction(() => [...document.querySelectorAll('#m-results li[data-iso] .r-sub')].some((s) => s.textContent.startsWith('NRT')), null, { timeout: 5000 });
    const mDone = await status('#m-results');
    // map page search: the file fails first → "retrying"; it is fetched again by itself and the result appears
    fail = 1;
    await pm.setViewportSize({ width: 1280, height: 800 });
    await pm.goto(new URL('./', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="map"] path.country', { timeout: 20000 });
    const before = n.pl;
    await pm.focus('#search-input');
    await pm.keyboard.type('成田');
    await pm.waitForSelector('#search-list [data-testid="places-status"][data-state="failed"]', { timeout: 5000 });
    const iFailed = await status('#search-list');
    await pm.waitForFunction(() => [...document.querySelectorAll('#search-list [role="option"] .opt-meta')].some((s) => s.textContent.trim() === 'NRT'), null, { timeout: 8000 });
    const iDone = await status('#search-list');
    const reqs = n.pl - before;
    // trip.html: loading → "loading" (also in the screen reader status line), then the result
    gate = new Promise((r) => { release = r; });
    await pm.setViewportSize({ width: 390, height: 844 });
    await pm.goto(new URL('trip.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#q', { timeout: 10000 });
    await pm.focus('#q');
    await pm.keyboard.type('成田');
    await pm.waitForSelector('[data-testid="places-status"]', { timeout: 3000 });
    const tLoading = await pm.evaluate(() => ({ st: document.querySelector('[data-testid="places-status"]').dataset.state, list: document.querySelector('[data-testid="places-status"]').closest('[role="listbox"]').textContent, live: document.querySelector('#q-status')?.textContent || '' }));
    release();
    await pm.waitForFunction(() => [...document.querySelectorAll('[role="listbox"] .opt-place .opt-alt')].some((s) => s.textContent.startsWith('NRT')), null, { timeout: 5000 });
    await ctx.close();
    assert(mLoading.st === 'loading' && /載入城市與機場/.test(mLoading.text) && !/找不到/.test(mLoading.text), `m.html loading: ${JSON.stringify(mLoading)}`);
    assert(!mDone.st && !/找不到/.test(mDone.text), `m.html after: ${JSON.stringify(mDone)}`);
    assert(/自動重試/.test(iFailed.text) && !/找不到/.test(iFailed.text), `map search failed: ${JSON.stringify(iFailed)}`);
    assert(!iDone.st && reqs === 2, `map search after: ${JSON.stringify(iDone)}, ${reqs} requests`);
    assert(tLoading.st === 'loading' && !/找不到/.test(tLoading.list) && (!tLoading.live || /載入/.test(tLoading.live)), `trip loading: ${JSON.stringify(tLoading)}`);
    assert(!errs.length, errs[0]);
    return 'm.html loading → NRT; map: failed → retried once by itself → NRT; trip.html loading → NRT; never "no results" meanwhile';
  });

  await check('#48 new advisory data (meta.json): m.html and the board update in place — same card / tab, scroll and focus, no reload; new code still reloads', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const genA = '2026-12-19T06:00:00+08:00';
    const genB = '2026-12-19T18:00:00+08:00';
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const alertsB = structuredClone(realAlerts);
    alertsB.generated_at = genB;
    alertsB.countries.JP.alerts.unshift({ disease: '測試新疫病', level: 3, effective: today, area_zh: '', area_en: '', iso_sub: '' });
    alertsB.countries.JP.max_level = 3;
    let gen = genA;
    let code = 'c1';
    await pm.route('**/data/meta.json*', (r) => jsonRoute({ generated_at: gen })(r));
    await pm.route('**/version.json*', (r) => jsonRoute({ code })(r));
    await pm.route('**/data/alerts.json*', (r) => jsonRoute(gen === genB ? alertsB : realAlerts)(r));
    // m.html traveller card JP, scrolled, keyboard on the trip link
    await pm.goto(new URL('m.html?role=public&refreshEvery=1#/c/JP', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"][data-iso="JP"]', { timeout: 10000 });
    await pm.evaluate(() => { window.__noReload = 1; });
    await pm.focus('[data-testid="country-card"] [data-testid="card-clinics"]');
    await pm.evaluate(() => window.scrollTo({ top: 300 }));
    await pm.waitForTimeout(1500);
    // the scroll position is kept; it only moves by what the data line above it grew (its "updated" notice, #48)
    const y0 = await pm.evaluate(() => Math.round(scrollY));
    const bar0 = await pm.evaluate(() => document.querySelector('[data-testid="m-databar"]').offsetHeight);
    gen = genB;
    await pm.waitForFunction((g) => document.documentElement.dataset.dataVersion === g, genB, { timeout: 8000 });
    await pm.waitForTimeout(300); // the "updated" notice (onStatus) lands right after the data
    const m = await pm.evaluate((bar0) => ({
      same: window.__noReload === 1, iso: document.querySelector('[data-testid="country-card"]')?.dataset.iso, hash: location.hash,
      text: document.querySelector('[data-testid="country-card"]').textContent, focus: document.activeElement?.dataset.testid || document.activeElement?.tagName,
      y: Math.round(scrollY - (document.querySelector('[data-testid="m-databar"]').offsetHeight - bar0)), pending: document.documentElement.dataset.reloadPending || '',
    }), bar0);
    // new site code: still a (deferred) reload
    code = 'c2';
    await pm.waitForFunction(() => document.documentElement.dataset.reloadPending === 'code', null, { timeout: 8000 });
    // the standalone board: a JP flight's row turns level 3 in place, keyboard focus stays on it
    gen = genA;
    code = 'c1';
    const now = Date.now();
    const t8 = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, min, country) => ({ id, airport: 'TPE', flight: `JL ${id}`, airline: 'JL', codeshares: [], from: 'NRT', from_zh: '東京', from_en: 'Tokyo', country, lat: 35.7, lon: 140.3,
      terminal: '2', gate: 'D5', checkpoint: 'C', apron: '', scheduled: t8(min), estimated: t8(min), actual: null, status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'B789' });
    await pm.route('**/data/arrivals.json*', (r) => jsonRoute({ generated_at: t8(0), source: 'tdx', endpoint: 'test', tdx_updated: t8(0), window: { from: t8(-120), to: t8(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null, airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 2, checkpoints: [] } },
      flights: [fl('801', 15, 'JP'), fl('803', 25, 'JP')] })(r));
    await pm.setViewportSize({ width: 1024, height: 768 });
    await pm.goto(new URL('arrivals.html?refreshEvery=1', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#arrivals .arr-row[data-id="803"]', { timeout: 15000 });
    await pm.evaluate(() => { window.__noReload = 1; });
    await pm.focus('#arrivals .arr-row[data-id="803"] .arr-hit');
    await pm.waitForTimeout(1500);
    const lvlA = await pm.getAttribute('#arrivals .arr-row[data-id="803"]', 'class');
    gen = genB;
    await pm.waitForFunction((g) => document.documentElement.dataset.dataVersion === g, genB, { timeout: 8000 });
    const b = await pm.evaluate(() => ({
      same: window.__noReload === 1, cls: document.querySelector('#arrivals .arr-row[data-id="803"]')?.className || '',
      focus: document.activeElement?.closest('.arr-row')?.dataset.id || document.activeElement?.tagName, pending: document.documentElement.dataset.reloadPending || '',
    }));
    await ctx.close();
    assert(m.same && m.iso === 'JP' && m.hash === '#/c/JP' && !m.pending, `m.html reloaded or left the card: ${JSON.stringify({ ...m, text: '' })}`);
    assert(/測試新疫病/.test(m.text) && /第三級/.test(m.text), 'm.html card does not show the new data');
    assert(m.focus === 'card-clinics' && Math.abs(m.y - y0) <= 2, `focus ${m.focus}, scroll ${y0} → ${m.y} (less the data line's growth)`);
    assert(!/lvl-3/.test(lvlA) && b.same && /lvl-3/.test(b.cls) && b.focus === '803' && !b.pending, `board: before "${lvlA}", after ${JSON.stringify(b)}`);
    assert(!errs.length, errs[0]);
    return `m.html JP card: new L3 row in place, focus + scroll (${m.y}) kept; new code → reload pending; board row 803 → lvl-3 with focus kept`;
  });

  await check('#40 CN / HK / MO: rated by the Mainland Affairs Council — titled 陸委會 / MAC with its own link on m.html, trip.html and the map panel', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const mCard = async (iso) => {
      await pm.evaluate((x) => { location.hash = `#/c/${x}`; }, iso);
      await pm.waitForSelector(`[data-testid="country-card"][data-iso="${iso}"] [data-testid="card-wl"] a[href]`, { timeout: 10000 });
      return pm.evaluate(() => { const b = document.querySelector('[data-testid="card-wl"]'); return { h: b.querySelector('h3').textContent, src: b.dataset.src, link: b.querySelector('a[href]').href }; });
    };
    await pm.goto(new URL('m.html?role=public#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const m = {};
    for (const iso of ['CN', 'HK', 'MO', 'JP']) m[iso] = await mCard(iso);
    await pm.click('[data-testid="lang-toggle"]');
    await pm.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 3000 });
    m.HKen = await mCard('HK');
    await pm.goto(new URL('trip.html?lang=zh-Hant#CN', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#card .rate-mofa .rate-kicker', { timeout: 10000 });
    const trip = await pm.evaluate(() => ({ kicker: document.querySelector('#card .rate-mofa .rate-kicker').textContent, disc: document.querySelector('#card .card-disc').textContent,
      link: document.querySelector('#card .rate-mofa a.rate-link')?.href || '' }));
    await pm.setViewportSize({ width: 1280, height: 800 });
    await pm.goto(new URL('./?lang=zh-Hant', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="map"] path.country', { timeout: 20000 });
    await pm.evaluate(() => window.__safetravel.openCountry('CN'));
    await pm.waitForSelector('[data-testid="country-panel"] .psec-wl', { timeout: 10000 });
    const panel = await pm.evaluate(() => ({ sec: document.querySelector('.psec-wl h3').textContent, note: document.querySelector('.psec-wl .wl-note:last-child')?.textContent || '',
      link: document.querySelector('.psec-wl a.tl-link')?.href || '', rate: document.querySelector('.panel-rates')?.textContent || '' }));
    await ctx.close();
    for (const iso of ['CN', 'HK', 'MO']) {
      assert(/^陸委會/.test(m[iso].h) && !/外交部/.test(m[iso].h) && m[iso].src === 'mac' && /mac\.gov\.tw/.test(m[iso].link), `m.html ${iso}: ${JSON.stringify(m[iso])}`);
    }
    assert(/^外交部/.test(m.JP.h) && /boca\.gov\.tw/.test(m.JP.link), `m.html JP: ${JSON.stringify(m.JP)}`);
    assert(/^MAC travel advisory/.test(m.HKen.h), `m.html HK en: ${m.HKen.h}`);
    assert(/^陸委會/.test(trip.kicker) && /陸委會/.test(trip.disc) && !/外交部說明/.test(trip.disc) && /mac\.gov\.tw/.test(trip.link), `trip: ${JSON.stringify(trip)}`);
    assert(/陸委會旅遊警示/.test(panel.sec) && /陸委會/.test(panel.note) && !/外交部提供/.test(panel.note) && /mac\.gov\.tw/.test(panel.link) && /陸委會旅遊警示/.test(panel.rate),
      `panel: ${JSON.stringify(panel)}`);
    assert(!errs.length, errs[0]);
    return `m.html CN/HK/MO "${m.CN.h}" (en "${m.HKen.h}"), JP "${m.JP.h}"; trip.html CN "${trip.kicker}"; map panel "${panel.sec}" + MAC note`;
  });

  await check('m.html checkpoints: TPE A–D buttons (several at once), gate-TBD flights at every checkpoint of their terminal, choice remembered', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, terminal, checkpoint, min) => ({ id, airport: 'TPE', flight: `XX ${id}`, airline: 'XX', codeshares: [], from: 'NRT', from_zh: '東京成田', from_en: 'Tokyo Narita',
      country: 'JP', lat: 35, lon: 140, terminal, gate: checkpoint ? `${checkpoint}1` : '', checkpoint, apron: '', scheduled: iso(min), estimated: iso(min), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' });
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 4, checkpoints: [
        { id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }] } },
      flights: [fl('1', '1', 'A', 10), fl('2', '2', 'C', 15), fl('3', '2', '', 20), fl('4', '2', 'D', 25)],
    };
    await pm.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pm.goto(new URL('m.html?role=officer#/flights', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="m-checkpoints"] [data-fcp="C"]', { timeout: 10000 });
    const ids = () => pm.$$eval('#view-flights .f-row', (rs) => rs.map((r) => r.dataset.fid).sort().join(''));
    const all = await ids();
    const btns = await pm.$$eval('[data-testid="m-checkpoints"] button', (bs) => bs.map((b) => b.textContent.trim()));
    await pm.tap('[data-fcp="C"]');
    const c = await ids();
    await pm.tap('[data-fcp="A"]');
    const ca = await ids();
    const href = await pm.getAttribute('#view-flights .f-stamp a', 'href');
    await pm.reload({ waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="m-checkpoints"] [data-fcp="C"][aria-pressed="true"]', { timeout: 10000 });
    const kept = await ids();
    await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const sub = await pm.locator('#view-home').textContent();
    await pm.goto(new URL('m.html?role=officer#/flights', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="m-checkpoints"] [data-fcp=""]', { timeout: 10000 });
    await pm.tap('[data-fcp=""]');
    const cleared = await ids();
    const over = await pm.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await ctx.close();
    assert(btns.join('|') === '全部|A · T1|B · T1|C · T2|D · T2', `buttons ${btns}`);
    assert(all === '1234' && c === '23' && ca === '123' && kept === '123' && cleared === '1234', `all ${all}, C ${c}, C+A ${ca}, after reload ${kept}, all again ${cleared}`);
    assert(href.includes('arr=TPE-AC'), `board link ${href}`);
    assert(/檢疫站 A·C/.test(sub), 'home section does not name the checkpoints');
    assert(over <= 1, `horizontal overflow ${over}px`);
    assert(!errs.length, errs[0]);
    return 'C → C + gate-TBD T2; A+C; remembered; home names the checkpoints';
  });

  // #41 #40 #42 #50: quick check and board when a source fails, regional warnings, an old snapshot, a cancelled flight
  const mDoc = ({ ageMin = 0, flights }) => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    return {
      generated_at: iso(-ageMin), source: 'tdx', endpoint: 'test', tdx_updated: iso(-ageMin), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: flights.length, checkpoints: [] } },
      flights: flights.map(([id, flight, min, country, status = 'on_time']) => ({
        id, airport: 'TPE', flight, airline: flight.slice(0, 2), codeshares: [], from: 'XXA', from_zh: `城${id}`, from_en: `City ${id}`, country,
        lat: 20, lon: 110, terminal: '1', gate: 'A5', checkpoint: 'A', apron: '', scheduled: iso(min), estimated: status === 'cancelled' ? null : iso(min),
        actual: null, status, status_zh: status === 'cancelled' ? '取消' : '準時', status_en: status === 'cancelled' ? 'CANCELLED' : 'ON TIME', aircraft: 'A321',
      })),
    };
  };
  const l2iso = Object.entries(JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8')).countries).find(([k, v]) => v.max_level === 2 && k !== 'CN')?.[0];

  await check('m.html + arrivals.html: alerts.json failing means "levels unknown" (official link, retry), never "none" / "no risky flights"', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let failAlerts = true;
    await pm.route('**/data/alerts.json*', (r) => (failAlerts ? r.fulfill({ status: 500, body: 'down' }) : r.continue()));
    await pm.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(mDoc({ flights: [['a', 'BR 384', 20, l2iso]] })) }));
    const out = {};
    for (const role of ['officer', 'public']) {
      await pm.goto(new URL(`m.html?role=${role}#/`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('#view-home [data-testid="levels-failed"]', { timeout: 10000 });
      if (role === 'officer') await pm.waitForSelector('#view-home [data-testid="risky-unknown"]', { timeout: 10000 });
      const home = await pm.locator('#view-home').textContent();
      await pm.evaluate(() => { location.hash = '#/c/CN'; });
      await pm.waitForSelector('[data-testid="country-card"][data-iso="CN"] [data-testid="levels-failed"]', { timeout: 10000 });
      const card = await pm.locator('[data-testid="country-card"]').textContent();
      const link = await pm.getAttribute('[data-testid="country-card"] [data-testid="levels-failed"] a', 'href');
      out[role] = { home, card, link };
    }
    failAlerts = false;
    await pm.click('[data-testid="country-card"] [data-retry-alerts]');
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="cdc-partial"]', { timeout: 10000 });
    const after = await pm.locator('[data-testid="country-card"]').textContent();
    // the standalone board: levels unknown → a notice, no L2+ button, a saved "L2+ only" choice does not empty the list
    failAlerts = true;
    await pm.evaluate(() => localStorage.setItem('safetravel.arrivals.cfg', JSON.stringify({ risk: true, win: 60 })));
    await pm.goto(new URL('arrivals.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#arrivals .arr-row', { timeout: 15000 });
    const board = await pm.evaluate(() => ({
      bar: document.querySelector('[data-testid="arrivals-levels-failed"]')?.hidden === false ? document.querySelector('[data-testid="arrivals-levels-failed"]').textContent : '',
      href: document.querySelector('[data-testid="arrivals-levels-failed"] a')?.href || '',
      l2: document.querySelector('[data-testid="arrivals-l2"]')?.hidden,
      rows: document.querySelectorAll('#arrivals .arr-row').length,
      body: document.querySelector('#arrivals .arr-body').textContent,
    }));
    await ctx.close();
    for (const role of ['officer', 'public']) {
      const { home, card, link } = out[role];
      assert(/疫情分級資料無法載入/.test(home) && !/目前沒有/.test(home.split('疫情快訊')[0]), `${role} home: ${home.slice(0, 160)}`);
      assert(!/未來 60 分鐘沒有/.test(home), `${role} home says no risky flights`);
      assert(/疫情分級資料無法載入/.test(card) && !/疾管署未列出此地/.test(card), `${role} card: ${card.slice(0, 160)}`);
      assert(/^https:\/\/www\.cdc\.gov\.tw\/InternationalEpidemicLevel\//.test(link || ''), `CDC link ${link}`);
    }
    assert(/最高等級/.test(after) && !/疫情分級資料無法載入/.test(after), `after retry: ${after.slice(0, 160)}`);
    assert(/分級資料無法載入/.test(board.bar) && /cdc\.gov\.tw/.test(board.href), `board notice "${board.bar}"`);
    assert(board.l2 === true && board.rows === 1 && !/第二級以上地區的班機/.test(board.body), `board: ${JSON.stringify(board)}`);
    assert(!errs.length, errs[0]);
    return 'officer + traveller home/card: unknown + CDC link; retry → CN card back; board: notice, filter paused, 1 row';
  });

  await check('m.html card: MOFA areas above the national level (TH, PS areas only) and CDC scope (CN highest level is provincial), both languages', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const card = async (iso) => {
      await pm.evaluate((x) => { location.hash = `#/c/${x}`; }, iso);
      await pm.waitForSelector(`[data-testid="country-card"][data-iso="${iso}"]`, { timeout: 10000 });
      await pm.waitForFunction(() => !/載入中|Loading/.test(document.querySelector('[data-testid="country-card"]').textContent), null, { timeout: 10000 });
      return pm.evaluate(() => {
        const c = document.querySelector('[data-testid="country-card"]');
        return {
          text: c.textContent.replace(/\s+/g, ' '),
          higher: c.querySelector('[data-testid="wl-higher"]')?.textContent || '',
          areas: [...c.querySelectorAll('[data-testid="wl-areas"] li')].map((li) => li.textContent.trim()),
          partial: c.querySelector('[data-testid="cdc-partial"]')?.textContent || '',
          scopes: [...c.querySelectorAll('.d-area')].map((x) => x.textContent),
        };
      });
    };
    await pm.goto(new URL('m.html?role=public#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const th = await card('TH');
    const ps = await card('PS');
    const cn = await card('CN');
    await pm.click('[data-testid="lang-toggle"]');
    const psEn = await card('PS');
    const cnEn = await card('CN');
    await ctx.close();
    assert(/部分地區較高/.test(th.higher) && th.areas.length >= 1 && /烏汶/.test(th.areas[0]), `TH ${JSON.stringify(th).slice(0, 200)}`);
    assert(!/未發布旅遊警示分級/.test(ps.text) && ps.areas.some((a) => /加薩走廊/.test(a)), `PS ${ps.text.slice(0, 200)}`);
    assert(psEn.areas.some((a) => /Gaza Strip/.test(a)) && /some areas only/.test(psEn.text), `PS en ${JSON.stringify(psEn.areas)}`);
    assert(/最高等級/.test(cn.partial) && /全境：第一級/.test(cn.text), `CN ${cn.partial} ${cn.text.slice(0, 200)}`);
    assert(cn.scopes.some((s) => /個地區/.test(s)) && cn.scopes.some((s) => s === '全境'), `CN scopes ${JSON.stringify(cn.scopes)}`);
    assert(/Highest level/.test(cnEn.partial) && cnEn.scopes.some((s) => /Nationwide/.test(s)), `CN en ${cnEn.partial} ${JSON.stringify(cnEn.scopes)}`);
    assert(!errs.length, errs[0]);
    return `TH higher ${th.areas.length} area(s); PS areas only (${ps.areas.length}); CN "${cn.partial}"`;
  });

  await check('m.html + board: an old flight snapshot is marked out of date (not "no risky flights"); a cancelled flight is never "arriving" or counted', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let doc = mDoc({ ageMin: 360, flights: [['cx', 'CI 909', 10, l2iso, 'cancelled']] });
    await pm.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-home [data-testid="m-flights-stale"]', { timeout: 10000 });
    const home = await pm.locator('#view-home').textContent();
    const homeRows = await pm.locator('#view-home .f-row').count();
    await pm.evaluate((x) => { location.hash = `#/c/${x}`; }, l2iso);
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="m-flights-stale"]', { timeout: 10000 });
    const cardRel = await pm.locator('[data-testid="country-card"] .f-row[data-fid="cx"] .f-time small').textContent();
    // fresh data: the flights tab lists the cancelled flight apart, without a countdown, and the L2+ count leaves it out
    doc = mDoc({ flights: [['cx', 'CI 909', 10, l2iso, 'cancelled'], ['ok', 'BR 101', 15, l2iso]] });
    await pm.evaluate(() => { location.hash = '#/flights'; document.dispatchEvent(new Event('visibilitychange')); }); // refetches arrivals.json
    await pm.waitForFunction(() => document.querySelectorAll('#view-flights .f-row').length === 2 && !document.querySelector('#view-flights [data-testid="m-flights-stale"]'), null, { timeout: 10000 });
    const fl = await pm.evaluate(() => {
      const heads = [...document.querySelectorAll('#view-flights .f-head')].map((h) => h.textContent);
      const first = document.querySelector('#view-flights .f-list .f-row');
      return { heads, first: first?.dataset.fid, risk: document.querySelector('[data-frisk]').textContent };
    });
    await pm.goto(new URL('arrivals.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#arrivals .arr-row', { timeout: 15000 });
    const board = await pm.evaluate(() => ({
      up: [...document.querySelectorAll('#arrivals .arr-sec-upcoming .arr-row')].map((r) => r.dataset.id),
      past: [...document.querySelectorAll('#arrivals .arr-sec-arrived .arr-row')].map((r) => r.dataset.id),
      cx: [...document.querySelectorAll('#arrivals .arr-sec-cancelled .arr-row')].map((r) => r.dataset.id),
      rel: document.querySelector('#arrivals .arr-row[data-id="cx"] .arr-rel')?.textContent,
      l2: document.querySelector('[data-testid="arrivals-l2"] b')?.textContent,
    }));
    await ctx.close();
    assert(/航班資料停在/.test(home) && /已逾期/.test(home) && !/未來 60 分鐘沒有/.test(home) && homeRows === 0, `home ${home.slice(0, 200)} rows ${homeRows}`);
    assert(cardRel === '取消', `card countdown "${cardRel}"`);
    assert(fl.first === 'ok' && fl.heads.some((h) => /已取消 · 1/.test(h)) && fl.heads.some((h) => /即將抵達 .* · 1$/.test(h)) && /1/.test(fl.risk), `flights ${JSON.stringify(fl)}`);
    assert(board.up.join() === 'ok' && !board.past.length && board.cx.join() === 'cx' && board.rel === '取消' && board.l2 === '1', `board ${JSON.stringify(board)}`);
    assert(!errs.length, errs[0]);
    return 'stale: home says out of date, card row "取消"; fresh: cancelled listed apart, L2+ count 1, board same';
  });

  // #42: a snapshot without a usable data time (tdx_updated / generated_at missing or unparsable) has an unknown age,
  // and unknown is never fresh: m.html and the board say "time unknown / cannot confirm", never "no risky flights"
  await check('m.html + board: flight data without a readable time is treated as out of date, never "no risky flights" (#42)', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let doc = mDoc({ flights: [] });
    delete doc.tdx_updated;
    delete doc.generated_at;
    await pm.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-home [data-testid="m-flights-stale"]', { timeout: 10000 });
    const home = await pm.locator('#view-home').textContent();
    await pm.evaluate(() => { location.hash = '#/flights'; });
    await pm.waitForSelector('#view-flights [data-testid="m-flights-stale"]', { timeout: 10000 });
    const fl = await pm.locator('#view-flights').textContent();
    await pm.goto(new URL('arrivals.html?l2=1', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="arrivals-stale"]:not([hidden])', { timeout: 15000 });
    const board = await pm.evaluate(() => ({
      bar: document.querySelector('[data-testid="arrivals-stale"]').textContent,
      status: document.querySelector('#arrivals .arr-status')?.textContent || '',
      empty: document.querySelector('#arrivals .arr-empty')?.textContent || '',
    }));
    // unparsable times, English
    doc = mDoc({ flights: [] });
    doc.tdx_updated = 'not-a-time';
    doc.generated_at = '';
    await pm.goto(new URL('m.html?role=officer&lang=en#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-home [data-testid="m-flights-stale"]', { timeout: 10000 });
    const homeEn = await pm.locator('#view-home').textContent();
    await ctx.close();
    assert(/沒有可辨識的更新時間/.test(home) && /已逾期/.test(home) && !/未來 60 分鐘沒有/.test(home), `home ${home.slice(0, 240)}`);
    assert(/沒有可辨識的更新時間/.test(fl) && !/此時段沒有/.test(fl), `flights tab ${fl.slice(0, 240)}`);
    assert(/沒有可辨識的更新時間/.test(board.bar) && /時間不明/.test(board.status) && !/此時段沒有/.test(board.empty) && /已逾期/.test(board.empty), `board ${JSON.stringify(board)}`);
    assert(/no readable update time/.test(homeEn) && !/No flights from level 2\+ areas in the next 60/.test(homeEn), `home en ${homeEn.slice(0, 240)}`);
    assert(!errs.length, errs[0]);
    return 'missing / unparsable time → stale + "time unknown" on home, flights tab and board';
  });

  await check('m.html + board: a 3-hour-old flight snapshot that claims an absurd update interval is still out of date (#49)', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const old = new Date(Date.now() - 180 * 60000).toISOString();
    const out = {};
    for (const [name, rm] of [['huge', { day: 99999, night: 99999 }], ['zero', { day: 0, night: 0 }], ['text', { day: '99999', night: '99999' }], ['fraction', { day: 9999.5, night: 9999.5 }]]) {
      const doc = mDoc({ flights: [] });
      doc.tdx_updated = old;
      doc.generated_at = old;
      doc.refresh_minutes = rm;
      await pm.unroute('**/data/arrivals.json*');
      await pm.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
      await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('#view-home [data-testid="m-flights-stale"]', { timeout: 10000 });
      const home = await pm.locator('#view-home').textContent();
      await pm.goto(new URL('arrivals.html?l2=1&lang=en', BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('[data-testid="arrivals-stale"]:not([hidden])', { timeout: 15000 });
      const rule = await pm.evaluate(async (d) => {
        const m = await import('./js/arrivals.js');
        return { every: m.refreshEvery(d), stale: m.arrivalsStale(d), max: m.REFRESH_MAX_MIN };
      }, doc);
      out[name] = { home, rule };
    }
    // the real schedule is believed as it is: 30 min at night, 10 by day, up to the limit
    const real = await pm.evaluate(async () => {
      const m = await import('./js/arrivals.js');
      const at = (h) => Date.parse(`2026-12-20T${h}:00:00+08:00`);
      return [m.refreshEvery({ refresh_minutes: { day: 10, night: 30, night_until: 5 } }, at('03')), m.refreshEvery({ refresh_minutes: { day: 10, night: 30, night_until: 5 } }, at('14')),
        m.refreshEvery({ refresh_minutes: { day: 180, night: 180 } }, at('14')), m.refreshEvery({ refresh_minutes: { day: 181, night: 181 } }, at('14'))];
    });
    await ctx.close();
    for (const [name, o] of Object.entries(out)) {
      assert(o.rule.every === 10 && o.rule.stale.stale === true && o.rule.stale.limit === 25 && o.rule.max === 180, `${name}: rule ${JSON.stringify(o.rule)}`);
      assert(/已逾期/.test(o.home) && !/未來 60 分鐘沒有/.test(o.home), `${name}: home ${o.home.slice(0, 200)}`);
    }
    assert(JSON.stringify(real) === '[30,10,180,10]', `real schedule ${JSON.stringify(real)}`);
    assert(!errs.length, errs[0]);
    return 'interval 99999 / 0 / text / fraction → 10 min rule, 3 h old snapshot stale on home and board; 30 / 10 / 180 believed, 181 not';
  });

  await check('airport routes: Taoyuan by default; menu switches add 松山/高雄 (stored, at least one stays), ?hubs= pins, the board follows', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    const ph = await ctx.newPage();
    const errs = [];
    ph.on('pageerror', (e) => errs.push(e.message));
    await ph.addInitScript(() => { try { localStorage.setItem('safetravel.spotlight.autoopen', 'off'); } catch (e) { /* ignore */ } });
    const real = await (await fetch(new URL('data/flights.json', BASE_URL))).json();
    const ap = await (await fetch(new URL('data/airports.json', BASE_URL))).json();
    const hub = (code, list) => {
      const routes = list.map(([iata, n]) => ({ iata, city_en: ap[iata].city, city_zh: ap[iata].city, country: ap[iata].country,
        lat: ap[iata].lat, lon: ap[iata].lon, departures: n, arrivals: n, airlines: ['XX'] }));
      const n = routes.reduce((x, r) => x + r.arrivals, 0);
      return { hub: { iata: code, name_zh: code, name_en: code, short_zh: code, short_en: code, lat: ap[code].lat, lon: ap[code].lon, site: 'https://example.org/' },
        date: real.date, routes, totals: { departures: n, arrivals: n, destinations: routes.length, unmatched: 0 } };
    };
    const flights = { ...real, hubs: { TSA: hub('TSA', [['HND', 6], ['GMP', 4]]), TNN: hub('TNN', []), KHH: hub('KHH', [['NRT', 4], ['MNL', 2]]) } };
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, airport, from, country) => ({ id, airport, flight: `XX ${id}`, airline: 'XX', codeshares: [], from, from_zh: from, from_en: from, country,
      lat: ap[from].lat, lon: ap[from].lon, terminal: '1', gate: '', checkpoint: null, apron: '', scheduled: iso(20), estimated: iso(20), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' });
    const arr = { generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 1, checkpoints: [] },
        TSA: { name_zh: '松山', name_en: 'Songshan', lat: 25.07, lon: 121.55, flights: 1, checkpoints: [] },
        KHH: { name_zh: '高雄', name_en: 'Kaohsiung', lat: 22.58, lon: 120.35, flights: 1, checkpoints: [] } },
      flights: [fl('1', 'TPE', 'NRT', 'JP'), fl('2', 'TSA', 'HND', 'JP'), fl('3', 'KHH', 'MNL', 'PH')] };
    await ph.route('**/data/flights.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(flights) }));
    await ph.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(arr) }));
    const ready = () => ph.waitForFunction(() => window.__safetravel?.hubs && document.querySelectorAll('g.dest').length > 0, null, { timeout: 30000 });
    const st = () => ph.evaluate(() => ({ hubs: window.__safetravel.hubs.list().join(), stored: localStorage.getItem('safetravel.hubs'),
      title: document.querySelector('.fh-title').textContent, legend: document.querySelector('#legend').textContent,
      home: document.querySelector('.home-label').textContent,
      khhDots: [...document.querySelectorAll('g.dest')].filter((g) => g.dataset.hubs.includes('KHH')).map((g) => g.dataset.iata).sort().join() }));
    await ph.goto(BASE_URL, { waitUntil: 'load' });
    await ready();
    const d0 = await st();
    await ph.click('[data-testid="menu-toggle"]');
    const items = await ph.$$eval('[data-testid="menu-hubs"] [data-hub]', (bs) => bs.map((b) => `${b.dataset.hub}:${b.getAttribute('aria-checked')}${b.getAttribute('aria-disabled') ? '-' : ''}`));
    const tnnText = await ph.textContent('[data-hub="TNN"]');
    await ph.click('[data-hub="TNN"]', { force: true }); // no flights today: stays off
    await ph.click('[data-hub="KHH"]');
    const d1 = await st();
    await ph.click('[data-hub="TPE"]');
    await ph.click('[data-hub="KHH"]'); // the last one: stays on
    const d2 = await st();
    await ph.click('[data-hub-board="TSA"]');
    await ph.waitForFunction(() => !document.querySelector('#arrivals').hidden, null, { timeout: 5000 });
    const boardAirport = await ph.inputValue('#arrivals .arr-airport');
    const d3 = await st();
    await ph.selectOption('#arrivals .arr-airport', 'TPE'); // picking Taoyuan on the board brings its routes back
    const d4 = await st();
    await ph.evaluate(() => window.__safetravel.arrivals.setOn(false));
    await ph.goto(new URL('?hubs=KHH', BASE_URL).href, { waitUntil: 'load' });
    await ready();
    const q = await st();
    await ctx.close();
    assert(d0.hubs === 'TPE' && d0.title === 'TPE 航線雷達' && !d0.khhDots, `default ${JSON.stringify(d0)}`);
    assert(items.join() === 'TPE:true,TSA:false,RMQ:false-,TNN:false-,KHH:false', `menu ${items}`);
    assert(/沒有國際航班/.test(tnnText), `TNN ${tnnText.replace(/\s+/g, ' ')}`);
    assert(d1.hubs === 'TPE,KHH' && d1.stored === 'TPE,KHH' && d1.khhDots === 'MNL,NRT' && /高雄 KHH/.test(d1.legend) && d1.title.includes('KHH'), `KHH on ${JSON.stringify(d1)}`);
    assert(d2.hubs === 'KHH' && d2.stored === 'KHH' && d2.home === '基地 · KHH', `last one stays ${JSON.stringify(d2)}`);
    assert(d0.home === '基地 · TPE' && d1.home === '基地 · TPE · KHH', `home label ${d0.home} / ${d1.home}`);
    assert(boardAirport === 'TSA' && d3.hubs === 'TSA,KHH', `board TSA ${boardAirport} ${JSON.stringify(d3)}`);
    assert(d4.hubs === 'TPE,TSA,KHH', `board TPE ${JSON.stringify(d4)}`);
    assert(q.hubs === 'KHH' && q.stored === 'TPE,TSA,KHH' && q.title === 'KHH 航線雷達', `?hubs=KHH ${JSON.stringify(q)}`);
    assert(!errs.length, errs[0]);
    return 'TPE → +KHH → KHH only → board TSA adds TSA → board TPE adds TPE; ?hubs=KHH not stored';
  });

  await check('m.html: a tampered stored setting cannot inject markup or redirect', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    await pm.addInitScript(() => {
      try {
        localStorage.setItem('safetravel.m.flights', JSON.stringify({
          risk: '"><meta http-equiv=refresh content="0;url=https://example.org/x"><i x="', airport: '"><img src=x>', win: '<b>', cps: ['A', '<i>'],
        }));
      } catch (e) { /* ignore */ }
    });
    await pm.goto(new URL('m.html?role=officer#/flights', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-flights [data-frisk]', { timeout: 15000 });
    await pm.waitForTimeout(1200); // a meta refresh would have fired by now
    const r = await pm.evaluate(() => ({
      here: location.origin + location.pathname, meta: document.querySelectorAll('meta[http-equiv="refresh"], #view-flights img').length,
      pressed: document.querySelector('[data-frisk]').getAttribute('aria-pressed'), airport: document.querySelector('[data-fairport]').value,
    }));
    await pm.evaluate(() => localStorage.removeItem('safetravel.m.flights'));
    await ctx.close();
    assert(r.here === new URL('m.html', BASE_URL).href && r.meta === 0, `navigated or injected: ${JSON.stringify(r)}`);
    assert(r.pressed === 'false' && /^[A-Z]{3}$/.test(r.airport), `state ${JSON.stringify(r)}`);
    assert(!errs.length, errs[0]);
    return 'payload ignored: still on m.html, risk filter off, airport TPE';
  });

  // #68 #69 #72: quick check first screen, back through the search, the officer home and the board link follow the flights tab
  await check('m.html first screen (#68): 320/390/414 zh + en — no chooser, search on screen, staff entry, 8 popular + more, levels behind a button, text size reachable, card next steps early', async () => {
    const out = [];
    for (const [w, h] of [[320, 640], [390, 844], [414, 896]]) {
      for (const lang of ['zh-Hant', 'en']) {
        const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
        const pm = await ctx.newPage();
        const errs = [];
        pm.on('pageerror', (e) => errs.push(e.message));
        await pm.goto(new URL(`m.html?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
        await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
        const home = await pm.evaluate(() => {
          const vis = (sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.bottom <= innerHeight && r.top >= 0; };
          return {
            dialog: !!document.querySelector('dialog[open], #site-menu:not([hidden])'), search: vis('#m-q'), staff: vis('[data-testid="staff-entry"]'),
            chips: document.querySelectorAll('[data-testid="popular"] .m-chip[data-iso]').length, more: !!document.querySelector('[data-testid="popular-more"]'),
            levelsHidden: document.querySelector('#m-levels')?.hidden, settings: vis('[data-testid="menu-toggle"]'),
            over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        await pm.evaluate(() => { location.hash = '#/c/JP'; });
        await pm.waitForSelector('[data-testid="country-card"][data-iso="JP"] [data-testid="card-next"]', { timeout: 10000 });
        await pm.waitForFunction(() => !/載入中|Loading/.test(document.querySelector('[data-testid="country-card"]').textContent), null, { timeout: 10000 });
        const card = await pm.evaluate(() => {
          const c = document.querySelector('[data-testid="country-card"]');
          const blocks = [...c.children];
          const idx = (sel) => blocks.findIndex((b) => b.matches(sel) || b.querySelector(sel));
          const trip = c.querySelector('[data-testid="card-trip"]');
          return { y: Math.round(trip.getBoundingClientRect().top + scrollY), h: innerHeight, href: trip.getAttribute('href'),
            clinics: c.querySelector('[data-testid="card-clinics"]')?.getAttribute('href'), next: idx('[data-testid="card-next"]'), news: idx('.n-list, .c-block:has(.n-list)'),
            mofa: blocks.findIndex((b) => /外交部|MOFA/.test(b.querySelector('h3')?.textContent || '')) };
        });
        await ctx.close();
        const tag = `${w} ${lang}`;
        assert(!home.dialog && home.search && home.staff && home.settings && home.over <= 1, `${tag} home ${JSON.stringify(home)}`);
        assert(home.chips === 8 && home.more && home.levelsHidden === true, `${tag} lists ${JSON.stringify(home)}`);
        assert(card.href === 'trip.html?from=m#JP' && card.clinics === 'trip.html?from=m#clinics' && card.mofa < card.next && (card.news < 0 || card.next < card.news), `${tag} card ${JSON.stringify(card)}`);
        // + 20 px: after midnight the data bar shows yesterday's time with its date and takes a second line at 320 px
        assert(card.y <= card.h * 1.6 + 20, `${tag} trip link at y ${card.y} (${(card.y / card.h).toFixed(2)} screens)`);
        assert(!errs.length, errs[0]);
        out.push(`${w}${lang === 'en' ? 'en' : 'zh'}:${(card.y / card.h).toFixed(2)}`);
      }
    }
    // interactions at 320 px: more destinations, level lists, settings panel (text size remembered), staff entry
    const ctx = await page.context().browser().newContext({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    await pm.goto(new URL('m.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="popular-more"]', { timeout: 10000 });
    await pm.tap('[data-testid="popular-more"]');
    const allPop = await pm.evaluate(() => ({ n: document.querySelectorAll('[data-testid="popular"] .m-chip[data-iso]').length, exp: document.querySelector('[data-testid="popular-more"]').getAttribute('aria-expanded') }));
    await pm.tap('[data-testid="levels-toggle"]');
    const lv = await pm.evaluate(() => ({ hidden: document.querySelector('#m-levels').hidden, chips: document.querySelectorAll('#m-levels .m-chip').length, exp: document.querySelector('[data-testid="levels-toggle"]').getAttribute('aria-expanded') }));
    // text size and light / dark live in the menu on narrow phones (js/site-menu.js)
    await pm.tap('[data-testid="menu-toggle"]');
    await pm.waitForSelector('[data-testid="site-menu"]:not([hidden])', { timeout: 3000 });
    await pm.tap('[data-testid="sm-size"] [data-value="l"]');
    await pm.tap('[data-testid="sm-theme"] [data-value="dark"]');
    const set = await pm.evaluate(() => ({ ts: document.documentElement.dataset.ts, stored: localStorage.getItem('safetravel.textSize'), theme: document.documentElement.dataset.theme,
      pressed: document.querySelector('[data-testid="sm-size"] [data-value="l"]').getAttribute('aria-pressed') }));
    await pm.keyboard.press('Escape');
    const closed = await pm.evaluate(() => document.querySelector('[data-testid="site-menu"]').hidden);
    await pm.reload({ waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const tsKept = await pm.evaluate(() => document.documentElement.dataset.ts);
    await pm.tap('[data-testid="staff-entry"]');
    await pm.waitForSelector('#view-home [data-go="flights"]', { timeout: 5000 });
    const staff = await pm.evaluate(() => ({ role: localStorage.getItem('safetravel.role'), tab: !document.querySelector('[data-testid="tab-flights"]').hidden, entry: !!document.querySelector('[data-testid="staff-entry"]') }));
    await ctx.close();
    assert(allPop.n === 15 && allPop.exp === 'true', `more destinations ${JSON.stringify(allPop)}`);
    assert(!lv.hidden && lv.chips > 0 && lv.exp === 'true', `level lists ${JSON.stringify(lv)}`);
    assert(set.ts === 'l' && set.stored === 'l' && set.theme === 'dark' && set.pressed === 'true' && closed && tsKept === 'l', `settings ${JSON.stringify(set)} closed ${closed} after reload ${tsKept}`);
    assert(staff.role === 'officer' && staff.tab && !staff.entry, `staff entry ${JSON.stringify(staff)}`);
    return `trip link (screens): ${out.join(' ')}; more → 15; levels open; text size L kept; staff entry → officer`;
  });

  await check('m.html back (#69): search 東京 → airport → card → back (in-page and browser) restores the query and results; lists keep their place; a shared card goes home; a hand-picked role survives a reload', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    await pm.goto(new URL('m.html?role=public', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const pickAirport = async () => {
      await pm.focus('#m-q');
      await pm.fill('#m-q', '東京');
      await pm.waitForFunction(() => [...document.querySelectorAll('#m-results li[data-i]')].some((li) => /機場/.test(li.querySelector('.r-kind').textContent)), null, { timeout: 8000 });
      const i = await pm.evaluate(() => [...document.querySelectorAll('#m-results li[data-i]')].find((li) => /機場/.test(li.querySelector('.r-kind').textContent)).dataset.i);
      await pm.tap(`#m-results li[data-i="${i}"]`);
      await pm.waitForSelector('#view-card:not([hidden]) [data-testid="country-card"][data-iso="JP"]', { timeout: 5000 });
      return i;
    };
    const homeState = () => pm.evaluate(() => ({ home: !document.querySelector('#view-home').hidden, q: document.querySelector('#m-q').value,
      shown: !document.querySelector('#m-results').hidden, sel: document.querySelector('#m-results li[aria-selected="true"]')?.dataset.i, url: location.search }));
    const i1 = await pickAirport();
    const inCard = await pm.evaluate(() => document.querySelector('#m-q').value);
    await pm.tap('#view-card [data-back]');
    await pm.waitForSelector('#view-home:not([hidden])', { timeout: 5000 });
    await pm.waitForSelector('#m-results:not([hidden]) li[data-i]', { timeout: 5000 });
    const back1 = await homeState();
    await pm.tap('.m-head', { position: { x: 4, y: 4 } }); // a tap elsewhere closes the restored list
    const closedByTap = await pm.evaluate(() => document.querySelector('#m-results').hidden);
    const i2 = await pickAirport();
    await pm.goBack();
    await pm.waitForSelector('#view-home:not([hidden])', { timeout: 5000 });
    await pm.waitForSelector('#m-results:not([hidden]) li[data-i]', { timeout: 5000 });
    const back2 = await homeState();
    // chosen with the keyboard: back puts the focus in the search box again
    await pm.fill('#m-q', 'Thailand');
    await pm.waitForSelector('#m-results li[data-iso="TH"]', { timeout: 5000 });
    await pm.keyboard.press('Enter');
    await pm.waitForSelector('#view-card:not([hidden]) [data-testid="country-card"][data-iso="TH"]', { timeout: 5000 });
    await pm.focus('#view-card [data-back]');
    await pm.keyboard.press('Enter');
    await pm.waitForSelector('#view-home:not([hidden])', { timeout: 5000 });
    const kb = await pm.evaluate(() => ({ el: document.activeElement.id, q: document.querySelector('#m-q').value }));
    // a list: open the level lists, scroll to a level 2 country, open it, come back to the same place
    await pm.fill('#m-q', '');
    await pm.evaluate(() => document.activeElement.blur());
    await pm.tap('[data-testid="levels-toggle"]');
    const chipIso = await pm.evaluate(() => { const c = [...document.querySelectorAll('#m-levels .m-chip[data-iso]')].pop(); c.scrollIntoView({ block: 'center' }); return c.dataset.iso; });
    await pm.waitForTimeout(100);
    const y0 = await pm.evaluate(() => Math.round(scrollY));
    await pm.tap(`#m-levels .m-chip[data-iso="${chipIso}"]`);
    await pm.waitForSelector(`[data-testid="country-card"][data-iso="${chipIso}"]`, { timeout: 5000 });
    await pm.tap('#view-card [data-back]');
    await pm.waitForSelector('#view-home:not([hidden])', { timeout: 5000 });
    await pm.waitForTimeout(100);
    const y1 = await pm.evaluate(() => ({ y: Math.round(scrollY), open: !document.querySelector('#m-levels').hidden, q: document.querySelector('#m-q').value }));
    // the outbreak news filter still survives browser Back
    await pm.tap('[data-testid="tab-news"]');
    await pm.waitForSelector('#view-news [data-nrisk="1"]', { timeout: 5000 });
    await pm.tap('#view-news [data-nrisk="1"]');
    await pm.tap('#view-news .n-item .m-chip[data-iso]');
    await pm.waitForSelector('#view-card:not([hidden])', { timeout: 5000 });
    await pm.goBack();
    await pm.waitForSelector('#view-news:not([hidden])', { timeout: 5000 });
    const filt = await pm.getAttribute('#view-news [data-nrisk="1"]', 'aria-pressed');
    // a card opened from a shared link: back goes to the start view of the quick check, not off the site
    const p2 = await ctx.newPage();
    await p2.goto(new URL('m.html?role=public#/c/JP', BASE_URL).href, { waitUntil: 'load' });
    await p2.waitForSelector('[data-testid="country-card"][data-iso="JP"]', { timeout: 10000 });
    await p2.tap('#view-card [data-back]');
    await p2.waitForSelector('#view-home:not([hidden])', { timeout: 5000 });
    const shared = await p2.evaluate(() => ({ path: location.pathname, hash: location.hash, q: document.querySelector('#m-q').value }));
    // role: a link sets it and ?role= leaves the address; changed by hand, a reload keeps the new role
    await p2.goto(new URL('m.html?role=officer&lang=zh-Hant', BASE_URL).href, { waitUntil: 'load' });
    await p2.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const r0 = await p2.evaluate(() => document.documentElement.dataset.role);
    const r0s = await p2.evaluate(() => location.search); // applied and stored: the address no longer carries it
    await p2.click('[data-testid="menu-toggle"]');
    await p2.waitForSelector('#site-menu:not([hidden])', { timeout: 3000 });
    await p2.click('[data-testid="sm-role"] [data-value="public"]');
    await p2.keyboard.press('Escape');
    const r1 = await p2.evaluate(() => ({ role: document.documentElement.dataset.role, search: location.search }));
    await p2.reload({ waitUntil: 'load' });
    await p2.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const r2 = await p2.evaluate(() => document.documentElement.dataset.role);
    // an old address with ?role=officer, reloaded: the role picked since wins
    await p2.goto(new URL('m.html?role=officer', BASE_URL).href, { waitUntil: 'load' }); // a fresh link still sets it
    await p2.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const r3 = await p2.evaluate(() => document.documentElement.dataset.role);
    await p2.evaluate(() => localStorage.setItem('safetravel.role', 'public')); // as if changed in another tab
    await p2.reload({ waitUntil: 'load' });
    await p2.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const r4 = await p2.evaluate(() => ({ role: document.documentElement.dataset.role, search: location.search }));
    await ctx.close();
    assert(inCard === '', `query left in the box on the card: ${inCard}`);
    assert(back1.home && back1.q === '東京' && back1.shown && back1.sel === i1 && !/東京|%E6/.test(back1.url), `in-page back ${JSON.stringify(back1)}`);
    assert(closedByTap, 'a tap elsewhere did not close the restored results');
    assert(back2.home && back2.q === '東京' && back2.shown && back2.sel === i2, `browser back ${JSON.stringify(back2)}`);
    assert(kb.el === 'm-q' && kb.q === 'Thailand', `keyboard back ${JSON.stringify(kb)}`);
    assert(y0 > 200 && Math.abs(y1.y - y0) <= 4 && y1.open && y1.q === '', `list position ${y0} → ${JSON.stringify(y1)}`);
    assert(filt === 'true', `news filter after Back ${filt}`);
    assert(shared.path.endsWith('/m.html') && (shared.hash === '#/' || shared.hash === '') && shared.q === '', `shared card back ${JSON.stringify(shared)}`);
    assert(r0 === 'officer' && r0s === '?lang=zh-Hant' && r1.role === 'public' && r1.search === '?lang=zh-Hant' && r2 === 'public', `role ${r0} (${r0s}) → ${JSON.stringify(r1)} → reload ${r2}`);
    assert(r3 === 'officer' && r4.role === 'public' && !r4.search.includes('role='), `link ${r3}, reload after a change elsewhere ${JSON.stringify(r4)}`);
    assert(!errs.length, errs[0]);
    return `東京 → airport #${i1} → JP → back: query + results (#${back1.sel}); browser back same; list y ${y0}→${y1.y}; news filter kept; shared card → home; role kept on reload`;
  });

  await check('m.html officer home + board link (#72): home follows the flights tab airport (TPE / KHH), A+C, reset, 30/60/120/all, L2+ → l2=1; missing or failed data never says "no risky flights"', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, airport, terminal, checkpoint, min) => ({ id, airport, flight: `XX ${id}`, airline: 'XX', codeshares: [], from: 'XXA', from_zh: `城${id}`, from_en: `City ${id}`,
      country: l2iso, lat: 20, lon: 110, terminal, gate: checkpoint ? `${checkpoint}1` : '', checkpoint, apron: '', scheduled: iso(min), estimated: iso(min), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' });
    const base = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) }, refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 3, checkpoints: [
        { id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }] },
      KHH: { name_zh: '高雄', name_en: 'Kaohsiung', lat: 22.58, lon: 120.35, flights: 1, checkpoints: [] } },
      flights: [fl('t1', 'TPE', '1', 'A', 10), fl('t2', 'TPE', '2', 'C', 20), fl('t3', 'TPE', '1', 'B', 30), fl('k1', 'KHH', '', '', 15)],
    };
    let mode = 'both';
    await pm.route('**/data/arrivals.json*', (r) => {
      if (mode === 'fail') return r.fulfill({ status: 503, body: '' });
      const doc = mode === 'tpe' ? { ...base, airports: { TPE: base.airports.TPE }, flights: base.flights.filter((f) => f.airport === 'TPE') } : base;
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) });
    });
    const home = async () => {
      await pm.tap('[data-testid="tab-home"]');
      await pm.waitForSelector('#view-home .m-sec h2 small', { timeout: 5000 });
      await pm.waitForFunction(() => !/載入中/.test(document.querySelector('#view-home .m-sec').textContent), null, { timeout: 5000 });
      return pm.evaluate(() => { const s = document.querySelector('#view-home .m-sec'); return { sub: s.querySelector('h2 small').textContent, rows: [...s.querySelectorAll('.f-row')].map((r) => r.dataset.fid).join(), text: s.textContent }; });
    };
    const flights = async () => { await pm.tap('[data-testid="tab-flights"]'); await pm.waitForSelector('#view-flights [data-fairport]', { timeout: 5000 }); };
    const link = () => pm.getAttribute('[data-testid="m-board-link"]', 'href');
    await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    const h0 = await home();
    await flights();
    await pm.selectOption('[data-fairport]', 'KHH');
    const khhLink = await link();
    const h1 = await home();
    await flights();
    await pm.selectOption('[data-fairport]', 'TPE');
    await pm.tap('[data-fcp="C"]');
    await pm.tap('[data-fcp="A"]');
    const wins = {};
    for (const w of ['30', '60', '120', '0']) { await pm.tap(`[data-fwin="${w}"]`); wins[w] = await link(); }
    await pm.tap('[data-frisk]');
    const riskLink = await link();
    const h2 = await home();
    await flights();
    await pm.tap('[data-fcp=""]');
    await pm.tap('[data-frisk]');
    const resetLink = await link();
    const h3 = await home();
    // the stored airport is not in the data (KHH missing), then the file fails altogether
    await flights();
    await pm.selectOption('[data-fairport]', 'KHH');
    mode = 'tpe';
    await pm.goto(new URL('m.html?role=officer&reload=1#/', BASE_URL).href, { waitUntil: 'load' }); // a new document, not a hash change
    await pm.waitForSelector('#view-home [data-testid="risky-nodata"]', { timeout: 10000 });
    const nodata = await pm.locator('#view-home .m-sec').first().textContent();
    mode = 'fail';
    await pm.goto(new URL('m.html?role=officer&reload=2#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-home [data-testid="risky-failed"]', { timeout: 10000 });
    const failed = await pm.locator('#view-home .m-sec').first().textContent();
    await ctx.close();
    assert(/桃園機場 TPE · 未來 60 分鐘/.test(h0.sub) && h0.rows === 't1,t2,t3', `TPE home ${JSON.stringify(h0)}`);
    assert(/高雄機場 KHH/.test(h1.sub) && h1.rows === 'k1', `KHH home ${JSON.stringify(h1)}`);
    assert(khhLink === 'arrivals.html?arr=KHH&win=60&l2=0', `KHH board ${khhLink}`);
    assert(wins['30'] === 'arrivals.html?arr=TPE-AC&win=30&l2=0' && wins['60'].endsWith('win=60&l2=0') && wins['120'].endsWith('win=120&l2=0') && wins['0'] === 'arrivals.html?arr=TPE-AC&win=all&l2=0', `windows ${JSON.stringify(wins)}`);
    assert(riskLink === 'arrivals.html?arr=TPE-AC&win=all&l2=1', `L2+ board ${riskLink}`);
    assert(/桃園機場 TPE 檢疫站 A·C/.test(h2.sub) && h2.rows === 't1,t2', `A+C home ${JSON.stringify(h2)}`);
    assert(resetLink === 'arrivals.html?arr=TPE&win=all&l2=0' && h3.rows === 't1,t2,t3' && !/檢疫站/.test(h3.sub), `reset ${resetLink} ${JSON.stringify(h3)}`);
    assert(/KHH 目前沒有航班資料/.test(nodata) && !/沒有來自第二級/.test(nodata), `no data: ${nodata.slice(0, 160)}`);
    assert(/無法|失敗/.test(failed) && !/沒有來自第二級/.test(failed), `failed: ${failed.slice(0, 160)}`);
    assert(!errs.length, errs[0]);
    return `home TPE → KHH → TPE A·C; board ${riskLink}; reset ${resetLink}; KHH missing / file failed: said so`;
  });

  await check('phone menu: header keeps board + menu, the sheet lists the 5 pages and switches with their state', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const ph = await ctx.newPage();
    await ph.addInitScript(() => { try { localStorage.setItem('safetravel.mpromo', 'off'); } catch (e) { /* ignore */ } });
    await ph.goto(BASE_URL, { waitUntil: 'load' });
    await ph.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    const head = await ph.evaluate(() => ['menu-toggle', 'arrivals-toggle', 'theme-toggle', 'watch-toggle', 'lang-toggle']
      .map((id) => [id, document.querySelector(`[data-testid="${id}"]`).getClientRects().length > 0]));
    await ph.tap('[data-testid="menu-toggle"]');
    const links = await ph.$$eval('#phone-menu a.pm-item', (as) => as.map((a) => a.getAttribute('href')));
    const before = await ph.evaluate(() => document.documentElement.dataset.theme);
    await ph.tap('#phone-menu [data-proxy="theme-toggle"]');
    const after = await ph.evaluate(() => ({ theme: document.documentElement.dataset.theme, open: !document.querySelector('#phone-menu').hidden,
      state: document.querySelector('#phone-menu [data-proxy="theme-toggle"] .pm-state').textContent }));
    await ph.tap('#phone-menu [data-proxy="arrivals-toggle"]');
    const board = await ph.evaluate(() => !document.querySelector('#arrivals').hidden && document.querySelector('#phone-menu').hidden);
    await ctx.close();
    const shown = Object.fromEntries(head);
    assert(shown['menu-toggle'] && shown['arrivals-toggle'] && !shown['theme-toggle'] && !shown['watch-toggle'] && !shown['lang-toggle'], `header ${JSON.stringify(shown)}`);
    assert(links.join() === 'm.html,trip.html,arrivals.html,slide.html,help.html', `pages ${links}`);
    assert(after.theme !== before && after.open && after.state, `theme switch ${JSON.stringify(after)}`);
    assert(board, 'the board did not open from the menu');
    return '5 pages, switches keep the sheet open, the board closes it';
  });

  await check('help.html: both languages, every contents link has its section, #sources works in English, footer links here', async () => {
    const foot = await page.evaluate(() => ({ help: document.querySelector('[data-testid="footer-help-link"]')?.getAttribute('href'),
      more: document.querySelector('.foot-more')?.getAttribute('href') }));
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const ph = await ctx.newPage();
    const errs = [];
    ph.on('pageerror', (e) => errs.push(e.message));
    ph.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await ph.goto(new URL('help.html', BASE_URL).href, { waitUntil: 'load' });
    await ph.waitForSelector('body[data-ready="1"]');
    const toc = await ph.evaluate(() => [...document.querySelectorAll('.toc a')].map((a) => a.getAttribute('href')).filter((h) => !document.getElementById(h.slice(1))));
    const zh = await ph.evaluate(() => ({ zh: !document.querySelector('[data-lang="zh"]').hidden, en: !document.querySelector('[data-lang="en"]').hidden,
      over: document.documentElement.scrollWidth - innerWidth, secs: document.querySelectorAll('[data-lang="zh"] section').length }));
    await ph.tap('[data-testid="lang-toggle"]');
    await ph.goto(new URL('index.html', BASE_URL).href);
    await ph.goto(new URL('help.html#sources', BASE_URL).href, { waitUntil: 'load' });
    await ph.waitForSelector('body[data-ready="1"]');
    await ph.waitForTimeout(300);
    const en = await ph.evaluate(() => ({ lang: document.documentElement.lang, top: Math.round(document.getElementById('en-sources').getBoundingClientRect().top),
      secs: document.querySelectorAll('[data-lang="en"] section').length }));
    await ctx.close();
    assert(foot.help === 'help.html' && foot.more === 'help.html#sources', `footer ${JSON.stringify(foot)}`);
    assert(!toc.length, `contents links without a section: ${toc}`);
    assert(zh.zh && !zh.en && zh.over <= 1 && zh.secs >= 11, `zh ${JSON.stringify(zh)}`);
    assert(en.lang === 'en' && en.top >= 0 && en.top < 200 && en.secs === zh.secs, `en ${JSON.stringify(en)}`);
    assert(!errs.length, errs[0]);
    return `${zh.secs} sections in both languages, #sources → #en-sources`;
  });

  await check('country panel: drag its head to float it (remembered after reload), the dock button puts it back', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1600, height: 900 } });
    const pp = await ctx.newPage();
    await pp.goto(`${BASE_URL}#/country/JP`, { waitUntil: 'load' });
    await pp.waitForFunction(() => document.querySelector('#panel')?.classList.contains('is-open'), null, { timeout: 30000 });
    // the slide-in has ended (a fixed wait is too short on a busy machine)
    await pp.waitForFunction(() => { const p = document.querySelector('#panel'); return !p.getAnimations().length && /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/.test(getComputedStyle(p).transform); }, null, { timeout: 10000 });
    const r0 = await pp.locator('#panel').boundingBox();
    await pp.mouse.move(r0.x + 140, r0.y + 18);
    await pp.mouse.down();
    await pp.mouse.move(r0.x - 100, r0.y + 60, { steps: 6 });
    await pp.mouse.move(r0.x - 400, r0.y + 80, { steps: 6 });
    await pp.mouse.up();
    const r1 = await pp.locator('#panel').boundingBox();
    const fl = await pp.evaluate(() => document.querySelector('#panel').classList.contains('is-floating') && !document.querySelector('.panel-dock').hidden);
    await pp.reload({ waitUntil: 'load' });
    await pp.waitForFunction(() => document.querySelector('#panel')?.classList.contains('is-open'), null, { timeout: 30000 });
    await pp.waitForTimeout(700); // slide-in transition
    const r2 = await pp.locator('#panel').boundingBox();
    await pp.click('.panel-dock');
    const r3 = await pp.locator('#panel').boundingBox();
    const stored = await pp.evaluate(() => localStorage.getItem('safetravel.panel.pos'));
    await ctx.close();
    assert(fl && Math.abs(r1.x - (r0.x - 400 - 140)) < 3, `not floating where dropped: ${JSON.stringify(r0)} → ${JSON.stringify(r1)}`);
    assert(Math.abs(r2.x - r1.x) < 3 && Math.abs(r2.y - r1.y) < 3, `position not remembered: ${JSON.stringify(r2)}`);
    assert(Math.abs(r3.x - r0.x) < 3 && stored === '{}', `dock: ${JSON.stringify(r3)} ${stored}`);
    return 'floats, survives a reload, docks back';
  });

  await check('extras: kiosk destination buttons, typed traveller brief with a QR code, level patterns with a menu switch, board L2 count and stale banner', async () => {
    const browser = page.context().browser();
    // 1. ?ask=1: "where to?" buttons beside the search box open a country in one tap; off by default, also on kiosks
    let ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, hasTouch: true });
    let pk = await ctx.newPage();
    const errs = [];
    pk.on('pageerror', (e) => errs.push(e.message));
    await pk.addInitScript(() => { try { localStorage.setItem('safetravel.spotlight.autoopen', 'off'); } catch (e) { /* ignore */ } });
    await pk.goto(new URL('?lang=zh&osk=1&ask=1&qr=1', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await pk.waitForSelector('[data-testid="ask"] .ask-chip', { timeout: 10000 });
    const ask = await pk.evaluate(() => {
      const el = document.querySelector('[data-testid="ask"]');
      const chips = [...el.querySelectorAll('.ask-chip')].filter((c) => !c.hidden);
      const box = document.querySelector('#search').getBoundingClientRect();
      const zoom = document.querySelector('.zoom-ctrl').getBoundingClientRect();
      return {
        title: el.querySelector('.ask-q').textContent, n: chips.length, first: chips[0]?.textContent,
        clear: chips.every((c) => { const r = c.getBoundingClientRect(); return r.left >= box.right && r.right <= zoom.left && r.height >= 44; }),
        doc: document.documentElement.scrollWidth,
      };
    });
    assert(ask.title === '要去哪裡？' && ask.n >= 5 && ask.first === '日本' && ask.clear && ask.doc <= 1920, `kiosk prompt: ${JSON.stringify(ask)}`);
    await pk.fill('[data-testid="search"]', 'x');
    const typing = await pk.$eval('[data-testid="ask"]', (el) => el.hidden);
    await pk.fill('[data-testid="search"]', '');
    await pk.keyboard.press('Escape');
    assert(typing, 'the prompt stays while someone types');
    await pk.evaluate(() => document.querySelector('[data-testid="ask"] .ask-chip[data-iso="JP"]').click());
    await pk.waitForFunction(() => location.hash === '#/country/JP' && !document.querySelector('#panel').hidden, null, { timeout: 5000 });

    // 2. the panel starts with the essentials in plain words; with ?qr=1 also a QR code to the public trip check
    await pk.waitForSelector('[data-testid="panel-qr"].is-ready', { timeout: 10000 });
    // the lines type themselves (like the AI overview) without moving anything, then the link appears
    const typeRun = await pk.evaluate(() => {
      const b = document.querySelector('[data-testid="panel-brief"]');
      return { h: Math.round(b.getBoundingClientRect().height), typed: b.classList.contains('is-typed'), shown: b.querySelector('.pb-tw').textContent.length, full: b.querySelector('.pb-tw').dataset.full.length };
    });
    await pk.waitForSelector('[data-testid="panel-brief"].is-typed', { timeout: 8000 });
    const typedH = await pk.$eval('[data-testid="panel-brief"]', (b) => Math.round(b.getBoundingClientRect().height));
    assert(typedH === typeRun.h, `brief height while typing ${typeRun.h}px, after ${typedH}px`);
    // the link fades in once the lines are typed: wait for the fade to start instead of reading the same frame
    await pk.waitForFunction(() => getComputedStyle(document.querySelector('[data-testid="panel-brief"] .pb-link')).opacity !== '0', null, { timeout: 3000 }).catch(() => {});
    const brief = await pk.evaluate(() => {
      const b = document.querySelector('[data-testid="panel-brief"]');
      const qr = b.querySelector('[data-testid="panel-qr"]');
      return {
        first: document.querySelector('#panel .panel-body').firstElementChild === b,
        rows: [...b.querySelectorAll('.pb-list li b')].map((x) => x.textContent),
        health: b.querySelector('.pb-tw').textContent, whole: [...b.querySelectorAll('.pb-tw')].every((x) => x.textContent === x.dataset.full),
        linkShown: getComputedStyle(b.querySelector('.pb-link')).opacity !== '0',
        link: b.querySelector('[data-testid="panel-trip-link"]').getAttribute('href'),
        qr: qr.dataset.qr, modules: Number(qr.querySelector('svg')?.dataset.modules), dark: qr.querySelector('svg path').getAttribute('d').length,
        size: Math.round(qr.querySelector('.pb-qr-img').getBoundingClientRect().width), label: qr.querySelector('[role="img"]').getAttribute('aria-label'),
      };
    });
    assert(brief.first && brief.rows.join() === '疫情,安全,出發前' && /^疾管署/.test(brief.health) && brief.whole && brief.linkShown, `brief: ${JSON.stringify(brief)}`);
    assert(brief.link === 'trip.html#JP' && brief.qr === 'https://ancientsky.github.io/safetravel/trip.html#JP', `brief link / QR address: ${brief.link} / ${brief.qr}`);
    assert(brief.modules >= 25 && brief.dark > 500 && brief.size >= 96 && /日本/.test(brief.label), `QR: ${JSON.stringify(brief)}`);
    assert(!errs.length, `page errors: ${errs.join(' | ')}`);
    await pk.goto(new URL('?lang=zh&osk=1', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    assert(!(await pk.$('[data-testid="ask"]')), 'a kiosk without ?ask=1 shows the destination buttons');
    await ctx.close();
    ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    pk = await ctx.newPage();
    // ordinary screen: no destination buttons, and no QR code unless the address asks for one (the generator is not fetched)
    let qrFetched = false;
    pk.on('request', (r) => { if (/vendor\/qrcode\.js/.test(r.url())) qrFetched = true; });
    await pk.goto(new URL('?lang=en#/country/JP', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="panel-brief"]', { timeout: 30000 });
    await pk.waitForTimeout(500);
    const plain = await pk.evaluate(() => ({ ask: !!document.querySelector('[data-testid="ask"]'), qr: !!document.querySelector('[data-testid="panel-qr"]'), rows: document.querySelectorAll('.pb-list li').length, k: document.querySelector('.pb-list li b').textContent }));
    assert(!plain.ask && !plain.qr && !qrFetched && plain.rows === 3 && plain.k === 'Health', `ordinary screen: ${JSON.stringify(plain)} fetched=${qrFetched}`);
    await pk.goto(new URL('?lang=en&qr=1#/country/JP', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="panel-qr"].is-ready', { timeout: 30000 });
    const enQr = await pk.$eval('[data-testid="panel-qr"]', (f) => f.dataset.qr);
    assert(enQr.endsWith('/trip.html?lang=en#JP'), `English QR address: ${enQr}`);

    // 3. levels 2 and 3 carry a pattern (not colour alone); the menu switches it off and remembers
    const pat = async () => pk.evaluate(() => {
      const st = window.__safetravel.state;
      const want = Object.values(st.data.alerts.countries).filter((c) => c.max_level >= 2).length;
      const paths = [...document.querySelectorAll('#map-svg .patterns path')];
      return {
        want, n: paths.length, l3: paths.filter((x) => x.classList.contains('pat-3')).length,
        fill: paths[0] ? getComputedStyle(paths[0]).fill : '', on: document.documentElement.classList.contains('pat-on'),
        swatch: getComputedStyle(document.querySelector('#legend .swatch.lvl-3')).backgroundImage,
        stored: localStorage.getItem('safetravel.patterns'),
      };
    });
    const on = await pat();
    assert(on.on && on.n > 0 && on.n <= on.want && on.l3 >= 1 && /url\(/.test(on.fill) && /gradient/.test(on.swatch), `patterns on: ${JSON.stringify(on)}`);
    await pk.click('[data-testid="menu-toggle"]');
    await pk.click('[data-testid="menu-patterns"]');
    const off = await pat();
    const sw = await pk.$eval('[data-testid="menu-patterns"]', (b) => `${b.getAttribute('aria-checked')}/${b.querySelector('.pm-state').textContent}`);
    assert(!off.on && off.n === 0 && off.stored === 'off' && off.swatch === 'none' && sw === 'false/Off', `patterns off: ${JSON.stringify(off)} ${sw}`);
    await pk.goto(new URL('?lang=en&pat=1', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForFunction(() => document.querySelectorAll('#map-svg .patterns path').length > 0, null, { timeout: 30000 });
    await ctx.close();

    // phones: no QR code even with ?qr=1 (the reader is on the phone already), the generator is not even fetched
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    pk = await ctx.newPage();
    qrFetched = false;
    pk.on('request', (r) => { if (/vendor\/qrcode\.js/.test(r.url())) qrFetched = true; });
    await pk.addInitScript(() => { try { localStorage.setItem('safetravel.mpromo', 'off'); } catch (e) { /* ignore */ } });
    await pk.goto(new URL('?lang=zh&qr=1#/country/JP', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="panel-brief"]', { timeout: 30000 });
    await pk.waitForTimeout(500);
    const phone = await pk.evaluate(() => ({ qr: getComputedStyle(document.querySelector('[data-testid="panel-qr"]')).display, rows: document.querySelectorAll('.pb-list li').length, doc: document.documentElement.scrollWidth }));
    assert(phone.qr === 'none' && !qrFetched && phone.rows === 3 && phone.doc <= 390, `phone brief: ${JSON.stringify(phone)} fetched=${qrFetched}`);
    await ctx.close();

    // 4. board: the L2+ count is fixed under the title and filters; old data raises a banner
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, flight, min, country, from) => ({
      id, airport: 'TPE', flight, airline: flight.slice(0, 2), codeshares: [], from, from_zh: from, from_en: from, country, lat: 20, lon: 110,
      terminal: '1', gate: 'A5', checkpoint: 'A', apron: '', scheduled: iso(min), estimated: iso(min), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321',
    });
    const l2 = await page.evaluate(() => Object.entries(window.__safetravel.state.data.alerts.countries).find(([, v]) => v.max_level === 2)?.[0]);
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 3, checkpoints: [{ id: 'A', terminal: '1' }] } },
      flights: [fl('a', 'CI 101', 10, 'JP', 'NRT'), fl('b', 'BR 384', 45, l2, 'XXA'), fl('c', 'CI 777', 30, 'JP', 'KIX')],
    };
    ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    pk = await ctx.newPage();
    await pk.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pk.goto(new URL('?lang=zh&arr=TPE', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('#arrivals .arr-row', { timeout: 30000 });
    const board = () => pk.evaluate(() => {
      const b = document.querySelector('[data-testid="arrivals-l2"]');
      const stale = document.querySelector('[data-testid="arrivals-stale"]');
      return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), rows: document.querySelectorAll('#arrivals .arr-row').length, stale: stale.hidden ? '' : stale.textContent, shown: b.getClientRects().length > 0 };
    });
    const b0 = await board();
    assert(b0.text === '第二級以上1' && b0.pressed === 'false' && b0.rows === 3 && !b0.stale, `board: ${JSON.stringify(b0)}`);
    // a short button on the first control row (beside the checkpoint control), the title keeps one line
    const place = await pk.evaluate(() => {
      const b = document.querySelector('[data-testid="arrivals-l2"]').getBoundingClientRect();
      const cp = document.querySelector('#arrivals .arr-cp-btn').getBoundingClientRect();
      const h2 = document.querySelector('#arr-title');
      return { sameRow: Math.abs((b.top + b.bottom) / 2 - (cp.top + cp.bottom) / 2) < 6 && b.left >= cp.right, w: Math.round(b.width), label: document.querySelector('[data-testid="arrivals-l2"]').getAttribute('aria-label'), titleLines: Math.round(h2.getBoundingClientRect().height / parseFloat(getComputedStyle(h2).lineHeight)) };
    });
    assert(place.sameRow && place.w <= 190 && place.titleLines === 1 && /來自第二級以上地區 1 班/.test(place.label), `L2 button: ${JSON.stringify(place)}`);
    await pk.click('[data-testid="arrivals-l2"]');
    const b1 = await board();
    assert(b1.pressed === 'true' && b1.rows === 1, `board filtered: ${JSON.stringify(b1)}`);
    await pk.click('#arrivals .arr-min');
    const b2 = await board();
    assert(b2.shown, 'the button stays on a collapsed board');
    await pk.click('#arrivals .arr-min');
    await pk.click('[data-testid="arrivals-l2"]');
    doc.generated_at = iso(-200); doc.tdx_updated = iso(-200); // the feed stopped 200 minutes ago
    await pk.reload({ waitUntil: 'load' });
    await pk.waitForSelector('[data-testid="arrivals-stale"]:not([hidden])', { timeout: 30000 });
    const b3 = await board();
    assert(/航班資料停在 .*沒有再更新/.test(b3.stale), `stale banner: ${b3.stale}`);
    await ctx.close();
    // a narrow board (portrait touch screen, English, largest text, country panel open): the title keeps one line
    doc.generated_at = iso(0); doc.tdx_updated = iso(0);
    ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 }, hasTouch: true });
    pk = await ctx.newPage();
    await pk.addInitScript(() => { try { localStorage.setItem('safetravel.spotlight.autoopen', 'off'); } catch (e) { /* ignore */ } });
    await pk.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    await pk.goto(new URL('?lang=en&text=xl&arr=TPE#/country/GT', BASE_URL).href, { waitUntil: 'load' });
    await pk.waitForSelector('#arrivals .arr-row', { timeout: 30000 });
    await pk.waitForTimeout(800);
    const narrow = await pk.evaluate(() => {
      const h2 = document.querySelector('#arr-title');
      const st = document.querySelector('#arrivals .arr-status');
      const lines = (el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      const acts = document.querySelector('#arrivals .arr-actions').getBoundingClientRect();
      return { w: Math.round(document.querySelector('#arrivals').getBoundingClientRect().width), title: h2.textContent, titleLines: lines(h2), statusLines: lines(st), below: h2.getBoundingClientRect().top >= acts.bottom - 1 };
    });
    assert(narrow.title === 'Arrivals board' && narrow.titleLines === 1 && narrow.statusLines === 1 && narrow.below, `narrow board head: ${JSON.stringify(narrow)}`);
    await ctx.close();
    return `?ask=1: ${ask.n} buttons, 日本 opens JP, off by default; brief ${brief.rows.length} lines; QR off by default, ?qr=1 → ${brief.modules}×${brief.modules} ${brief.qr}; patterns ${on.n} countries (${on.l3} hatched), off by menu; board L2 button ${place.w}px beside the checkpoint control → ${b1.rows} row; stale banner shown; ${narrow.w}px board: title on one line`;
  });

  await check('boot guard: a stale cached module (half-updated cache) is re-downloaded and the page starts by itself', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    const pg = await ctx.newPage();
    let hits = 0;
    let loads = 0;
    pg.on('load', () => { loads++; });
    // first request: a hud.js that lacks an export app.js imports (what an old cached copy looks like after a deploy)
    await pg.route('**/js/hud.js*', (r) => { hits++; return hits === 1 ? r.fulfill({ contentType: 'text/javascript', body: 'export const nothing = 1;' }) : r.continue(); });
    await pg.goto(BASE_URL, { waitUntil: 'load' });
    const first = await pg.evaluate(() => document.documentElement.hasAttribute('data-booted'));
    await pg.waitForFunction((sel) => document.documentElement.hasAttribute('data-booted') && document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await ctx.close();
    assert(!first, 'the stale module did not break the first load (test is not testing anything)');
    assert(loads === 2 && hits >= 3, `loads ${loads}, hud.js requests ${hits}`);
    return 'one automatic reload with fresh modules';
  });

  await check('spotlight card steps aside while the arrivals board or the country panel is open; its full-details switch is also in the menu', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1600, height: 900 } });
    const pg = await ctx.newPage();
    await pg.goto(BASE_URL, { waitUntil: 'load' });
    await pg.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    // the card is created in an idle task after the map's first paint (app.js): its switches exist only from then on
    await pg.waitForFunction(() => !!window.__safetravel?.spotlight, null, { timeout: 30000 });
    const hid = () => pg.evaluate(() => document.querySelector('#spotlight').classList.contains('is-hidden'));
    const seq = [await hid()];
    await pg.click('[data-testid="arrivals-toggle"]'); seq.push(await hid());
    // the card's "show full details" switch is hidden with it: the menu carries the same switch
    await pg.click('[data-testid="menu-toggle"]');
    const before = await pg.textContent('[data-testid="menu-autoopen"] .pm-state');
    await pg.click('[data-testid="menu-autoopen"]');
    const after = await pg.evaluate(() => [document.querySelector('[data-testid="menu-autoopen"] .pm-state').textContent, window.__safetravel.state.spotlight.autoOpen]);
    await pg.click('[data-testid="menu-autoopen"]');
    await pg.keyboard.press('Escape');
    assert(before !== after[0] && after[1] === true, `menu switch ${before} → ${JSON.stringify(after)}`);
    await pg.evaluate(() => window.__safetravel.openCountry('JP')); seq.push(await hid());
    await pg.evaluate(() => window.__safetravel.closePanel()); seq.push(await hid());
    await pg.click('[data-testid="arrivals-toggle"]'); seq.push(await hid());
    await ctx.close();
    assert(seq.join() === 'false,true,true,true,false', `hidden sequence ${seq}`);
    return 'board / panel hide it, both closed bring it back';
  });

  await check('panel section bar: one chip per section, a tap scrolls there and marks it; direct flights open the board searched for the country', async () => {
    const pj = await context.newPage();
    const errs = [];
    pj.on('pageerror', (e) => errs.push(e.message));
    await pj.goto(`${BASE_URL}#/country/JP`, { waitUntil: 'load' });
    await pj.waitForFunction(() => document.querySelector('.panel-jump .pj-fl') && !document.querySelector('.psec-tl .skeleton'), null, { timeout: 40000 });
    const chips = await pj.$$eval('.panel-jump .pj', (bs) => bs.map((b) => ({ key: [...b.classList].find((c) => c.startsWith('pj-')), idx: b.dataset.jump, cur: b.getAttribute('aria-current') })));
    const letters = await pj.$$eval('#panel .psec h3 .psec-idx', (ns) => ns.map((n) => n.textContent));
    const advN = await pj.$eval('.pj-adv b', (b) => b.textContent);
    const advHead = await pj.$eval('#panel .psec h3 .count', (b) => b.textContent);
    await pj.click('.pj-fl');
    await pj.waitForFunction(() => document.querySelector('.pj-fl')?.getAttribute('aria-current') === 'true', null, { timeout: 5000 });
    await pj.waitForTimeout(800); // smooth scroll lands
    const gap = await pj.evaluate(() => {
      const body = document.querySelector('#panel .panel-body');
      return Math.abs(document.querySelector('.psec-fl').getBoundingClientRect().top - body.getBoundingClientRect().top);
    });
    const spyKept = await pj.$eval('.pj-fl', (b) => b.getAttribute('aria-current'));
    const routes = await pj.locator('.psec-fl .fl-row').count();
    await pj.click('[data-testid="panel-flights-board"]');
    await pj.waitForFunction(() => !document.querySelector('#arrivals').hidden, null, { timeout: 5000 });
    const q = await pj.inputValue('#arrivals .arr-q');
    await pj.waitForFunction(() => window.__safetravel.arrivals.data(), null, { timeout: 15000 });
    const vis = await pj.evaluate(() => { const v = window.__safetravel.arrivals.visible(); return [...v.up, ...v.past].map(({ f }) => f.country); });
    await pj.evaluate(() => window.__safetravel.arrivals.setOn(false));
    await pj.close();
    assert(chips.map((c) => c.idx).join('') === letters.join(''), `chips ${chips.map((c) => c.idx)} vs sections ${letters}`);
    assert(chips[0].cur === 'true' && chips.filter((c) => c.cur).length === 1, `first chip not current ${JSON.stringify(chips)}`);
    assert(advN === advHead, `advisory count ${advN} vs section ${advHead}`);
    assert(gap < 8 && spyKept === 'true', `flights section ${gap}px from the top, current ${spyKept}`);
    assert(routes > 0 && ['日本', 'Japan'].includes(q), `routes ${routes}, board query ${q}`);
    assert(vis.length && vis.every((c) => c === 'JP'), `board rows ${vis.length}: ${[...new Set(vis)]}`);
    assert(!errs.length, errs[0]);
    return `${chips.map((c) => c.key.slice(3)).join(' ')}; ${routes} JP airports; board ${vis.length} flights from JP`;
  });

  await check('timeline range: 6 months by default, 3/6/12/24 switch the list, choice remembered, ?months= overrides', async () => {
    const pr = await context.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    const ready = () => pr.waitForFunction(() => document.querySelectorAll('.psec-tl .tl-range-btn').length === 4 && !document.querySelector('.psec-tl .skeleton'), null, { timeout: 40000 });
    const st = () => pr.evaluate(() => ({
      pressed: +document.querySelector('.tl-range-btn[aria-pressed="true"]').dataset.months,
      count: +(document.querySelector('.psec-tl h3 .count')?.textContent.match(/\d+/)?.[0] ?? -1),
      stat: +document.querySelector('.panel-jump .pj-tl b').textContent,
      stored: localStorage.getItem('safetravel.timelineMonths'),
    }));
    await pr.goto(`${BASE_URL}#/country/DE`, { waitUntil: 'load' });
    await ready();
    const d = await st();
    await pr.click('.tl-range-btn[data-months="24"]');
    const all = await st();
    await pr.goto(`${BASE_URL}?months=3#/country/DE`, { waitUntil: 'load' });
    await ready();
    const q = await st();
    await pr.evaluate(() => localStorage.removeItem('safetravel.timelineMonths'));
    await pr.close();
    assert(d.pressed === 6 && d.count === d.stat, `default ${JSON.stringify(d)}`);
    assert(all.pressed === 24 && all.count >= d.count && all.stored === '24' && all.stat === all.count, `24 months ${JSON.stringify(all)}`);
    assert(q.pressed === 3 && q.count <= d.count && q.stored === '24', `?months=3 ${JSON.stringify(q)}`);
    assert(!errs.length, errs[0]);
    return `DE: 6 mo ${d.count}, 2 yr ${all.count}, ?months=3 ${q.count}`;
  });

  await check('auto tour bar in the open panel: auto-scroll switch + "compact" back to the card view', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('safetravel.spotlightAutoOpen', 'on'); } });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.goto(BASE_URL, { waitUntil: 'load' });
    await pr.waitForFunction(() => !document.querySelector('#panel').hidden && !document.querySelector('.panel-autobar').hidden, null, { timeout: 45000 });
    const sw = '[data-testid="panel-autoscroll"]';
    const before = await pr.getAttribute(sw, 'aria-checked');
    await pr.click(sw);
    const flipped = await pr.evaluate(() => [document.querySelector('[data-testid="panel-autoscroll"]').getAttribute('aria-checked'), document.querySelector('[data-testid="spotlight-autoscroll"]').getAttribute('aria-checked')]);
    await pr.click(sw);
    // the pill's label is centred by the line box of the fonts actually used (line-height: normal): a fixed 1em line
    // box sat Chinese text above centre wherever the Latin font and the CJK fallback have different metrics
    const pill = await pr.evaluate(() => {
      const btn = document.querySelector('[data-testid="panel-compact"]');
      const s = btn.querySelector('span').getBoundingClientRect();
      const r = btn.getBoundingClientRect();
      return { lh: getComputedStyle(btn).lineHeight, off: +((s.top + s.height / 2) - (r.top + r.height / 2)).toFixed(2) };
    });
    assert(pill.lh === 'normal' && Math.abs(pill.off) < 0.6, `compact button label not centred ${JSON.stringify(pill)}`);
    await pr.click('[data-testid="panel-compact"]');
    await pr.waitForFunction(() => document.querySelector('#panel').hidden, null, { timeout: 3000 });
    await pr.evaluate(() => window.__safetravel.spotlight.next());
    await pr.waitForTimeout(1500);
    const after = await pr.evaluate(() => ({ hidden: document.querySelector('#panel').hidden, auto: document.querySelector('[data-testid="spotlight-autoopen"]').getAttribute('aria-checked'), stored: localStorage.getItem('safetravel.spotlightAutoOpen') }));
    await ctx.close();
    assert(before === 'true' && flipped[0] === 'false' && flipped[1] === 'false', `switch ${before} -> ${flipped}`);
    assert(after.hidden && after.auto === 'false' && after.stored === 'off', `compact ${JSON.stringify(after)}`);
    assert(!errs.length, errs[0]);
    return 'switch mirrors the card setting; compact closes the panel and the tour continues on the card';
  });

  await check('look 2: the level once in the panel head with its source, the full-page board one line per flight, the phone tip clear of the focus card', async () => {
    const at = async (w, h, url, init) => {
      const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h } });
      if (init) await ctx.addInitScript(init);
      const pl = await ctx.newPage();
      await pl.goto(new URL(url, BASE_URL).href, { waitUntil: 'load' });
      return pl;
    };
    // country panel: the head names the source of its level; the line below is the other source; level 1 rows are dots with the words for screen readers
    const panel = async (q) => {
      const pl = await at(1440, 900, `?lang=zh${q}`, () => localStorage.setItem('safetravel.spotlight.autoopen', 'off'));
      await pl.waitForFunction(() => window.__safetravel?.openCountry, null, { timeout: 30000 });
      await pl.evaluate(() => window.__safetravel.openCountry('TH'));
      await pl.waitForFunction(() => document.querySelector('#panel .adv-list .adv') && document.querySelector('#panel .rate .badge'), null, { timeout: 15000 });
      const r = await pl.evaluate(() => {
        const P = document.querySelector('#panel');
        return { kicker: P.querySelector('.panel-kicker').textContent, big: P.querySelector('.panel-title-row .badge').textContent, rates: [...P.querySelectorAll('.rate')].map((e) => e.textContent),
          headLevels: (P.querySelector('.panel-head').textContent.match(/第[一二三]級/g) || []).length,
          rows: [...P.querySelectorAll('.adv-list .adv')].map((e) => ({ l1: e.classList.contains('lvl-1'), dot: !!e.querySelector('.adv-l1 .dot'), badge: !!e.querySelector('.badge'), text: e.textContent })) };
      });
      await pl.context().close();
      return r;
    };
    const [cdc, mofa] = await Promise.all([panel(''), panel('&layer=mofa')]);
    const s = JSON.stringify;
    assert(/疾管署疫情建議/.test(cdc.kicker) && /第[一二三]級/.test(cdc.big) && cdc.headLevels === 1, `head ${s(cdc)}`);
    assert(cdc.rates.length === 1 && /外交部旅遊警示/.test(cdc.rates[0]), `health mode: other source ${s(cdc.rates)}`);
    assert(/外交部/.test(mofa.kicker) && mofa.rates.length === 1 && /疾管署疫情建議.*第[一二三]級/.test(mofa.rates[0]), `warning mode ${s(mofa)}`);
    assert(cdc.rows.every((x) => /第[一二三]級/.test(x.text) && (x.l1 ? x.dot && !x.badge : x.badge && !x.dot)), `rows ${s(cdc.rows)}`);
    // full-page board: one line per flight when wide enough for the text size, columns under their titles, nothing past the row; else two columns
    const board = async (w, h, q) => {
      const pl = await at(w, h, `arrivals.html?arr=TPE&win=all${q}`);
      await pl.waitForSelector('.arr-row', { timeout: 15000 });
      await pl.waitForTimeout(500);
      const r = await pl.evaluate(() => {
        const L = (e) => Math.round(e.getBoundingClientRect().left);
        const head = document.querySelector('.arr-cols'); const one = head.getBoundingClientRect().height > 0;
        const rows = [...document.querySelectorAll('.arr-row')];
        const sel = ['.arr-time', '.arr-origin', '.arr-sub', null, '.arr-gate b', '.arr-gate > .mono:nth-child(2)', '.arr-belt', '.arr-st'];
        const off = []; const out = [];
        if (one) {
          rows.forEach((x) => sel.forEach((q2, i) => { const e = q2 && x.querySelector(q2); if (e && Math.abs(L(e) - L(head.children[i])) > 1) off.push(`${q2} ${L(e)}/${L(head.children[i])}`); }));
        }
        rows.forEach((x) => { const e = x.querySelector('.arr-st').getBoundingClientRect(); if (e.right > x.getBoundingClientRect().right) out.push(x.querySelector('.arr-st').textContent); });
        const two = rows.length > 1 && Math.abs(rows[0].getBoundingClientRect().top - rows[1].getBoundingClientRect().top) < 2;
        return { one, two, n: rows.length, h: Math.round(rows[0].getBoundingClientRect().height), off: off.slice(0, 4), out: out.slice(0, 4), wide: document.documentElement.scrollWidth > innerWidth };
      });
      await pl.context().close();
      return r;
    };
    const [zh, en, small] = await Promise.all([board(1920, 1080, '&lang=zh'), board(1920, 1080, '&lang=en'), board(1100, 800, '&lang=zh&text=xl')]);
    for (const [k, r] of Object.entries({ zh, en })) assert(r.one && !r.two && r.h < 60 && !r.off.length && !r.out.length && !r.wide, `1920 ${k} ${s(r)}`);
    assert(!small.one && (small.two || small.n < 2) && !small.wide, `1100 ${s(small)}`);
    // phone: the quick-check tip is one line and covers neither the level chips nor the focus card
    const tip = await Promise.all(['zh', 'en'].map(async (l) => {
      const pl = await at(360, 740, `?lang=${l}`);
      await pl.waitForSelector('[data-testid="m-promo"]', { timeout: 20000 });
      const r = await pl.evaluate(() => { const b = (q) => document.querySelector(q).getBoundingClientRect(); const p = b('.m-promo'); return { h: Math.round(p.height), gapTop: p.top - b('#legend').bottom, gapCard: b('#spotlight').top - p.bottom, close: document.querySelector('.m-promo-no').getAttribute('aria-label') }; });
      await pl.context().close();
      return r;
    }));
    assert(tip.every((r) => r.h < 50 && r.gapTop >= 0 && r.gapCard >= 0 && r.close), `phone tip ${s(tip)}`);
    // the shorter focus card still holds its longest texts
    const pl = await at(1440, 900, '?lang=en', () => localStorage.setItem('safetravel.spotlight.autoopen', 'off'));
    await pl.waitForFunction(() => window.__safetravel?.spotlight?.current?.(), null, { timeout: 40000 });
    const cut = await pl.evaluate(async () => {
      const bad = [];
      for (const c of ['CD', 'CN', 'US', 'BR', 'AR', 'KH', 'SG', 'JP']) {
        window.__safetravel.spotlight.next(c);
        await new Promise((r) => { setTimeout(r, 450); });
        const k = document.querySelector('.spot-card');
        if (k.scrollHeight > k.clientHeight + 1) bad.push(`${c} ${k.scrollHeight - k.clientHeight}px`);
      }
      return bad;
    });
    await pl.context().close();
    assert(!cut.length, `focus card text cut: ${cut.join(', ')}`);
    return `head names each source once, board zh/en ${zh.n} rows in line, two columns at 1100, tip ${tip.map((r) => r.h).join('/')} px`;
  });

  await check('look 3: full-width Chinese punctuation, Chinese labels set solid, level patterns still on the dark map, Chinese focus card holds its text', async () => {
    const open = async (q) => {
      const ctx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.addInitScript(() => { localStorage.setItem('safetravel.theme', 'dark'); localStorage.setItem('safetravel.spotlight.autoopen', 'off'); });
      const pl = await ctx.newPage();
      await pl.goto(new URL(q, BASE_URL).href, { waitUntil: 'load' });
      await pl.waitForFunction((sel) => document.querySelectorAll(sel).length > 150 && window.__safetravel?.spotlight?.current?.(), MAP_SELECTOR, { timeout: 40000 });
      return pl;
    };
    const [zh, en] = await Promise.all([open('?lang=zh'), open('?lang=en')]);
    const track = (pl) => pl.evaluate(() => ['.legend-title', '.tile-label', '.fh-title'].map((q) => parseFloat(getComputedStyle(document.querySelector(q)).letterSpacing) || 0));
    const [tz, te] = await Promise.all([track(zh), track(en)]);
    assert(tz.every((v) => v === 0) && te.every((v) => v > 0), `letter spacing zh ${tz} en ${te}`);
    const pat = await zh.evaluate(() => { const e = document.querySelector('.patterns .pat-2'); const c = e && getComputedStyle(e); return c && { op: +c.opacity, fill: c.fill, legend: getComputedStyle(document.querySelector('.legend .swatch.lvl-2')).backgroundImage }; });
    assert(pat && pat.op >= 0.5 && /pat-2/.test(pat.fill) && /gradient/.test(pat.legend), `patterns ${JSON.stringify(pat)}`);
    const card = await zh.evaluate(async () => {
      const bad = [];
      for (const c of ['MN', 'CD', 'CN', 'NG', 'SS', 'BR', 'KH', 'SG', 'TH']) {
        window.__safetravel.spotlight.next(c);
        await new Promise((r) => { setTimeout(r, 450); });
        const k = document.querySelector('.spot-card');
        if (k.scrollHeight > k.clientHeight + 1) bad.push(`${c} cut ${k.scrollHeight - k.clientHeight}px`);
        if (/[\u3400-\u9fff],[\u3400-\u9fff]/.test(k.textContent)) bad.push(`${c} half-width comma`);
      }
      return bad;
    });
    assert(!card.length, `focus card: ${card.join(', ')}`);
    // phones, at the usual and the largest text: two rows of chips or a long name never push the link out of the card
    const phone = await Promise.all([zh, en].map(async (pl) => {
      await pl.setViewportSize({ width: 390, height: 844 });
      return pl.evaluate(async () => {
        const box = (q) => document.querySelector(q).getBoundingClientRect();
        const bad = [];
        for (const size of ['m', 'xl']) {
          document.documentElement.setAttribute('data-ts', size);
          for (const c of ['CD', 'SH', 'VC', 'GS', 'UM']) {
            window.__safetravel.spotlight.next(c);
            await new Promise((r) => { setTimeout(r, 200); });
            const cut = Math.round(box('.spot-open').bottom - box('.spot-card').bottom);
            if (cut > 1) bad.push(`${size} ${c} ${cut}px`);
          }
          if (box('.zoom-ctrl').bottom > box('#spotlight').top) bad.push(`${size} zoom buttons over the card`);
        }
        return bad.join(', ');
      });
    }));
    assert(!phone.join(''), `phone focus card: zh ${phone[0]} / en ${phone[1]}`);
    await Promise.all([zh, en].map((pl) => pl.context().close()));
    return `labels zh ${tz} / en ${te.map((v) => v.toFixed(1))} px, dots at ${pat.op}`;
  });

  await check('look: no text under 12 px, few type sizes, stat tiles clear of the search box, readable contrast, counts in the menu, no country card over the header', async () => {
    const seen = [];
    for (const [w, h, theme, q] of [[1920, 1080, 'dark', '&osk=1&text=xl&arr=TPE&win=all'], [1440, 900, 'light', '&arr=TPE&win=all'], [390, 844, 'dark', '']]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h } });
      await ctx.addInitScript((th) => { localStorage.setItem('safetravel.theme', th); localStorage.setItem('safetravel.spotlight.autoopen', 'off'); }, theme);
      const pl = await ctx.newPage();
      await pl.goto(new URL(`?lang=zh${q}`, BASE_URL).href, { waitUntil: 'load' });
      await pl.waitForFunction((sel) => document.querySelectorAll(sel).length > 150 && window.__safetravel?.spotlight?.current?.(), MAP_SELECTOR, { timeout: 40000 });
      await pl.waitForTimeout(700);
      const r = await pl.evaluate(() => {
        const rgba = (c) => { const m = c.match(/[\d.]+/g).map(Number); const k = c.startsWith('color(') ? 255 : 1; return [m[0] * k, m[1] * k, m[2] * k, m[3] ?? 1]; };
        const over = (x, y) => [0, 1, 2].map((i) => x[i] * x[3] + y[i] * (1 - x[3]));
        const lum = (c) => { const f = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
        const probe = document.createElement('i'); probe.style.color = 'var(--bg)'; document.body.append(probe);
        const page0 = rgba(getComputedStyle(probe).color).slice(0, 3); probe.remove();
        const sizes = new Set(); const small = []; const faint = [];
        for (const e of document.querySelectorAll('body *')) {
          const b = e.getBoundingClientRect(); const c = getComputedStyle(e);
          if (!b.width || b.bottom < 0 || b.top > innerHeight || e.closest('svg, .ts-a') || c.visibility === 'hidden') continue;
          if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
          const f = Math.round(parseFloat(c.fontSize) * 10) / 10; sizes.add(f);
          if (f < 12) small.push(`${e.className}:${f}`);
          if (!e.matches('.arr-iata, .arr-dz, .arr-gate b, .arr-sub, .arr-belt, .tile-label, .legend-title, .btn-icon *, .foot a, .foot span, .spot-label, .arr-gate > span')) continue;
          let op = 1; const chain = []; for (let n = e; n && n !== document.body; n = n.parentElement) { const s = getComputedStyle(n); op *= +s.opacity; chain.push(rgba(s.backgroundColor)); }
          if (op < 0.99) continue;
          const bg = chain.reverse().reduce((y, x) => over(x, y), page0);
          const [x, y] = [lum(over(rgba(c.color), bg)), lum(bg)]; const k = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
          if (k < 4.4) faint.push(`${e.className || e.tagName}:${k.toFixed(1)}`);
        }
        const tiles = [...document.querySelectorAll('#stat-tiles .tile')].map((t) => t.getBoundingClientRect()).filter((t) => t.height);
        const h1 = document.querySelector('.brand h1');
        return { sizes: sizes.size, small, faint: [...new Set(faint)], tileB: tiles.length ? Math.max(...tiles.map((t) => t.bottom)) : 0, toolT: document.querySelector('.toolbar').getBoundingClientRect().top, cut: h1.scrollWidth > h1.clientWidth + 1,
          link: (() => { const o = document.querySelector('.spot-open'); let n = o; let low = o.getBoundingClientRect().bottom; const end = low; while ((n = n.parentElement) && n !== document.body) if (getComputedStyle(n).overflowY !== 'visible') low = Math.min(low, n.getBoundingClientRect().bottom); return end - low; })() };
      });
      const at = `${w}x${h} ${theme}`;
      assert(!r.small.length, `${at}: text under 12 px: ${r.small.slice(0, 6).join(', ')}`);
      assert(r.sizes <= 16, `${at}: ${r.sizes} type sizes`);
      assert(!r.faint.length, `${at}: low contrast ${r.faint.slice(0, 6).join(', ')}`);
      assert(!r.tileB || r.tileB < r.toolT, `${at}: tiles end at ${r.tileB}, search box starts at ${r.toolT}`);
      assert(!r.cut, `${at}: title cut off`);
      assert(r.link <= 1, `${at}: the focus card's link is cut off by ${r.link}px`);
      if (theme === 'light') {
        // the map lies under the header too: zoomed in, a pointer on the header's empty part must not open a country card
        const spot = await pl.evaluate(() => { window.__safetravel.openCountry('CN'); const c = document.querySelector('.clock').getBoundingClientRect(); return { x: Math.round(c.left - 30), y: Math.round(c.top + c.height / 2) }; });
        await pl.waitForTimeout(2500);
        await pl.mouse.move(spot.x - 12, spot.y); await pl.mouse.move(spot.x, spot.y, { steps: 3 });
        await pl.waitForTimeout(200);
        assert(await pl.evaluate(() => document.querySelector('#tooltip').hidden), 'country card opened from the header');
        await pl.click('.menu-toggle');
        await pl.waitForFunction(() => { const n = document.querySelector('.pm-sheet [data-digest-counts]'); return n && !n.hidden && /\d/.test(n.textContent) && n.getBoundingClientRect().width > 0; }, null, { timeout: 8000 });
      }
      await ctx.close();
      seen.push(`${at} ${r.sizes} sizes`);
    }
    return seen.join(', ');
  });

  await check('moved arrivals board: stays above the footer, legend and route box step aside (laptop 1707x960, 1280x720)', async () => {
    const seen = [];
    for (const [w, h, pos] of [[1707, 960, { x: 16, y: 285, w: 610, h: 700 }], [1280, 720, { x: 16, y: 285, w: 610, h: 700 }], [1707, 960, { x: 520, y: 900, w: 560, h: 900 }]]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h } });
      await ctx.addInitScript((p) => { localStorage.setItem('safetravel.arrivals.pos', JSON.stringify({ landscape: p })); }, pos);
      const pm = await ctx.newPage();
      await pm.goto(new URL('?lang=zh&arr=TPE&win=all', BASE_URL).href, { waitUntil: 'load' });
      const read = () => pm.evaluate(() => {
        const box = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
        const [a, l, f, foot] = ['#arrivals', '#legend', '#flight-hud', '.foot'].map(box);
        const hit = (x, y) => x.r > y.l + 1 && x.l < y.r - 1 && x.b > y.t + 1 && x.t < y.b - 1;
        return { legend: hit(a, l), route: hit(a, f), each: hit(l, f), low: a.b > foot.t, h: Math.round(a.b - a.t), shown: l.r > l.l && f.r > f.l };
      });
      await pm.waitForFunction(() => window.__safetravel?.spotlight && document.querySelector('.arr-row') && document.querySelector('#flight-hud').getBoundingClientRect().width > 0, null, { timeout: 40000 });
      const good = (x) => x.shown && !x.legend && !x.route && !x.each && !x.low && x.h >= 240;
      let r = await read();
      for (let i = 0; i < 20 && !good(r); i++) { await pm.waitForTimeout(150); r = await read(); }
      await pm.waitForTimeout(500);
      const saved = await pm.evaluate(() => JSON.parse(localStorage.getItem('safetravel.arrivals.pos')).landscape);
      await ctx.close();
      assert(good(r), `${w}x${h} ${JSON.stringify(pos)}: ${JSON.stringify(r)}`);
      assert(saved.h === pos.h && saved.y === pos.y, `remembered place changed: ${JSON.stringify(saved)}`);
      seen.push(`${w}x${h} board ${r.h}px`);
    }
    return seen.join(', ');
  });

  await check('switches say on / off in words and take effect at once: auto-open, auto-scroll, routes and airports in the menu', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 } });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.goto(new URL('?lang=zh&full=0', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForFunction(() => window.__safetravel?.spotlight, null, { timeout: 40000 });
    const word = (sel) => pr.evaluate((q) => getComputedStyle(document.querySelector(q), '::after').content.replace(/"/g, ''), sel);
    const isOpen = () => pr.evaluate(() => document.querySelector('#panel').classList.contains('is-open'));
    // auto-open: the panel opens and closes with the switch, not with the next country
    const words = [await word('#spot-autoopen')];
    await pr.click('#spot-autoopen');
    await pr.waitForFunction(() => document.querySelector('#panel').classList.contains('is-open'), null, { timeout: 3000 });
    words.push(await word('#spot-autoopen'));
    await pr.evaluate(() => document.querySelector('#spot-autoopen').click());
    assert(!(await isOpen()), 'panel still open after auto-open was switched off');
    // auto-scroll: off keeps the country and the place, on goes on from there
    await pr.evaluate(() => document.querySelector('#spot-autoopen').click());
    await pr.waitForFunction(() => document.querySelector('#panel .panel-body').scrollTop > 40, null, { timeout: 40000 });
    const at = () => pr.evaluate(() => ({ hash: location.hash, top: document.querySelector('#panel .panel-body').scrollTop }));
    await pr.click('#pa-autoscroll');
    words.push(await word('#pa-autoscroll'));
    const off = await at();
    await pr.waitForTimeout(1500);
    const still = await at();
    await pr.click('#pa-autoscroll');
    await pr.waitForTimeout(1500);
    const again = await at();
    assert(still.hash === off.hash && Math.abs(still.top - off.top) <= 3, `off: ${JSON.stringify([off, still])}`);
    assert(again.hash === off.hash && again.top > still.top + 5 && again.top < still.top + 120, `on again: ${JSON.stringify([still, again])}`);
    // paused: the bar says so
    await pr.click('.pa-toggle');
    const label = await pr.textContent('.pa-label');
    assert(/暫停/.test(label), `paused bar says ${label}`);
    // a country opened by hand: the bar with its countdown is on screen (a class name clash used to hide it)
    await pr.click('.pa-toggle');
    await pr.evaluate(() => window.__safetravel.openCountry('JP'));
    await pr.waitForFunction(() => /無操作後繼續輪播/.test(document.querySelector('.pa-label').textContent), null, { timeout: 5000 });
    assert(await pr.evaluate(() => getComputedStyle(document.querySelector('.pa-label')).visibility) === 'visible', 'countdown bar is hidden');
    // the menu: state words, and airports follow the routes
    await pr.click('[data-testid="menu-toggle"]');
    const menu = () => pr.evaluate(() => ['[data-testid="menu-routes"]', '[data-hub="TPE"]', '[data-testid="menu-weather"]'].map((q) => { const b = document.querySelector(q); return `${b.getAttribute('aria-checked')}${b.querySelector('.pm-state').textContent}`; }).join());
    const m = [await menu()];
    await pr.click('[data-testid="menu-routes"]'); m.push(await menu());
    await pr.click('[data-hub="TPE"]'); m.push(await menu());
    await pr.evaluate(() => window.__safetravel.weather.set(true)); // changed somewhere else while the menu is open
    await pr.waitForTimeout(100); m.push(await menu());
    await ctx.close();
    assert(words.join() === '關,開,關', `switch words ${words}`);
    assert(m.join(' ') === 'true開,true開,false關 false關,false關,false關 true開,true開,false關 true開,true開,true開', `menu ${m.join(' ')}`);
    assert(!errs.length, errs[0]);
    return `${words.join(' → ')}; scroll ${Math.round(off.top)} → ${Math.round(still.top)} (off) → ${Math.round(again.top)} (on); menu ${m.join(' ')}`;
  });

  await check('framed by another origin: the page leaves for the static notice; a same-origin frame is left alone', async () => {
    // the tests' own host name (localhost) is exempt for preview panes, so the framed copy is loaded from 127.0.0.1
    const alt = BASE_URL.replace('//localhost', '//127.0.0.1');
    // its own browser: Chrome refuses to load one loopback host inside a page from another unless this check is off
    const fb = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--disable-features=LocalNetworkAccessChecks'] });
    const pf = await fb.newPage();
    const frameUrl = async () => {
      await pf.waitForFunction(() => window.frames.length === 1);
      const f = pf.frames().find((x) => x !== pf.mainFrame());
      await f.waitForLoadState('load');
      await pf.waitForTimeout(600);
      return f;
    };
    // 1. top page on another origin (same server under its other host name; a stand-in page without the site's CSP)
    await pf.route(`${BASE_URL}__other.html`, (r) => r.fulfill({ contentType: 'text/html', body: `<!doctype html><iframe src="${alt}index.html" width="900" height="600"></iframe>` }));
    await pf.goto(`${BASE_URL}__other.html`);
    let f = await frameUrl();
    const notice = { url: f.url(), link: await f.getAttribute('a.btn', 'href'), target: await f.getAttribute('a.btn', 'target'), scripts: await f.locator('script').count() };
    assert(notice.url === `${alt}framed.html` && notice.link === './' && notice.target === '_blank' && notice.scripts === 0, `cross-origin ${JSON.stringify(notice)}`);
    // 2. top page on the same origin (a page without the site's CSP, which forbids frames altogether)
    await pf.route(`${alt}__parent.html`, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><iframe src="m.html" width="900" height="600"></iframe>' }));
    await pf.goto(`${alt}__parent.html`);
    f = await frameUrl();
    const same = f.url();
    await fb.close();
    assert(same === `${alt}m.html`, `same-origin frame went to ${same}`);
  });

  await check('kiosk self-reload: new site code (version.json) reloads the map page at a quiet moment', async () => {
    const pr = await context.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    let code = 'aaaa1111';
    await pr.route('**/version.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ code }) }));
    await pr.clock.install();
    await pr.goto(`${BASE_URL}?refreshEvery=1`, { waitUntil: 'load' });
    await pr.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await pr.evaluate(() => { window.__marker = 1; });
    await pr.waitForTimeout(2500);
    assert(await pr.evaluate(() => !window.__safetravel.refresh.pending), 'pending without a change');
    code = 'bbbb2222';
    await pr.waitForFunction(() => window.__safetravel.refresh.pending?.reason === 'code', null, { timeout: 8000 });
    const reloaded = pr.waitForEvent('load', { timeout: 20000 });
    await pr.clock.fastForward('02:00');
    await reloaded;
    const marker = await pr.evaluate(() => window.__marker);
    await pr.close();
    assert(marker === undefined, 'page did not reload');
    assert(!errs.length, errs[0]);
    return 'code change detected and reloaded';
  });

  await check('phone 390 px with the overlay on: no overflow, tap shows the forecast, second tap opens the panel', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const ph = await ctx.newPage();
    const errs = [];
    ph.on('pageerror', (e) => errs.push(e.message));
    ph.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await ph.goto(`${BASE_URL}?wx=1`, { waitUntil: 'load' });
    await ph.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    await wxReady(ph);
    await ph.waitForTimeout(1200);
    const m = await ph.evaluate(() => ({
      over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      markers: document.querySelectorAll('[data-testid="weather-marker"]').length,
      bar: document.querySelector('[data-testid="weather-bar"]').getBoundingClientRect(),
      vw: window.innerWidth,
    }));
    await shot(ph, '10-weather-phone.png');
    const dot = await ph.locator('[data-testid="weather-marker"][data-city="47662"] .wxm-dot').boundingBox();
    if (!dot) throw new Error('Tokyo marker not visible on the phone');
    await ph.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await ph.waitForFunction(() => !document.querySelector('#tooltip').hidden && /wxt-days/.test(document.querySelector('#tooltip').innerHTML), null, { timeout: 3000 });
    const hash1 = await ph.evaluate(() => location.hash);
    await ph.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await ph.waitForFunction(() => location.hash === '#/country/JP', null, { timeout: 5000 });
    await ctx.close();
    if (m.over > 1) throw new Error(`page scrolls horizontally by ${m.over}px`);
    if (m.markers !== 80) throw new Error(`${m.markers} markers`);
    if (m.bar.left < 0 || m.bar.right > m.vw) throw new Error('day bar outside the screen');
    if (hash1) throw new Error(`first tap navigated to ${hash1}`);
    if (errs.length) throw new Error(errs[0]);
    return `${m.markers} markers, no overflow`;
  });

  await check('level tiles filter the map like the legend; digest counts sit in the footer', async () => {
    const pt = await context.newPage();
    await pt.setViewportSize({ width: 1600, height: 1000 }); // the tiles are hidden on screens under 900 px high
    await pt.goto(`${BASE_URL}?lang=en`, { waitUntil: 'load' });
    await pt.waitForSelector('#stat-tiles [data-tile-level="2"]', { timeout: 15000 });
    const labels = await pt.$$eval('#stat-tiles .tile-label', (els) => els.map((e) => e.textContent.trim()));
    await pt.click('#stat-tiles [data-tile-level="2"]');
    const a = await pt.evaluate(() => ({ f: [...window.__safetravel.state.filter], lg: [...document.querySelectorAll('#legend [data-level][aria-pressed="true"]')].map((x) => x.dataset.level) }));
    await pt.click('#legend [data-level="3"]');
    const b = await pt.$$eval('#stat-tiles [aria-pressed="true"]', (els) => els.map((x) => x.dataset.tileLevel).sort().join());
    await pt.click('#stat-tiles [data-tile-level="all"]');
    const c = await pt.evaluate(() => window.__safetravel.state.filter.size);
    await pt.evaluate(() => window.__safetravel.setLayer('mofa'));
    await pt.click('#stat-tiles [data-tile-level="1"]');
    const d = await pt.evaluate(() => ({ layer: window.__safetravel.state.layer, f: [...window.__safetravel.state.filter] }));
    await pt.click('#stat-tiles [data-tile-level="all"]');
    await pt.waitForFunction(() => document.querySelector('[data-digest-counts]') && !document.querySelector('[data-digest-counts]').hidden, null, { timeout: 15000 });
    const foot = await pt.textContent('[data-digest-counts]');
    await pt.close();
    assert(!labels.some((l) => /digest|translated/i.test(l)), `tiles: ${labels.join(' | ')}`);
    assert(a.f.join() === '2' && a.lg.join() === '2', `L2 tile → ${JSON.stringify(a)}`);
    assert(b === '2,3' && c === 0, `legend L3 → tiles ${b}; all → ${c}`);
    assert(d.layer === 'cdc' && d.f.join() === '1', `tile on the Safety layer → ${JSON.stringify(d)}`);
    assert(/Epidemic digests [\d,]+/.test(foot), `footer: ${foot}`);
    return `${labels.length} tiles; ${foot}`;
  });

  await check('legend is the level filter, collapses and is remembered; routes are inbound-only by default with a both-ways switch', async () => {
    const r0 = await page.evaluate(() => ({
      chips: !!document.querySelector('#level-chips'), rows: document.querySelectorAll('#legend .lg-filter').length,
      dir: window.__safetravel.state.flightDir, attr: document.documentElement.dataset.flightdir,
      lines: [...document.querySelectorAll('#legend .swatch-line')].map((e) => e.className),
    }));
    assert(!r0.chips, 'the separate level chip row is still there');
    assert(r0.rows >= 3, `${r0.rows} filter rows in the legend`);
    assert(r0.dir === 'in' && r0.attr === 'in', `default direction ${r0.dir}/${r0.attr}`);
    assert(!r0.lines.some((c) => /\bout\b/.test(c)), 'outbound line in the legend while inbound-only');
    await page.locator('#legend [data-level="2"]').click();
    const r1 = await page.evaluate(() => ({ f: [...window.__safetravel.state.filter], dim: document.querySelectorAll('#legend .lg-filter.is-dim').length }));
    assert(r1.f.length === 1 && r1.f[0] === 2 && r1.dim >= 2, `filter ${JSON.stringify(r1)}`);
    await page.locator('#legend [data-level="all"]').click();
    assert((await page.evaluate(() => window.__safetravel.state.filter.size)) === 0, '"all" did not clear the filter');
    await page.locator('#flight-hud [data-dir="both"]').click();
    const both = await page.evaluate(() => ({ d: localStorage.getItem('safetravel.flightdir'), out: !!document.querySelector('#legend .swatch-line.out') }));
    assert(both.d === 'both' && both.out, `both-ways ${JSON.stringify(both)}`);
    await page.locator('#flight-hud [data-dir="in"]').click();
    await page.locator('#legend [data-legend-min]').click();
    const min = await page.evaluate(() => ({ cls: document.querySelector('#legend').classList.contains('is-min'), st: localStorage.getItem('safetravel.legend'),
      body: getComputedStyle(document.querySelector('#legend .legend-body')).display }));
    assert(min.cls && min.st === 'min' && min.body === 'none', `collapse ${JSON.stringify(min)}`);
    await page.locator('#legend [data-legend-min]').click();
    return `${r0.rows} level rows, inbound-only default, collapse remembered`;
  });

  await check('arrivals board (#66): the 20 s re-render and the 60 s poll keep keyboard focus in the checkpoint list; Enter / Escape still work', async () => {
    const T0 = Date.parse('2026-11-04T10:00:00+08:00');
    const iso = (min) => new Date(T0 + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const fl = (id, flight, cp, min) => ({
      id, airport: 'TPE', flight, airline: flight.slice(0, 2), codeshares: [], from: 'NRT', from_zh: '東京成田', from_en: 'Tokyo Narita', country: 'JP', lat: 35.76, lon: 140.39,
      terminal: cp === 'A' || cp === 'B' ? '1' : '2', gate: `${cp}5`, checkpoint: cp, apron: '', carousel: '03',
      scheduled: iso(min), estimated: iso(min), actual: null, status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321',
    });
    const CPS = [{ id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }];
    const docWith = (cps) => ({
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: {},
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 2, checkpoints: cps } },
      flights: [fl('a', 'CI 101', 'A', 10), fl('c', 'JK 202', 'C', 30)],
    });
    let doc = docWith(CPS);
    let calls = 0;
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Taipei' });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.clock.install({ time: T0 });
    await pr.route('**/data/arrivals.json*', (r) => { calls += 1; return r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }); });
    await pr.goto(new URL('arrivals.html?arr=TPE-A&lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForFunction(() => document.querySelectorAll('#arrivals .arr-row').length > 0, null, { timeout: 15000 });
    const st = () => pr.evaluate(() => {
      const a = document.activeElement;
      return {
        cp: a?.dataset?.cp || '', testid: a?.dataset?.testid || a?.tagName || '', open: !document.querySelector('.arr-cp-pop').hidden,
        label: document.querySelector('[data-testid="arrivals-cp"] b')?.textContent.trim(),
        rows: [...document.querySelectorAll('#arrivals .arr-row .arr-flight')].map((n) => n.textContent.trim()).sort().join(),
      };
    });
    // keyboard: focus the filter button, Enter opens the list on "all", Tab → A
    await pr.focus('[data-testid="arrivals-cp"]');
    await pr.keyboard.press('Enter');
    await pr.keyboard.press('Tab');
    const before = await st();
    const calls0 = calls;
    await pr.clock.fastForward('00:21'); // the 20 s re-render, no new data yet
    const tick = await st();
    const calls1 = calls;
    await pr.clock.fastForward('00:45'); // past the 60 s poll (same data)
    await pr.waitForTimeout(300);
    const poll = await st();
    const calls2 = calls;
    // Enter on the still-focused option toggles it (A off → all), focus stays; then C on, A on
    await pr.keyboard.press('Enter');
    const toggled = await st();
    await pr.keyboard.press('Tab'); await pr.keyboard.press('Tab'); // A → B → C
    await pr.keyboard.press('Enter');
    await pr.keyboard.press('Shift+Tab'); await pr.keyboard.press('Shift+Tab'); // C → B → A
    await pr.keyboard.press('Enter');
    const ac = await st();
    await pr.clock.fastForward('01:05'); // another poll and re-renders with A + C chosen
    await pr.waitForTimeout(300);
    const ac2 = await st();
    await pr.keyboard.press('Escape');
    const esc = await st();
    // the data drops checkpoint D while D has focus: focus goes to the filter button; no checkpoints at all: the airport
    await pr.keyboard.press('Enter'); // reopen (focus on "all")
    await pr.focus('.arr-cp-opt[data-cp="D"]');
    doc = docWith(CPS.slice(0, 3));
    await pr.clock.fastForward('01:05');
    await pr.waitForTimeout(300);
    const dropped = await st();
    doc = docWith([]);
    await pr.clock.fastForward('01:05');
    await pr.waitForTimeout(300);
    const none = await st();
    // focus elsewhere (the search box) is never taken by a refresh
    await pr.focus('[data-testid="arrivals-search"]');
    doc = docWith(CPS);
    await pr.clock.fastForward('01:05');
    await pr.waitForTimeout(300);
    const elsewhere = await st();
    await ctx.close();
    assert(before.cp === 'A' && before.open, `keyboard open + Tab: ${JSON.stringify(before)}`);
    assert(calls1 === calls0 && tick.cp === 'A' && tick.open, `after the 20 s re-render: ${JSON.stringify(tick)}`);
    assert(calls2 > calls1 && poll.cp === 'A' && poll.open && poll.rows === 'CI 101', `after the 60 s poll (${calls2 - calls1} request): ${JSON.stringify(poll)}`);
    assert(toggled.cp === 'A' && toggled.label === '全部' && toggled.rows === 'CI 101,JK 202', `Enter toggles A off: ${JSON.stringify(toggled)}`);
    assert(ac.cp === 'A' && ac.label === 'A、C' && ac.rows === 'CI 101,JK 202', `A + C: ${JSON.stringify(ac)}`);
    assert(ac2.cp === 'A' && ac2.open && ac2.label === 'A、C', `A + C after a poll: ${JSON.stringify(ac2)}`);
    assert(!esc.open && esc.testid === 'arrivals-cp', `Escape: ${JSON.stringify(esc)}`);
    assert(dropped.testid === 'arrivals-cp', `D removed: ${JSON.stringify(dropped)}`);
    assert(none.testid === 'arrivals-airport' && !none.open, `no checkpoints: ${JSON.stringify(none)}`);
    assert(elsewhere.testid === 'arrivals-search', `focus elsewhere moved: ${JSON.stringify(elsewhere)}`);
    assert(!errs.length, errs[0]);
    return 'focus kept on A over a re-render and two polls; D gone → filter button; no checkpoints → airport';
  });

  await check('board "only L2+" (#72): arrivals.html?…&l2=1 starts filtered (not stored); the map board\'s full-screen link carries l2', async () => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const l2 = await page.evaluate(() => Object.entries(window.__safetravel.state.data.alerts.countries).find(([, v]) => v.max_level === 2)?.[0]);
    const fl = (id, flight, cp, country) => ({
      id, airport: 'TPE', flight, airline: flight.slice(0, 2), codeshares: [], from: 'XXA', from_zh: 'XXA', from_en: 'XXA', country, lat: 20, lon: 110,
      terminal: cp === 'A' || cp === 'B' ? '1' : '2', gate: `${cp}5`, checkpoint: cp, apron: '', scheduled: iso(20), estimated: iso(20), actual: null,
      status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: '',
    });
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: {},
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 3, checkpoints: [{ id: 'A', terminal: '1' }, { id: 'B', terminal: '1' }, { id: 'C', terminal: '2' }, { id: 'D', terminal: '2' }] } },
      flights: [fl('a', 'CI 101', 'A', 'JP'), fl('b', 'BR 384', 'C', l2), fl('d', 'CI 900', 'D', l2)],
    };
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
    const pr = await ctx.newPage();
    const errs = [];
    pr.on('pageerror', (e) => errs.push(e.message));
    await pr.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
    const rows = () => pr.$$eval('#arrivals .arr-row .arr-flight', (ls) => ls.map((l) => l.textContent.trim()).sort().join());
    await pr.goto(new URL('arrivals.html?arr=TPE-AC&win=all&l2=1', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('#arrivals [data-risk]:not([hidden])', { timeout: 15000 });
    const on = { pressed: await pr.getAttribute('#arrivals [data-risk]', 'aria-pressed'), rows: await rows(), stored: await pr.evaluate(() => JSON.parse(localStorage.getItem('safetravel.arrivals.cfg') || '{}').risk) };
    await pr.goto(new URL('arrivals.html?arr=TPE-AC&win=all', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('#arrivals [data-risk]:not([hidden])', { timeout: 15000 });
    const plain = { pressed: await pr.getAttribute('#arrivals [data-risk]', 'aria-pressed'), rows: await rows() };
    // the map page's board: the ↗ link follows the L2+ button
    await pr.goto(new URL('?arr=TPE-AC&win=all&lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('#arrivals [data-risk]:not([hidden])', { timeout: 30000 });
    const linkOff = await pr.getAttribute('[data-testid="arrivals-page-link"]', 'href');
    await pr.click('#arrivals [data-risk]');
    const linkOn = await pr.getAttribute('[data-testid="arrivals-page-link"]', 'href');
    const mapRows = await rows();
    await ctx.close();
    assert(on.pressed === 'true' && on.rows === 'BR 384' && on.stored !== true, `l2=1: ${JSON.stringify(on)}`);
    assert(plain.pressed === 'false' && plain.rows === 'BR 384,CI 101', `without l2: ${JSON.stringify(plain)}`);
    assert(linkOff === 'arrivals.html?arr=TPE-AC&win=all&l2=0', `link with L2+ off: ${linkOff}`);
    assert(linkOn === 'arrivals.html?arr=TPE-AC&win=all&l2=1' && mapRows === 'BR 384', `link with L2+ on: ${linkOn} (${mapRows})`);
    assert(!errs.length, errs[0]);
    return `${linkOn}; l2=1 starts filtered without storing it`;
  });

  await check('phone Back (#73): closes the menu, then the board, topmost first (country panel too); closing by hand leaves no entry', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const ph = await ctx.newPage();
    const errs = [];
    ph.on('pageerror', (e) => errs.push(e.message));
    await ph.addInitScript(() => { try { localStorage.setItem('safetravel.mpromo', 'off'); localStorage.removeItem('safetravel.arrivals'); } catch (e) { /* ignore */ } });
    await ph.goto(new URL('help.html?lang=en', BASE_URL).href, { waitUntil: 'load' });
    await ph.goto(new URL('index.html?lang=en', BASE_URL).href, { waitUntil: 'load' });
    await ph.waitForFunction((sel) => document.querySelectorAll(sel).length > 150, MAP_SELECTOR, { timeout: 30000 });
    const st = () => ph.evaluate(() => ({
      page: location.pathname.split('/').pop() || 'index.html', hash: location.hash,
      menu: !!document.querySelector('#phone-menu:not([hidden])'), board: !!document.querySelector('#arrivals:not([hidden])'),
      panel: document.body.classList.contains('panel-open'), focus: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
    }));
    const back = async () => { await ph.goBack(); await ph.waitForTimeout(400); return st(); };
    const out = {};
    await ph.tap('[data-testid="menu-toggle"]');
    out.menuOpen = await st();
    out.menuBack = await back();
    // closed by hand: its entry goes too
    await ph.tap('[data-testid="menu-toggle"]');
    await ph.tap('#phone-menu .pm-close');
    await ph.waitForTimeout(300);
    out.menuClosed = await st();
    // a language switch in the menu rewrites ?lang=: closing the menu (by hand, or with Back) keeps the new address
    await ph.tap('[data-testid="menu-toggle"]');
    await ph.tap('#phone-menu [data-proxy="lang-toggle"]');
    await ph.tap('#phone-menu .pm-close');
    await ph.waitForTimeout(400);
    out.langHand = await ph.evaluate(() => `${location.search} ${document.documentElement.lang}`);
    await ph.tap('[data-testid="menu-toggle"]');
    await ph.tap('#phone-menu [data-proxy="lang-toggle"]');
    await back();
    out.langBack = await ph.evaluate(() => `${location.search} ${document.documentElement.lang} ${!document.querySelector('#phone-menu').hidden}`);
    // the board from the header button
    await ph.tap('[data-testid="arrivals-toggle"]');
    out.boardOpen = await st();
    out.boardBack = await back();
    // board, then the menu over it: Back closes the menu first, then the board
    await ph.tap('[data-testid="arrivals-toggle"]');
    await ph.tap('[data-testid="menu-toggle"]');
    out.both = await st();
    out.both1 = await back();
    out.both2 = await back();
    // the board opened from the menu (the menu's entry becomes the board's)
    await ph.tap('[data-testid="menu-toggle"]');
    await ph.tap('#phone-menu [data-proxy="arrivals-toggle"]');
    await ph.waitForTimeout(300);
    out.fromMenu = await st();
    out.fromMenuBack = await back();
    // a country panel opened over the open menu: Back closes the panel, then the menu
    await ph.tap('[data-testid="menu-toggle"]');
    await ph.evaluate(() => window.__safetravel.openCountry('JP'));
    await ph.waitForTimeout(300);
    out.panelOverMenu = await st();
    out.pm1 = await back();
    out.pm2 = await back();
    // the board closed by its own button leaves no entry either
    await ph.tap('[data-testid="arrivals-toggle"]');
    await ph.tap('#arrivals .arr-close');
    await ph.waitForTimeout(300);
    out.last = await back();
    await ctx.close();
    // wide screen: the board opened from a country panel's "direct flights", then the panel closed by hand: Back
    // closes the board without reopening the panel, the next Back leaves
    const wctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
    const wp = await wctx.newPage();
    wp.on('pageerror', (e) => errs.push(e.message));
    await wp.addInitScript(() => { try { localStorage.setItem('safetravel.mpromo', 'off'); localStorage.removeItem('safetravel.arrivals'); } catch (e) { /* ignore */ } });
    await wp.goto(new URL('help.html?lang=en', BASE_URL).href, { waitUntil: 'load' });
    await wp.goto(new URL('index.html?lang=en', BASE_URL).href, { waitUntil: 'load' });
    await wp.waitForFunction(() => window.__safetravel?.arrivals, null, { timeout: 30000 });
    await wp.evaluate(() => window.__safetravel.openCountry('JP'));
    await wp.click('[data-testid="panel-flights-board"]');
    await wp.click('#panel .panel-close');
    await wp.waitForTimeout(400);
    await wp.goBack();
    // the page steps over the closed panel's entry by itself: wait for that step to land (longer on a busy machine)
    await wp.waitForFunction(() => location.hash === '' && document.querySelector('#arrivals').hidden, null, { timeout: 8000 }).catch(() => {});
    await wp.waitForTimeout(300);
    out.wide = await wp.evaluate(() => ({ page: location.pathname.split('/').pop(), hash: location.hash, board: !document.querySelector('#arrivals').hidden, panel: document.body.classList.contains('panel-open') }));
    await wp.goBack();
    await wp.waitForTimeout(600);
    out.wideLeft = wp.url().split('/').pop();
    await wctx.close();
    const s = (o) => JSON.stringify(o);
    assert(out.menuOpen.menu, `menu ${s(out.menuOpen)}`);
    assert(out.menuBack.page === 'index.html' && !out.menuBack.menu && out.menuBack.focus === 'menu-toggle', `Back with the menu open ${s(out.menuBack)}`);
    assert(!out.menuClosed.menu, `menu close ${s(out.menuClosed)}`);
    assert(out.langHand === '?lang=zh zh-Hant' && out.langBack === '?lang=en en false', `?lang= after the menu: ${out.langHand} / ${out.langBack}`);
    assert(out.boardOpen.board, `board ${s(out.boardOpen)}`);
    assert(out.boardBack.page === 'index.html' && !out.boardBack.board && out.boardBack.focus === 'arrivals-toggle', `Back with the board open ${s(out.boardBack)}`);
    assert(out.both.menu && out.both.board, `menu + board ${s(out.both)}`);
    assert(!out.both1.menu && out.both1.board && out.both1.page === 'index.html', `first Back ${s(out.both1)}`);
    assert(!out.both2.menu && !out.both2.board && out.both2.page === 'index.html', `second Back ${s(out.both2)}`);
    assert(out.fromMenu.board && !out.fromMenu.menu, `board from the menu ${s(out.fromMenu)}`);
    assert(!out.fromMenuBack.board && out.fromMenuBack.page === 'index.html', `Back after the board from the menu ${s(out.fromMenuBack)}`);
    assert(out.panelOverMenu.menu && out.panelOverMenu.panel && out.panelOverMenu.hash === '#/country/JP', `panel over the menu ${s(out.panelOverMenu)}`);
    assert(!out.pm1.panel && out.pm1.menu && out.pm1.hash === '', `Back closes the panel first ${s(out.pm1)}`);
    assert(!out.pm2.panel && !out.pm2.menu && out.pm2.page === 'index.html', `then the menu ${s(out.pm2)}`);
    assert(out.last.page === 'help.html', `no entries left behind: Back went to ${s(out.last)}`);
    assert(out.wide.page === 'index.html' && !out.wide.board && !out.wide.panel && out.wide.hash === '', `wide: panel → board, panel closed, Back ${s(out.wide)}`);
    assert(out.wideLeft.startsWith('help.html'), `wide: second Back went to ${out.wideLeft}`);
    assert(!errs.length, errs[0]);
    return 'menu, board, menu over board, board from the menu, panel over the menu; hand-closed overlays leave no entry';
  });

  await check('Taiwan CDC download failed: the freshness pill warns with the time of the kept data (#56)', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
    const old = '2026-01-02T03:04:00+08:00';
    const now = new Date().toISOString();
    // a successful download ends with its attempt (#41 r5: a fetched_at long after attempted_at is not a confirmed download)
    const src = (ok, at) => ({ ...real.sources.alerts, fetched_at: at, ok, ...(ok ? { attempted_at: at } : { reason: 'HTTP 503' }) });
    // a fresh re-export (generated_at now) of a snapshot whose CDC download failed must not look fresh
    const failed = { ...real, generated_at: now, sources: { ...real.sources, alerts: src(false, old), epidemics: src(false, old) } };
    const fine = { ...real, generated_at: now, sources: { ...real.sources, alerts: src(true, now), epidemics: src(true, now) } };
    const out = {};
    // 'ok': the alerts.json of the same publish as meta.json; 'behind': meta.json is newer than the file on screen (the
    // real one on disk) → the time of that file's own download, never meta.json's (#56 r9)
    const disk = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const t6 = new Date(Date.now() - 6 * 3600e3).toISOString();
    const own = (at) => ({ ...disk, generated_at: at, source: { fetched_at: at, attempted_at: at, ok: true, degraded: false } });
    for (const lang of ['zh', 'en', 'ok', 'behind']) {
      const meta = lang === 'ok' || lang === 'behind' ? fine : failed;
      const pf = await context.newPage();
      const errs = [];
      pf.on('pageerror', (e) => errs.push(e.message));
      await pf.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
      if (meta === fine) await pf.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(own(lang === 'ok' ? now : t6)) }));
      await pf.goto(new URL(`?lang=${lang === 'en' ? 'en' : 'zh'}`, BASE_URL).href, { waitUntil: 'load' });
      await pf.waitForFunction(() => document.querySelector('#freshness')?.dataset.cdc, null, { timeout: 15000 });
      out[lang] = await pf.$eval('#freshness', (n) => ({ cls: n.className, text: n.textContent.trim(), title: n.title, cdc: n.dataset.cdc }));
      await pf.close();
      assert(!errs.length, `page error: ${errs[0]}`);
    }
    const { zh, en } = out;
    assert(zh.cdc === 'failed' && /fresh-stale/.test(zh.cls), `zh state ${JSON.stringify(zh)}`);
    assert(zh.text.includes('疾管署更新失敗') && /1月2日/.test(zh.text), `zh text "${zh.text}"`);
    assert(zh.title.startsWith('疾管署資料更新失敗，顯示') && zh.title.endsWith('的資料'), `zh title "${zh.title}"`);
    assert(en.title.startsWith('Taiwan CDC data could not be refreshed; showing data from') && /2 Jan/.test(en.title), `en title "${en.title}"`);
    assert(out.ok.cdc === 'ok' && /fresh-live/.test(out.ok.cls), `fresh download ${JSON.stringify(out.ok)}`);
    assert(out.behind.cdc === 'ok' && /fresh-ok/.test(out.behind.cls) && /6 小時前/.test(out.behind.text), `meta.json newer than the file ${JSON.stringify(out.behind)}`);
    return `${zh.text} | ${en.text}`;
  });

  await check('#67: ?lang= follows internal links: map panel → trip, board row → trip, m.html card → trip, map → help (320/390 × en/zh); a stored language adds nothing', async () => {
    const now = Date.now();
    const iso = (min) => new Date(now + min * 60000 + 8 * 3600000).toISOString().slice(0, 16) + '+08:00';
    const doc = {
      generated_at: iso(0), source: 'tdx', endpoint: 'test', tdx_updated: iso(0), window: { from: iso(-120), to: iso(240) },
      refresh_minutes: { day: 10, night: 30 }, quota: null,
      airports: { TPE: { name_zh: '桃園', name_en: 'Taoyuan', lat: 25.08, lon: 121.23, flights: 1, checkpoints: [{ id: 'A', terminal: '1' }] } },
      flights: [{
        id: 'a', airport: 'TPE', flight: 'CI 101', airline: 'CI', codeshares: [], from: 'NRT', from_zh: '成田', from_en: 'Narita', country: 'JP', lat: 35.7, lon: 140.4,
        terminal: '1', gate: 'A5', checkpoint: 'A', apron: '', scheduled: iso(10), estimated: iso(10), actual: null,
        status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321',
      }],
    };
    const out = [];
    const follow = async (p, click, re) => {
      await Promise.all([p.waitForURL(re, { timeout: 15000 }), click()]);
      const u = new URL(p.url());
      return `${u.pathname.split('/').pop()}${u.search}${u.hash}`;
    };
    for (const width of [320, 390]) {
      for (const lang of ['en', 'zh']) {
        const ctx = await page.context().browser().newContext({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true });
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', (e) => errs.push(e.message));
        await p.addInitScript((l) => { try { localStorage.setItem('safetravel.lang', l); } catch {} }, lang === 'en' ? 'zh-Hant' : 'en');
        await p.route('**/data/arrivals.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
        const want = (path, hash = '') => `${path}?lang=${lang}${hash}`;
        // map → the destination's trip check (the panel's link)
        await p.goto(new URL(`?lang=${lang}#/country/JP`, BASE_URL).href, { waitUntil: 'load' });
        await p.waitForSelector('[data-testid="panel-trip-link"]', { state: 'attached', timeout: 30000 });
        // found and clicked in one step: the panel can be drawn again between two calls, and a link that has left the
        // page still navigates when clicked from script, without the page ever seeing the click
        const clickNow = (sel) => p.evaluate((s) => document.querySelector(s).click(), sel);
        const a = await follow(p, () => clickNow('[data-testid="panel-trip-link"]'), /trip\.html/);
        await p.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
        const tripLang = await p.evaluate(() => document.documentElement.lang);
        // map → help (the footer link)
        await p.goto(new URL(`?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
        const helpSel = 'a[href="help.html"]';
        await p.waitForSelector(helpSel, { state: 'attached', timeout: 15000 });
        const b = await follow(p, () => clickNow(helpSel), /help\.html/);
        // board row → trip card
        await p.goto(new URL(`arrivals.html?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
        await p.waitForSelector('#arrivals .arr-hit[data-iso]', { timeout: 15000 });
        const c = await follow(p, () => p.click('#arrivals .arr-hit[data-iso]'), /trip\.html/);
        // m.html card → full trip check (link only)
        await p.goto(new URL(`m.html?lang=${lang}&role=public#/c/JP`, BASE_URL).href, { waitUntil: 'load' });
        await p.waitForSelector('[data-testid="country-card"] a[href^="trip.html"]', { timeout: 15000 });
        const d = await follow(p, () => p.locator('[data-testid="country-card"] a[href^="trip.html"]').first().tap(), /trip\.html/);
        await ctx.close();
        assert(a === want('trip.html', '#JP') && tripLang === (lang === 'en' ? 'en' : 'zh-Hant'), `${width} ${lang} map → ${a} (${tripLang})`);
        assert(b === want('help.html'), `${width} ${lang} map → ${b}`);
        assert(c === want('trip.html', '#JP'), `${width} ${lang} board → ${c}`);
        assert(d === `trip.html?from=m&lang=${lang}#JP`, `${width} ${lang} m.html → ${d}`);
        assert(!errs.length, errs[0]);
        out.push(`${width}/${lang}`);
      }
    }
    // no ?lang= in the address: links stay as written (the stored language decides on the next page)
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const p = await ctx.newPage();
    await p.goto(new URL('m.html?role=public#/c/JP', BASE_URL).href, { waitUntil: 'load' });
    await p.waitForSelector('[data-testid="country-card"] a[href^="trip.html"]', { timeout: 15000 });
    const plain = await follow(p, () => p.locator('[data-testid="country-card"] a[href^="trip.html"]').first().tap(), /trip\.html/);
    await ctx.close();
    assert(plain === 'trip.html?from=m#JP', `without ?lang=: ${plain}`);
    return `${out.join(' ')}; without ?lang= → ${plain}`;
  });

  // ---- round 3, group A (#41 #42 #48 #58): synthetic responses through page.route, fake clock where time matters ----
  const t8 = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 19) + '+08:00';
  const HM8 = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const l1iso = Object.entries(realAlerts.countries).find(([k, v]) => v.max_level === 1 && k !== 'JP' && k !== l2iso)?.[0];
  const freshMeta = () => ({ generated_at: t8(Date.now()), sources: { alerts: { url: 'x', fetched_at: t8(Date.now() - 3600000), ok: true } } });
  // #46 r7: a download record vouches only for a file published at or after the download it records. The mocks below
  // serve the repository's alerts.json next to a synthetic meta.json whose record is relative to the test's clock, so
  // the file gets a publish time of "now" (pubNow) — as one publish would write it — instead of the time on disk.
  const pubNow = (a) => ({ ...a, generated_at: t8(Date.now()) });
  const r3Alerts = (mode) => {
    if (mode === 'valid') return pubNow(realAlerts);
    if (mode === 'empty') return pubNow({ ...realAlerts, countries: {}, country_count: 0 });
    if (mode === 'array') return pubNow({ ...realAlerts, countries: Object.values(realAlerts.countries) });
    if (mode === 'bad level') { const a = structuredClone(realAlerts); for (const v of Object.values(a.countries)) for (const r of v.alerts) r.level = `L${r.level}`; return pubNow(a); }
    if (mode === 'no countries') { const a = structuredClone(realAlerts); delete a.countries; return pubNow(a); }
    throw new Error(mode);
  };
  const BAD_MODES = ['500', 'array', 'bad level', 'no countries'];

  await check('#41 r3 quick check: HTTP 500 / countries as a list / bad level values / missing countries → "cannot be determined" + CDC link + retry (traveller + officer, zh + en); valid empty table → a real 0; old snapshot → dated; retry and the minute retry download again and recover in place', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let mode = '500';
    let meta = freshMeta();
    let n = 0;
    const route = async (p) => {
      await p.route('**/data/alerts.json*', (r) => { n++; return mode === '500' ? r.fulfill({ status: 500, body: 'down' }) : jsonRoute(r3Alerts(mode))(r); });
      await p.route('**/data/meta.json*', (r) => jsonRoute(meta)(r));
      await p.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['r1', 'BR 381', 20, l2iso]] }))(r));
    };
    await route(pm);
    const cdcBlock = () => pm.evaluate(() => {
      const b = document.querySelector('[data-testid="country-card"] .c-block');
      const f = b?.querySelector('[data-testid="levels-failed"]');
      return { failed: !!f, link: f?.querySelector('a')?.href || '', retry: !!f?.querySelector('[data-retry-alerts]'), stale: !!b?.querySelector('[data-testid="levels-stale"]'),
        badge: b?.querySelector('.c-level .badge')?.className || '', text: b?.textContent.replace(/\s+/g, ' ') || '' };
    });
    const out = [];
    let v = 0;
    for (const m of BAD_MODES) {
      for (const role of ['public', 'officer']) {
        for (const lang of ['zh', 'en']) {
          mode = m;
          await pm.goto(new URL(`m.html?role=${role}&lang=${lang}&v=${v++}#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'load' });
          await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
          await pm.waitForSelector('[data-testid="country-card"] .c-block', { timeout: 10000 });
          const c = await cdcBlock();
          const ok = c.failed && /cdc\.gov\.tw\/InternationalEpidemicLevel/.test(c.link) && c.retry && !c.badge && !/未列出此地|does not list/.test(c.text);
          let home = { ok: true };
          if (role === 'officer') {
            await pm.evaluate(() => { location.hash = '#/'; });
            await pm.waitForSelector('#view-home [data-testid="risky-unknown"]', { timeout: 10000 });
            const h = await pm.locator('#view-home').textContent();
            home = { ok: !/未來 60 分鐘沒有|No flights from level 2\+ areas in the next 60/.test(h) && (h.match(/目前沒有|None at the moment/g) || []).length === 0 };
          }
          out.push({ m, role, lang, ok: ok && home.ok, c: ok ? '' : c.text.slice(0, 80) });
        }
      }
    }
    // retry button: a missing `countries` → valid file: downloaded again, levels back without a page reload
    mode = 'no countries';
    await pm.goto(new URL(`m.html?role=officer&v=retry#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="levels-failed"]', { timeout: 10000 });
    await pm.evaluate(() => { window.__keep = 1; });
    const n0 = n;
    mode = 'valid';
    await pm.tap('[data-testid="country-card"] [data-retry-alerts]');
    await pm.waitForSelector('[data-testid="country-card"] .c-level .badge.lvl-2', { timeout: 10000 });
    const retried = { reqs: n - n0, same: await pm.evaluate(() => window.__keep === 1), failed: await pm.locator('[data-testid="levels-failed"]').count() };
    // valid empty table (control): a real "none", zh + en, traveller card + officer home
    mode = 'empty';
    await pm.goto(new URL(`m.html?role=public&v=e1#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] .c-block', { timeout: 10000 });
    const empty = await cdcBlock();
    await pm.goto(new URL('m.html?role=officer&lang=en&v=e2#/', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#view-home .f-stamp', { timeout: 10000 });
    const emptyHome = await pm.locator('#view-home').textContent();
    // old snapshot: valid file, CDC download 3 days ago → shown with its date, the zero is "in the old data of …".
    // An EMPTY old snapshot is no evidence of "none" at all (#41 r4): levels unknown, with the CDC link and retry.
    meta = { generated_at: t8(Date.now()), sources: { alerts: { url: 'x', fetched_at: t8(Date.now() - 3 * 86400000), ok: false, error: 'http' } } };
    await pm.goto(new URL(`m.html?role=public&v=s1#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="levels-failed"]', { timeout: 10000 });
    const staleEmpty = await cdcBlock();
    mode = 'valid';
    await pm.goto(new URL(`m.html?role=officer&lang=en&v=s2#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="levels-stale"]', { timeout: 10000 });
    const staleL2 = await cdcBlock();
    meta = freshMeta();
    // the minute retry (fake clock) and the outbreak "level 2+" filter: paused with every item listed, back by itself
    const pc = await ctx.newPage();
    pc.on('pageerror', (e) => errs.push(e.message));
    await route(pc);
    await pc.clock.install();
    mode = 'array';
    await pc.goto(new URL('m.html?role=public#/news', BASE_URL).href, { waitUntil: 'load' });
    await pc.waitForSelector('#view-news .n-item', { timeout: 10000 });
    await pc.tap('#view-news [data-nrisk="1"]');
    await pc.waitForSelector('#view-news [data-testid="news-filter-paused"]', { timeout: 5000 });
    const paused = await pc.evaluate(() => ({ items: document.querySelectorAll('#view-news .n-item').length, fail: !!document.querySelector('#view-news [data-testid="levels-failed"]'),
      pressed: document.querySelector('[data-nrisk="1"]').getAttribute('aria-pressed') }));
    await pc.waitForLoadState('networkidle');
    const n1 = n;
    mode = 'valid';
    await pc.clock.fastForward(61_000);
    await pc.waitForFunction(() => !document.querySelector('#view-news [data-testid="news-filter-paused"]'), null, { timeout: 10000 });
    const resumed = await pc.evaluate(() => ({ items: document.querySelectorAll('#view-news .n-item').length, pressed: document.querySelector('[data-nrisk="1"]').getAttribute('aria-pressed') }));
    const autoReqs = n - n1;
    await ctx.close();
    const bad = out.filter((o) => !o.ok);
    assert(out.length === 16 && !bad.length, `not "unknown": ${JSON.stringify(bad)}`);
    assert(retried.reqs >= 1 && retried.same && !retried.failed, `retry ${JSON.stringify(retried)}`);
    assert(!empty.failed && !empty.stale && /疾管署未列出此地/.test(empty.text), `valid empty card ${JSON.stringify(empty)}`);
    assert(/No flights from level 2\+ areas in the next 60/.test(emptyHome) && /None at the moment/.test(emptyHome) && !/could not be loaded/.test(emptyHome), `valid empty home ${emptyHome.slice(0, 200)}`);
    assert(staleEmpty.failed && !staleEmpty.stale && /cdc\.gov\.tw/.test(staleEmpty.link) && !/目前沒有|未列出此地/.test(staleEmpty.text), `stale empty (#41 r4: unknown) ${JSON.stringify(staleEmpty)}`);
    assert(staleL2.stale && /lvl-2/.test(staleL2.badge) && /stopped at \d\d-\d\d \d\d:\d\d/.test(staleL2.text), `stale L2 ${JSON.stringify(staleL2)}`);
    assert(paused.fail && paused.pressed === 'true' && paused.items > resumed.items && resumed.pressed === 'true' && autoReqs >= 1, `news filter ${JSON.stringify({ paused, resumed, autoReqs })}`);
    assert(!errs.length, errs[0]);
    return `16 bad cases unknown (+officer home); retry ${retried.reqs} req → L2 in place; empty → real 0; stale dated (empty stale = unknown); news L2+ paused (${paused.items}) → minute retry → filtered (${resumed.items})`;
  });

  await check('#41 r3 board: HTTP 500 / countries list / bad levels / missing countries keep both flights, pause a saved L2+ filter and link Taiwan CDC; a valid file a minute later restores the filter in place (fake clock); valid empty table = real 0; old snapshot dated', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1024, height: 768 } });
    let mode = '500';
    let meta = freshMeta();
    let n = 0;
    const errs = [];
    const open = async ({ clock = false } = {}) => {
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errs.push(e.message));
      await p.addInitScript(() => localStorage.setItem('safetravel.arrivals.cfg', JSON.stringify({ risk: true, win: 60 })));
      await p.route('**/data/alerts.json*', (r) => { n++; return mode === '500' ? r.fulfill({ status: 500, body: 'down' }) : jsonRoute(r3Alerts(mode))(r); });
      await p.route('**/data/meta.json*', (r) => jsonRoute(meta)(r));
      await p.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['b2', 'BR 2', 20, l2iso], ['b1', 'CI 1', 25, l1iso]] }))(r));
      if (clock) await p.clock.install();
      return p;
    };
    const state = (p) => p.evaluate(() => {
      const bar = document.querySelector('[data-testid="arrivals-levels-failed"]');
      return { rows: [...document.querySelectorAll('#arrivals .arr-row')].map((r) => r.dataset.id).sort().join(), bar: bar && !bar.hidden ? bar.dataset.state : '', text: bar?.textContent || '',
        link: bar?.querySelector('a')?.href || '', l2: document.querySelector('[data-testid="arrivals-l2"]').hidden ? '' : document.querySelector('[data-testid="arrivals-l2"]').getAttribute('aria-pressed'),
        empty: document.querySelector('#arrivals .arr-empty')?.textContent || '' };
    });
    const out = [];
    const pb = await open();
    let i = 0;
    for (const m of BAD_MODES) {
      mode = m;
      const lang = i % 2 ? 'en' : 'zh';
      await pb.goto(new URL(`arrivals.html?lang=${lang}&v=${i++}`, BASE_URL).href, { waitUntil: 'load' });
      await pb.waitForSelector('#arrivals .arr-row', { timeout: 15000 });
      const s = await state(pb);
      out.push({ m, lang, ok: s.rows === 'b1,b2' && s.bar === 'failed' && /cdc\.gov\.tw/.test(s.link) && s.l2 === '' && (lang === 'en' ? /could not be loaded/.test(s.text) : /無法載入/.test(s.text)), s });
    }
    // recovery a minute later, no reload: the filter applies again (the level 1 flight leaves the list)
    mode = 'no countries';
    const pc = await open({ clock: true });
    await pc.goto(new URL('arrivals.html?v=clock', BASE_URL).href, { waitUntil: 'load' });
    await pc.waitForSelector('#arrivals .arr-row', { timeout: 15000 });
    await pc.evaluate(() => { window.__keep = 1; });
    const before = await state(pc);
    await pc.waitForLoadState('networkidle');
    const n0 = n;
    mode = 'valid';
    await pc.clock.fastForward(61_000);
    await pc.waitForFunction(() => document.querySelector('[data-testid="arrivals-levels-failed"]').hidden, null, { timeout: 10000 });
    const after = { ...(await state(pc)), same: await pc.evaluate(() => window.__keep === 1), reqs: n - n0 };
    // valid empty table: a real 0
    mode = 'empty';
    await pb.goto(new URL('arrivals.html?v=empty', BASE_URL).href, { waitUntil: 'load' });
    await pb.waitForSelector('#arrivals .arr-empty', { timeout: 15000 });
    const empty = { ...(await state(pb)), n: await pb.locator('[data-testid="arrivals-l2"] b').textContent() };
    // old snapshot: the filter works on the old levels, the bar says since when
    mode = 'valid';
    meta = { generated_at: t8(Date.now()), sources: { alerts: { url: 'x', fetched_at: t8(Date.now() - 3 * 86400000), ok: true } } };
    await pb.goto(new URL('arrivals.html?v=stale', BASE_URL).href, { waitUntil: 'load' });
    await pb.waitForSelector('[data-testid="arrivals-levels-failed"][data-state="stale"]:not([hidden])', { timeout: 15000 });
    const stale = await state(pb);
    await ctx.close();
    const bad = out.filter((o) => !o.ok);
    assert(!bad.length, `board: ${JSON.stringify(bad)}`);
    assert(before.rows === 'b1,b2' && before.bar === 'failed' && after.rows === 'b2' && after.l2 === 'true' && !after.bar && after.same && after.reqs >= 1, `recovery ${JSON.stringify({ before, after })}`);
    assert(empty.rows === '' && /此時段沒有來自第二級以上/.test(empty.empty) && empty.n === '0' && !empty.bar, `empty ${JSON.stringify(empty)}`);
    assert(stale.rows === 'b2' && /停在 \d\d-\d\d \d\d:\d\d/.test(stale.text) && /cdc\.gov\.tw/.test(stale.link), `stale ${JSON.stringify(stale)}`);
    assert(!errs.length, errs[0]);
    return `4 bad files: 2 rows kept, L2+ paused, CDC link; +1 min → filtered (${after.reqs} req, no reload); empty → 0; stale dated`;
  });

  await check('#41 r3 quick check, other sources: levels still loading show no level and no "none"; MOFA warnings that hang / fail / are malformed end as "cannot be determined" + official link + retry (never loading forever); news failed or malformed = one failure notice with retry on home, card and news tab, a valid empty list = "no news"', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const errs = [];
    const pm = await ctx.newPage();
    pm.on('pageerror', (e) => errs.push(e.message));
    // 1) alerts.json slow: nothing level-like on screen until it arrives
    let release;
    const gate = new Promise((r) => { release = r; });
    await pm.route('**/data/alerts.json*', async (r) => { await gate; return r.continue(); });
    await pm.goto(new URL(`m.html?role=public#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'domcontentloaded' });
    await pm.waitForTimeout(1500);
    const during = await pm.evaluate(() => document.querySelector('#m-main').textContent);
    release();
    await pm.waitForSelector('[data-testid="country-card"] .c-level .badge.lvl-2', { timeout: 10000 });
    await pm.unroute('**/data/alerts.json*');
    // 2) MOFA warnings: hang (fake clock past the 20 s limit), 500, malformed — then a retry that works
    const pw = await ctx.newPage();
    pw.on('pageerror', (e) => errs.push(e.message));
    let wmode = 'hang';
    let wreqs = 0;
    await pw.route('**/data/warnings.json*', (r) => { wreqs++; if (wmode === 'hang') return undefined; if (wmode === '500') return r.fulfill({ status: 500, body: '' });
      if (wmode === 'bad') return jsonRoute({ generated_at: 'x', countries: [] })(r); return r.continue(); });
    await pw.clock.install();
    await pw.goto(new URL('m.html?role=public#/c/TH', BASE_URL).href, { waitUntil: 'load' });
    await pw.waitForSelector('[data-testid="card-wl"] [data-testid="wl-loading"]', { timeout: 10000 });
    await pw.clock.fastForward(21_000);
    await pw.waitForSelector('[data-testid="card-wl"] [data-testid="wl-failed"]', { timeout: 10000 });
    const hung = await pw.evaluate(() => ({ text: document.querySelector('[data-testid="card-wl"]').textContent, href: document.querySelector('[data-testid="wl-failed"] a')?.href || '' }));
    const wst = {};
    for (const m of ['500', 'bad']) {
      wmode = m;
      await pw.tap('[data-testid="card-wl"] [data-retry-warnings]');
      await pw.waitForFunction(() => !!document.querySelector('[data-testid="card-wl"] [data-testid="wl-failed"]') && !document.querySelector('[data-testid="card-wl"] [data-testid="wl-loading"]'), null, { timeout: 10000 });
      wst[m] = await pw.evaluate(() => document.querySelector('[data-testid="card-wl"]').textContent);
    }
    wmode = 'ok';
    await pw.tap('[data-testid="card-wl"] [data-retry-warnings]');
    await pw.waitForSelector('[data-testid="card-wl"] [data-testid="wl-higher"]', { timeout: 10000 });
    // 3) news: 500 and malformed → the same failure notice with a retry on home, card and news tab; valid empty → "no news"
    const pn = await ctx.newPage();
    pn.on('pageerror', (e) => errs.push(e.message));
    let nmode = '500';
    await pn.route('**/data/epidemics-recent.json*', (r) => (nmode === '500' ? r.fulfill({ status: 500, body: '' }) : nmode === 'bad' ? jsonRoute({ generated_at: 'x', items: 'none' })(r)
      : nmode === 'empty' ? jsonRoute({ generated_at: t8(Date.now()), days: 60, since: '2026-10-20', details_dir: 'epidemics/', items: [] })(r) : r.continue()));
    const newsStates = {};
    for (const m of ['500', 'bad', 'empty']) {
      nmode = m;
      const got = [];
      for (const [hash, sel] of [['#/', '#view-home'], [`#/c/${l2iso}`, '#view-card'], ['#/news', '#view-news']]) {
        await pn.goto(new URL(`m.html?role=public&v=${m}${hash.length}${hash}`, BASE_URL).href, { waitUntil: 'load' });
        await pn.waitForFunction((s) => { const t = document.querySelector(s)?.textContent || ''; return t && !/載入中/.test(t.split('疫情').slice(-1)[0]); }, sel, { timeout: 10000 }).catch(() => {});
        await pn.waitForTimeout(300);
        got.push(await pn.evaluate((s) => { const v = document.querySelector(s); return { fail: !!v.querySelector('[data-testid="news-failed"] [data-retry-news]'), none: /沒有疫情快訊|沒有此地的疫情快訊/.test(v.textContent) }; }, sel));
      }
      newsStates[m] = got;
    }
    await ctx.close();
    assert(!/未列出此地|目前沒有|第二級/.test(during), `while loading: ${during.slice(0, 120)}`);
    assert(/無法載入/.test(hung.text) && /boca\.gov\.tw/.test(hung.href) && !/載入中/.test(hung.text), `warnings hung ${JSON.stringify(hung)}`);
    assert(/無法載入/.test(wst['500']) && /無法載入/.test(wst.bad) && !/未發布/.test(wst.bad), `warnings ${JSON.stringify(wst)}`);
    assert(wreqs >= 4, `warnings requests ${wreqs}`);
    for (const m of ['500', 'bad']) assert(newsStates[m].every((x) => x.fail && !x.none), `news ${m}: ${JSON.stringify(newsStates[m])}`);
    assert(newsStates.empty.every((x) => !x.fail && x.none), `news empty: ${JSON.stringify(newsStates.empty)}`);
    assert(!errs.length, errs[0]);
    return `loading: nothing shown; warnings hang → failed (after 20 s), 500 / malformed → failed + BOCA link, retry → TH areas; news 500 / malformed → failure on home + card + tab, empty → "no news"`;
  });

  await check('#42 r3 m.html: one flight-data state with its data time on officer home, country card and flights tab — fresh / failed (official link + retry) / retry ok / old snapshot (rows kept, never "none"); midnight rollover and a configurable night hour (fake clock); board links the airport too', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let arr = mDoc({ ageMin: 3, flights: [['k1', 'BR 1', 20, l2iso]] });
    const route = (p) => p.route('**/data/arrivals.json*', (r) => (arr === 500 ? r.fulfill({ status: 500, body: 'down' }) : jsonRoute(arr)(r)));
    await route(pm);
    const stamp = (scope) => pm.evaluate((sc) => {
      const el = document.querySelector(`${sc} [data-testid="m-flights-stamp"], ${sc} [data-testid="m-flights-stale"]`);
      return el ? { st: el.dataset.state, text: el.textContent.replace(/\s+/g, ' '), official: el.querySelector('[data-testid="m-flights-official"]')?.href || '', retry: !!el.querySelector('[data-retry-flights]') } : null;
    }, scope);
    const views = async (tag) => {
      await pm.evaluate(() => { location.hash = '#/'; });
      await pm.waitForSelector('#view-home .f-stamp', { timeout: 10000 });
      const home = await stamp('#view-home');
      await pm.evaluate((x) => { location.hash = `#/c/${x}`; }, l2iso);
      await pm.waitForSelector('[data-testid="country-card"] .f-stamp', { timeout: 10000 });
      const card = await stamp('#view-card');
      const cardRows = await pm.locator('#view-card .f-row').count();
      const cardText = await pm.locator('#view-card').textContent();
      await pm.evaluate(() => { location.hash = '#/flights'; });
      await pm.waitForSelector('#view-flights .f-stamp', { timeout: 10000 });
      const fl = await stamp('#view-flights');
      return { tag, home, card, fl, cardRows, cardText };
    };
    const hmData = HM8.format(Date.now() - 3 * 60000);
    await pm.goto(new URL('m.html?role=officer#/', BASE_URL).href, { waitUntil: 'load' });
    const fresh = await views('fresh');
    arr = 500;
    await pm.goto(new URL('m.html?role=officer&v=err#/', BASE_URL).href, { waitUntil: 'load' });
    const failed = await views('failed');
    arr = mDoc({ ageMin: 3, flights: [['k1', 'BR 1', 20, l2iso]] });
    await pm.evaluate(() => { window.__keep = 1; });
    await pm.tap('#view-flights [data-retry-flights]');
    await pm.waitForSelector('#view-flights [data-testid="m-flights-stamp"][data-state="fresh"]', { timeout: 10000 });
    const recovered = await pm.evaluate(() => window.__keep === 1 && document.querySelectorAll('#view-flights .f-row').length === 1);
    arr = mDoc({ ageMin: 90, flights: [['k1', 'BR 1', -10, l2iso]] });
    await pm.goto(new URL('m.html?role=officer&lang=en&v=stale#/', BASE_URL).href, { waitUntil: 'load' });
    const stale = await views('stale');
    // board: stale bar and a failed file link the airport's own flight page
    await pm.setViewportSize({ width: 1024, height: 768 });
    await pm.goto(new URL('arrivals.html', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="arrivals-stale"]:not([hidden]) [data-testid="arrivals-official"]', { timeout: 15000 });
    const boardStale = await pm.getAttribute('[data-testid="arrivals-stale"] [data-testid="arrivals-official"]', 'href');
    arr = 500;
    await pm.goto(new URL('arrivals.html?v=err', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#arrivals .arr-empty [data-testid="arrivals-official"]', { timeout: 15000 });
    // midnight (fake clock, Asia/Taipei): data of 23:48, 00:20 → 32 min old, night cadence (30 × 2 + 5) → still current, shown with its date;
    // 00:55 → 67 min → out of date; refresh_minutes.night_until 0 (no night cadence) → out of date at 00:20 already
    const mid = (night) => ({ ...mDoc({ flights: [] }), generated_at: '2026-12-19T23:48:00+08:00', tdx_updated: '2026-12-19T23:48:00+08:00',
      refresh_minutes: { day: 10, night: 30, ...(night == null ? {} : { night_until: night }) },
      flights: [{ ...mDoc({ flights: [['m1', 'BR 9', 0, l2iso]] }).flights[0], scheduled: '2026-12-20T00:10+08:00', estimated: '2026-12-20T00:10+08:00' }] });
    const tctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: 'Asia/Taipei' });
    const pt = await tctx.newPage();
    pt.on('pageerror', (e) => errs.push(e.message));
    arr = mid(null);
    await route(pt);
    await pt.clock.install({ time: new Date('2026-12-19T23:50:00+08:00') });
    await pt.goto(new URL('m.html?role=officer#/flights', BASE_URL).href, { waitUntil: 'load' });
    await pt.waitForSelector('#view-flights .f-row', { timeout: 10000 });
    const read = () => pt.evaluate(() => { const el = document.querySelector('#view-flights .f-stamp'); return { st: el.dataset.state, text: el.textContent, rel: document.querySelector('#view-flights .f-row .f-time small')?.textContent || '' }; });
    const m2350 = await read();
    await pt.waitForLoadState('networkidle');
    await pt.clock.fastForward('30:00');
    await pt.waitForFunction(() => /12-19 23:48/.test(document.querySelector('#view-flights .f-stamp').textContent), null, { timeout: 10000 });
    const m0020 = await read();
    await pt.waitForLoadState('networkidle');
    await pt.clock.fastForward('35:00');
    await pt.waitForFunction(() => document.querySelector('#view-flights .f-stamp').dataset.state === 'stale', null, { timeout: 10000 });
    const m0055 = await read();
    const pn = await tctx.newPage();
    arr = mid(0);
    await route(pn);
    await pn.clock.install({ time: new Date('2026-12-20T00:20:00+08:00') });
    await pn.goto(new URL('m.html?role=officer#/flights', BASE_URL).href, { waitUntil: 'load' });
    await pn.waitForSelector('#view-flights .f-stamp', { timeout: 10000 });
    const noNight = await pn.evaluate(() => document.querySelector('#view-flights .f-stamp').dataset.state);
    await tctx.close();
    await ctx.close();
    for (const k of ['home', 'card', 'fl']) {
      assert(fresh[k]?.st === 'fresh' && fresh[k].text.includes(`航班資料時間 ${hmData}`), `fresh ${k} ${JSON.stringify(fresh[k])}`);
      assert(failed[k]?.st === 'failed' && /taoyuan-airport\.com/.test(failed[k].official) && failed[k].retry, `failed ${k} ${JSON.stringify(failed[k])}`);
      assert(stale[k]?.st === 'stale' && /stopped at/.test(stale[k].text) && /taoyuan-airport\.com/.test(stale[k].official), `stale ${k} ${JSON.stringify(stale[k])}`);
    }
    assert(!/沒有來自|No flights from/.test(failed.cardText) && stale.cardRows === 1 && !/No flights from this/.test(stale.cardText), `card rows ${stale.cardRows} / ${failed.cardText.slice(0, 120)}`);
    assert(recovered, 'retry did not bring the flights back in place');
    assert(/taoyuan-airport\.com/.test(boardStale || ''), `board stale link ${boardStale}`);
    assert(m2350.st === 'fresh' && /23:48/.test(m2350.text) && /20/.test(m2350.rel), `23:50 ${JSON.stringify(m2350)}`);
    assert(m0020.st === 'fresh' && /12-19 23:48（32 分鐘前）/.test(m0020.text) && /10/.test(m0020.rel), `00:20 ${JSON.stringify(m0020)}`);
    assert(m0055.st === 'stale' && /12-19 23:48/.test(m0055.text), `00:55 ${JSON.stringify(m0055)}`);
    assert(noNight === 'stale', `night_until 0 at 00:20: ${noNight}`);
    assert(!errs.length, errs[0]);
    return `home / card / flights tab: fresh "${fresh.home.text.slice(0, 22)}", failed + link + retry → ok in place, stale (en) rows kept; board links; 23:50 → 00:20 fresh (dated) → 00:55 stale; night_until 0 → stale`;
  });

  await check('#48 r3 m.html + board: data time and last check shown; "update" checks now — up to date / new data applied in place with a notice (toast too) / a failed check leaves a notice that stays; role, destination and focus kept', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    // times follow the real clock (3 h and 1 h ago), so the check reads the same at any hour; a time from yesterday is
    // shown with its date, as the page does
    const t0 = Math.floor(Date.now() / 60000) * 60000;
    const iso8 = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 19) + '+08:00';
    const today = iso8(t0).slice(0, 10);
    const shown = (ms) => (iso8(ms).slice(0, 10) === today ? iso8(ms).slice(11, 16) : `${iso8(ms).slice(5, 10)} ${iso8(ms).slice(11, 16)}`);
    const fetchedA = t0 - 180 * 60000;
    const fetchedB = t0 - 60 * 60000;
    const genA = iso8(fetchedA + 120000);
    const genB = iso8(fetchedB + 120000);
    const alertsB = structuredClone(realAlerts);
    alertsB.generated_at = genB;
    alertsB.countries.JP.alerts.unshift({ disease: '測試新疫病', level: 3, effective: today, area_zh: '', area_en: '', iso_sub: '' });
    alertsB.countries.JP.max_level = 3;
    // #46 r7: each file is published right after the download its record names, with its own copy of that record (as
    // the pipeline writes it), not with the publish time and record of the file on disk
    const ownRec = (at) => ({ fetched_at: iso8(at), attempted_at: iso8(at - 4000), ok: true, degraded: false });
    const alertsA = { ...realAlerts, generated_at: genA, source: ownRec(fetchedA) };
    alertsB.source = ownRec(fetchedB);
    let gen = genA;
    let metaFail = false;
    let alertsBroken = false;
    let reusedMeta = false;
    const metaOf = () => ({ generated_at: gen, sources: { alerts: { url: 'x', fetched_at: iso8(gen === genA ? fetchedA : fetchedB), ...(reusedMeta ? { ok: false, degraded: true, attempted_at: iso8(t0) } : { ok: true }) } } });
    const routes = async (p) => {
      await p.route('**/data/meta.json*', (r) => (metaFail ? r.fulfill({ status: 503, body: '' }) : jsonRoute(metaOf())(r)));
      await p.route('**/version.json*', (r) => jsonRoute({ code: 'c1' })(r));
      await p.route('**/data/alerts.json*', (r) => (alertsBroken ? jsonRoute({ ...realAlerts, countries: [] })(r) : jsonRoute(gen === genA ? alertsA : alertsB)(r)));
    };
    await routes(pm);
    await pm.goto(new URL('m.html?role=officer#/c/JP', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('[data-testid="m-databar"] [data-testid="m-data-refresh"]', { timeout: 10000 });
    await pm.evaluate(() => { window.__keep = 1; });
    const bar = () => pm.evaluate(() => {
      const b = document.querySelector('[data-testid="m-databar"]');
      const toastEl = document.querySelector('[data-testid="m-data-toast"]');
      return { state: b.dataset.state, src: b.querySelector('[data-testid="m-data-src"]').textContent, checked: b.querySelector('[data-testid="m-data-checked"]')?.textContent || '',
        note: b.querySelector('[data-testid="m-data-notice"]')?.textContent || '', stale: b.classList.contains('is-stale'), toast: toastEl && !toastEl.hidden ? toastEl.textContent : '',
        focus: document.activeElement?.dataset.testid || document.activeElement?.tagName, role: document.documentElement.dataset.role, hash: location.hash, keep: window.__keep === 1,
        card: document.querySelector('[data-testid="country-card"]')?.textContent || '' };
    });
    const press = async (want) => {
      await pm.focus('[data-testid="m-data-refresh"]');
      await pm.keyboard.press('Enter');
      await pm.waitForFunction((w) => document.querySelector('[data-testid="m-databar"]').dataset.state === w && !document.querySelector('[data-testid="m-data-refresh"]').hasAttribute('aria-busy'), want, { timeout: 8000 });
      return bar();
    };
    const first = await bar();
    const current = await press('current');
    gen = genB;
    const applied = await press('applied');
    metaFail = true;
    const failed = await press('failed');
    await pm.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // a timer check that also fails
    await pm.waitForTimeout(1200);
    const still = await bar();
    metaFail = false;
    const back = await press('current');
    gen = iso8(t0 - 60000); // new data whose alerts.json is malformed: kept on screen, notice stays
    alertsBroken = true;
    const broken = await press('failed');
    await pm.click('[data-testid="lang-toggle"]');
    await pm.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 3000 });
    const en = await bar();
    // #56 r4: while the CDC data is reused (the latest download failed), "nothing newer on the site" is not "latest",
    // and a new publish that still carries the old CDC data is "loaded", not "updated to"
    gen = genA;
    alertsBroken = false;
    reusedMeta = true;
    const pr = await ctx.newPage();
    pr.on('pageerror', (e) => errs.push(e.message));
    await routes(pr);
    await pr.goto(new URL('m.html?lang=zh&role=officer#/c/JP', BASE_URL).href, { waitUntil: 'load' });
    await pr.waitForSelector('[data-testid="m-databar"] [data-testid="m-data-refresh"]', { timeout: 10000 });
    const rpress = async (want) => {
      await pr.click('[data-testid="m-data-refresh"]');
      await pr.waitForFunction((w) => document.querySelector('[data-testid="m-databar"]').dataset.state === w && !document.querySelector('[data-testid="m-data-refresh"]').hasAttribute('aria-busy'), want, { timeout: 8000 });
      return pr.$eval('[data-testid="m-data-notice"]', (n) => n.textContent);
    };
    const reused = { cur: await rpress('current') };
    gen = genB;
    reused.applied = await rpress('applied');
    reusedMeta = false;
    await pr.close();
    // board
    gen = genA;
    alertsBroken = false;
    const pb = await ctx.newPage();
    pb.on('pageerror', (e) => errs.push(e.message));
    await pb.setViewportSize({ width: 1024, height: 768 });
    await routes(pb);
    await pb.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['j1', 'JL 1', 20, 'JP']] }))(r));
    await pb.goto(new URL('arrivals.html?lang=zh', BASE_URL).href, { waitUntil: 'load' });
    await pb.waitForSelector('#arrivals .arr-row[data-id="j1"]', { timeout: 15000 });
    await pb.evaluate(() => { window.__keep = 1; });
    const bpress = async (want) => {
      await pb.click('[data-testid="board-databar"] [data-testid="m-data-refresh"]');
      await pb.waitForFunction((w) => document.querySelector('[data-testid="board-databar"]').dataset.state === w, want, { timeout: 8000 });
      return pb.evaluate(() => ({ src: document.querySelector('[data-testid="board-databar"] [data-testid="m-data-src"]').textContent, note: document.querySelector('[data-testid="board-databar"] [data-testid="m-data-notice"]')?.textContent || '',
        cls: document.querySelector('#arrivals .arr-row[data-id="j1"]').className, keep: window.__keep === 1 }));
    };
    const bCur = await bpress('current');
    gen = genB;
    const bApplied = await bpress('applied');
    metaFail = true;
    const bFailed = await bpress('failed');
    await pb.waitForTimeout(1200);
    const bStill = await pb.evaluate(() => document.querySelector('[data-testid="board-databar"]').dataset.state);
    await ctx.close();
    assert(first.src.includes(`疾管署資料 ${shown(fetchedA)}`) && /查詢 \d\d:\d\d/.test(first.checked), `first ${JSON.stringify(first)}`);
    assert(current.note === '已是最新資料' && current.focus === 'm-data-refresh', `current ${JSON.stringify(current)}`);
    assert(/沒有更新的資料/.test(reused.cur) && /不是最新/.test(reused.cur) && !/已是最新/.test(reused.cur) && /已載入新版/.test(reused.applied) && /不是最新/.test(reused.applied) && !/已更新至/.test(reused.applied), `reused CDC data ${JSON.stringify(reused)}`);
    assert(applied.note.includes(`已更新至 ${shown(fetchedB)}`) && /已更新至/.test(applied.toast) && /測試新疫病/.test(applied.card) && applied.keep && applied.role === 'officer' && applied.hash === '#/c/JP' && applied.focus === 'm-data-refresh', `applied ${JSON.stringify({ ...applied, card: '' })}`);
    assert(/無法檢查新資料/.test(failed.note) && failed.note.includes(shown(fetchedB)) && failed.stale && /無法檢查/.test(failed.toast), `failed ${JSON.stringify({ ...failed, card: '' })}`);
    assert(still.state === 'failed' && /無法檢查新資料/.test(still.note), `notice did not stay ${JSON.stringify({ ...still, card: '' })}`);
    assert(back.state === 'current' && !back.stale, `back ${JSON.stringify({ ...back, card: '' })}`);
    assert(broken.state === 'failed' && /測試新疫病/.test(broken.card) && broken.keep, `malformed new data ${JSON.stringify({ ...broken, card: broken.card.slice(0, 80) })}`);
    assert(/^CDC data/.test(en.src) && /Could not check/.test(en.note), `en ${JSON.stringify({ ...en, card: '' })}`);
    assert(bCur.src.includes(`疾管署資料 ${shown(fetchedA)}`) && /已是最新資料/.test(bCur.note) && bApplied.note.includes(`已更新至 ${shown(fetchedB)}`) && /lvl-3/.test(bApplied.cls) && bApplied.keep, `board ${JSON.stringify({ bCur, bApplied })}`);
    assert(/無法檢查新資料/.test(bFailed.note) && bStill === 'failed', `board failed ${JSON.stringify(bFailed)} → ${bStill}`);
    assert(!errs.length, errs[0]);
    return `m.html: data ${shown(fetchedA)} · checked; current → applied ${shown(fetchedB)} in place (toast, focus, role, card kept) → failed notice stays → recovers; malformed new data kept off; board same`;
  });

  await check('#58 r3 country cards: this country\'s passage of a multi-country notice first (VN, US, zh + en); note + full text when there is none (DO; TH in English); coverage = the notice\'s own list (Guam named, no GU item); a later notice right above the earlier one it updates (AU, both languages)', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const day = (k) => new Date(Date.now() + 8 * 3600000 - k * 86400000).toISOString().slice(0, 10);
    const src = 'https://www.cdc.gov.tw/TravelEpidemic/Detail/G3PSay_dafdAwjsYNm3CCA?epidemicId=';
    const base = { ai: true, has_full: true, area_zh: '', area_en: '' };
    const dengue = { ...base, id: 'r3dengue', date: day(1), disease_zh: '登革熱', disease_en: 'Dengue fever', headline_zh: '全球-登革熱', headline_en: 'Global – Dengue',
      summary_zh: '佛州今年本土登革熱707例,為1930年以來最大規模疫情', summary_en: 'Florida reported 707 local dengue cases this year; Thailand has 41,515 cases.',
      countries: ['DO', 'TH', 'US', 'VU', 'VN'], url: `${src}Kdp-EQB5AgsOR_f8en37UA` };
    const au1 = { ...base, id: 'r3au1', date: day(8), disease_zh: '伊波拉病毒感染', disease_en: 'Ebola virus disease', headline_zh: '澳洲-伊波拉病毒感染', headline_en: 'Australia – Ebola virus disease',
      summary_zh: '澳洲通報1例疑境外移入伊波拉個案,風險評估極低', summary_en: 'Australia reported one suspected imported Ebola case.', countries: ['AU', 'CD'], url: `${src}lNE89qzz_Es24CK7xTQ9nw` };
    const au2 = { ...au1, id: 'r3au2', date: day(5), headline_zh: '澳洲/奈及利亞/剛果民主共和國-伊波拉病毒感染', headline_en: 'Australia / Nigeria / DRC – Ebola virus disease',
      summary_zh: '剛果民主共和國伊波拉累計12,888例,致死率49.8%', summary_en: 'The DRC outbreak has 12,888 confirmed cases.', countries: ['AU', 'CD', 'NG'], url: `${src}Jt5tnqnu7LnQtadSmX4LfA` };
    const au3 = { ...base, id: 'r3au3', date: day(6), disease_zh: '麻疹', disease_en: 'Measles', headline_zh: '澳洲-麻疹', headline_en: 'Australia – Measles',
      summary_zh: '澳洲麻疹病例增加', summary_en: 'Measles cases rise in Australia.', countries: ['AU'], url: `${src}x3` };
    const exVN = { zh: ['越南多樂省(Dak Lak) 今年截至12/8累計報告1萬5,043例及4例死亡。另該國今年截至第45週(11/8)累計報告逾19萬例病例及21例死亡。'],
      en: ['Dak Lak Province, Vietnam, reported 15,043 cases and 4 deaths as of 8 December.', 'Vietnam also reported over 190,000 cases and 21 deaths this year.'] };
    const exUS = { zh: ['美國佛羅里達州今年截至12/5累計報告707例本土病例及535例境外移入病例。另關島今年截至12/9報告今年首例確定病例。'],
      en: ['Florida, United States, reported 707 local cases and 535 imported cases as of 5 December.', 'Guam reported its first confirmed case this year.'] };
    const exAU = { zh: ['澳洲12/8公布新南威爾斯州於12/7通報之1 例疑境外移入個案,其伊波拉病毒檢驗結果為陰性,另瘧疾檢驗呈陽性。'],
      en: ['On 8 December, Australia announced that the suspected imported case notified on 7 December tested negative for Ebola and positive for malaria.'] };
    const full = (ex) => ({ zh: `全文…${ex ? ex.zh.join('') : ''}`, en: `Full…${ex ? ex.en.join(' ') : ''}`, ...(ex ? { excerpt: ex } : {}) });
    const files = {
      VN: { r3dengue: full(exVN) }, US: { r3dengue: full(exUS) }, DO: { r3dengue: full(null) }, TH: { r3dengue: { ...full(null), excerpt: { zh: ['泰國今年累計報告4萬1,515例。'], en: [] } } },
      AU: { r3au1: full(null), r3au2: full(exAU), r3au3: full(null) }, GU: {},
    };
    await pm.route('**/data/epidemics-recent.json*', (r) => jsonRoute({ generated_at: t8(Date.now()), days: 60, since: day(60), details_dir: 'epidemics/', items: [dengue, au2, au3, au1] })(r));
    await pm.route('**/data/epidemics/*.json*', (r) => { const k = /epidemics\/([A-Z]{2})\.json/.exec(r.request().url())?.[1]; return files[k] ? jsonRoute(files[k])(r) : r.fulfill({ status: 404, body: '' }); });
    const card = async (iso, lang = 'zh', width = 390) => {
      await pm.setViewportSize({ width, height: width === 320 ? 640 : 844 });
      await pm.goto(new URL(`m.html?role=public&lang=${lang}&v=${iso}${width}#/c/${iso}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('[data-testid="country-card"]', { timeout: 10000 });
      await pm.waitForFunction(() => !/載入中|Loading/.test(document.querySelector('[data-testid="country-card"]').textContent), null, { timeout: 10000 });
      await pm.waitForTimeout(400); // the country file
      return pm.$$eval('[data-testid="country-card"] .n-item', (lis) => lis.map((li) => {
        const ex = li.querySelector('[data-testid="news-excerpt"]');
        const r = ex?.getBoundingClientRect();
        const note = li.querySelector('[data-testid="news-multi-note"]');
        const kids = [...li.children].map((c) => c.dataset.testid || c.tagName);
        return { id: li.dataset.nid, ex: ex?.textContent || '', exFits: !ex || (r.width > 0 && r.right <= innerWidth + 1), note: note?.textContent || '', upd: li.querySelector('[data-testid="news-update"]')?.textContent || '',
          earlier: li.querySelector('[data-testid="news-earlier"]')?.textContent || '', firstAfterTitle: kids[kids.indexOf('H3') + 1] || '', src: li.querySelector('a[href*="cdc.gov.tw"]')?.textContent || '' };
      }));
    };
    const vn = await card('VN');
    const vn320 = await card('VN', 'zh', 320);
    const vnEn = await card('VN', 'en');
    const us = await card('US');
    const usEn = await card('US', 'en');
    const dom = await card('DO');
    const th = await card('TH');
    const thEn = await card('TH', 'en');
    const gu = await card('GU');
    const au = await card('AU');
    const auEn = await card('AU', 'en');
    await ctx.close();
    assert(vn[0]?.id === 'r3dengue' && vn[0].ex.startsWith('越南相關段落') && /1萬5,043/.test(vn[0].ex) && vn[0].firstAfterTitle === 'news-excerpt' && !vn[0].note && /全文/.test(vn[0].src), `VN ${JSON.stringify(vn[0])}`);
    assert(vn320[0]?.ex && vn320[0].exFits, `VN 320 ${JSON.stringify(vn320[0])}`);
    assert(/^About Vietnam/.test(vnEn[0]?.ex) && /190,000/.test(vnEn[0].ex) && !vnEn[0].note, `VN en ${JSON.stringify(vnEn[0])}`);
    assert(/美國相關段落/.test(us[0]?.ex) && /佛羅里達/.test(us[0].ex) && /^About United States/.test(usEn[0]?.ex) && /Florida, United States/.test(usEn[0].ex), `US ${JSON.stringify([us[0], usEn[0]])}`);
    assert(!dom[0]?.ex && /摘要不一定/.test(dom[0]?.note) && dom[0].src, `DO ${JSON.stringify(dom[0])}`);
    assert(/泰國相關段落/.test(th[0]?.ex) && !thEn[0]?.ex && /another country/.test(thEn[0]?.note), `TH ${JSON.stringify([th[0], thEn[0]])}`);
    assert(!gu.some((x) => x.id === 'r3dengue'), `GU lists the dengue notice ${JSON.stringify(gu)}`);
    assert(au.map((x) => x.id).join() === 'r3au2,r3au1,r3au3' && au[0].upd === '後續更新' && /較早報導/.test(au[1].earlier) && /陰性/.test(au[0].ex) && !au[2].upd && !au[2].earlier, `AU ${JSON.stringify(au)}`);
    assert(auEn.map((x) => x.id).join() === 'r3au2,r3au1,r3au3' && auEn[0].upd === 'Later update' && /Earlier report/.test(auEn[1].earlier) && /negative/.test(auEn[0].ex), `AU en ${JSON.stringify(auEn)}`);
    assert(!errs.length, errs[0]);
    return 'VN / US passages first (zh + en, 320 px fits); DO / TH-en: note + full text; GU not covered; AU: 12/11 update above 12/8 (both kept), measles after';
  });

  // ---- round 4, group 1 (#41 r4): a snapshot the pipeline reused after a failed Taiwan CDC update (meta.json
  // sources.alerts ok:false / degraded:true), a first run that never downloaded, or no download record at all
  // (meta.json HTTP 500) never reads as "none" / 0. The rule (util.js alertsFreshness().trusted): an empty answer is
  // trusted only when the latest download succeeded, is not reused and is under 26 h old.
  const r4Meta = (kind) => {
    const now = Date.now();
    if (kind === 'fresh') return freshMeta();
    if (kind === 'reused') {
      return { generated_at: t8(now), degraded: ['alerts'], sources: { alerts: { url: 'x', fetched_at: t8(now - 2 * 3600000), attempted_at: t8(now - 600000), ok: false,
        error: 'download_failed', reason: 'HTTP 503', degraded: true } } };
    }
    if (kind === 'never') {
      return { generated_at: t8(now), degraded: ['alerts'], sources: { alerts: { url: 'x', fetched_at: null, attempted_at: t8(now - 600000), ok: false,
        error: 'download_failed', reason: 'HTTP 503', degraded: true } } };
    }
    throw new Error(kind);
  };
  const r4NoRow = 'IM'; // in countries.json; the mocks below serve an alerts.json without a row for it
  // "no download record at all" must stay true for the mocked file: the published alerts.json carries its own record
  // (`source`), which the pages rightly trust when meta.json cannot be read, so the mock drops it
  const r4Alerts = (mode) => { const a = { ...r3Alerts(mode) }; delete a.source; return a; };

  await check('#41 r4 quick check: a reused / never-downloaded / unrecorded EMPTY snapshot → "cannot be determined" on home, card, search, officer home and news filter (traveller + officer, zh + en, 390 px); a reused populated snapshot → levels shown, marked as reused, no plain "none"; recovery by the retry button', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let meta = 'reused';
    let alerts = 'empty';
    await pm.route('**/data/alerts.json*', (r) => jsonRoute(r4Alerts(alerts))(r));
    await pm.route('**/data/meta.json*', (r) => (meta === '500' ? r.fulfill({ status: 500, body: 'down' }) : jsonRoute(r4Meta(meta))(r)));
    await pm.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['r1', 'BR 381', 20, l2iso]] }))(r));
    const NONE = /目前沒有|None at the moment|未列出此地|does not list|未來 60 分鐘沒有|No flights from level 2\+ areas in the next 60|無建議|No notice\b/;
    const go = async (hash, role, lang, v) => {
      await pm.goto(new URL(`m.html?role=${role}&lang=${lang}&v=${v}${hash}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    };
    const out = [];
    let v = 0;
    for (const m of ['reused', 'never', '500']) {
      meta = m;
      alerts = 'empty';
      for (const role of ['public', 'officer']) {
        for (const lang of ['zh', 'en']) {
          const res = { m, role, lang };
          await go(`#/c/${r4NoRow}`, role, lang, v++);
          await pm.waitForSelector('[data-testid="country-card"] .c-block', { timeout: 10000 });
          const card = await pm.evaluate(() => { const b = document.querySelector('[data-testid="country-card"] .c-block'); return { failed: !!b.querySelector('[data-testid="levels-failed"]'), text: b.textContent.replace(/\s+/g, ' ') }; });
          res.card = card.failed && !NONE.test(card.text) ? '' : card.text.slice(0, 90);
          await pm.evaluate(() => { location.hash = '#/'; });
          await pm.waitForSelector('#view-home .m-sec', { timeout: 10000 });
          if (role === 'officer') await pm.waitForSelector('#view-home [data-testid="risky-unknown"]', { timeout: 10000 }).catch(() => {});
          const home = await pm.evaluate(() => ({ failed: !!document.querySelector('#view-home [data-testid="levels-failed"]'), text: document.querySelector('#view-home').textContent.replace(/\s+/g, ' ') }));
          res.home = home.failed && !NONE.test(home.text) ? '' : home.text.slice(0, 120);
          await pm.fill('#m-q', lang === 'en' ? 'Isle of Man' : '馬恩島');
          await pm.waitForSelector(`#m-results li[data-iso="${r4NoRow}"]`, { timeout: 5000 });
          const sr = await pm.locator(`#m-results li[data-iso="${r4NoRow}"]`).first().textContent();
          res.search = NONE.test(sr) ? sr.replace(/\s+/g, ' ') : '';
          await pm.fill('#m-q', '');
          out.push(res);
        }
      }
    }
    // news "level 2+" filter with a reused empty snapshot: paused with every item, never "none"
    meta = 'reused';
    await go('#/news', 'public', 'zh', 'news');
    await pm.waitForSelector('#view-news .n-item', { timeout: 10000 });
    await pm.tap('#view-news [data-nrisk="1"]');
    await pm.waitForSelector('#view-news [data-testid="news-filter-paused"]', { timeout: 5000 }).catch(() => {});
    const news = await pm.evaluate(() => ({ paused: !!document.querySelector('#view-news [data-testid="news-filter-paused"]'), items: document.querySelectorAll('#view-news .n-item').length,
      text: document.querySelector('#view-news').textContent }));
    // reused POPULATED snapshot: the levels stay (L2 badge), marked as reused with the time of the kept data; a place
    // without a row is "not listed in the data of <time>", never the plain "not listed" / "none"
    alerts = 'valid';
    const kept = HM8.format(Date.now() - 2 * 3600000);
    const pop = [];
    for (const lang of ['zh', 'en']) {
      await go(`#/c/${l2iso}`, 'public', lang, `p${lang}`);
      await pm.waitForSelector('[data-testid="country-card"] .c-level .badge', { timeout: 10000 });
      const l2 = await pm.evaluate(() => { const b = document.querySelector('[data-testid="country-card"] .c-block'); return { badge: b.querySelector('.c-level .badge').className, notice: b.querySelector('[data-testid="levels-reused"]')?.textContent || '' }; });
      await pm.evaluate((iso) => { location.hash = `#/c/${iso}`; }, r4NoRow);
      await pm.waitForFunction((name) => document.querySelector('#view-card h2, #view-card h1')?.textContent.includes(name), lang === 'en' ? 'Isle of Man' : '馬恩島', { timeout: 10000 });
      const none = await pm.locator('[data-testid="country-card"] .c-block').first().textContent();
      await pm.evaluate(() => { location.hash = '#/'; });
      await pm.waitForSelector('#view-home .m-sec', { timeout: 10000 });
      const home = await pm.locator('#view-home').textContent();
      pop.push({ lang, ok: /lvl-2/.test(l2.badge) && l2.notice.includes(kept) && (lang === 'en' ? /latest Taiwan CDC update failed/.test(l2.notice) : /最近一次更新失敗/.test(l2.notice))
        && none.includes(kept) && /最近一次更新失敗|latest Taiwan CDC update failed/.test(home),
      l2, none: none.replace(/\s+/g, ' ').slice(0, 140) });
    }
    // meta.json HTTP 500 + a full alerts.json without its own download record: levels shown, "download time cannot be
    // confirmed", and a place without a row is dated, not the plain "not listed"
    meta = '500';
    const noRecord = structuredClone(realAlerts);
    delete noRecord.source;
    delete noRecord.countries[r4NoRow]; // a worldwide notice (#62) may give every place a row; this case needs one without
    for (const g of noRecord.global || []) if (Array.isArray(g.unlisted)) g.unlisted = g.unlisted.filter((i) => i !== r4NoRow);
    noRecord.country_count = Object.keys(noRecord.countries).length;
    await pm.route('**/data/alerts.json*', (r) => jsonRoute(alerts === 'norecord' ? noRecord : r4Alerts(alerts))(r));
    alerts = 'norecord';
    await go(`#/c/${l2iso}`, 'public', 'en', 'u1');
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="levels-unverified"]', { timeout: 10000 }).catch(() => {});
    const unv = await pm.evaluate(() => { const b = document.querySelector('[data-testid="country-card"] .c-block'); return { badge: b.querySelector('.c-level .badge')?.className || '', notice: b.querySelector('[data-testid="levels-unverified"]')?.textContent || '' }; });
    await pm.evaluate((iso) => { location.hash = `#/c/${iso}`; }, r4NoRow);
    await pm.waitForFunction(() => document.querySelector('#view-card .c-head h2')?.textContent.includes('Isle of Man'), null, { timeout: 10000 });
    const unvNone = (await pm.locator('[data-testid="country-card"] .c-block').first().textContent()).replace(/\s+/g, ' ');
    // recovery: reused empty → the pipeline recovers (fresh meta + full file) → the retry button brings the levels back in place
    meta = 'reused';
    alerts = 'empty';
    await go(`#/c/${l2iso}`, 'officer', 'zh', 'rec');
    await pm.waitForSelector('[data-testid="country-card"] [data-testid="levels-failed"]', { timeout: 10000 });
    await pm.evaluate(() => { window.__keep = 1; });
    meta = 'fresh';
    alerts = 'valid';
    await pm.tap('[data-testid="country-card"] [data-retry-alerts]');
    const rec = await pm.waitForSelector('[data-testid="country-card"] .c-level .badge.lvl-2', { timeout: 10000 }).then(() => true, () => false);
    const recState = { rec, same: await pm.evaluate(() => window.__keep === 1), notice: await pm.locator('[data-testid="country-card"] [data-testid="levels-reused"], [data-testid="country-card"] [data-testid="levels-failed"]').count() };
    await ctx.close();
    const bad = out.filter((o) => o.card || o.home || o.search);
    assert(out.length === 12 && !bad.length, `empty snapshot read as "none": ${JSON.stringify(bad)}`);
    assert(news.paused && news.items > 0 && !/目前沒有/.test(news.text), `news ${JSON.stringify({ ...news, text: news.text.slice(0, 100) })}`);
    assert(pop.every((p) => p.ok), `reused populated ${JSON.stringify(pop)}`);
    assert(recState.rec && recState.same && !recState.notice, `recovery ${JSON.stringify(recState)}`);
    // #41 r6: with no download record at all a place without a row is "cannot be determined", no longer a dated none
    assert(/lvl-2/.test(unv.badge) && /cannot be confirmed/.test(unv.notice) && /Cannot be determined \(it cannot be confirmed that the advisory levels were downloaded/.test(unvNone) && !/In the data of/.test(unvNone), `meta 500 + full file ${JSON.stringify({ unv, unvNone: unvNone.slice(-220) })}`);
    assert(!errs.length, errs[0]);
    return `12 empty cases (reused / never / meta 500 × role × lang) unknown on card, home, search; news L2+ paused (${news.items}); reused populated: L2 kept + "reused ${kept}"; meta 500 + full file: L2 + "cannot be confirmed", missing level "cannot be determined" (r6); retry → L2 in place`;
  });

  await check('#41 r4 board + map: a reused empty snapshot keeps the flights, pauses L2+ and shows the CDC link (no 0); the map tiles read "—" and the panel "unknown"; a reused populated snapshot filters with a "reused" bar', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
    let meta = 'reused';
    let alerts = 'empty';
    const errs = [];
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    await p.addInitScript(() => localStorage.setItem('safetravel.arrivals.cfg', JSON.stringify({ risk: true, win: 60 })));
    await p.route('**/data/alerts.json*', (r) => jsonRoute(r4Alerts(alerts))(r));
    await p.route('**/data/meta.json*', (r) => (meta === '500' ? r.fulfill({ status: 500, body: 'down' }) : jsonRoute(r4Meta(meta))(r)));
    await p.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['b2', 'BR 2', 20, l2iso], ['b1', 'CI 1', 25, l1iso]] }))(r));
    const board = () => p.evaluate(() => {
      const bar = document.querySelector('[data-testid="arrivals-levels-failed"]');
      const l2 = document.querySelector('[data-testid="arrivals-l2"]');
      return { rows: [...document.querySelectorAll('#arrivals .arr-row')].map((r) => r.dataset.id).sort().join(), bar: bar && !bar.hidden ? bar.dataset.state : '', text: bar?.textContent || '',
        link: bar?.querySelector('a')?.href || '', l2: l2.hidden ? '' : l2.textContent.trim() };
    });
    const out = [];
    for (const m of ['reused', 'never', '500']) {
      meta = m;
      await p.goto(new URL(`arrivals.html?v=${m}`, BASE_URL).href, { waitUntil: 'load' });
      await p.waitForSelector('#arrivals .arr-row, #arrivals .arr-empty', { timeout: 15000 });
      const s = await board();
      out.push({ m, ok: s.rows === 'b1,b2' && s.bar === 'failed' && /cdc\.gov\.tw/.test(s.link) && s.l2 === '', s });
    }
    meta = 'reused';
    alerts = 'valid';
    await p.goto(new URL('arrivals.html?lang=en&v=pop', BASE_URL).href, { waitUntil: 'load' });
    await p.waitForSelector('[data-testid="arrivals-levels-failed"]:not([hidden])', { timeout: 15000 });
    const pop = await board();
    // map page: tiles and the panel with the reused empty snapshot
    alerts = 'empty';
    await p.goto(new URL('./?v=map', BASE_URL).href, { waitUntil: 'load' });
    await p.waitForSelector('[data-testid="legend-levels-failed"]', { timeout: 20000 });
    const tiles = await p.evaluate(() => [...document.querySelectorAll('[data-testid^="tile-"] .tile-val')].slice(0, 4).map((b) => b.textContent.trim()));
    await p.evaluate((iso) => window.__safetravel.openCountry(iso), l2iso);
    await p.waitForSelector('[data-testid="country-panel"] [data-testid="panel-levels-failed"]', { timeout: 10000 });
    const panel = await p.locator('[data-testid="country-panel"]').textContent();
    // trip.html: the same empty reused snapshot = CDC data unavailable (notice), not a table of "no notice" rows
    await p.goto(new URL('trip.html?v=r4', BASE_URL).href, { waitUntil: 'load' });
    await p.waitForSelector('#notices .notice', { timeout: 15000 }).catch(() => {});
    const trip = await p.locator('#notices').textContent();
    await ctx.close();
    const bad = out.filter((o) => !o.ok);
    assert(!bad.length, `board: ${JSON.stringify(bad)}`);
    assert(/疾管署旅遊疫情建議資料暫時無法載入/.test(trip), `trip notices: ${trip}`);
    assert(pop.rows === 'b2' && pop.bar === 'stale' && /latest Taiwan CDC update failed/.test(pop.text), `reused populated board ${JSON.stringify(pop)}`);
    assert(tiles.every((x) => x === '—'), `tiles ${tiles}`);
    assert(!/未列出此地|does not list/.test(panel), `panel ${panel.slice(0, 160)}`);
    assert(!errs.length, errs[0]);
    return 'board: 3 empty cases keep 2 rows, L2+ paused, CDC link; reused populated filtered with a "latest update failed" bar; map tiles "—", panel unknown; trip.html: CDC data unavailable notice';
  });

  // ---- round 4, group 6 (#41 r5, with #46 #56 #60): a download record that does not POSITIVELY confirm a successful
  // download (ok missing / null / "true" / 1, degraded not a boolean, listed in meta.json `degraded`) or whose time is
  // later than this device's clock (fetched_at / attempted_at ahead by more than 5 min) never vouches for an EMPTY
  // alerts.json: "cannot be determined", never "none" / 0. With a FULL file the levels stay, marked, and a "none" is
  // dated or "cannot be confirmed". Every record is relative to the test's own clock (Date.now()) and the alerts.json
  // mocks drop their own `source` record, so the outcome depends neither on the time of day nor on the data on disk.
  const r5Rec = (kind) => {
    const now = Date.now();
    const r = { url: 'x', fetched_at: t8(now - 3600000), attempted_at: t8(now - 3600000 - 4000), ok: true, degraded: false };
    const fut = (ms) => { r.fetched_at = t8(now + ms); r.attempted_at = t8(now + ms); };
    if (kind === 'ok-missing') delete r.ok;
    else if (kind === 'ok-null') r.ok = null;
    else if (kind === 'ok-string') r.ok = 'true';
    else if (kind === 'ok-1') r.ok = 1;
    else if (kind === 'future-10m') fut(10 * 60000);
    else if (kind === 'future-2h') fut(2 * 3600000);
    else if (kind === 'future-3d') fut(72 * 3600000);
    else if (kind === 'attempt-future') r.attempted_at = t8(now + 2 * 3600000);
    else if (kind === 'fetch-after-attempt') r.attempted_at = t8(now - 3 * 3600000);
    else if (kind === 'degraded-string') r.degraded = 'false';
    else if (kind === 'date-only') r.fetched_at = t8(now).slice(0, 10);
    else if (kind !== 'fresh' && kind !== 'listed') throw new Error(kind);
    return r;
  };
  let r5Gen = Date.now(); // one publish time per check: the "Update" button then finds nothing newer
  const r5Meta = (kind) => ({ generated_at: t8(r5Gen), degraded: kind === 'listed' ? ['alerts'] : [], sources: { alerts: r5Rec(kind), epidemics: r5Rec('fresh') } });
  const r5Full = () => { // a full file without a row for r4NoRow (a worldwide notice may give every place a row)
    const a = structuredClone(realAlerts);
    delete a.source;
    delete a.countries[r4NoRow];
    for (const g of a.global || []) if (Array.isArray(g.unlisted)) g.unlisted = g.unlisted.filter((i) => i !== r4NoRow);
    a.country_count = Object.keys(a.countries).length;
    return pubNow(a);
  };
  const R5_KINDS = ['ok-missing', 'ok-null', 'ok-string', 'ok-1', 'future-10m', 'future-2h', 'future-3d', 'attempt-future', 'fetch-after-attempt', 'degraded-string', 'listed', 'date-only'];

  await check('#41 r5 quick check: unconfirmed / future download records with an EMPTY alerts.json → "cannot be determined" on card, home and search (traveller + officer, zh + en, 390 px; meta.json record and alerts.json `source` with meta.json 500); confirmed record → a real "none"', async () => {
    r5Gen = Date.now();
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let kind = 'ok-missing';
    let via = 'meta';
    await pm.route('**/data/alerts.json*', (r) => jsonRoute(via === 'meta' ? r4Alerts('empty') : { ...r4Alerts('empty'), source: r5Rec(kind) })(r));
    await pm.route('**/data/meta.json*', (r) => (via === 'meta' ? jsonRoute(r5Meta(kind))(r) : r.fulfill({ status: 500, body: 'down' })));
    await pm.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['r1', 'BR 381', 20, l2iso]] }))(r));
    const NONE = /目前沒有|None at the moment|未列出此地|does not list|未來 60 分鐘沒有|No flights from level 2\+ areas in the next 60|無建議|No notice\b/;
    const go = async (hash, role, lang, v) => {
      await pm.goto(new URL(`m.html?role=${role}&lang=${lang}&v=r5${v}${hash}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
    };
    const one = async (role, lang, v) => {
      await go(`#/c/${r4NoRow}`, role, lang, v);
      await pm.waitForSelector('[data-testid="country-card"] .c-block', { timeout: 10000 });
      const card = await pm.evaluate(() => { const b = document.querySelector('[data-testid="country-card"] .c-block'); return { failed: !!b.querySelector('[data-testid="levels-failed"]'), text: b.textContent.replace(/\s+/g, ' ') }; });
      await pm.evaluate(() => { location.hash = '#/'; });
      await pm.waitForSelector('#view-home .m-sec', { timeout: 10000 });
      if (role === 'officer') await pm.waitForSelector('#view-home [data-testid="risky-unknown"]', { timeout: 5000 }).catch(() => {});
      const home = await pm.evaluate(() => ({ failed: !!document.querySelector('#view-home [data-testid="levels-failed"]'), text: document.querySelector('#view-home').textContent.replace(/\s+/g, ' ') }));
      await pm.fill('#m-q', lang === 'en' ? 'Isle of Man' : '馬恩島');
      await pm.waitForSelector(`#m-results li[data-iso="${r4NoRow}"]`, { timeout: 5000 });
      const sr = (await pm.locator(`#m-results li[data-iso="${r4NoRow}"]`).first().textContent()).replace(/\s+/g, ' ');
      await pm.fill('#m-q', '');
      return { card, home, sr };
    };
    const bad = [];
    const seen = {};
    let v = 0;
    for (const k of R5_KINDS) {
      kind = k;
      via = 'meta';
      for (const [role, lang] of [['public', 'zh'], ['officer', 'en']]) {
        const r = await one(role, lang, v++);
        seen[`${k}|${lang}`] = r.card.text.slice(0, 200);
        if (!r.card.failed || NONE.test(r.card.text) || !r.home.failed || NONE.test(r.home.text) || NONE.test(r.sr)) bad.push({ k, via, role, lang, card: r.card.text.slice(0, 120), home: r.home.text.slice(0, 120), sr: r.sr });
      }
    }
    // the same records as alerts.json's own `source`, read when meta.json fails (HTTP 500)
    for (const k of ['ok-missing', 'ok-string', 'future-2h', 'degraded-string']) {
      kind = k;
      via = 'source';
      for (const [role, lang] of [['officer', 'zh'], ['public', 'en']]) {
        const r = await one(role, lang, v++);
        if (!r.card.failed || NONE.test(r.card.text) || !r.home.failed || NONE.test(r.home.text) || NONE.test(r.sr)) bad.push({ k, via, role, lang, card: r.card.text.slice(0, 120), home: r.home.text.slice(0, 120), sr: r.sr });
      }
    }
    // control: the confirmed record with the same empty file is a real "none" (no notice for the place)
    kind = 'fresh';
    via = 'meta';
    const ctl = await one('public', 'zh', 'ctl');
    await ctx.close();
    assert(!bad.length, `unconfirmed / future record + empty file read as "none": ${JSON.stringify(bad)}`);
    // the wording says why, without blaming Taiwan CDC for this device's clock or for an unconfirmed record
    assert(/晚於本裝置時鐘/.test(seen['future-2h|zh']) && /later than this device’s clock/.test(seen['future-2h|en']) && !/疾管署最近一次更新失敗/.test(seen['future-2h|zh']), `future wording ${JSON.stringify([seen['future-2h|zh'], seen['future-2h|en']])}`);
    assert(/無法確認疫情分級資料是否下載成功/.test(seen['ok-string|zh']) && /cannot be confirmed that the advisory levels were downloaded/.test(seen['ok-string|en']), `unconfirmed wording ${JSON.stringify([seen['ok-string|zh'], seen['ok-string|en']])}`);
    assert(/疾管署最近一次更新失敗/.test(seen['listed|zh']), `listed-as-degraded wording ${seen['listed|zh']}`);
    assert(!ctl.card.failed && /未列出此地/.test(ctl.card.text), `control (confirmed record, empty file) ${JSON.stringify(ctl.card)}`);
    assert(!errs.length, errs[0]);
    return `${R5_KINDS.length} records × 2 roles/langs + 4 via alerts.json source × 2: card / home / search "cannot be determined"; wording: future = "later than this device's clock", unconfirmed = "cannot confirm the download"; control: real "none"`;
  });

  await check('#41 r5 full file with a future / unconfirmed record: levels kept and marked (m.html card + home, zh + en, 390 px), a missing level is "cannot be confirmed" / "cannot be determined" (r6), the "Update" button never says "latest"; board: rows kept, L2+ filter paused (r6) with a "later than this device\'s clock" bar, empty file → filter paused, no 0; map panel and freshness pill: no plain "none"', async () => {
    r5Gen = Date.now();
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    let kind = 'future-2h';
    let empty = false;
    // on the context: the board and map pages below are other pages of it
    await ctx.route('**/data/alerts.json*', (r) => jsonRoute(empty ? r4Alerts('empty') : r5Full())(r));
    await ctx.route('**/data/meta.json*', (r) => jsonRoute(r5Meta(kind))(r));
    await ctx.route('**/data/arrivals.json*', (r) => jsonRoute(mDoc({ flights: [['b2', 'BR 2', 20, l2iso], ['b1', 'CI 1', 25, l1iso]] }))(r));
    const out = [];
    for (const [k, lang] of [['future-2h', 'zh'], ['future-2h', 'en'], ['ok-string', 'zh'], ['ok-missing', 'en'], ['attempt-future', 'zh']]) {
      kind = k;
      await pm.goto(new URL(`m.html?role=public&lang=${lang}&v=r5f${k}${lang}#/c/${l2iso}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('[data-testid="country-card"] .c-level .badge', { timeout: 10000 });
      const l2 = await pm.evaluate(() => { const b = document.querySelector('[data-testid="country-card"] .c-block'); const n = b.querySelector('[data-testid^="levels-"]'); return { badge: b.querySelector('.c-level .badge').className, notice: n ? `${n.dataset.testid}: ${n.textContent}` : '' }; });
      await pm.evaluate((iso) => { location.hash = `#/c/${iso}`; }, r4NoRow);
      await pm.waitForFunction((name) => document.querySelector('#view-card .c-head h2')?.textContent.includes(name), lang === 'en' ? 'Isle of Man' : '馬恩島', { timeout: 10000 });
      const none = (await pm.locator('[data-testid="country-card"] .c-block').first().textContent()).replace(/\s+/g, ' ');
      await pm.evaluate(() => { location.hash = '#/'; });
      await pm.waitForSelector('[data-testid="m-databar"] [data-testid="m-data-refresh"]', { timeout: 10000 });
      await pm.tap('[data-testid="m-databar"] [data-testid="m-data-refresh"]');
      await pm.waitForFunction(() => document.querySelector('[data-testid="m-databar"]').dataset.state !== 'idle' && !document.querySelector('[data-testid="m-data-refresh"]').hasAttribute('aria-busy'), null, { timeout: 8000 }).catch(() => {});
      const note = await pm.evaluate(() => document.querySelector('[data-testid="m-databar"] [data-testid="m-data-notice"]')?.textContent || '');
      const wide = await pm.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      out.push({ k, lang, l2, none: none.slice(0, 700), note, wide });
    }
    const why = (o) => (o.k.startsWith('ok') ? 'unverified' : 'future');
    const bad = out.filter((o) => !/lvl-2/.test(o.l2.badge) || !o.l2.notice.startsWith(`levels-${why(o)}`) || /^(目前沒有|None)/.test(o.none) || !/無法確認目前的疾管署資料是否為最新|cannot be confirmed that the Taiwan CDC data shown is the latest/.test(o.note) || o.wide
      // #41 r6: with no successful download on record a missing level is "cannot be determined", not dated
      || (why(o) === 'future' ? !/無法確認（資料時間晚於本裝置時鐘|Cannot be confirmed \(the data time is later than this device’s clock/.test(o.none) : !/無法判定（無法確認分級資料是否下載成功|Cannot be determined \(it cannot be confirmed that the advisory levels were downloaded/.test(o.none)));
    // board (arrivals.html): full file + future record → filtered by L2 with a "later than this device's clock" bar;
    // empty file → both rows kept, the filter paused, the CDC link, no 0
    const pb = await ctx.newPage();
    pb.on('pageerror', (e) => errs.push(e.message));
    await pb.addInitScript(() => localStorage.setItem('safetravel.arrivals.cfg', JSON.stringify({ risk: true, win: 60 })));
    const board = async (lang, v) => {
      await pb.goto(new URL(`arrivals.html?lang=${lang}&v=r5b${v}`, BASE_URL).href, { waitUntil: 'load' });
      await pb.waitForSelector('[data-testid="arrivals-levels-failed"]:not([hidden])', { timeout: 15000 });
      return pb.evaluate(() => {
        const bar = document.querySelector('[data-testid="arrivals-levels-failed"]');
        const l2 = document.querySelector('[data-testid="arrivals-l2"]');
        return { rows: [...document.querySelectorAll('#arrivals .arr-row')].map((r) => r.dataset.id).sort().join(), bar: bar.dataset.state, text: bar.textContent, link: bar.querySelector('a')?.href || '', l2: l2.hidden ? '' : l2.textContent.trim() };
      });
    };
    kind = 'future-2h';
    empty = false;
    const bFull = await board('en', 'full');
    empty = true;
    const bEmpty = await board('zh', 'empty');
    kind = 'ok-string';
    const bUnv = await board('en', 'unv');
    // map page (index): the panel of a place without a row, and the freshness pill, with the full file + future record
    empty = false;
    kind = 'future-2h';
    const pmap = await ctx.newPage();
    pmap.on('pageerror', (e) => errs.push(e.message));
    await pmap.setViewportSize({ width: 1280, height: 800 });
    await pmap.goto(new URL('./?lang=en&v=r5map', BASE_URL).href, { waitUntil: 'load' });
    await pmap.waitForFunction(() => window.__safetravel?.openCountry, null, { timeout: 20000 });
    await pmap.waitForSelector('#freshness[data-state]:not([data-state=""])', { timeout: 20000 }).catch(() => {});
    await pmap.evaluate((iso) => window.__safetravel.openCountry(iso), r4NoRow);
    await pmap.waitForSelector('[data-testid="country-panel"] [data-testid="panel-no-advisory"]', { timeout: 10000 }).catch(() => {});
    const panel = await pmap.evaluate(() => ({ none: document.querySelector('[data-testid="country-panel"] [data-testid="panel-no-advisory"]')?.textContent || '',
      badge: document.querySelector('[data-testid="country-panel"] .panel-head .badge')?.textContent || '', stamp: document.querySelector('[data-testid="country-panel"] [data-testid="cdc-stamp"]')?.textContent || '',
      pill: document.querySelector('#freshness')?.dataset.state || '', pillText: document.querySelector('#freshness')?.textContent || '' }));
    await ctx.close();
    assert(!bad.length, `full file: ${JSON.stringify(bad)}`);
    // #41 r6: no successful download on record → the L2+ filter is paused (both flights, no count), the bar says why
    assert(bFull.rows === 'b1,b2' && bFull.bar === 'stale' && bFull.l2 === '' && /later than this device’s clock/.test(bFull.text) && /filter is paused/.test(bFull.text) && !/Taiwan CDC update failed/.test(bFull.text), `board full + future ${JSON.stringify(bFull)}`);
    assert(bEmpty.rows === 'b1,b2' && bEmpty.bar === 'failed' && /晚於本裝置時鐘/.test(bEmpty.text) && /cdc\.gov\.tw/.test(bEmpty.link) && bEmpty.l2 === '', `board empty + future ${JSON.stringify(bEmpty)}`);
    assert(bUnv.rows === 'b1,b2' && bUnv.bar === 'failed' && /cannot be confirmed that the levels were downloaded/.test(bUnv.text), `board empty + unconfirmed ${JSON.stringify(bUnv)}`);
    assert(/Cannot be confirmed/.test(panel.none) && !/^Taiwan CDC does not list/.test(panel.none) && panel.badge !== 'None' && /later than this device’s clock/.test(panel.stamp)
      && panel.pill === 'future' && /ahead of this clock/.test(panel.pillText), `map panel / pill ${JSON.stringify(panel)}`);
    assert(!errs.length, errs[0]);
    return `m.html: ${out.length} cases L2 kept + levels-future / levels-unverified, missing level "cannot be confirmed" / dated, Update never "latest"; board: future bar + filter, empty → paused (zh + en); map panel "Cannot be confirmed", pill "future"`;
  });

  // ---- round 6, group A (#41 r6, with #46 #56): a FULL alerts.json whose download record shows no successful download
  // (ok missing / "true", also when old or reused, or a time later than this device's clock) is no evidence that a
  // place WITHOUT a row has no notice: the card / search say "level unknown" / "cannot be determined", the officer home
  // and the board pause the L2+ filter (a flight from such a place must not vanish as level 0) and show no count; a
  // record that shows a past successful download (ok false / old) still dates the "none". The epidemics record decides
  // the "no outbreak news" sentence, and a flight snapshot dated later than this device's clock is never "no flights".
  await check('#41 r6 unconfirmed record + full file: place without a row = "level unknown" on card / search (zh + en, 390 px), officer home + board L2+ filter paused with no count, news L2+ filter paused; ok:false / old record still dated; epidemics record decides "no news"; future flight snapshot → no "no flights", L2 count "—"', async () => {
    r5Gen = Date.now();
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const errs = [];
    let alertsRec = r5Rec('fresh');
    let epiRec = r5Rec('fresh');
    let flightsAhead = 0;
    const now0 = Date.now();
    const recOf = (k) => {
      const r = r5Rec('fresh');
      if (k === 'ok-missing') delete r.ok;
      else if (k === 'ok-string') r.ok = 'true';
      else if (k === 'old-okmissing') { delete r.ok; r.fetched_at = t8(now0 - 30 * 3600000); r.attempted_at = t8(now0 - 30 * 3600000 - 4000); }
      else if (k === 'deg-okmissing') { delete r.ok; r.degraded = true; }
      else if (k === 'future-2h') { r.fetched_at = t8(now0 + 2 * 3600000); r.attempted_at = r.fetched_at; }
      else if (k === 'reused') { r.ok = false; r.degraded = true; r.fetched_at = t8(now0 - 5 * 3600000); }
      return r;
    };
    await ctx.route('**/data/alerts.json*', (r) => jsonRoute(r5Full())(r));
    await ctx.route('**/data/meta.json*', (r) => jsonRoute({ generated_at: t8(r5Gen), degraded: [], sources: { alerts: alertsRec, epidemics: epiRec } })(r));
    await ctx.route('**/data/arrivals.json*', (r) => {
      const d = mDoc({ flights: flightsAhead ? [] : [['n1', 'BR 1', 20, r4NoRow], ['b2', 'CI 2', 25, l2iso]] });
      if (flightsAhead) { const a = t8(Date.now() + flightsAhead); d.generated_at = a; d.tdx_updated = a; }
      return jsonRoute(d)(r);
    });
    await ctx.route('**/data/epidemics-recent.json*', (r) => jsonRoute({ generated_at: t8(Date.now()), days: 60, since: '2026-01-01', details_dir: 'epidemics/', items: [] })(r));
    const pm = await ctx.newPage();
    pm.on('pageerror', (e) => errs.push(e.message));
    let v = 0;
    const card = async (role, lang) => {
      await pm.goto(new URL(`m.html?role=${role}&lang=${lang}&v=r6c${v++}#/c/${r4NoRow}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('[data-testid="country-card"] .c-block', { timeout: 10000 });
      await pm.waitForSelector('[data-testid="country-card"] [data-testid="news-none"]', { timeout: 10000 }).catch(() => {});
      return pm.evaluate(() => {
        const b = document.querySelector('[data-testid="country-card"] .c-block');
        return { badge: b.querySelector('.c-level .badge')?.textContent || '', text: b.textContent.replace(/\s+/g, ' '), news: document.querySelector('[data-testid="country-card"] [data-testid="news-none"]')?.textContent || '' };
      });
    };
    const officer = async (lang) => {
      await pm.goto(new URL(`m.html?role=officer&lang=${lang}&v=r6o${v++}#/`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('#view-home .m-sec .f-stamp, #view-home [data-testid="risky-unconfirmed"]', { timeout: 10000 });
      await pm.waitForTimeout(300);
      return pm.evaluate(() => {
        const s = document.querySelector('#view-home .m-sec');
        return { unconfirmed: !!s.querySelector('[data-testid="risky-unconfirmed"]'), rows: [...s.querySelectorAll('.f-list li')].length, text: s.textContent.replace(/\s+/g, ' ') };
      });
    };
    const board = async (lang) => {
      await pm.evaluate(() => localStorage.setItem('safetravel.arrivals.cfg', JSON.stringify({ risk: true, win: 60 })));
      await pm.goto(new URL(`arrivals.html?lang=${lang}&v=r6b${v++}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('#arrivals .arr-row, #arrivals .arr-empty', { timeout: 15000 });
      await pm.waitForTimeout(300);
      return pm.evaluate(() => {
        const l2 = document.querySelector('[data-testid="arrivals-l2"]');
        const bar = document.querySelector('[data-testid="arrivals-levels-failed"]');
        return { rows: [...document.querySelectorAll('#arrivals .arr-row')].map((r) => r.dataset.id).sort().join(), l2: l2.hidden ? '' : l2.textContent.trim(),
          bar: bar.hidden ? '' : bar.textContent, paused: bar.dataset.paused || '', empty: document.querySelector('#arrivals .arr-empty')?.textContent || '' };
      });
    };
    const news = async () => {
      await pm.goto(new URL(`m.html?role=public&lang=zh&v=r6n${v++}#/news`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('[data-nrisk="1"]', { timeout: 10000 });
      await pm.click('[data-nrisk="1"]');
      await pm.waitForSelector('[data-testid="news-filter-paused"], #view-news .m-empty', { timeout: 5000 });
      return pm.evaluate(() => ({ paused: !!document.querySelector('[data-testid="news-filter-paused"]'), text: document.querySelector('#view-news').textContent.replace(/\s+/g, ' ') }));
    };
    const UNKNOWN_CARD = /無法判定（無法確認分級資料是否下載成功|Cannot be determined \(it cannot be confirmed that the advisory levels were downloaded|無法確認（資料時間晚於本裝置時鐘|Cannot be confirmed \(the data time is later/;
    const NONE = /目前沒有|None at the moment|的資料中疾管署未列出|In the data of|未列出此地的旅遊疫情建議（不代表|does not list a travel health notice for this destination \(|無建議（待確認）|No notice \(unconfirmed\)/;
    const bad = [];
    for (const [k, lang] of [['ok-missing', 'zh'], ['ok-string', 'en'], ['old-okmissing', 'zh'], ['deg-okmissing', 'en'], ['future-2h', 'zh']]) {
      alertsRec = recOf(k);
      const c = await card('public', lang);
      const o = await officer(lang);
      const b = await board(lang);
      await pm.goto(new URL(`m.html?role=public&lang=${lang}&v=r6s${v++}#/`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('#view-home .m-sec', { timeout: 10000 });
      await pm.fill('#m-q', lang === 'en' ? 'Isle of Man' : '馬恩島');
      await pm.waitForSelector(`#m-results li[data-iso="${r4NoRow}"]`, { timeout: 5000 });
      const sr = (await pm.locator(`#m-results li[data-iso="${r4NoRow}"]`).first().textContent()).replace(/\s+/g, ' ');
      const ok = /等級不明|Level unknown/.test(c.badge) && UNKNOWN_CARD.test(c.text) && !NONE.test(c.text) && /等級不明|Level unknown/.test(sr) && !NONE.test(sr)
        && o.unconfirmed && b.rows === 'b2,n1' && b.l2 === '' && b.paused === '1' && /篩選暫停|filter is paused/.test(b.bar);
      if (!ok) bad.push({ k, lang, c: { badge: c.badge, text: c.text.slice(0, 300) }, sr, o: { u: o.unconfirmed, text: o.text.slice(0, 160) }, b });
    }
    alertsRec = recOf('ok-missing');
    const nw = await news();
    // controls: a record that shows a past successful download dates the "none" and filters; a trusted one is plain
    alertsRec = recOf('reused');
    const reusedCard = await card('public', 'zh');
    const reusedBoard = await board('zh');
    alertsRec = recOf('fresh');
    const freshCard = await card('public', 'en');
    const freshBoard = await board('en');
    // the epidemics record decides "no outbreak news" (alerts trusted): plain / dated / unknown
    const epi = {};
    for (const k of ['fresh', 'reused', 'ok-missing', 'future-2h']) { epiRec = recOf(k); epi[k] = (await card('public', 'zh')).news; }
    epiRec = recOf('fresh');
    // a flight snapshot dated 3 days ahead of this device: never "no flights" / "0 risky flights"
    flightsAhead = 72 * 3600000;
    const fo = await officer('zh');
    const fb = await board('en');
    flightsAhead = 0;
    await ctx.close();
    assert(!bad.length, `unconfirmed record + full file: ${JSON.stringify(bad)}`);
    assert(nw.paused && !/目前沒有/.test(nw.text), `news L2+ filter ${JSON.stringify(nw)}`);
    assert(/無建議（待確認）/.test(reusedCard.badge) && /的資料中疾管署未列出此地/.test(reusedCard.text) && reusedBoard.rows === 'b2' && /1/.test(reusedBoard.l2), `reused control ${JSON.stringify({ reusedCard, reusedBoard })}`);
    assert(/No notice/.test(freshCard.badge) && /does not list a travel health notice/.test(freshCard.text) && freshBoard.rows === 'b2' && freshBoard.bar === '', `fresh control ${JSON.stringify({ freshCard, freshBoard })}`);
    assert(/^近 60 天沒有此地的疫情快訊/.test(epi.fresh) && /^依 .* 的疫情資料，近 60 天沒有/.test(epi.reused) && /^無法判定近 60 天/.test(epi['ok-missing']) && /^無法判定近 60 天/.test(epi['future-2h']), `epidemics record ${JSON.stringify(epi)}`);
    assert(!/沒有來自第二級以上地區的班機/.test(fo.text) && /晚於本裝置時鐘/.test(fo.text), `officer home, future flight snapshot ${JSON.stringify(fo)}`);
    assert(!/No flights from level 2\+|No flights in this/.test(fb.empty) && fb.l2.endsWith('—'), `board, future flight snapshot ${JSON.stringify(fb)}`);
    assert(!errs.length, errs[0]);
    return '5 unconfirmed records (zh/en): card + search "level unknown", officer home + board filter paused, no count; news filter paused; reused → dated + filtered; fresh → plain; epidemics plain / dated / unknown ×2; future flight snapshot: no "no flights", L2 "—"';
  });

  // #41 r8: CN / HK / MO are rated by the Mainland Affairs Council (a hand-kept list of these three), not by MOFA. With
  // the entry missing the card used to fall under MOFA's title and MOFA's download record ("MOFA has issued no warning")
  // and link to MOFA. It is a gap in the MAC list: MAC's title, "cannot be determined", MAC's link; the same when the
  // entry is there under another source. With its MAC entry the card shows MAC's level as before.
  await check('#41 r8 quick check: Hong Kong / Macao / mainland China without their MAC entry → MAC title, "cannot be determined", MAC link, never MOFA\'s "none" (zh + en, 320 + 390 px); with the entry → MAC level', async () => {
    const real = await (await fetch(new URL('data/warnings.json', BASE_URL))).json();
    assert(['CN', 'HK', 'MO'].every((k) => real.countries[k]?.source === 'mac'), 'the repo data must carry the three MAC entries');
    const out = [];
    const bad = [];
    let v = 0;
    for (const [lang, width] of [['zh-Hant', 390], ['en', 320]]) {
      const ctx = await page.context().browser().newContext({ viewport: { width, height: width === 320 ? 640 : 844 }, hasTouch: true, isMobile: true });
      let mode = 'missing';
      let gone = 'HK';
      await ctx.route('**/data/warnings.json*', (r) => {
        // a MOFA download an hour ago, one publish: MOFA's record is as good as it gets
        const d = { ...real, generated_at: t8(Date.now()), sources: { ...real.sources, mofa: { ...real.sources.mofa, fetched_at: t8(Date.now() - 3600000), ok: true } }, countries: { ...real.countries } };
        if (mode === 'missing') delete d.countries[gone];
        else if (mode === 'other-source') d.countries[gone] = { ...real.countries[gone], source: 'mofa', level: 0, max_level: 0 };
        return jsonRoute(d)(r);
      });
      const pm = await ctx.newPage();
      const errs = [];
      pm.on('pageerror', (e) => errs.push(e.message));
      const card = async (iso) => {
        await pm.goto(new URL(`m.html?lang=${lang}&v=mac${v++}#/c/${iso}`, BASE_URL).href, { waitUntil: 'load' });
        await pm.waitForSelector('[data-testid="card-wl"] .c-level, [data-testid="card-wl"] .m-fail', { timeout: 15000 });
        return pm.evaluate(() => {
          const b = document.querySelector('[data-testid="card-wl"]');
          const miss = b.querySelector('[data-testid="wl-mac-missing"]');
          return { src: b.dataset.src, title: b.querySelector('h3').textContent.trim(), miss: !!miss, other: !!b.querySelector('[data-testid="wl-unknown"], [data-testid="wl-dated"]'),
            badge: b.querySelector('.c-level .badge')?.textContent || '', text: b.textContent.replace(/\s+/g, ' '), link: miss?.querySelector('a')?.href || '',
            wide: document.documentElement.scrollWidth > innerWidth + 1 };
        });
      };
      for (gone of ['HK', 'MO', 'CN']) {
        for (mode of ['missing', 'other-source']) {
          const c = await card(gone);
          const ok = c.src === 'mac' && /陸委會|MAC|Mainland Affairs Council/.test(c.title) && c.miss && !c.other && !c.badge
            && /陸委會的旅遊警示資料中缺少此地，不代表沒有警示|Mainland Affairs Council data has no entry for it; this does not mean there is none/.test(c.text)
            && !/外交部|MOFA|未發布|None issued/.test(c.text) && /^https:\/\/www\.mac\.gov\.tw\//.test(c.link) && !c.wide;
          if (!ok) bad.push({ lang, width, gone, mode, ...c, text: c.text.slice(0, 200) });
          out.push(`${gone} ${mode}/${lang}@${width}: ${c.miss ? 'cannot be determined' : c.badge || '?'} (${c.src})`);
        }
      }
      // controls: with its entry Hong Kong shows the MAC level; a place MOFA does not list is still MOFA's "none"
      mode = 'intact';
      const hk = await card('HK');
      if (hk.src !== 'mac' || hk.miss || !hk.badge || hk.wide) bad.push({ lang, width, control: 'HK intact', ...hk, text: hk.text.slice(0, 160) });
      const gl = await card('GL');
      if (gl.src !== 'mofa' || gl.miss || gl.other || !/未發布|None/.test(gl.badge)) bad.push({ lang, width, control: 'GL', ...gl, text: gl.text.slice(0, 160) });
      out.push(`HK intact/${lang}: ${hk.badge} (${hk.src}); GL: ${gl.badge} (${gl.src})`);
      assert(!errs.length, errs[0]);
      await ctx.close();
    }
    assert(!bad.length, JSON.stringify(bad));
    return out.join(' · ');
  });

  // The "Menu" button of every page other than the map (js/site-menu.js): the same button at the right end of the
  // header on the quick check, the trip check, the malaria calculator, the full-screen board and the help page. It
  // lists the other pages (never the page itself) and this page's display settings, which press the page's own
  // buttons; on phones the header's text-size / theme buttons are hidden because they live in the menu.
  await check('site menu on every page: button at the header\'s right end, other pages listed (not itself), language / text size / light-dark work and are remembered, Esc + outside tap close, focus returns, Tab stays inside, no overflow (zh 390, en 320, zh 1280)', async () => {
    const PAGES = { m: 'm.html', trip: 'trip.html', malaria: 'malaria.html', arrivals: 'arrivals.html', help: 'help.html' };
    const LISTED = ['map', 'm', 'trip', 'arrivals', 'slides', 'help'];
    const out = [];
    for (const [id, file] of Object.entries(PAGES)) {
      for (const [lang, width, height] of [['zh', 390, 844], ['en', 320, 640], ['zh', 1280, 800]]) {
        const tag = `${id}/${lang}@${width}`;
        const phone = width < 600;
        const ctx = await page.context().browser().newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
        const ps = await ctx.newPage();
        const errs = [];
        ps.on('pageerror', (e) => errs.push(e.message));
        await ps.goto(new URL(`${file}?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
        await ps.waitForFunction(() => document.querySelector('[data-testid="menu-toggle"]')?.getAttribute('aria-controls') === 'site-menu', null, { timeout: 15000 });
        const head = await ps.evaluate(() => {
          const b = document.querySelector('[data-testid="menu-toggle"]');
          const r = b.getBoundingClientRect();
          const sib = [...b.parentElement.children].filter((x) => x.getClientRects().length);
          const vis = (t) => !!document.querySelector(`header [data-testid="${t}"]`)?.getClientRects().length;
          return { last: sib[sib.length - 1] === b, w: r.width, h: r.height, inView: r.right <= innerWidth + 1 && r.left >= 0, name: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'),
            ts: vis('textsize-toggle'), theme: vis('theme-toggle'), langBtn: vis('lang-toggle'), wide: document.documentElement.scrollWidth > innerWidth + 1 };
        });
        assert(head.last && head.inView && head.w >= 34 && head.h >= 34 && head.expanded === 'false' && head.langBtn && !head.wide, `${tag} button ${JSON.stringify(head)}`);
        assert(head.name === (lang === 'en' ? 'Menu' : '選單'), `${tag} button name "${head.name}"`);
        // phones: text size and light / dark are in the menu, not in the header (help.html keeps its theme button: it has room)
        if (phone && id !== 'help') assert(!head.ts && !head.theme, `${tag}: header still shows text size / theme ${JSON.stringify(head)}`);
        if (!phone) assert(head.theme && (id === 'help' || head.ts), `${tag}: wide header lost a button ${JSON.stringify(head)}`);
        await ps.click('[data-testid="menu-toggle"]');
        await ps.waitForSelector('[data-testid="site-menu"]:not([hidden])', { timeout: 3000 });
        await ps.waitForTimeout(320); // the sheet slides in (0.22 s)
        const open = await ps.evaluate(() => {
          const d = document.querySelector('[data-testid="site-menu"]');
          const sheet = d.querySelector('.sm-sheet').getBoundingClientRect();
          return { pages: [...d.querySelectorAll('.sm-item')].map((a) => `${a.dataset.page}=${new URL(a.href).pathname.split('/').pop() || './'}`), title: d.querySelector('#sm-title').textContent,
            modal: d.getAttribute('role') === 'dialog' && d.getAttribute('aria-modal') === 'true' && d.getAttribute('aria-labelledby') === 'sm-title',
            focusIn: d.contains(document.activeElement), expanded: document.querySelector('[data-testid="menu-toggle"]').getAttribute('aria-expanded'),
            inView: sheet.left >= -1 && sheet.right <= innerWidth + 1 && sheet.bottom <= innerHeight + 1 && sheet.top >= -1,
            rows: ['sm-lang', 'sm-size', 'sm-theme'].filter((t) => d.querySelector(`[data-testid="${t}"]`)), size: d.querySelector('[data-testid="sm-size"] [aria-pressed="true"]')?.dataset.value || '',
            theme: d.querySelector('[data-testid="sm-theme"] [aria-pressed="true"]')?.dataset.value || '', rootTs: document.documentElement.dataset.ts || '', rootTheme: document.documentElement.dataset.theme };
        });
        const want = LISTED.filter((x) => x !== id);
        assert(open.pages.map((x) => x.split('=')[0]).join() === want.join() && open.pages.every((x) => /=(\.\/|[a-z]+\.html)$/.test(x)), `${tag} pages ${open.pages}`);
        assert(open.modal && open.focusIn && open.expanded === 'true' && open.inView && open.title === (lang === 'en' ? 'Pages and settings' : '功能與頁面'), `${tag} open ${JSON.stringify(open)}`);
        assert(open.rows.join() === (id === 'help' ? 'sm-lang,sm-theme' : 'sm-lang,sm-size,sm-theme') && open.theme === open.rootTheme, `${tag} settings ${JSON.stringify(open)}`);
        // Tab from the last control wraps to the first: focus never leaves the open menu
        await ps.evaluate(() => { const all = [...document.querySelectorAll('[data-testid="site-menu"] a, [data-testid="site-menu"] button')]; all[all.length - 1].focus(); });
        await ps.keyboard.press('Tab');
        assert(await ps.evaluate(() => document.querySelector('[data-testid="site-menu"]').contains(document.activeElement)), `${tag}: Tab left the menu`);
        // text size: the chosen size is applied, pressed and stored; the menu stays open
        if (id !== 'help') {
          for (const v of ['l', 's']) {
            await ps.click(`[data-testid="sm-size"] [data-value="${v}"]`);
            const r = await ps.evaluate((x) => ({ root: document.documentElement.dataset.ts, stored: localStorage.getItem('safetravel.textSize'),
              pressed: document.querySelector(`[data-testid="sm-size"] [data-value="${x}"]`).getAttribute('aria-pressed'), open: !document.querySelector('[data-testid="site-menu"]').hidden,
              focus: document.activeElement?.dataset.value || '' }), v);
            assert(r.root === v && r.stored === v && r.pressed === 'true' && r.open && r.focus === v, `${tag} text size ${v}: ${JSON.stringify(r)}`);
          }
        }
        // light / dark
        const other = open.rootTheme === 'dark' ? 'light' : 'dark';
        await ps.click(`[data-testid="sm-theme"] [data-value="${other}"]`);
        const th = await ps.evaluate((x) => ({ root: document.documentElement.dataset.theme, pressed: document.querySelector(`[data-testid="sm-theme"] [data-value="${x}"]`).getAttribute('aria-pressed') }), other);
        assert(th.root === other && th.pressed === 'true', `${tag} theme ${JSON.stringify(th)}`);
        // language: the menu itself is re-worded, and the page's language changes
        await ps.click('[data-testid="sm-lang"]');
        await ps.waitForFunction((l) => document.querySelector('#sm-title')?.textContent === (l === 'en' ? '功能與頁面' : 'Pages and settings'), lang, { timeout: 5000 });
        const lg = await ps.evaluate(() => ({ html: document.documentElement.lang, btn: document.querySelector('[data-testid="menu-toggle"]').getAttribute('aria-label'), focus: document.activeElement?.dataset.testid || '' }));
        assert(lg.html === (lang === 'en' ? 'zh-Hant' : 'en') && lg.btn === (lang === 'en' ? '選單' : 'Menu') && lg.focus === 'sm-lang', `${tag} language ${JSON.stringify(lg)}`);
        // Esc closes and returns the focus to the button; a tap outside the sheet closes too
        await ps.keyboard.press('Escape');
        const esc = await ps.evaluate(() => ({ hidden: document.querySelector('[data-testid="site-menu"]').hidden, focus: document.activeElement?.dataset.testid || '', expanded: document.querySelector('[data-testid="menu-toggle"]').getAttribute('aria-expanded') }));
        assert(esc.hidden && esc.focus === 'menu-toggle' && esc.expanded === 'false', `${tag} Esc ${JSON.stringify(esc)}`);
        await ps.click('[data-testid="menu-toggle"]');
        await ps.waitForSelector('[data-testid="site-menu"]:not([hidden])', { timeout: 3000 });
        await ps.mouse.click(5, 5);
        assert(await ps.evaluate(() => document.querySelector('[data-testid="site-menu"]').hidden), `${tag}: a tap outside did not close the menu`);
        // the theme and the text size survive a reload (each page's own storage)
        await ps.reload({ waitUntil: 'load' });
        const kept = await ps.evaluate(() => ({ theme: document.documentElement.dataset.theme, ts: document.documentElement.dataset.ts || '' }));
        assert(kept.theme === other && (id === 'help' || kept.ts === 's'), `${tag} after reload ${JSON.stringify(kept)}`);
        assert(!errs.length, `${tag}: ${errs[0]}`);
        await ctx.close();
      }
      out.push(id);
    }
    // a link of the menu opens that page, carrying this visit's ?lang=
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pl = await ctx.newPage();
    await pl.goto(new URL('trip.html?lang=en', BASE_URL).href, { waitUntil: 'load' });
    await pl.waitForFunction(() => document.querySelector('[data-testid="menu-toggle"]')?.getAttribute('aria-controls') === 'site-menu', null, { timeout: 15000 });
    await pl.tap('[data-testid="menu-toggle"]');
    await pl.waitForSelector('[data-testid="site-menu"]:not([hidden])', { timeout: 3000 });
    await Promise.all([pl.waitForURL(/\/m\.html\?lang=en/, { timeout: 10000 }), pl.tap('[data-testid="site-menu"] .sm-item[data-page="m"]')]);
    await pl.waitForFunction(() => document.querySelector('[data-testid="menu-toggle"]')?.getAttribute('aria-label') === 'Menu', null, { timeout: 15000 });
    await ctx.close();
    return `${out.join(', ')}: 3 sizes each; trip → quick check keeps ?lang=en`;
  });

  await check('pages follow the country on screen: quick-check card ↔ trip card, the trip header link returns to the quick check it was opened from, menus (m, trip, map) open the same country (zh 390, en 320, zh 1280)', async () => {
    const out = [];
    for (const [lang, width, height] of [['zh', 390, 844], ['en', 320, 640], ['zh', 1280, 800]]) {
      const tag = `${lang}@${width}`;
      const phone = width < 600;
      const ctx = await page.context().browser().newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
      const ps = await ctx.newPage();
      const errs = [];
      ps.on('pageerror', (e) => errs.push(e.message));
      const q = lang === 'en' ? '?lang=en' : '';
      const rel = () => ps.url().replace(BASE_URL, '');
      const menu = async () => {
        await ps.click('[data-testid="menu-toggle"]');
        await ps.waitForSelector('#site-menu:not([hidden])', { timeout: 5000 });
        // the focused link already carries this visit's ?lang= (util.js): compare page, other parameters and hash
        const m = await ps.evaluate(() => Object.fromEntries([...document.querySelectorAll('#site-menu .sm-item')].map((a) => {
          const u = new URL(a.getAttribute('href'), location.href);
          u.searchParams.delete('lang');
          return [a.dataset.page, `${u.pathname.split('/').pop() || './'}${u.search}${u.hash}`];
        })));
        await ps.keyboard.press('Escape');
        return m;
      };
      // quick check: home, then a country card
      await ps.goto(new URL(`m.html${q}`, BASE_URL).href, { waitUntil: 'load' });
      await ps.waitForSelector('#view-home .m-chip, #view-home [data-testid="staff-entry"]', { timeout: 15000 });
      const mHome = await menu();
      assert(mHome.trip === 'trip.html?from=m' && mHome.map === './' && mHome.arrivals === 'arrivals.html', `${tag} quick-check home menu ${JSON.stringify(mHome)}`);
      await ps.evaluate(() => { location.hash = '#/c/JP'; });
      await ps.waitForSelector('[data-testid="country-card"][data-iso="JP"]', { timeout: 15000 });
      const mCard = await menu();
      assert(mCard.trip === 'trip.html?from=m#JP' && mCard.map === './#/country/JP' && mCard.help === 'help.html', `${tag} quick-check card menu ${JSON.stringify(mCard)}`);
      // card → trip card: the header link names the quick check and returns to the same country
      await Promise.all([ps.waitForURL(/trip\.html/), ps.locator('[data-testid="card-trip"]').first().click()]);
      await ps.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      const t1 = await ps.evaluate(() => {
        const a = document.querySelector('a.back');
        const r = a.getBoundingClientRect();
        return { open: document.querySelector('#card').dataset.iso, hidden: document.querySelector('#card').hidden, href: a.getAttribute('href'), text: a.textContent.trim(), title: a.title,
          id: a.dataset.testid, w: Math.round(r.width), over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      assert(t1.open === 'JP' && !t1.hidden, `${tag} trip card ${JSON.stringify(t1)}`);
      assert(/^m\.html(\?lang=\w+)?#\/c\/JP$/.test(t1.href) && t1.id === 'back-quick' && t1.text === (lang === 'en' ? 'Quick check' : '旅遊疫情快查') && t1.title && t1.w >= 44 && t1.over <= 1,
        `${tag} trip header link ${JSON.stringify(t1)}`);
      const tMenu = await menu();
      assert(tMenu.m === 'm.html#/c/JP' && tMenu.map === './#/country/JP', `${tag} trip menu ${JSON.stringify(tMenu)}`);
      // another destination on the trip page: the way back follows it; the card closed: the quick-check home
      await ps.evaluate(() => { location.hash = '#TH'; });
      await ps.waitForFunction(() => document.querySelector('#card').dataset.iso === 'TH', null, { timeout: 15000 });
      const t2 = await ps.getAttribute('a.back', 'href');
      await ps.evaluate(() => document.querySelector('#card .card-actions .btn-icon').click());
      await ps.waitForFunction(() => document.querySelector('#card').hidden, null, { timeout: 15000 });
      const t3 = await ps.getAttribute('a.back', 'href');
      assert(/#\/c\/TH$/.test(t2) && /^m\.html(\?lang=\w+)?$/.test(t3), `${tag} header link after TH / closed: ${t2} / ${t3}`);
      // language switch keeps the label's meaning
      await ps.evaluate(() => document.querySelector('[data-testid="lang-toggle"]').click());
      const t4 = await ps.evaluate(() => document.querySelector('a.back').textContent.trim());
      assert(t4 === (lang === 'en' ? '旅遊疫情快查' : 'Quick check'), `${tag} header link after a language switch: ${t4}`);
      await ps.evaluate(() => document.querySelector('[data-testid="lang-toggle"]').click());
      // trip card → the same destination's quick-check card, and back by the header link
      await ps.evaluate(() => { location.hash = '#TH'; });
      await ps.waitForSelector('[data-testid="card-quick"]', { timeout: 15000 });
      await Promise.all([ps.waitForURL(/m\.html/), ps.evaluate(() => document.querySelector('[data-testid="card-quick"]').click())]);
      await ps.waitForSelector('[data-testid="country-card"][data-iso="TH"]', { timeout: 15000 });
      const mLang = await ps.evaluate(() => document.documentElement.lang);
      assert(/^m\.html(\?lang=\w+)?#\/c\/TH$/.test(rel()) && mLang === (lang === 'en' ? 'en' : 'zh-Hant'), `${tag} card-quick opened ${rel()} (${mLang})`);
      // opened without ?from=m: the header link stays the map page
      await ps.goto(new URL(`trip.html${q}#JP`, BASE_URL).href, { waitUntil: 'load' });
      await ps.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 15000 });
      const plain = await ps.evaluate(() => { const a = document.querySelector('a.back'); return { href: a.getAttribute('href'), id: a.dataset.testid || '', text: a.textContent.trim() }; });
      assert(/^index\.html/.test(plain.href) && !plain.id && plain.text === (lang === 'en' ? 'Global travel health radar' : '全球旅遊疫情情報板'), `${tag} plain trip header link ${JSON.stringify(plain)}`);
      assert(!errs.length, `${tag}: ${errs[0]}`);
      await ctx.close();
      out.push(tag);
    }
    // the map's own menu (phones): the country whose panel is open
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    await pm.addInitScript(() => { try { localStorage.setItem('safetravel.m.hint', '1'); } catch {} });
    await pm.goto(new URL('#/country/JP', BASE_URL).href, { waitUntil: 'load' });
    await pm.waitForSelector('#panel.is-open, .panel.is-open', { timeout: 30000 });
    const links = () => pm.evaluate(() => {
      document.querySelector('[data-testid="menu-toggle"]').click();
      const v = [...document.querySelectorAll('#phone-menu a.pm-item')].map((a) => a.getAttribute('href')).slice(0, 3);
      document.querySelector('#phone-menu .pm-close').click();
      return v;
    });
    const withPanel = await links();
    await pm.evaluate(() => { history.replaceState(history.state, '', location.pathname + location.search); });
    const without = await links();
    await ctx.close();
    assert(withPanel.join() === 'm.html#/c/JP,trip.html#JP,arrivals.html', `map menu with the JP panel: ${withPanel}`);
    assert(without.join() === 'm.html,trip.html,arrivals.html', `map menu without a country: ${without}`);
    return `${out.join(' ')}; map menu ${withPanel.slice(0, 2).join(' ')}`;
  });

  // Quick check, staff flights view: each arriving flight lists its origin country's diseases as chips, by the rule of
  // the arrivals board (arrivals.js boardDiseases: highest level first, at most 3, no chip for a worldwide notice).
  // The flight rows on a country card carry none: the card lists the diseases itself.
  await check('quick check flights: each row lists the origin country\'s diseases like the arrivals board (level order, max 3, none for worldwide-only), translated, none on the country card, no overflow (zh 390 + en 320)', async () => {
    const mk = (min) => new Date(Date.now() + min * 60000).toISOString();
    const fl = (id, country, from, zh, en, min) => ({ id, airport: 'TPE', flight: `XX ${id}`, airline: 'XX', codeshares: [], from, from_zh: zh, from_en: en, country, lat: 1, lon: 1, terminal: '1',
      gate: 'A1', checkpoint: 'A', apron: '', scheduled: mk(min), estimated: mk(min), actual: null, status: 'on_time', status_zh: '準時', status_en: 'ON TIME', aircraft: 'A321' });
    const g = { disease: '新冠併發重症', level: 1, effective: '2023-11-01', area_zh: '', area_en: '', iso_sub: '', global: true };
    const row = (disease, level, effective, area = '') => ({ disease, level, effective, area_zh: area, area_en: '', iso_sub: area ? 'XX-1' : '' });
    const set = { // AA: 5 diseases over 3 levels; BB: only the worldwide notice; CC: one level-1 disease; DD: nothing
      VN: [row('登革熱', 1, '2026-01-01'), row('麻疹', 2, '2026-02-01'), row('新型A型流感', 3, '2026-03-01', '某省'), row('瘧疾', 1, '2026-04-01'), row('霍亂', 1, '2026-05-01'), g],
      JP: [g],
      TH: [row('茲卡病毒感染症', 1, '2026-01-01'), g],
    };
    const doc = { generated_at: new Date().toISOString(), now: new Date().toISOString(), airports: { TPE: { ok: true, flights: 4 } }, live: true, source: 'tdx', stale_after_min: 15,
      flights: [fl('1', 'VN', 'SGN', '胡志明市', 'Ho Chi Minh City', 10), fl('2', 'JP', 'NRT', '東京成田', 'Tokyo Narita', 20), fl('3', 'TH', 'BKK', '曼谷', 'Bangkok', 30), fl('4', 'NZ', 'AKL', '奧克蘭', 'Auckland', 40)] };
    const out = [];
    for (const [lang, width] of [['zh-Hant', 390], ['en', 320]]) {
      const ctx = await page.context().browser().newContext({ viewport: { width, height: width === 320 ? 640 : 844 }, hasTouch: true, isMobile: true });
      await ctx.route('**/data/arrivals.json*', jsonRoute(doc));
      await ctx.route('**/data/alerts.json*', async (r) => {
        const res = await r.fetch();
        const a = await res.json();
        for (const [iso, alerts] of Object.entries(set)) a.countries[iso] = { ...a.countries[iso], max_level: Math.max(...alerts.map((x) => x.level)), alerts };
        delete a.countries.NZ;
        a.country_count = Object.keys(a.countries).length;
        await r.fulfill({ response: res, json: a });
      });
      const pm = await ctx.newPage();
      const errs = [];
      pm.on('pageerror', (e) => errs.push(e.message));
      await pm.goto(new URL(`m.html?role=officer&lang=${lang}#/flights`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('#view-flights .f-row', { timeout: 15000 });
      const got = await pm.evaluate(() => ({ rows: Object.fromEntries([...document.querySelectorAll('#view-flights .f-row')].map((r) => [r.dataset.iso, [...r.querySelectorAll('[data-testid="f-dis"] .f-dz')].map((d) => `${d.className.match(/lvl-\d/)[0]}:${d.textContent.trim()}`)])),
        wide: document.documentElement.scrollWidth > innerWidth + 1,
        inside: [...document.querySelectorAll('#view-flights .f-dz')].every((d) => { const a = d.getBoundingClientRect(); const b = d.closest('.f-main').getBoundingClientRect(); return a.left >= b.left - 1 && a.right <= b.right + 1; }) }));
      const want = lang === 'en'
        ? { VN: ['lvl-3:Novel influenza A', 'lvl-2:Measles', /^lvl-1:/], JP: [], TH: ['lvl-1:Zika virus infection'], NZ: [] }
        : { VN: ['lvl-3:新型A型流感', 'lvl-2:麻疹', /^lvl-1:/], JP: [], TH: ['lvl-1:茲卡病毒感染症'], NZ: [] };
      for (const [iso, w] of Object.entries(want)) {
        const have = got.rows[iso];
        assert(have && have.length === w.length && w.every((x, i) => (x instanceof RegExp ? x.test(have[i]) : x === have[i])), `${lang} ${iso}: ${JSON.stringify(have)}`);
      }
      assert(!got.rows.VN.some((x) => /新冠|COVID/.test(x)), `${lang}: the worldwide notice took a chip ${JSON.stringify(got.rows.VN)}`);
      assert(!got.wide && got.inside, `${lang}@${width}: overflow wide=${got.wide} inside=${got.inside}`);
      // the country card lists the diseases itself: its flight rows carry no chips
      await pm.tap('#view-flights .f-row[data-iso="VN"]');
      await pm.waitForSelector('[data-testid="country-card"][data-iso="VN"] .f-row', { timeout: 8000 });
      const onCard = await pm.locator('[data-testid="country-card"] .f-row [data-testid="f-dis"]').count();
      assert(onCard === 0, `${lang}: chips on the country card (${onCard})`);
      assert(!errs.length, errs[0]);
      out.push(`${lang}@${width}: VN ${got.rows.VN.join(' ')} · TH ${got.rows.TH.join(' ')} · JP/NZ none`);
      await ctx.close();
    }
    return out.join(' | ');
  });

  // #41 r8 (dashboard): the country panel of index.html follows the same rule as the quick check and the trip page. A
  // place WITHOUT a travel-warning entry reads "MOFA has not issued …" only when warnings.json's own download record is
  // trusted; ok:false → "none in the data of <time>"; ok missing → "cannot be determined". Hong Kong / Macao /
  // mainland China without their MAC entry: "cannot be determined" under MAC's title and link, never MOFA's "none".
  await check('#41 r8 dashboard panel: no travel-warning entry → "none" only with a trusted MOFA record, else dated / cannot be determined; HK / MO / CN without their MAC entry → MAC title + "cannot be determined" (zh 1280 + en 390, both layers)', async () => {
    const real = await (await fetch(new URL('data/warnings.json', BASE_URL))).json();
    const NOENTRY = 'GL';
    assert(!real.countries[NOENTRY], `${NOENTRY} has a MOFA entry now: pick another place`);
    assert(['CN', 'HK', 'MO'].every((k) => real.countries[k]?.source === 'mac'), 'the repo data must carry the three MAC entries');
    const listed = Object.keys(real.countries).find((k) => real.countries[k].source !== 'mac' && real.countries[k].level >= 2);
    const now0 = Date.now();
    const RECS = {
      fresh: { ...real.sources.mofa, fetched_at: t8(now0 - 3600000), ok: true },
      failed: { ...real.sources.mofa, fetched_at: t8(now0 - 30 * 3600000), ok: false },
      'ok-missing': (() => { const r = { ...real.sources.mofa, fetched_at: t8(now0 - 3600000) }; delete r.ok; return r; })(),
    };
    const out = [];
    const bad = [];
    let v = 0;
    for (const [lang, width] of [['zh-Hant', 1280], ['en', 390]]) {
      const phone = width < 600;
      const ctx = await page.context().browser().newContext(phone ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width, height: 800 } });
      let rec = 'fresh';
      let gone = '';
      let mode = 'missing';
      await ctx.route('**/data/warnings.json*', (r) => {
        const d = { ...real, generated_at: t8(now0), sources: { ...real.sources, mofa: RECS[rec] }, countries: { ...real.countries } };
        if (gone && mode === 'missing') delete d.countries[gone];
        else if (gone) d.countries[gone] = { ...real.countries[gone], source: 'mofa', level: 0, max_level: 0 };
        return jsonRoute(d)(r);
      });
      const pp = await ctx.newPage();
      const errs = [];
      pp.on('pageerror', (e) => errs.push(e.message));
      const read = () => pp.evaluate(() => {
        const sec = document.querySelector('.psec-wl');
        const rate = [...document.querySelectorAll('.panel-rates .rate')].find((x) => x.querySelector('[data-testid="panel-wl-unknown"], .badge[class*="wl-"]'));
        const one = (id) => !!sec.querySelector(`[data-testid="${id}"]`);
        return { title: sec.querySelector('h3').textContent.trim(), text: sec.textContent.replace(/\s+/g, ' ').trim(),
          kind: ['panel-wl-none', 'panel-wl-none-dated', 'panel-wl-none-unknown', 'panel-wl-mac-missing'].filter(one).join('+') || 'entry',
          link: sec.querySelector('a.tl-link')?.href || '',
          // the travel-warning level with its source: the second line in health mode, the head itself in travel-warning mode
          rate: (rate?.textContent || (document.querySelector('.panel-head').className.includes('wl-') ? `${document.querySelector('.panel-kicker').textContent} ${document.querySelector('.panel-title-row .badge').textContent}` : '')).replace(/\s+/g, ' ').trim(),
          head: document.querySelector('.panel-head .badge')?.textContent.trim() || '',
          brief: [...document.querySelectorAll('.pb-list li')].map((li) => li.querySelector('.tw-ghost')?.textContent || '').join(' | '),
          wide: document.documentElement.scrollWidth > innerWidth + 1 };
      });
      const panel = async (iso, layer = '') => {
        await pp.goto(new URL(`?lang=${lang}&v=p${v++}#/country/${iso}`, BASE_URL).href, { waitUntil: 'load' });
        await pp.waitForSelector('.psec-wl', { timeout: 30000 });
        if (layer) {
          await pp.evaluate(() => document.querySelector('[data-layer="mofa"]')?.click());
          await pp.waitForFunction(() => document.querySelector('.panel-head')?.className.includes('wl-'), null, { timeout: 5000 });
        }
        return read();
      };
      // 1. a place MOFA does not list, by the download record
      const WANT = {
        fresh: { kind: 'panel-wl-none', text: /外交部目前未對此國家／地區發布旅遊警示分級|MOFA has not issued a travel warning level/, rate: /未發布$|None$/, brief: /目前未發布旅遊警示|no travel warning at present/ },
        failed: { kind: 'panel-wl-none-dated', text: /的資料中，外交部未對此地發布旅遊警示；資料不是最新|In the data of .*MOFA lists no travel warning/, rate: /未發布（待確認）|None \(unconfirmed\)/, brief: /資料不是最新|not the latest/ },
        'ok-missing': { kind: 'panel-wl-none-unknown', text: /無法判定此地的旅遊警示燈號（無法確認旅遊警示資料是否下載成功，不代表沒有警示）|cannot be determined \(it cannot be confirmed/, rate: /無法判定|Cannot be determined/, brief: /無法判定旅遊警示燈號|cannot be determined/ },
      };
      for (rec of Object.keys(RECS)) {
        const c = await panel(NOENTRY);
        const w = WANT[rec];
        const ok = c.kind === w.kind && w.text.test(c.text) && w.rate.test(c.rate) && w.brief.test(c.brief) && /外交部|MOFA/.test(c.title) && !c.wide
          && (rec === 'fresh' ? !c.link : /^https:\/\/www\.boca\.gov\.tw\//.test(c.link))
          && (rec === 'fresh' || !/目前未對此國家|has not issued a travel warning level|目前未發布旅遊警示。|no travel warning at present/.test(`${c.text} ${c.brief}`));
        if (!ok) bad.push({ lang, width, rec, ...c, text: c.text.slice(0, 200) });
        out.push(`${NOENTRY} ${rec}/${lang}: ${c.kind} [${c.rate}]`);
        // a place WITH an entry keeps its level whatever the record says
        const l = await panel(listed);
        if (l.kind !== 'entry' || /無法判定|待確認|Cannot be determined|unconfirmed/.test(l.rate)) bad.push({ lang, width, rec, listed, ...l, text: l.text.slice(0, 160) });
      }
      // 2. the MOFA layer: the big badge of the head follows the same rule
      rec = 'ok-missing';
      const hd = await panel(NOENTRY, 'mofa');
      if (!/無法判定|Cannot be determined/.test(hd.head)) bad.push({ lang, width, layer: 'mofa', head: hd.head });
      // 3. CN / HK / MO without their MAC entry, under the best MOFA record there is
      rec = 'fresh';
      for (gone of ['HK', 'MO', 'CN']) {
        for (mode of ['missing', 'other-source']) {
          const c = await panel(gone);
          const ok = c.kind === 'panel-wl-mac-missing' && /陸委會|MAC|Mainland Affairs Council/.test(c.title) && /無法判定|Cannot be determined/.test(c.rate)
            && /陸委會的旅遊警示資料中缺少此地，不代表沒有警示|Mainland Affairs Council data has no entry for it; this does not mean there is none/.test(c.text)
            && /陸委會|MAC/.test(c.rate) && /無法判定旅遊警示燈號.*陸委會|cannot be determined.*MAC/.test(c.brief)
            && !/外交部|MOFA|未發布|None/.test(`${c.text} ${c.rate} ${c.brief.split(' | ').slice(1).join(' ')}`) && /^https:\/\/www\.mac\.gov\.tw\//.test(c.link) && !c.wide;
          if (!ok) bad.push({ lang, width, gone, mode, ...c, text: c.text.slice(0, 220) });
          out.push(`${gone} ${mode}/${lang}: ${c.kind} [${c.rate}]`);
        }
      }
      gone = 'HK';
      mode = 'missing';
      const mh = await panel('HK', 'mofa');
      if (!/無法判定|Cannot be determined/.test(mh.head)) bad.push({ lang, width, layer: 'mofa', gone: 'HK', head: mh.head });
      // control: with its entry Hong Kong shows the MAC level
      gone = '';
      const hk = await panel('HK');
      if (hk.kind !== 'entry' || !/陸委會|MAC|Mainland Affairs Council/.test(hk.title) || /無法判定|Cannot be determined/.test(hk.rate)) bad.push({ lang, width, control: 'HK intact', ...hk, text: hk.text.slice(0, 160) });
      out.push(`HK intact/${lang}: [${hk.rate}]`);
      assert(!errs.length, errs[0]);
      await ctx.close();
    }
    assert(!bad.length, JSON.stringify(bad).slice(0, 1800));
    return out.join(' · ');
  });

  // #41 (MOFA on the quick check): warnings.json carries its own download record (sources.mofa). A place WITHOUT an
  // entry reads "no warning issued" only when that record is trusted; a record that shows an older successful download
  // dates the sentence; a record that shows none (ok missing / not a boolean, no time, a time later than this device's
  // clock, no record, an empty file nobody vouches for) says "cannot be determined" with MOFA's page, never a level-0
  // badge. A place that HAS an entry keeps its level.
  await check('#41 MOFA quick check: a place without an entry is "no warning issued" only with a trusted record; ok:false / 30 h old → dated; ok missing / "true" / no time / future / no record / empty file → cannot be determined (zh + en, 320 + 390 px); a listed place keeps its level', async () => {
    const real = await (await fetch(new URL('data/warnings.json', BASE_URL))).json();
    const NOENTRY = 'GL';
    assert(!real.countries[NOENTRY], `${NOENTRY} has a MOFA entry now: pick another place`);
    const listed = Object.keys(real.countries).find((k) => real.countries[k].source !== 'mac' && real.countries[k].level >= 2);
    const now0 = Date.now();
    const base = () => ({ ...real.sources.mofa, fetched_at: t8(now0 - 3600000), ok: true });
    const RECS = {
      fresh: base(),
      'ok-missing': (() => { const r = base(); delete r.ok; return r; })(),
      'ok-string': { ...base(), ok: 'true' },
      'no-time': { ...base(), fetched_at: '' },
      'future-2h': { ...base(), fetched_at: t8(now0 + 2 * 3600000) },
      reused: { ...base(), ok: false, fetched_at: t8(now0 - 5 * 3600000) },
      'old-30h': { ...base(), fetched_at: t8(now0 - 30 * 3600000) },
      'no-record': null,
      'empty-reused': { ...base(), ok: false },
    };
    const WANT = { fresh: 'none', 'ok-missing': 'unknown', 'ok-string': 'unknown', 'no-time': 'unknown', 'future-2h': 'unknown', reused: 'dated', 'old-30h': 'dated', 'no-record': 'unknown', 'empty-reused': 'unknown' };
    const out = [];
    const bad = [];
    let v = 0;
    for (const [lang, width] of [['zh-Hant', 390], ['en', 320]]) {
      const ctx = await page.context().browser().newContext({ viewport: { width, height: width === 320 ? 640 : 844 }, hasTouch: true, isMobile: true });
      let key = 'fresh';
      await ctx.route('**/data/warnings.json*', (r) => {
        const d = { ...real, generated_at: t8(Date.now()), sources: { ...real.sources } }; // published after the record (#46 r7)
        if (RECS[key]) d.sources.mofa = RECS[key]; else delete d.sources.mofa;
        if (key === 'empty-reused') d.countries = {};
        return jsonRoute(d)(r);
      });
      const pm = await ctx.newPage();
      const errs = [];
      pm.on('pageerror', (e) => errs.push(e.message));
      const card = async (iso) => {
        await pm.goto(new URL(`m.html?lang=${lang}&v=mofa${v++}#/c/${iso}`, BASE_URL).href, { waitUntil: 'load' });
        await pm.waitForSelector('[data-testid="card-wl"] .c-level, [data-testid="card-wl"] [data-testid="wl-unknown"], [data-testid="card-wl"] [data-testid="wl-dated"], [data-testid="card-wl"] [data-testid="wl-failed"]', { timeout: 15000 });
        return pm.evaluate(() => {
          const b = document.querySelector('[data-testid="card-wl"]');
          const q = (id) => b.querySelector(`[data-testid="${id}"]`);
          return { state: q('wl-unknown') ? 'unknown' : q('wl-dated') ? 'dated' : q('wl-failed') ? 'failed' : b.querySelector('.c-level .badge') ? 'none' : '?',
            badge: b.querySelector('.c-level .badge')?.textContent || '', text: b.textContent.replace(/\s+/g, ' '),
            link: (q('wl-unknown') || q('wl-dated'))?.querySelector('a')?.href || '', wide: document.documentElement.scrollWidth > innerWidth + 1 };
        });
      };
      for (key of Object.keys(RECS)) {
        const c = await card(NOENTRY);
        const want = WANT[key];
        const words = {
          none: c.badge && /未發布|None/.test(c.badge) && !/無法判定|cannot be|的資料中|In the data of/.test(c.text),
          dated: !c.badge && /的資料中，外交部未對此地發布旅遊警示；資料不是最新|In the data of .+, MOFA lists no travel warning .+ not the latest/.test(c.text) && /boca\.gov\.tw/.test(c.link),
          unknown: !c.badge && (key === 'future-2h' ? /晚於本裝置時鐘|later than this device/ : /無法判定此地的旅遊警示燈號.+不代表沒有警示|cannot be determined .+ does not mean there is none/).test(c.text) && /boca\.gov\.tw/.test(c.link),
        }[want];
        if (c.state !== want || !words || c.wide) bad.push({ lang, width, key, want, ...c, text: c.text.slice(0, 160) });
        out.push(`${key}=${c.state}`);
      }
      // a place MOFA does list keeps its level whatever the record says
      key = 'ok-missing';
      const l = await card(listed);
      if (l.state !== 'none' || !l.badge || /未發布|None/.test(l.badge)) bad.push({ lang, width, key: `listed ${listed}`, ...l, text: l.text.slice(0, 160) });
      assert(!errs.length, errs[0]);
      await ctx.close();
    }
    assert(!bad.length, JSON.stringify(bad));
    return `${NOENTRY}: ${[...new Set(out)].join(', ')}; listed ${listed} keeps its level`;
  });

  // #53: an English reader is told which text is a machine translation and which is the Chinese original shown because
  // the translation is missing or was held back by the fact check; the Chinese page carries neither tag.
  await check('#53 r3 news in English: AI translation tagged "Chinese original prevails"; a held-back item shows the Chinese text (lang=zh-Hant) tagged "Translation pending"; both link the Chinese original; no such tags in Chinese', async () => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pm = await ctx.newPage();
    const errs = [];
    pm.on('pageerror', (e) => errs.push(e.message));
    const day = (k) => new Date(Date.now() + 8 * 3600000 - k * 86400000).toISOString().slice(0, 10);
    const url = 'https://www.cdc.gov.tw/TravelEpidemic/Detail/G3PSay_dafdAwjsYNm3CCA?epidemicId=r3tr';
    const base = { has_full: false, area_zh: '', area_en: '', disease_zh: '麻疹', disease_en: 'Measles', url };
    const ok = { ...base, id: 'r3tr-ok', date: day(1), ai: true, countries: ['JP'], headline_zh: '日本-麻疹', headline_en: 'Japan – Measles', summary_zh: '日本今年累計報告90例。', summary_en: 'Japan has reported 90 cases this year.' };
    // held back at export (pipeline/factcheck.py): ai false and the English fields carry the Chinese text
    const held = { ...base, id: 'r3tr-held', date: day(2), ai: false, countries: ['KR'], headline_zh: '韓國-麻疹', headline_en: '韓國-麻疹', summary_zh: '韓國今年累計報告8例。', summary_en: '韓國今年累計報告8例。' };
    await pm.route('**/data/epidemics-recent.json*', (r) => jsonRoute({ generated_at: new Date().toISOString(), days: 60, since: day(60), details_dir: 'epidemics/', items: [ok, held] })(r));
    const read = async (lang) => {
      await pm.goto(new URL(`m.html?role=public&lang=${lang}#/news`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForSelector('[data-nid="r3tr-held"]', { timeout: 15000 });
      return pm.$$eval('[data-nid^="r3tr-"]', (ns) => ns.map((n) => ({
        id: n.dataset.nid, ai: n.querySelector('[data-testid="tr-ai"]')?.textContent || '', pending: n.querySelector('[data-testid="tr-pending"]')?.textContent || '',
        h: n.querySelector('h3').textContent, hLang: n.querySelector('h3').getAttribute('lang'), pLang: n.querySelector('h3 ~ p:last-of-type')?.getAttribute('lang') || null,
        link: n.querySelector('.n-foot a[href^="https://www.cdc.gov.tw/"]')?.textContent.trim() || '', wide: n.scrollWidth > n.clientWidth + 1,
      })));
    };
    const en = Object.fromEntries((await read('en')).map((x) => [x.id, x]));
    assert(en['r3tr-ok'].ai === 'AI translation · Chinese original prevails' && !en['r3tr-ok'].pending && en['r3tr-ok'].h === 'Japan – Measles' && en['r3tr-ok'].hLang === null, `en translated ${JSON.stringify(en['r3tr-ok'])}`);
    assert(en['r3tr-held'].pending === 'Translation pending · Chinese original shown' && !en['r3tr-held'].ai && en['r3tr-held'].h === '韓國-麻疹' && en['r3tr-held'].hLang === 'zh-Hant' && en['r3tr-held'].pLang === 'zh-Hant', `en held ${JSON.stringify(en['r3tr-held'])}`);
    assert(Object.values(en).every((x) => /Taiwan CDC original \(Chinese\)/.test(x.link) && !x.wide), `en links / width ${JSON.stringify(en)}`);
    const zh = await read('zh');
    assert(zh.length === 2 && zh.every((x) => !x.ai && !x.pending && x.hLang === null), `zh ${JSON.stringify(zh)}`);
    assert(!errs.length, errs[0]);
    await ctx.close();
    return 'en: translated item tagged, held item in Chinese with lang + "Translation pending", both link the Chinese original; zh: no tags';
  });

  // #53 r5: an AI overview held for a person's review (export: pending + held) is labelled apart from one that is
  // being regenerated (pending only), in the map panel and in the spotlight card, in both languages.
  await check('#53 r5 held AI overview: panel + spotlight say "awaiting review" (zh + en), a regenerating one still says "updating"', async () => {
    const out = {};
    for (const lang of ['zh', 'en']) {
      const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const pm = await ctx.newPage();
      const errs = [];
      pm.on('pageerror', (e) => errs.push(e.message));
      await pm.addInitScript(() => { try { localStorage.setItem('safetravel.spotlight.autoopen', 'off'); } catch (e) { /* ignore */ } });
      await pm.route('**/data/epidemics.json*', async (r) => {
        const res = await r.fetch();
        const doc = await res.json();
        doc.overviews = doc.overviews || {};
        doc.overviews.JP = { ...(doc.overviews.JP || {}), ai: false, pending: true, held: true, zh: 'AI 概況待人工確認（數字與疾管署公告不符），請以下方疾管署公告為準。', en: 'AI overview held for review (its figures do not match the CDC notices); rely on the CDC notices below.' };
        doc.overviews.TH = { ...(doc.overviews.TH || {}), ai: false, pending: true, zh: 'AI 概況更新中，請以下方疾管署公告為準。', en: 'AI overview being updated; rely on the CDC notices below.' };
        delete doc.overviews.TH.held;
        await r.fulfill({ response: res, json: doc });
      });
      await pm.goto(new URL(`?lang=${lang}`, BASE_URL).href, { waitUntil: 'load' });
      await pm.waitForFunction(() => window.__safetravel?.spotlight && window.__safetravel.openCountry, null, { timeout: 30000 });
      const chip = async (iso) => {
        await pm.evaluate((c) => window.__safetravel.openCountry(c), iso);
        await pm.waitForFunction(() => document.querySelector('[data-testid="ov-held-chip"], [data-testid="ov-pending-chip"]'), null, { timeout: 15000 });
        const r = await pm.evaluate(() => ({ held: document.querySelector('[data-testid="ov-held-chip"]')?.textContent || '', pending: document.querySelector('[data-testid="ov-pending-chip"]')?.textContent || '' }));
        await pm.evaluate(() => window.__safetravel.closePanel());
        return r;
      };
      const spot = async (iso) => {
        await pm.evaluate((c) => window.__safetravel.spotlight.next(c), iso);
        await pm.waitForFunction(() => document.querySelector('[data-testid="spot-ov-held"], [data-testid="spot-ov-pending"]'), null, { timeout: 15000 });
        return pm.evaluate(() => ({ held: document.querySelector('[data-testid="spot-ov-held"]')?.textContent || '', pending: document.querySelector('[data-testid="spot-ov-pending"]')?.textContent || '' }));
      };
      out[lang] = { jp: await chip('JP'), th: await chip('TH'), spotJp: await spot('JP'), spotTh: await spot('TH'), errs };
      await ctx.close();
    }
    const want = { zh: ['AI 概況待人工確認', 'AI 概況更新中', '待人工確認', '更新中'], en: ['AI overview awaiting review', 'AI overview updating', 'Awaiting review', 'Updating'] };
    for (const lang of ['zh', 'en']) {
      const o = out[lang];
      const [held, upd, sHeld, sUpd] = want[lang];
      assert(o.jp.held === held && !o.jp.pending && o.th.pending === upd && !o.th.held, `${lang} panel ${JSON.stringify([o.jp, o.th])}`);
      assert(o.spotJp.held === sHeld && !o.spotJp.pending && o.spotTh.pending === sUpd && !o.spotTh.held, `${lang} spotlight ${JSON.stringify([o.spotJp, o.spotTh])}`);
      assert(!o.errs.length, o.errs[0]);
    }
    return 'panel: held → "AI 概況待人工確認" / "AI overview awaiting review", regenerating → "更新中" / "updating"; spotlight likewise (zh + en, 390 px)';
  });

  // #62: a notice listed for nearly every place is a candidate in alerts.json global[] (scope not confirmed). Its rows
  // are the countries' own rows, yet it takes none of the board's three disease chips: it is the same for every flight.
  // The data is mocked without the declaration of 新冠併發重症 L1 (tests/global-declared.mjs), so this holds before and
  // after the export that applies it; the declared form (rows with global: true) takes no chip either.
  await check('#62 r3 board chips: a notice listed for 150+ places (unconfirmed candidate in alerts.json global[]) takes no disease chip; the same rows without that entry do', async () => {
    const onDisk = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const real = undeclaredAlerts(onDisk);
    const cand = (real.global || []).filter((g) => g.status === 'unconfirmed');
    assert(cand.length > 0 && Object.values(real.countries).every((c) => c.alerts.every((r) => !r.global)), 'fixture: expected an unconfirmed candidate and no global rows in the real data');
    const names = new Set(cand.map((g) => g.disease));
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 720 } });
    const read = async (alerts) => {
      const pb = await ctx.newPage();
      if (alerts) await pb.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(alerts) }));
      await pb.goto(new URL('arrivals.html?lang=zh', BASE_URL).href, { waitUntil: 'load' });
      await pb.waitForSelector('.arr-dz', { timeout: 20000 });
      const chips = await pb.$$eval('.arr-dz', (ns) => ns.map((n) => n.textContent.trim()));
      await pb.close();
      return chips;
    };
    const withCand = await read(real);
    assert(withCand.length > 0 && !withCand.some((c) => names.has(c)), `candidate shown as a chip: ${withCand.filter((c) => names.has(c)).length} of ${withCand.length}`);
    const without = await read({ ...real, global: [] });
    assert(without.some((c) => names.has(c)), 'without the global[] entry the same rows should get a chip');
    const declared = await read(declaredAlerts(onDisk));
    assert(declared.length > 0 && !declared.some((c) => names.has(c)), `declared worldwide notice shown as a chip: ${declared.filter((c) => names.has(c)).length}`);
    await ctx.close();
    return `${withCand.length} chips, none for ${[...names].join('、')}; ${without.filter((c) => names.has(c)).length} once the entry is removed`;
  });

  // #57 r4: the readable sources and licences list, and the help page's link to it, at phone widths in both languages
  await check('#57 r4 sources list: help links data/sources.html; the list shows every source, the downloads and the files, no script, fits 320 / 390 px (zh + en)', async () => {
    const src = JSON.parse(readFileSync(new URL('../web/data/sources.json', import.meta.url), 'utf8'));
    const out = [];
    for (const [w, h] of [[390, 844], [320, 640]]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, javaScriptEnabled: true });
      const ph = await ctx.newPage();
      await ph.goto(new URL('help.html', BASE_URL).href, { waitUntil: 'load' });
      const links = await ph.$$eval('a[data-sources-link]', (as) => as.map((a) => `${a.getAttribute('href')}|${a.textContent.trim()}`));
      assert(links.includes('data/sources.html|資料來源與授權清單') && links.includes('data/sources.html|Sources and licences'), `${w}: help links ${links}`);
      await ph.goto(new URL('data/sources.html', BASE_URL).href, { waitUntil: 'load' });
      const r = await ph.evaluate(() => ({
        scripts: document.scripts.length, h1: [...document.querySelectorAll('h1')].map((x) => x.textContent),
        sources: document.querySelectorAll('[data-source]').length, downloads: [...new Set([...document.querySelectorAll('[data-download]')].map((x) => x.dataset.download))],
        json: document.querySelector('[data-testid="sources-json"]')?.getAttribute('href'),
        scrollX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      }));
      await ctx.close();
      assert(r.scripts === 0 && r.h1.join('|') === '資料來源與授權清單|Sources and licences', `${w}: ${JSON.stringify(r)}`);
      assert(r.sources === Object.keys(src.sources).length * 2 && r.downloads.join() === 'trip-csv,poster-png,malaria-ics' && r.json === 'sources.json', `${w}: ${JSON.stringify(r)}`);
      assert(!r.scrollX, `${w}: the page scrolls sideways`);
      out.push(`${w}px ok`);
    }
    return `${out.join(', ')}; ${Object.keys(src.sources).length} sources, 3 downloads`;
  });

  // #62: 新冠併發重症 L1 registered as worldwide from the CDC level page (apply_to_unlisted). alerts.json is mocked with
  // the declaration applied (tests/global-declared.mjs), so this holds on the committed data and on re-exported data.
  // PS (not in CDC's country list) shows Level 1 with "Taiwan CDC's website lists this notice as worldwide; this place
  // is not in CDC's country-by-country list" on the map panel and on m.html (traveller and officer), never "no notice";
  // DE (listed) shows the attribution only (on m.html on the row's scope line). The board chips / spotlight still treat the row as background.
  await check('#62 worldwide notice: PS map panel + m.html (public, officer) show Level 1 with the unlisted note, DE the attribution only; zh/en, 320/390, dark/light, no overflow; still a background row', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const body = JSON.stringify(declaredAlerts(real));
    const shots = process.env.GLOBAL_SHOTS_DIR;
    const out = [];
    const UNL = { zh: /疾管署官網把這項建議列為「全球」；疾管署的逐國清單沒有列出此地。/, en: /Taiwan CDC’s website lists this notice as worldwide; this place is not in CDC’s country-by-country list\./ };
    const SRC = { zh: /疾管署官網列為全球/, en: /Listed as worldwide on Taiwan CDC’s website/ };
    const MSRC = { zh: /^全球（疾管署官網）/, en: /^Worldwide \(Taiwan CDC website\)/ }; // the quick-check card's short scope label
    const NONE = /疾管署未列出|目前沒有針對此地|lists no (travel health )?notice|no notice for this/i;
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        for (const theme of ['dark', 'light']) {
          const tag = `${width}/${lang}/${theme}`;
          const ctx = await page.context().browser().newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
          await ctx.addInitScript((th) => { try { localStorage.setItem('safetravel.theme', th); localStorage.setItem('safetravel.m.theme', th); } catch {} }, theme);
          await ctx.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body }));
          const ph = await ctx.newPage();
          ph.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
          // map panel
          const panel = {};
          for (const iso of ['PS', 'DE']) {
            await ph.goto(new URL(`?lang=${lang}&v=${iso}#/country/${iso}`, BASE_URL).href, { waitUntil: 'load' });
            await ph.waitForFunction(() => window.__safetravel, null, { timeout: 30000 });
            await ph.waitForSelector(`${PANEL} .adv-list`, { timeout: 15000 });
            panel[iso] = await ph.evaluate((P) => {
              const el = document.querySelector(P);
              const src = el.querySelector('[data-testid^="adv-src"]');
              return { text: el.innerText, src: src?.textContent || '', id: src?.dataset.testid || '', link: src?.querySelector('a')?.href || '',
                badge: el.querySelector('.adv-list .adv .badge, .adv-list .adv .adv-l1')?.textContent || '', theme: document.documentElement.dataset.theme,
                over: document.documentElement.scrollWidth > document.documentElement.clientWidth || [...el.querySelectorAll('.adv-src, .adv-src *')].some((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5) };
            }, PANEL);
            if (iso === 'PS') {
              // the board chips and the spotlight leave a worldwide row out, as before (state.js isBackgroundRow)
              panel.bg = await ph.evaluate(async () => {
                const S = await import('./js/state.js');
                const own = { disease: '新冠併發重症', level: 1, area_zh: '', area_en: '', iso_sub: '' };
                return S.alertsOf('PS').every(S.isBackgroundRow) && S.alertsOf('DE').filter((r) => r.global).every(S.isBackgroundRow)
                  && !S.alertsOf('DE').filter((r) => !r.global).some(S.isBackgroundRow)
                  // next to a confirmed worldwide notice, a row the export did not mark is the place's own notice: one
                  // re-issued for a single country (another day), or a local one for an area (even of the same day)
                  && !S.isBackgroundRow({ ...own, effective: '2026-12-21' })
                  && !S.isBackgroundRow({ ...own, effective: '2023-11-01', area_zh: '廣東省', iso_sub: 'CN-GD' });
              });
            }
          }
          // m.html, traveller and officer
          const m = {};
          for (const role of ['public', 'officer']) {
            for (const iso of ['PS', 'DE']) {
              await ph.goto(new URL(`m.html?role=${role}&lang=${lang}&v=${role}${iso}#/c/${iso}`, BASE_URL).href, { waitUntil: 'load' });
              await ph.waitForSelector('[data-testid="country-card"] .c-list', { timeout: 15000 });
              m[role + iso] = await ph.evaluate(() => {
                const el = document.querySelector('[data-testid="country-card"]');
                const src = el.querySelector('[data-testid^="m-src"]');
                return { text: el.innerText, src: src?.textContent || '', id: src?.dataset.testid || '', link: src?.querySelector('a')?.href || '',
                  areas: [...el.querySelectorAll('.c-list .d-area')].map((x) => x.textContent),
                  theme: document.documentElement.dataset.theme, over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
              });
              if (shots && iso === 'PS' && role === 'public' && width === 390 && theme === 'dark') {
                await ph.locator('[data-testid="country-card"] .c-block').first().screenshot({ path: path.join(shots, `ps-m-card-${lang}-390.png`) });
              }
            }
          }
          await ctx.close();
          const ps = panel.PS;
          assert(ps.id === 'adv-src-unlisted' && UNL[lang].test(ps.src) && ps.link === CDC_LEVELS_URL, `${tag} panel PS: ${ps.id} ${ps.src} ${ps.link}`);
          assert(/1|第一級/.test(ps.badge) && !NONE.test(ps.text), `${tag} panel PS: badge ${ps.badge}; ${ps.text.slice(0, 200)}`);
          assert(panel.DE.id === 'adv-src' && SRC[lang].test(panel.DE.src) && !UNL[lang].test(panel.DE.text), `${tag} panel DE: ${panel.DE.id} ${panel.DE.src}`);
          assert(panel.bg === true, `${tag}: isBackgroundRow`);
          assert(ps.theme === theme && !ps.over && !panel.DE.over, `${tag} panel: theme ${ps.theme}, overflow ${ps.over}/${panel.DE.over}`);
          for (const role of ['public', 'officer']) {
            const a = m[role + 'PS'];
            const d = m[role + 'DE'];
            assert(a.id === 'm-src-unlisted' && UNL[lang].test(a.src) && a.link === CDC_LEVELS_URL, `${tag} m ${role} PS: ${a.id} ${a.src}`);
            assert(!NONE.test(a.text), `${tag} m ${role} PS reads "none": ${a.text.slice(0, 200)}`);
            // a listed place: one short scope label ("全球（疾管署官網）") in place of "全境", no separate note
            assert(!d.id && d.areas.some((x) => MSRC[lang].test(x)) && !UNL[lang].test(d.text), `${tag} m ${role} DE: ${d.id} ${JSON.stringify(d.areas)}`);
            assert(a.theme === theme && !a.over && !d.over, `${tag} m ${role}: theme ${a.theme}, overflow ${a.over}/${d.over}`);
          }
          out.push(tag);
        }
      }
    }
    return out.join(' ');
  });

  // #62 round 4: CDC lifted the worldwide notice and issued a new Level 1 notice of the same disease for JP / TH / US
  // only. The declaration covers the checked 2023-11-01 version, so it is stale (alerts.json mocked as the export
  // writes it, tests/global-declared.mjs staleLiftedAlerts): JP shows an ordinary Level 1 row without the worldwide
  // label, PS (never in CDC's list) shows the usual "CDC lists no notice" wording again.
  await check('#62 r4 stale declaration (worldwide notice lifted, new L1 for 3 countries): JP ordinary L1 row without the worldwide label, PS no advisory; map panel + m.html public/officer, zh/en, 320/390', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const body = JSON.stringify(staleLiftedAlerts(real));
    const NONE = { zh: /疾管署未列出此地的旅遊疫情建議/, en: /Taiwan CDC (does not list a|listed no) travel health notice for this destination/ };
    const WORLD = /全球|Worldwide|worldwide|適用所有國家|all countries/;
    const DIS = { zh: /新冠併發重症/, en: /COVID-19/ };
    const out = [];
    assert(REISSUED.includes('JP'), 'mock');
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        const tag = `${width}/${lang}`;
        const ctx = await page.context().browser().newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
        await ctx.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body }));
        const ph = await ctx.newPage();
        ph.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
        const panel = {};
        for (const iso of ['JP', 'PS']) {
          await ph.goto(new URL(`?lang=${lang}&v=r4${iso}#/country/${iso}`, BASE_URL).href, { waitUntil: 'load' });
          await ph.waitForFunction(() => window.__safetravel, null, { timeout: 30000 });
          await ph.waitForFunction(([P, iso]) => {
            const el = document.querySelector(P);
            return el && (iso === 'JP' ? el.querySelector('.adv-list') : /疾管署未列出此地|travel health notice for this destination/.test(el.innerText));
          }, [PANEL, iso], { timeout: 15000 });
          panel[iso] = await ph.evaluate((P) => {
            const el = document.querySelector(P);
            return { text: el.innerText, src: !!el.querySelector('[data-testid^="adv-src"]'), advs: el.querySelectorAll('.adv-list .adv').length,
              badge: el.querySelector('.adv-list .adv .badge, .adv-list .adv .adv-l1')?.textContent || '',
              over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
          }, PANEL);
          if (iso === 'JP') {
            panel.bg = await ph.evaluate(async () => {
              const S = await import('./js/state.js');
              return S.alertsOf('JP').some((r) => r.global === true || r.unlisted === true) || S.alertsOf('PS').length > 0;
            });
          }
        }
        const m = {};
        for (const role of ['public', 'officer']) {
          for (const iso of ['JP', 'PS']) {
            await ph.goto(new URL(`m.html?role=${role}&lang=${lang}&v=r4${role}${iso}#/c/${iso}`, BASE_URL).href, { waitUntil: 'load' });
            await ph.waitForFunction((iso) => {
              const el = document.querySelector('[data-testid="country-card"]');
              return el && (iso === 'JP' ? el.querySelector('.c-list') : /疾管署未列出此地|travel health notice for this destination/.test(el.innerText));
            }, iso, { timeout: 15000 });
            m[role + iso] = await ph.evaluate(() => {
              const el = document.querySelector('[data-testid="country-card"]');
              // the Taiwan CDC block only: the card's news list below may mention 全球 in a headline of the day
              return { text: (el.querySelector('.c-block') || el).innerText, src: !!el.querySelector('[data-testid^="m-src"]'),
                areas: [...el.querySelectorAll('.c-list .d-area')].map((x) => x.textContent),
                over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
            });
          }
        }
        await ctx.close();
        const jp = panel.JP;
        assert(jp.advs >= 1 && /1|第一級/.test(jp.badge) && DIS[lang].test(jp.text), `${tag} panel JP: ${jp.advs} ${jp.badge} ${jp.text.slice(0, 160)}`);
        assert(!jp.src && !WORLD.test(jp.text), `${tag} panel JP still worldwide: ${jp.text.slice(0, 200)}`);
        assert(NONE[lang].test(panel.PS.text) && !panel.PS.src, `${tag} panel PS: ${panel.PS.text.slice(0, 200)}`);
        assert(panel.bg === false, `${tag}: a global / unlisted row is still in the data`);
        assert(!jp.over && !panel.PS.over, `${tag} panel overflow`);
        for (const role of ['public', 'officer']) {
          const a = m[role + 'JP'];
          const b = m[role + 'PS'];
          assert(!a.src && DIS[lang].test(a.text) && a.areas.length && !a.areas.some((x) => WORLD.test(x)) && !WORLD.test(a.text),
            `${tag} m ${role} JP: ${JSON.stringify(a.areas)} ${a.text.slice(0, 200)}`);
          assert(NONE[lang].test(b.text) && !b.src && !WORLD.test(b.text), `${tag} m ${role} PS: ${b.text.slice(0, 200)}`);
          assert(!a.over && !b.over, `${tag} m ${role} overflow`);
        }
        out.push(tag);
      }
    }
    return out.join(' ');
  });

  // #62 round 6: a local CDC notice listed with an area CODE but no area NAME (tests/global-declared.mjs codeOnlyAlerts):
  // KH 登革熱 L3 only for KH-12 (national row L2), CN 新冠併發重症 L1 for CN-GD on the worldwide notice's day. The map panel
  // and m.html show it as an unnamed area with its code, never as nationwide or worldwide; it takes the board chip.
  await check('#62 r6 code-only local notice: "unnamed area KH-12" (not nationwide) in map panel + m.html public/officer, CN-GD not worldwide; zh/en, 320/390', async () => {
    const real = JSON.parse(readFileSync(new URL('../web/data/alerts.json', import.meta.url), 'utf8'));
    const body = JSON.stringify(codeOnlyAlerts(real));
    const UN = { zh: /未具名地區/, en: /Unnamed area/ };
    const WHOLE = { zh: /全境/, en: /Nationwide/ };
    const out = [];
    for (const width of [320, 390]) {
      for (const lang of ['zh', 'en']) {
        const tag = `${width}/${lang}`;
        const ctx = await page.context().browser().newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
        await ctx.route('**/data/alerts.json*', (r) => r.fulfill({ contentType: 'application/json', body }));
        const ph = await ctx.newPage();
        ph.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
        await ph.goto(new URL(`?lang=${lang}&v=r6KH#/country/KH`, BASE_URL).href, { waitUntil: 'load' });
        await ph.waitForFunction(() => window.__safetravel, null, { timeout: 30000 });
        await ph.waitForFunction((P) => document.querySelector(P)?.querySelector('.adv-list'), PANEL, { timeout: 15000 });
        const panel = await ph.evaluate(async (P) => {
          const el = document.querySelector(P);
          const first = el.querySelector('.adv-list .adv');
          const S = await import('./js/state.js');
          const g3 = S.groupAlerts('KH').find((g) => g.level === 3);
          const cn = S.groupAlerts('CN').find((g) => g.disease === '新冠併發重症');
          const cnRow = S.alertsOf('CN').find((r) => r.iso_sub === 'CN-GD');
          return { first: first?.innerText || '', badge: first?.querySelector('.badge')?.textContent || '',
            g3: g3 && { national: g3.national, areas: g3.areas.length }, cn: cn && { national: cn.national, areas: cn.areas.length },
            bg: S.isBackgroundRow(cnRow), over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
        }, PANEL);
        const m = {};
        for (const role of ['public', 'officer']) {
          await ph.goto(new URL(`m.html?role=${role}&lang=${lang}&v=r6${role}#/c/KH`, BASE_URL).href, { waitUntil: 'load' });
          await ph.waitForFunction(() => document.querySelector('[data-testid="country-card"] .c-list'), null, { timeout: 15000 });
          m[role] = await ph.evaluate(() => {
            const el = document.querySelector('[data-testid="country-card"]');
            const li = el.querySelector('.c-list li');
            return { first: li?.innerText || '', area: li?.querySelector('.d-area')?.textContent || '',
              partial: !!el.querySelector('[data-testid="cdc-partial"]'),
              over: document.documentElement.scrollWidth > document.documentElement.clientWidth };
          });
        }
        await ctx.close();
        assert(/3|第三級/.test(panel.badge) && UN[lang].test(panel.first) && /KH-12/.test(panel.first) && !WHOLE[lang].test(panel.first),
          `${tag} panel KH first group: ${panel.badge} ${panel.first.slice(0, 200)}`);
        assert(panel.g3 && panel.g3.national === false && panel.g3.areas === 1, `${tag} groupAlerts KH L3: ${JSON.stringify(panel.g3)}`);
        assert(panel.cn && panel.cn.national === true && panel.cn.areas === 1 && panel.bg === false, `${tag} CN: ${JSON.stringify(panel)}`);
        assert(!panel.over, `${tag} panel overflow`);
        for (const role of ['public', 'officer']) {
          const a = m[role];
          assert(UN[lang].test(a.area) && /KH-12/.test(a.area) && !WHOLE[lang].test(a.area) && a.partial,
            `${tag} m ${role} KH: ${JSON.stringify(a)}`);
          assert(!a.over, `${tag} m ${role} overflow`);
        }
        out.push(tag);
      }
    }
    return out.join(' ');
  });

  record('no console errors (incl. weather overlay)', consoleErrors.length === 0,
    consoleErrors.length === 0 ? '' : `${consoleErrors.length} error(s)`);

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
  console.error(`\nsmoke test crashed: ${err.stack || err.message}`);
  process.exitCode = 1;
});
