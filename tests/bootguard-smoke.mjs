// Boot guard recovery (#60, web/js/boot-guard.js) on a local server, with a fake clock: old and new versions
// interleaved (a stale cached module), a stale module whose re-download hangs, a single request that hangs during
// the first load, and a slow request that finishes after the deadline. Each ends in a started page or in an operable,
// screen-reader-readable notice with the official links — never in a reload loop.
//   node tests/bootguard-smoke.mjs http://localhost:8080/
import { chromium } from 'playwright';

const base = (process.argv[2] || 'http://localhost:8080/').replace(/[^/]*$/, '');
if (/github\.io/i.test(base)) { console.error('refusing to run against the public site'); process.exit(2); }
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const b = await chromium.launch();

async function page(lang) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Taipei' });
  const pg = await ctx.newPage();
  await pg.clock.install({ time: new Date('2026-12-19T06:00:00Z') });
  let navs = 0;
  // loads of the page itself (the first one and any reload). Not `framenavigated`: that also fires when the page only
  // rewrites its own address (history.replaceState, as m.html does once a link's ?role= is applied and stored)
  pg.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === pg.mainFrame()) navs += 1; });
  return { ctx, pg, navs: () => navs, url: `${base}m.html?lang=${lang}&role=public` };
}
const fb = (pg) => pg.evaluate(() => {
  const box = document.querySelector('[data-testid="boot-fallback"]');
  if (!box) return null;
  const r = box.getBoundingClientRect();
  return {
    reason: box.dataset.reason, role: box.getAttribute('role'), label: document.getElementById(box.getAttribute('aria-labelledby'))?.textContent,
    focus: document.activeElement?.id, links: [...box.querySelectorAll('a')].map((a) => a.getAttribute('href')),
    langs: [...box.querySelectorAll('[lang]')].map((n) => n.lang), hiddenBehind: [...document.body.children].filter((c) => c !== box && c.tagName !== 'SCRIPT').every((c) => c.getAttribute('aria-hidden') === 'true'),
    cover: r.width >= innerWidth - 1 && r.height >= innerHeight - 1, tries: sessionStorage.getItem('safetravel.recover'),
  };
});
const booted = (pg) => pg.evaluate(() => document.documentElement.hasAttribute('data-booted'));
async function ff(pg, ms, step = 500) { for (let t = 0; t < ms; t += step) { await pg.clock.fastForward(step); await pg.waitForTimeout(20); } }

for (const lang of ['zh-Hant', 'en']) {
  // 1. old and new versions interleaved: the first util.js is an old copy without an export m.js needs
  {
    const { ctx, pg, navs, url } = await page(lang);
    let n = 0;
    await pg.route('**/js/util.js*', (r) => (++n === 1 ? r.fulfill({ contentType: 'text/javascript', body: 'export const old = 1;' }) : r.continue()));
    await pg.goto(url, { waitUntil: 'load' });
    await ff(pg, 4000);
    await pg.waitForFunction(() => document.documentElement.hasAttribute('data-booted'), null, { timeout: 20000 }).catch(() => {});
    ok(await booted(pg) && navs() === 2 && !(await fb(pg)), `${lang} interleaved versions: one reload with fresh modules, page starts (navigations ${navs()})`);
    await ctx.close();
  }
  // 2. stale module and the re-download of the page code hangs: notice after the 8 s deadline, no reload
  {
    const { ctx, pg, navs, url } = await page(lang);
    let n = 0;
    await pg.route('**/js/util.js*', (r) => (++n === 1 ? r.fulfill({ contentType: 'text/javascript', body: 'export const old = 1;' }) : r.continue()));
    await pg.route('**/js/m.js*', (r) => { if (r.request().resourceType() !== 'fetch') r.continue(); /* the re-download: never answered */ });
    await pg.goto(url, { waitUntil: 'load' });
    await ff(pg, 12_000);
    const f = await fb(pg);
    ok(f && f.reason === 'deadline' && f.cover && f.links.includes('https://www.cdc.gov.tw/') && f.links.includes('m.html'),
      `${lang} hung re-download: notice with the official links (${JSON.stringify(f && { reason: f.reason, links: f.links })})`);
    await ff(pg, 30_000);
    ok(navs() === 1 && f?.tries === '1', `${lang} hung re-download: no reload, ever (navigations ${navs()}, tries ${f?.tries})`);
    await ctx.close();
  }
  // 3. a single request hangs during the first load (the load event never fires): notice after 20 s, no reload
  {
    const { ctx, pg, navs, url } = await page(lang);
    await pg.route('**/js/m.js*', () => { /* never answered */ });
    await pg.goto(url, { waitUntil: 'commit' });
    await ff(pg, 15_000);
    ok(!(await fb(pg)), `${lang} stuck request: no notice before the deadline`);
    await ff(pg, 7000);
    const f = await fb(pg);
    ok(f && f.reason === 'timeout' && f.role === 'alert' && /無法載入/.test(f.label) && f.focus === 'boot-fallback-title' && f.hiddenBehind
      && f.langs.includes('zh-Hant') && f.langs.includes('en'), `${lang} stuck request: readable notice, focus on its heading, page behind hidden from screen readers (${JSON.stringify(f && { reason: f.reason, focus: f.focus, hidden: f.hiddenBehind })})`);
    await pg.keyboard.press('Tab');
    const first = await pg.evaluate(() => document.activeElement?.getAttribute('href'));
    ok(first === 'https://www.cdc.gov.tw/', `${lang} stuck request: Tab reaches the official CDC link (${first})`);
    await ff(pg, 60_000, 2000);
    ok(navs() === 1, `${lang} stuck request: no automatic reload (navigations ${navs()})`);
    await ctx.close();
  }
  // 4. a slow request that finishes after the deadline: the notice goes away by itself, the page works
  {
    const { ctx, pg, navs, url } = await page(lang);
    let release;
    await pg.route('**/js/m.js*', (r) => { release = () => r.continue(); });
    await pg.goto(url, { waitUntil: 'commit' });
    await ff(pg, 21_000);
    const before = await fb(pg);
    release?.();
    await pg.waitForFunction(() => document.documentElement.hasAttribute('data-booted'), null, { timeout: 20000 }).catch(() => {});
    await ff(pg, 1000);
    const after = await fb(pg);
    const hidden = await pg.evaluate(() => [...document.body.children].some((c) => c.getAttribute('aria-hidden') === 'true' && c.tagName === 'MAIN'));
    ok(before?.reason === 'timeout' && !after && !hidden && await booted(pg) && navs() === 1, `${lang} slow request: notice shown at the deadline, removed once the page starts, page reachable again`);
    await ctx.close();
  }
}
await b.close();
console.log(`bootguard smoke: ${fails ? `FAILED ${fails}` : 'all passed'}`);
process.exit(fails ? 1 : 0);
