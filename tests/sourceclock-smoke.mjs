// #56 source clocks on every screen: a synthetic meta.json (routed; the real files are not touched) says the latest
// Taiwan CDC update failed and an older snapshot is reused, has never succeeded, or is current. Each page must show the
// reused / unknown state with the time of the last *successful* download — never the publish time (generated_at) —
// in zh-Hant and en, at phone widths.
//   node tests/sourceclock-smoke.mjs http://localhost:8080/
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const base = (process.argv[2] || 'http://localhost:8080/').replace(/[^/]*$/, '');
const real = JSON.parse(readFileSync(new URL('../web/data/meta.json', import.meta.url), 'utf8'));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const GEN = new Date(Date.now() - 5 * 60_000).toISOString().replace('Z', '+00:00'); // just published
const OLD = '2026-12-18T21:17:00+08:00'; // last successful download: shown as 12/18 21:17
const src = (s, o) => ({ ...s, ...o });
const failedSrc = (s) => src(s, { fetched_at: OLD, attempted_at: GEN, ok: false, error: 'download_failed', reason: 'download failed: HTTP 503', degraded: true });
const META = {
  degraded: { ...real, generated_at: GEN, degraded: ['alerts', 'epidemics'], sources: { ...real.sources, alerts: failedSrc(real.sources.alerts), epidemics: failedSrc(real.sources.epidemics) } },
  never: { ...real, generated_at: GEN, degraded: ['alerts', 'epidemics'], sources: { ...real.sources,
    alerts: src(real.sources.alerts, { fetched_at: null, attempted_at: GEN, ok: false, error: 'download_failed', reason: 'x', degraded: true }),
    epidemics: src(real.sources.epidemics, { fetched_at: null, attempted_at: GEN, ok: false, error: 'download_failed', reason: 'x', degraded: true }) } },
  ok: { ...real, generated_at: GEN, degraded: [], sources: { ...real.sources,
    alerts: src(real.sources.alerts, { fetched_at: GEN, attempted_at: GEN, ok: true, degraded: false, error: undefined, reason: undefined }),
    epidemics: src(real.sources.epidemics, { fetched_at: GEN, attempted_at: GEN, ok: true, degraded: false, error: undefined, reason: undefined }) } },
};
const genHm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(GEN));

const b = await chromium.launch();
async function open(path, meta, vp, own = null, empty = false) {
  const ctx = await b.newContext({ viewport: vp, isMobile: vp.width < 500, hasTouch: vp.width < 500, timezoneId: 'Asia/Taipei' });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  await pg.route('**/data/meta.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(meta) }));
  // #46 r7: a download record vouches only for a file published at or after the download it records, so the
  // alerts.json served next to the synthetic meta.json is "published" now and carries no record of its own (the pages
  // would otherwise fall back to the record of the file on disk)
  await pg.route('**/data/alerts.json*', async (r) => {
    const res = await r.fetch();
    const a = await res.json();
    delete a.source;
    if (own) a.source = own; // #56 r9: the file's own record
    if (empty) { a.countries = {}; a.country_count = 0; }
    a.generated_at = new Date().toISOString().replace(/\.\d+Z$/, '+00:00');
    await r.fulfill({ response: res, json: a });
  });
  await pg.goto(base + path, { waitUntil: 'load' });
  return { pg, ctx, errs };
}
const stampText = async (pg, sel = '[data-cdc-stamp]') => {
  await pg.waitForFunction((s) => document.querySelector(s)?.dataset.state, sel, { timeout: 15000 });
  return pg.$eval(sel, (n) => ({ text: n.textContent.trim(), state: n.dataset.state, role: n.getAttribute('role'), vis: !!(n.offsetWidth || n.offsetHeight) }));
};

for (const vp of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
  for (const lang of ['zh', 'en']) {
    const q = lang === 'en' ? '?lang=en' : '?lang=zh';
    const want = lang === 'en' ? 'Showing Taiwan CDC data from 12/18 21:17 (the latest update failed)' : '沿用 12/18 21:17 的疾管署資料（最近一次更新失敗）';
    // m.html footer
    let { pg, ctx, errs } = await open(`m.html${q}&role=public`, META.degraded, vp);
    let s = await stampText(pg);
    ok(s.state === 'degraded' && s.text === want && s.role === 'status' && s.vis, `${vp.width}px ${lang} m.html: ${s.text}`);
    ok(!s.text.includes(genHm), `${vp.width}px ${lang} m.html: not the publish time ${genHm}`);
    ok(!errs.length, `${vp.width}px ${lang} m.html: no page error ${errs[0] || ''}`);
    await ctx.close();
    // arrivals board header (origin levels come from CDC)
    ({ pg, ctx, errs } = await open(`arrivals.html${q}`, META.degraded, vp));
    s = await stampText(pg);
    ok(s.state === 'degraded' && s.text === want && s.vis, `${vp.width}px ${lang} board: ${s.text}`);
    const sw = await pg.evaluate(() => document.documentElement.scrollWidth);
    ok(sw <= vp.width + 1, `${vp.width}px ${lang} board: header still fits (${sw})`);
    await ctx.close();
    // trip.html header stamps
    ({ pg, ctx, errs } = await open(`trip.html${q}`, META.degraded, vp));
    const tw = await pg.locator('[data-testid="stamp-cdc-failed"]').textContent({ timeout: 15000 }).catch(() => '');
    ok(/12\/18|2026-12-18/.test(tw) && (lang === 'en' ? /failed|could not/i.test(tw) : /失敗/.test(tw)), `${vp.width}px ${lang} trip: ${tw}`);
    await ctx.close();
    // map: freshness pill and the country panel's CDC section
    ({ pg, ctx, errs } = await open(`${q}#/country/JP`, META.degraded, vp));
    await pg.waitForFunction(() => document.querySelector('#freshness')?.dataset.state, null, { timeout: 20000 });
    const pill = await pg.$eval('#freshness', (n) => ({ state: n.dataset.state, title: n.title, text: n.textContent.trim() }));
    ok(pill.state === 'degraded' && !pill.text.includes(genHm), `${vp.width}px ${lang} map pill: ${pill.text} / ${pill.title}`);
    const ps = await pg.locator('#panel [data-testid="cdc-stamp"]').first().textContent({ timeout: 20000 }).catch(() => '');
    ok(ps === want, `${vp.width}px ${lang} country panel: ${ps}`);
    ok(!errs.length, `${vp.width}px ${lang} map: no page error ${errs[0] || ''}`);
    await ctx.close();
  }
}
// never downloaded: unknown, not the publish time; current data: a plain stamp, no warning (zh + en)
for (const lang of ['zh', 'en']) {
  const q = lang === 'en' ? '?lang=en' : '?lang=zh';
  let { pg, ctx } = await open(`m.html${q}&role=public`, META.never, { width: 390, height: 844 });
  let s = await stampText(pg);
  ok(s.state === 'degraded' && (lang === 'en' ? /time unknown/.test(s.text) : /時間未知/.test(s.text)) && !s.text.includes(genHm), `${lang} never fetched: ${s.text}`);
  await ctx.close();
  ({ pg, ctx } = await open(`m.html${q}&role=public`, META.ok, { width: 390, height: 844 }));
  s = await stampText(pg);
  ok(s.state === 'ok' && s.role === null && s.text.includes(genHm) && !s.vis, `${lang} current: no warning line on m.html (${s.text})`);
  const bar = await pg.locator('[data-testid="m-databar"]').innerText({ timeout: 15000 }).catch(() => '');
  ok(bar.includes(genHm), `${lang} current: the data bar carries the CDC time once (${bar.replace(/\s+/g, ' ')})`);
  await ctx.close();
  ({ pg, ctx } = await open(`arrivals.html${q}`, META.ok, { width: 1280, height: 720 }));
  s = await stampText(pg);
  const bbar = await pg.locator('[data-testid="board-databar"]').innerText({ timeout: 15000 }).catch(() => '');
  ok(s.state === 'ok' && !s.vis && bbar.includes(genHm), `${lang} current: board shows the CDC time once, in the data bar (${bbar.replace(/\s+/g, ' ')})`);
  await ctx.close();
  ({ pg, ctx } = await open(`${q}#/country/JP`, META.ok, { width: 390, height: 844 }));
  await pg.waitForSelector('#panel h2', { timeout: 20000 }).catch(() => {});
  await pg.waitForTimeout(500);
  ok(await pg.locator('#panel [data-testid="cdc-stamp"]').count() === 0, `${lang} current: no warning in the country panel`);
  await ctx.close();
}
// switching language re-words the stamp in place
{
  const { pg, ctx } = await open('m.html?lang=zh&role=public', META.degraded, { width: 390, height: 844 });
  await stampText(pg);
  await pg.locator('.lang-toggle, [data-testid=lang-toggle]').first().click();
  await pg.waitForFunction(() => /Showing Taiwan CDC/.test(document.querySelector('[data-cdc-stamp]')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const s = await stampText(pg);
  ok(s.text.startsWith('Showing Taiwan CDC data from 12/18 21:17'), `language toggle re-words the stamp: ${s.text}`);
  await ctx.close();
}
// #56 r9: meta.json says all is well, the record inside alerts.json does not (a half-copied mirror, a damaged file).
// The stamp judges the file on screen, on every page — it used to read meta.json only and show a plain, current time
{
  const T = '2026-12-18T21:17:00+08:00';
  const OWN = {
    degraded: { fetched_at: T, attempted_at: GEN, ok: false, degraded: true, error: 'download_failed' },
    unverified: { fetched_at: GEN, attempted_at: GEN, ok: 'true', degraded: false },
  };
  const re = {
    degraded: { zh: /沿用 12\/18 21:17|更新失敗/, en: /12\/18 21:17.*latest update failed|update failed|could not/i },
    unverified: { zh: /無法確認/, en: /Cannot confirm|unconfirmed/i },
  };
  const phone = { width: 390, height: 844 };
  for (const [state, own] of Object.entries(OWN)) for (const lang of ['zh', 'en']) {
    const q = `?lang=${lang}`;
    for (const path of [`m.html${q}&role=public`, `arrivals.html${q}`]) {
      const { pg, ctx, errs } = await open(path, META.ok, phone, own);
      await pg.waitForFunction((s) => document.querySelector('[data-cdc-stamp]')?.dataset.state === s, state, { timeout: 15000 }).catch(() => {});
      const s = await stampText(pg);
      ok(s.state === state && s.vis && s.role === 'status' && re[state][lang].test(s.text) && !errs.length, `r9 ${lang} ${path.split('?')[0]} own record ${state}: ${s.state} / ${s.text} ${errs[0] || ''}`);
      await ctx.close();
    }
    for (const empty of [false, true]) {
      const { pg, ctx } = await open(`trip.html${q}`, META.ok, phone, own, empty);
      const s = await pg.locator('[data-testid="stamp-cdc-failed"]').textContent({ timeout: 15000 }).catch(() => '(no warning)');
      ok(re[state][lang].test(s), `r9 ${lang} trip.html own record ${state}${empty ? ', empty file' : ''}: ${s}`);
      await ctx.close();
    }
    const { pg, ctx, errs } = await open(`${q}#/country/JP`, META.ok, phone, own);
    await pg.waitForFunction((s) => document.querySelector('#freshness')?.dataset.state === s, state, { timeout: 20000 }).catch(() => {});
    const pill = await pg.$eval('#freshness', (n) => ({ state: n.dataset.state, text: n.textContent.trim() }));
    const ps = await pg.locator('#panel [data-testid="cdc-stamp"]').first().textContent({ timeout: 20000 }).catch(() => '(no warning)');
    ok(pill.state === state && re[state][lang].test(ps) && !errs.length, `r9 ${lang} map own record ${state}: ${pill.state} ${pill.text} / ${ps} ${errs[0] || ''}`);
    await ctx.close();
  }
}
await b.close();
console.log(`sourceclock smoke: ${fails ? `FAILED ${fails}` : 'all passed'}`);
process.exit(fails ? 1 : 0);
