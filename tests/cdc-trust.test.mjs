// #41 r5 (with #46 #56 #60): only a download record that POSITIVELY confirms a successful, current Taiwan CDC download
// vouches for an empty answer ("none" / 0). One table of synthetic records through every copy of the rule in the
// browser code: util.js alertsFreshness / alertsUsable / cdcSourceState and trip-csv.js cdcFreshness / csvFileName.
// No browser, fixed clock: node tests/cdc-trust.test.mjs
import assert from 'node:assert/strict';
import { alertsFreshness, alertsUsable, cdcSourceState, cdcRecordCheck, CDC_CLOCK_SKEW_MIN } from '../web/js/util.js';
import { cdcFreshness, csvFileName } from '../web/js/trip-csv.js';

const NOW = Date.parse('2026-12-20T12:00:00+08:00');
const t8 = (ms) => `${new Date(ms + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
const H = 3600e3;
const M = 60e3;
const LEVELS = { 1: { zh: '一', en: '1' }, 2: { zh: '二', en: '2' }, 3: { zh: '三', en: '3' } };
const alertsDoc = (full, gen = t8(NOW - 30 * M)) => ({
  generated_at: gen, levels: LEVELS,
  countries: full ? { JP: { alerts: [{ level: 2, disease: 'x' }], max_level: 2 } } : {},
  country_count: full ? 1 : 0,
});
const good = () => ({ url: 'https://www.cdc.gov.tw/x', fetched_at: t8(NOW - H), attempted_at: t8(NOW - H - 10e3), ok: true, degraded: false });
const rec = (patch) => { const r = good(); patch(r); return r; };

// [name, record (or a function of nothing for a whole meta), expected why ('' = trusted), expected CSV freshness/reason]
const CASES = [
  ['confirmed, 1 h old', good(), '', 'current/'],
  ['download ended 4 s after the attempt began (real pipeline order)', rec((r) => { r.attempted_at = t8(NOW - H - 4e3); }), '', 'current/'],
  ['no attempted_at (ok true, fresh)', rec((r) => { delete r.attempted_at; }), '', 'current/'],
  [`fetched_at ${CDC_CLOCK_SKEW_MIN - 2} min ahead (inside the clock tolerance)`, rec((r) => { r.fetched_at = t8(NOW + 3 * M); r.attempted_at = t8(NOW + 3 * M); }), '', 'current/'],
  ['ok missing', rec((r) => { delete r.ok; }), 'unverified', 'unknown/download_unconfirmed'],
  ['ok null', rec((r) => { r.ok = null; }), 'unverified', 'unknown/download_unconfirmed'],
  ['ok "true" (string)', rec((r) => { r.ok = 'true'; }), 'unverified', 'unknown/download_unconfirmed'],
  ['ok 1', rec((r) => { r.ok = 1; }), 'unverified', 'unknown/download_unconfirmed'],
  ['fetched_at missing, ok true', rec((r) => { delete r.fetched_at; }), 'unverified', 'unknown/fetch_time_unknown'],
  ['fetched_at +10 min', rec((r) => { r.fetched_at = t8(NOW + 10 * M); r.attempted_at = t8(NOW + 10 * M); }), 'future', 'unknown/fetch_time_future'],
  ['fetched_at +2 h', rec((r) => { r.fetched_at = t8(NOW + 2 * H); r.attempted_at = t8(NOW + 2 * H); }), 'future', 'unknown/fetch_time_future'],
  ['fetched_at +3 days', rec((r) => { r.fetched_at = t8(NOW + 72 * H); r.attempted_at = t8(NOW + 72 * H); }), 'future', 'unknown/fetch_time_future'],
  ['fetched_at +2 h, attempted_at in the past', rec((r) => { r.fetched_at = t8(NOW + 2 * H); }), 'future', 'unknown/fetch_time_future'],
  ['attempted_at +2 h (fetched_at in the past)', rec((r) => { r.attempted_at = t8(NOW + 2 * H); }), 'future', 'unknown/fetch_time_future'],
  ['fetched_at 2 h later than attempted_at', rec((r) => { r.fetched_at = t8(NOW - H); r.attempted_at = t8(NOW - 3 * H); }), 'unverified', 'unknown/download_unconfirmed'],
  ['fetched_at unparsable', rec((r) => { r.fetched_at = 'yesterday'; }), 'unverified', 'unknown/fetch_time_unknown'],
  ['fetched_at a number (ms)', rec((r) => { r.fetched_at = NOW - H; }), 'unverified', 'unknown/fetch_time_unknown'],
  ['fetched_at a date only', rec((r) => { r.fetched_at = '2026-12-20'; }), 'unverified', 'unknown/fetch_time_unknown'],
  ['fetched_at epoch 0', rec((r) => { r.fetched_at = '1970-01-01T00:00:00Z'; }), 'unverified', 'unknown/fetch_time_unknown'],
  ['attempted_at unparsable', rec((r) => { r.attempted_at = 'soon'; }), 'unverified', 'unknown/download_unconfirmed'],
  ['degraded "false" (string)', rec((r) => { r.degraded = 'false'; }), 'unverified', 'unknown/download_unconfirmed'],
  ['degraded 0', rec((r) => { r.degraded = 0; }), 'unverified', 'unknown/download_unconfirmed'],
  ['degraded true (ok true)', rec((r) => { r.degraded = true; }), 'reused', 'stale/refresh_failed'],
  ['ok false (reused after a failed update)', rec((r) => { r.ok = false; r.degraded = true; }), 'reused', 'stale/refresh_failed'],
  ['ok true, 30 h old', rec((r) => { r.fetched_at = t8(NOW - 30 * H); r.attempted_at = t8(NOW - 30 * H); }), 'old', 'stale/fetch_too_old'],
];

const fails = [];
const check = (name, cond, detail) => { if (!cond) fails.push(`${name}: ${detail}`); };
const rows = [];
for (const [name, r, why, csv] of CASES) {
  const meta = { generated_at: t8(NOW - 30 * M), sources: { alerts: r, epidemics: good() }, degraded: [] };
  for (const via of ['meta', 'alerts.source']) {
    const m = via === 'meta' ? meta : null;
    const full = { ...alertsDoc(true), ...(via === 'meta' ? {} : { source: r }) };
    const empty = { ...alertsDoc(false), ...(via === 'meta' ? {} : { source: r }) };
    const f = alertsFreshness(m, empty, NOW);
    const usableEmpty = alertsUsable(m, empty, NOW);
    const usableFull = alertsUsable(m, full, NOW);
    rows.push([name, via, f.why || 'trusted', usableEmpty ? 'EMPTY USABLE ("none")' : 'empty unknown', usableFull ? 'full shown' : 'full HIDDEN']);
    check(`${name} via ${via}`, f.why === why && f.trusted === !why, `why ${JSON.stringify(f.why)} trusted ${f.trusted}, want ${JSON.stringify(why)}`);
    check(`${name} via ${via} (empty)`, usableEmpty === !why, `empty usable ${usableEmpty}`);
    check(`${name} via ${via} (full)`, usableFull === true, 'a populated snapshot must stay usable (marked, not hidden)');
  }
  const c = cdcFreshness(meta, NOW);
  check(`${name} CSV`, `${c.freshness}/${c.reason}` === csv, `CSV ${c.freshness}/${c.reason}, want ${csv}`);
  const fn = csvFileName('safetravel-destinations', meta, NOW);
  check(`${name} CSV file name`, why ? /-cdc-(stale|unknown)\.csv$/.test(fn) : /-12-20\.csv$/.test(fn), fn);
  const st = cdcSourceState(meta, NOW);
  // cdcSourceState (the stamps): null only for a meta.json without any `ok` (the epidemics record here has one)
  check(`${name} cdcSourceState`, st && st.failed === !!why && st.future === (why === 'future') && st.unverified === (why === 'unverified'), JSON.stringify(st));
}

// the meta.json `degraded` list naming alerts while sources.alerts says ok: reused, never trusted
{
  const meta = { generated_at: t8(NOW), sources: { alerts: good(), epidemics: good() }, degraded: ['alerts'] };
  const f = alertsFreshness(meta, alertsDoc(false), NOW);
  rows.push(['meta.json degraded lists alerts, sources.alerts ok true', 'meta', f.why || 'trusted', alertsUsable(meta, alertsDoc(false), NOW) ? 'EMPTY USABLE ("none")' : 'empty unknown', alertsUsable(meta, alertsDoc(true), NOW) ? 'full shown' : 'full HIDDEN']);
  check('degraded list', f.why === 'reused' && !alertsUsable(meta, alertsDoc(false), NOW) && alertsUsable(meta, alertsDoc(true), NOW), JSON.stringify(f));
  check('degraded list CSV', cdcFreshness(meta, NOW).reason === 'refresh_failed', JSON.stringify(cdcFreshness(meta, NOW)));
  check('degraded list stamp', cdcSourceState(meta, NOW).degraded === true, JSON.stringify(cdcSourceState(meta, NOW)));
}
// no record at all (meta.json unreadable, alerts.json without `source`): the publication time never vouches; a
// publication time later than the device clock is said as such
for (const [name, gen, why] of [['no record, generated_at 30 min ago', t8(NOW - 30 * M), 'unverified'], ['no record, generated_at +2 h', t8(NOW + 2 * H), 'future'],
  ['no record, generated_at a date only', '2026-12-20', 'unverified']]) {
  const f = alertsFreshness(null, alertsDoc(false, gen), NOW);
  rows.push([name, 'publish time', f.why, alertsUsable(null, alertsDoc(false, gen), NOW) ? 'EMPTY USABLE ("none")' : 'empty unknown', alertsUsable(null, alertsDoc(true, gen), NOW) ? 'full shown' : 'full HIDDEN']);
  check(name, f.why === why && !f.trusted && !alertsUsable(null, alertsDoc(false, gen), NOW) && alertsUsable(null, alertsDoc(true, gen), NOW), JSON.stringify(f));
}
// cdcSourceState flags used by the stamps (source-stamp.js, hud.js, trip.js)
{
  const fut = { sources: { alerts: rec((r) => { r.fetched_at = t8(NOW + 2 * H); r.attempted_at = t8(NOW + 2 * H); }), epidemics: good() } };
  const s = cdcSourceState(fut, NOW);
  check('stamp future', s.failed && s.future && !s.degraded && !s.unverified, JSON.stringify(s));
  const unv = { sources: { alerts: rec((r) => { r.ok = 'true'; }), epidemics: good() } };
  const u = cdcSourceState(unv, NOW);
  check('stamp unverified', u.failed && u.unverified && !u.degraded && !u.future, JSON.stringify(u));
  check('stamp old format (no ok anywhere) = unknown', cdcSourceState({ sources: { alerts: { fetched_at: t8(NOW - H) } } }, NOW) === null, 'not null');
  check('stamp confirmed', cdcSourceState({ sources: { alerts: good(), epidemics: good() } }, NOW).failed === false, 'failed');
}
// the record check on its own: a non-object record never vouches
check('null record', !cdcRecordCheck(null, NOW).trusted && !cdcRecordCheck(undefined, NOW).trusted, 'trusted');

const w = [0, 0, 0, 0];
for (const r of rows) r.forEach((c, i) => { if (i < 4) w[i] = Math.max(w[i], String(c).length); });
if (process.env.TABLE) for (const r of rows) console.log(r.map((c, i) => String(c).padEnd(w[i] || 0)).join(' | '));
assert.equal(fails.length, 0, `${fails.length} failures:\n${fails.join('\n')}`);
console.log(`cdc-trust: ok (${CASES.length} records × meta / alerts.source + CSV + stamp, ${rows.length} table rows)`);
