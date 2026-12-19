// Unattended screens under a fake clock (#60): polls come up to 20 % early (screens switched on together drift apart) and back
// off while the server answers with errors, then return to the normal interval once it recovers. Local server only.
//   node tests/backoff-smoke.mjs http://localhost:8080/
import { chromium } from 'playwright';

const base = (process.argv[2] || 'http://localhost:8080/').replace(/[^/]*$/, '');
if (/github\.io/i.test(base)) { console.error('refusing to run against the public site'); process.exit(2); }
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const b = await chromium.launch();
const T0 = new Date('2026-12-19T06:00:00Z'); // 14:00 Taipei
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const want = (name) => !ONLY || ONLY.test(name);

/** Open `path` with a fake clock; `serve(url)` decides each answer for the files matched by `pattern`. */
async function open(path, pattern, serve, { random } = {}) {
  // reduced motion: no animation frames to replay for hours of fake time (the board pages instead of gliding)
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' });
  const pg = await ctx.newPage();
  await pg.clock.install({ time: T0 });
  if (random != null) await pg.addInitScript((r) => { Math.random = () => r; }, random);
  // every fetch the page makes, with the (fake) time it was made
  await pg.addInitScript(() => {
    window.__hits = [];
    const f = window.fetch;
    window.fetch = function (u, o) { window.__hits.push({ url: String(u && u.url || u), t: Date.now() }); return f.call(this, u, o); };
  });
  await pg.route(pattern, (route) => route.fulfill(serve(route.request().url())));
  await pg.goto(base + path, { waitUntil: 'load' });
  const hits = { get: () => pg.evaluate(() => window.__hits) };
  return { pg, ctx, hits };
}
async function run(pg, ms, step = 30_000) {
  // fastForward fires each due timer once per step (animation frames and second ticks do not pile up); steps are
  // shorter than the shortest poll wait, so every poll still happens at its own time
  for (let t = 0; t < ms; t += step) { await pg.clock.fastForward(step); await pg.waitForTimeout(25); }
}
const err = { status: 503, body: 'down' };
const json = (o) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
const count = (hits, re, from = 0) => hits.filter((h) => re.test(h.url) && h.t >= from).length;
const now = (pg) => pg.evaluate(() => Date.now());

// 1. m.html (autoreload, 5 min): version.json and meta.json failing for two hours, then back
if (want('m.html')) {
  let down = true;
  const { pg, ctx, hits } = await open('m.html?lang=zh&role=public', /\/(version\.json|data\/meta\.json)/, (u) => (down ? err : /version/.test(u) ? json({ code: 'dev' }) : json({ generated_at: '2026-12-19T13:00:00+08:00', sources: {} })));
  const start = await now(pg);
  await run(pg, 2 * 3600_000);
  const n = count(await hits.get(), /version\.json/, start + 1);
  ok(n >= 3 && n <= 7, `m.html: ${n} version.json polls in 2 h of server errors (24 at a fixed 5 min)`);
  down = false;
  const t1 = await now(pg);
  await run(pg, 75 * 60_000);
  const all = await hits.get();
  const after = all.filter((h) => /version\.json/.test(h.url) && h.t > t1).map((h) => h.t);
  const gaps = after.slice(2).map((t, i) => Math.round((t - after[i + 1]) / 60_000));
  ok(after.length >= 6 && gaps.every((g) => g >= 4 && g <= 6), `m.html: back to ~5 min after recovery (${after.length} polls, gaps ${gaps.join(',')} min)`);
  const stampPolls = count(all, /meta\.json/, start + 1);
  ok(stampPolls < 2 * 24 + 15 + 20, `m.html: meta.json polls stay bounded during the outage (${stampPolls})`);
  await ctx.close();
}

// 2. jitter: two screens opened at the same moment poll at different times, never later than the 5 min interval
if (want('jitter')) {
  const firsts = [];
  for (const r of [0, 0.999]) {
    const { pg, ctx, hits } = await open('m.html?lang=zh&role=public', /\/version\.json/, () => json({ code: 'dev' }), { random: r });
    // the page arms its first poll at the end of its start-up (after `load`): wait for the baseline read, so the fake
    // clock does not run ahead of it and count start-up time as lateness
    await pg.waitForFunction(() => window.__hits.some((h) => /version\.json/.test(h.url)), null, { timeout: 15000 });
    await pg.waitForTimeout(200);
    const start = await now(pg);
    await run(pg, 8 * 60_000, 10_000);
    const t = (await hits.get()).filter((h) => /version\.json/.test(h.url)).map((h) => h.t)[1]; // [0] is the start-up baseline read
    firsts.push(Math.round((t - start) / 1000));
    await ctx.close();
  }
  ok(firsts[0] >= 290 && firsts[0] <= 310 && firsts[1] >= 235 && firsts[1] <= 255, `two screens' first polls at ${firsts.join(' s and ')} s (5 min, up to 20 % early, never late)`);
}

// 3. arrivals board (60 s poll): arrivals.json failing for 30 minutes
if (want('board')) {
  let down = true;
  const { pg, ctx, hits } = await open('arrivals.html?lang=zh', /\/data\/arrivals\.json/, () => (down ? err : { status: 404, body: '' }));
  const start = await now(pg);
  await run(pg, 30 * 60_000, 20_000);
  const n = count(await hits.get(), /arrivals/, start + 1);
  ok(n >= 3 && n <= 7, `board: ${n} arrivals.json polls in 30 min of errors (30 at a fixed minute)`);
  down = false;
  await ctx.close();
}

// 4. map page (refresh.js, 5 min): meta.json failing for two hours
if (want('map')) {
  const { pg, ctx, hits } = await open('?lang=zh&spot=0', /\/data\/meta\.json/, (u) => (/\?t=/.test(u) ? err : json({ generated_at: '2026-12-19T13:00:00+08:00', sources: {} })));
  const start = await now(pg);
  await run(pg, 2 * 3600_000, 60_000);
  const n = count(await hits.get(), /meta\.json\?t=/, start + 1);
  ok(n >= 3 && n <= 9, `map page: ${n} meta.json polls in 2 h of errors (24 at a fixed 5 min)`);
  await ctx.close();
}

await b.close();
console.log(`backoff smoke: ${fails ? `FAILED ${fails}` : 'all passed'}`);
process.exit(fails ? 1 : 0);
