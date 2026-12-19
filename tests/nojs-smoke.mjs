// Pages with JavaScript turned off (#60): every main page's <noscript> links the generated data/static.html, which
// shows the data time and the CDC / MOFA lists with the site's CSS, under its CSP, at phone and desktop widths.
//   node tests/nojs-smoke.mjs http://localhost:8080/
import { chromium } from 'playwright';
const b = await chromium.launch();
const base = (process.argv[2] || 'http://localhost:8080/').replace(/[^/]*$/, '');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
for (const vp of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  const ctx = await b.newContext({ javaScriptEnabled: false, viewport: vp, isMobile: vp.width < 500, hasTouch: vp.width < 500 });
  const pg = await ctx.newPage();
  const csp = []; pg.on('console', m => { if (/Content Security Policy|Refused/.test(m.text())) csp.push(m.text()); });
  for (const p of ['', 'trip.html', 'arrivals.html', 'm.html']) {
    await pg.goto(base + p);
    // with JS off, noscript content is rendered
    const vis = await pg.locator('a[href="data/static.html"]').first().isVisible().catch(() => false);
    ok(vis, `${vp.width}px ${p || 'index'}: noscript link to data/static.html visible`);
  }
  await pg.goto(base + 'data/static.html');
  ok(await pg.locator('[data-testid=static-date]').first().isVisible(), `${vp.width}px static: data date visible`);
  ok((await pg.locator('main[data-testid=static-zh] li').count()) > 30, `${vp.width}px static: lists`);
  const sw = await pg.evaluate(() => document.documentElement.scrollWidth); // Playwright's evaluate runs even with page JS off
  ok(sw <= vp.width + 1, `${vp.width}px static: no horizontal scroll (${sw})`);
  const bg = await pg.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(bg !== 'rgba(0, 0, 0, 0)', `${vp.width}px static: site CSS applied (${bg})`);
  ok(csp.length === 0, `${vp.width}px no CSP violations ${csp.join(' | ')}`);
  await ctx.close();
}
await b.close();
console.log(`nojs smoke: ${fails ? `FAILED ${fails}` : 'all passed'}`);
process.exit(fails ? 1 : 0);
