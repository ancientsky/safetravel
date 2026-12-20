// Pages with JavaScript turned off (#60): every main page's <noscript> shows the basic warnings and the data date in
// place (data/static-brief.html in a frame, covering the empty page skeleton through noscript.css) and links the
// generated data/static.html, at phone and desktop widths, under each page's CSP, with a screen-reader-sensible
// structure (one h1, h2 sections, lang on the English parts, a titled frame). A reused CDC snapshot (#56) is marked on
// both generated pages: the brief is rebuilt from a copy of web/data whose meta.json says the latest update failed.
//   node tests/nojs-smoke.mjs http://localhost:8080/
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declaredAlerts, CDC_LEVELS_URL } from './global-declared.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const b = await chromium.launch();
const base = (process.argv[2] || 'http://localhost:8080/').replace(/[^/]*$/, '');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const PAGES = ['', 'trip.html', 'arrivals.html', 'm.html', 'malaria.html', 'slide.html'];

// a degraded copy of the generated pages (published.py on a copy of web/data; the real files are not touched)
// #60 r4 variants: 'empty' (the reused snapshot has no countries), 'nol3' (no level 3 in the reused data), 'missing'
// (no alerts.json and no warnings.json at all)
function degradedPages(variant = '') {
  const d = mkdtempSync(join(tmpdir(), 'st-nojs-'));
  for (const f of ['meta.json', 'alerts.json', 'warnings.json']) copyFileSync(join(ROOT, 'web/data', f), join(d, f));
  if (variant === 'empty' || variant === 'nol3') {
    const al = JSON.parse(readFileSync(join(d, 'alerts.json'), 'utf8'));
    al.countries = variant === 'empty' ? {} : Object.fromEntries(Object.entries(al.countries).filter(([, c]) => c.max_level !== 3));
    al.country_count = Object.keys(al.countries).length;
    writeFileSync(join(d, 'alerts.json'), JSON.stringify(al));
  }
  if (variant === 'missing') { rmSync(join(d, 'alerts.json')); rmSync(join(d, 'warnings.json')); }
  const meta = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8'));
  const a = meta.sources.alerts;
  Object.assign(a, { ok: false, error: 'download_failed', reason: 'download failed: HTTP 503', degraded: true,
    fetched_at: '2026-12-18T21:17:00+08:00', attempted_at: meta.generated_at });
  meta.degraded = ['alerts'];
  writeFileSync(join(d, 'meta.json'), JSON.stringify(meta));
  const py = 'import sys; from pathlib import Path; from pipeline import published as P; d = Path(sys.argv[1]);'
    + '(d / "b.html").write_text(P.build_brief(d), encoding="utf-8"); (d / "s.html").write_text(P.build_static(d), encoding="utf-8")';
  execFileSync('python3', ['-c', py, d], { cwd: ROOT });
  const out = { brief: readFileSync(join(d, 'b.html'), 'utf8'), static: readFileSync(join(d, 's.html'), 'utf8') };
  rmSync(d, { recursive: true, force: true });
  return out;
}

for (const vp of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  const ctx = await b.newContext({ javaScriptEnabled: false, viewport: vp, isMobile: vp.width < 500, hasTouch: vp.width < 500 });
  const pg = await ctx.newPage();
  const csp = []; pg.on('console', m => { if (/Content Security Policy|Refused/.test(m.text())) csp.push(m.text()); });
  for (const p of PAGES) {
    await pg.goto(base + p);
    const name = `${vp.width}px ${p || 'index'}`;
    // with JS off, noscript content is rendered
    const vis = await pg.locator('a[href="data/static.html"]').first().isVisible().catch(() => false);
    ok(vis, `${name}: noscript link to data/static.html visible`);
    const frame = pg.locator('iframe.noscript-brief');
    const box = await frame.boundingBox().catch(() => null);
    ok(!!box && box.y < vp.height - 120 && box.x >= 0 && box.x + box.width <= vp.width + 1, `${name}: basic warnings frame in the first screen (${JSON.stringify(box)})`);
    ok(/警示|warnings/.test((await frame.getAttribute('title').catch(() => '')) || ''), `${name}: frame has a title for screen readers`);
    const fr = pg.frameLocator('iframe.noscript-brief');
    ok(await fr.locator('[data-testid=brief-date]').isVisible().catch(() => false), `${name}: data date visible without JavaScript`);
    ok((await fr.locator('h2').count().catch(() => 0)) >= 2 && /第三級|level 3/.test(await fr.locator('h2').first().textContent().catch(() => '')),
      `${name}: basic warnings (CDC level 3 heading) readable without JavaScript`);
    ok(await fr.locator('a[href^="https://www.cdc.gov.tw/"]').count() > 0, `${name}: official CDC link in the frame`);
    const sw = await pg.evaluate(() => document.documentElement.scrollWidth);
    ok(sw <= vp.width + 1, `${name}: no horizontal scroll (${sw})`);
  }
  await pg.goto(base + 'data/static.html');
  ok(await pg.locator('[data-testid=static-date]').first().isVisible(), `${vp.width}px static: data date visible`);
  ok(await pg.locator('[data-testid=static-cdc-time]').first().isVisible(), `${vp.width}px static: CDC download time visible`);
  ok((await pg.locator('main[data-testid=static-zh] li').count()) > 30, `${vp.width}px static: lists`);
  ok(await pg.locator('main[lang="zh-Hant"] h1').count() === 1 && await pg.locator('main[lang="en"] h1').count() === 1
    && await pg.locator('main h2').count() >= 6, `${vp.width}px static: headings and lang per language block`);
  const sw = await pg.evaluate(() => document.documentElement.scrollWidth); // Playwright's evaluate runs even with page JS off
  ok(sw <= vp.width + 1, `${vp.width}px static: no horizontal scroll (${sw})`);
  const bg = await pg.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(bg !== 'rgba(0, 0, 0, 0)', `${vp.width}px static: site CSS applied (${bg})`);
  await pg.goto(base + 'data/static-brief.html');
  ok(await pg.locator('h1').count() === 1 && await pg.locator('[lang="en"]').count() > 3 && await pg.locator('base[target=_top]').count() === 1,
    `${vp.width}px brief: one h1, English parts marked lang=en, links open in the whole window`);
  ok(csp.length === 0, `${vp.width}px no CSP violations ${csp.join(' | ')}`);
  await ctx.close();
}

// #56: reused CDC snapshot marked on the pages without JavaScript (zh and en in one page)
const deg = degradedPages();
for (const vp of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
  const ctx = await b.newContext({ javaScriptEnabled: false, viewport: vp, isMobile: true, hasTouch: true });
  const pg = await ctx.newPage();
  await pg.route('**/data/static-brief.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: deg.brief }));
  await pg.route('**/data/static.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: deg.static }));
  await pg.goto(base + 'm.html');
  const fr = pg.frameLocator('iframe.noscript-brief');
  const note = fr.locator('[data-testid=brief-degraded]');
  const txt = (await note.textContent().catch(() => '')) || '';
  ok(await note.isVisible().catch(() => false) && txt.includes('沿用 12/18 21:17 的資料（最近一次更新失敗）') && txt.includes('showing data from 12/18 21:17'),
    `${vp.width}px degraded: noscript frame says the CDC data is reused (zh + en): ${txt.trim().slice(0, 90)}`);
  ok(await note.getAttribute('role') === 'status', `${vp.width}px degraded: the mark is a status for screen readers`);
  await pg.goto(base + 'data/static.html');
  ok(await pg.locator('main[lang="zh-Hant"] [data-testid=static-degraded]').isVisible() && await pg.locator('main[lang="en"] [data-testid=static-degraded]').isVisible(),
    `${vp.width}px degraded: static.html marks it in both languages`);
  await ctx.close();
}

// #60 r4: missing data, or an empty / partial snapshot reused after a failed update, never reads "none" / 0 without
// JavaScript: "cannot be determined" with the official link, or a "none" dated with the time of the kept data
const NONE = /目前沒有|None at present/;
for (const variant of ['empty', 'nol3', 'missing']) {
  const pages = degradedPages(variant);
  for (const vp of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
    const ctx = await b.newContext({ javaScriptEnabled: false, viewport: vp, isMobile: true, hasTouch: true });
    const pg = await ctx.newPage();
    await pg.route('**/data/static-brief.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: pages.brief }));
    await pg.route('**/data/static.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: pages.static }));
    for (const p of ['m.html', 'data/static.html']) {
      await pg.goto(base + p);
      const root = p === 'm.html' ? pg.frameLocator('iframe.noscript-brief') : pg;
      const text = (await root.locator('body').textContent().catch(() => '')) || '';
      const name = `${vp.width}px #60 r4 ${variant} ${p === 'm.html' ? 'noscript brief' : 'static.html'}`;
      ok(!NONE.test(text), `${name}: no plain "none"`);
      if (variant === 'nol3') {
        ok(/12\/18 21:17 的資料中沒有/.test(text) && /None in the data of 12\/18 21:17/.test(text), `${name}: level 3 "none" dated with the kept data (zh + en)`);
      } else {
        const unk = root.locator('[data-unknown="cdc"]').first();
        ok(await unk.isVisible().catch(() => false) && /無法判定/.test(text) && /Cannot be determined/.test(text), `${name}: CDC "cannot be determined" visible (zh + en)`);
        ok(await root.locator('[data-unknown="cdc"] a[href^="https://www.cdc.gov.tw/"]').count() > 0, `${name}: official CDC link next to it`);
        ok(!/（0）|\(0\)/.test(text.split(/外交部|MOFA/)[0]), `${name}: no CDC count of 0`);
      }
      if (variant === 'missing') ok(await root.locator('[data-unknown="mofa"] a[href^="https://www.boca.gov.tw/"]').count() > 0, `${name}: MOFA "cannot be determined" + official link`);
      const sw = await (p === 'm.html' ? pg.evaluate(() => document.documentElement.scrollWidth) : pg.evaluate(() => document.documentElement.scrollWidth));
      ok(sw <= vp.width + 1, `${name}: no horizontal scroll (${sw})`);
    }
    await ctx.close();
  }
}
// #41 r5 / #60: a download record that does not positively confirm a successful download, or whose times are later
// than the build time, never vouches for "none" on the pages built without JavaScript. The pages are rebuilt from a
// copy of web/data with a fixed build time and a synthetic record (the data on disk only supplies the rows).
function r5Pages(patch, mode) {
  const d = mkdtempSync(join(tmpdir(), 'st-nojs-r5-'));
  for (const f of ['meta.json', 'alerts.json', 'warnings.json']) copyFileSync(join(ROOT, 'web/data', f), join(d, f));
  const al = JSON.parse(readFileSync(join(d, 'alerts.json'), 'utf8'));
  al.countries = mode === 'empty' ? {} : Object.fromEntries(Object.entries(al.countries).filter(([, c]) => c.max_level !== 3));
  al.country_count = Object.keys(al.countries).length;
  delete al.source;
  writeFileSync(join(d, 'alerts.json'), JSON.stringify(al));
  const meta = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8'));
  meta.generated_at = '2026-12-20T12:00:00+08:00';
  meta.degraded = [];
  meta.sources.alerts = { url: 'x', rows: 1, fetched_at: '2026-12-20T11:00:00+08:00', attempted_at: '2026-12-20T10:59:56+08:00', ok: true, degraded: false };
  patch(meta.sources.alerts);
  writeFileSync(join(d, 'meta.json'), JSON.stringify(meta));
  execFileSync('python3', ['-c', 'import sys; from pathlib import Path; from pipeline import published as P; d = Path(sys.argv[1]);'
    + '(d / "b.html").write_text(P.build_brief(d), encoding="utf-8"); (d / "s.html").write_text(P.build_static(d), encoding="utf-8")', d], { cwd: ROOT });
  const out = { brief: readFileSync(join(d, 'b.html'), 'utf8'), static: readFileSync(join(d, 's.html'), 'utf8') };
  rmSync(d, { recursive: true, force: true });
  return out;
}
const R5 = [
  // #41 r6: a record that does not show any successful download dates nothing: "cannot be determined"
  ['ok missing', (r) => { delete r.ok; }, 'unknown'],
  ['ok "true"', (r) => { r.ok = 'true'; }, 'unknown'],
  ['ok null', (r) => { r.ok = null; }, 'unknown'],
  ['fetched_at +2 h after the build', (r) => { r.fetched_at = '2026-12-20T14:00:00+08:00'; r.attempted_at = '2026-12-20T14:00:00+08:00'; }, 'unknown'],
  ['attempted_at +3 days after the build', (r) => { r.attempted_at = '2026-12-23T12:00:00+08:00'; }, 'unknown'],
  ['degraded "false"', (r) => { r.degraded = 'false'; }, 'unknown'],
  ['ok false, last success 1 h before the build (control)', (r) => { r.ok = false; r.degraded = true; }, 'dated'],
  ['fetched_at a date only', (r) => { r.fetched_at = '2026-12-20'; }, 'unknown'],
];
for (const [label, patch, partial] of R5) {
  for (const mode of ['empty', 'nol3']) {
    const pages = r5Pages(patch, mode);
    const vp = { width: 390, height: 844 };
    const ctx = await b.newContext({ javaScriptEnabled: false, viewport: vp, isMobile: true, hasTouch: true });
    const pg = await ctx.newPage();
    await pg.route('**/data/static-brief.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: pages.brief }));
    await pg.route('**/data/static.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: pages.static }));
    for (const p of ['m.html', 'data/static.html']) {
      await pg.goto(base + p);
      const root = p === 'm.html' ? pg.frameLocator('iframe.noscript-brief') : pg;
      const text = (await root.locator('body').textContent().catch(() => '')) || '';
      const name = `390px #41 r5 ${label}, ${mode} ${p === 'm.html' ? 'noscript brief' : 'static.html'}`;
      const none = await root.locator('[data-none="cdc"]').count();
      const want = mode === 'empty' ? 'unknown' : partial;
      if (want === 'unknown') {
        ok(!NONE.test(text) && !none && await root.locator('[data-unknown="cdc"]').first().isVisible().catch(() => false) && /無法判定/.test(text) && /Cannot be determined/.test(text),
          `${name}: no "none", CDC "cannot be determined" (zh + en)`);
      } else {
        ok(!NONE.test(text) && !none && /12\/20 11:00 的資料中沒有/.test(text) && /None in the data of 12\/20 11:00/.test(text), `${name}: no plain "none", dated with the record's time (zh + en)`);
      }
      ok(!/12\/20 14:00 的資料中沒有|None in the data of 12\/20 14:00/.test(text), `${name}: never dated with a time after the build`);
    }
    await ctx.close();
  }
}
{ // control: the confirmed record with an empty list is a real "none"
  const pages = r5Pages(() => {}, 'empty');
  ok(/data-none="cdc"/.test(pages.brief) && /data-none="cdc"/.test(pages.static) && /目前沒有/.test(pages.static), '#41 r5 control: a confirmed record with an empty list says "none" on both pages');
}
// #62: static.html built (published.py, on a copy of web/data) from alerts.json with 新冠併發重症 L1 registered as worldwide
// (apply_to_unlisted), so this holds on the committed data and on re-exported data: a "Worldwide" item attributed to
// Taiwan CDC's website with a link to its source page, and the places CDC's country list leaves out (e.g. Palestine)
// named in both languages. The page is light-only (color-scheme light).
{
  const d = mkdtempSync(join(tmpdir(), 'st-nojs-g-'));
  for (const f of ['meta.json', 'warnings.json']) copyFileSync(join(ROOT, 'web/data', f), join(d, f));
  writeFileSync(join(d, 'alerts.json'), JSON.stringify(declaredAlerts(JSON.parse(readFileSync(join(ROOT, 'web/data/alerts.json'), 'utf8')))));
  execFileSync('python3', ['-c', 'import sys; from pathlib import Path; from pipeline import published as P; d = Path(sys.argv[1]);'
    + '(d / "s.html").write_text(P.build_static(d), encoding="utf-8")', d], { cwd: ROOT });
  const html = readFileSync(join(d, 's.html'), 'utf8');
  rmSync(d, { recursive: true, force: true });
  for (const vp of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
    const ctx = await b.newContext({ javaScriptEnabled: false, viewport: vp, isMobile: true, hasTouch: true });
    const pg = await ctx.newPage();
    await pg.route('**/data/static.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await pg.goto(base + 'data/static.html');
    const name = `${vp.width}px #62 static.html worldwide notice`;
    const items = pg.locator('[data-testid="static-global"]');
    const zh = (await pg.locator('[data-testid="static-zh"] [data-testid="static-global"]').textContent().catch(() => '')) || '';
    const en = (await pg.locator('[data-testid="static-en"] [data-testid="static-global"]').textContent().catch(() => '')) || '';
    ok(await items.count() === 2, `${name}: one item per language (${await items.count()})`);
    ok(/新冠併發重症：第1級（疾管署官網列為全球）/.test(zh) && /疾管署的逐國清單沒有列出以下地方/.test(zh) && /巴勒斯坦地區/.test(zh), `${name}: zh wording + unlisted places`);
    ok(/level 1 \(listed as worldwide on Taiwan CDC’s website\)/.test(en) && /not include these places/.test(en) && /Palestinian Territories/.test(en), `${name}: en wording + unlisted places`);
    ok(await pg.locator(`[data-testid="static-global"] a[href="${CDC_LEVELS_URL}"]`).count() === 2, `${name}: links the CDC level page`);
    const sw = await pg.evaluate(() => document.documentElement.scrollWidth);
    ok(sw <= vp.width + 1, `${name}: no horizontal scroll (${sw})`);
    await ctx.close();
  }
}
await b.close();
console.log(`nojs smoke: ${fails ? `FAILED ${fails}` : 'all passed'}`);
process.exit(fails ? 1 : 0);
