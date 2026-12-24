// #41 r5 (with #46 #56 #60): only a download record that POSITIVELY confirms a successful, current Taiwan CDC download
// vouches for an empty answer ("none" / 0). One table of synthetic records through every copy of the rule in the
// browser code: util.js alertsFreshness / alertsUsable / cdcSourceState and trip-csv.js cdcFreshness / csvFileName.
// No browser, fixed clock: node tests/cdc-trust.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  alertsFreshness, alertsUsable, alertsShapeOk, cdcSourceState, cdcRecordCheck, CDC_CLOCK_SKEW_MIN, cdcDatasetAbsence, mofaAbsence, isoTime, parseDay,
  degradedLists, warningEntry,
} from '../web/js/util.js';
import { cdcFreshness, csvFileName, csvRows, CSV_COLUMNS, isoTaipei, mofaListing } from '../web/js/trip-csv.js';
import { buildModel } from '../web/js/trip-data.js';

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
// the publish time of a file that carries record `r`: never earlier than the download it records (a real publish; a
// file older than its record is the mismatch tested in the r7 block below)
const genFor = (r) => t8(Math.max(NOW - 30 * M, Number.isFinite(isoTime(r?.fetched_at)) ? isoTime(r.fetched_at) : 0));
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
    const full = { ...alertsDoc(true, genFor(r)), ...(via === 'meta' ? {} : { source: r }) };
    const empty = { ...alertsDoc(false, genFor(r)), ...(via === 'meta' ? {} : { source: r }) };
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
for (const [name, gen, why] of [['no record, generated_at 30 min ago', t8(NOW - 30 * M), 'unverified'], ['no record, generated_at +2 h', t8(NOW + 2 * H), 'future']]) {
  const f = alertsFreshness(null, alertsDoc(false, gen), NOW);
  rows.push([name, 'publish time', f.why, alertsUsable(null, alertsDoc(false, gen), NOW) ? 'EMPTY USABLE ("none")' : 'empty unknown', alertsUsable(null, alertsDoc(true, gen), NOW) ? 'full shown' : 'full HIDDEN']);
  check(name, f.why === why && !f.trusted && !alertsUsable(null, alertsDoc(false, gen), NOW) && alertsUsable(null, alertsDoc(true, gen), NOW), JSON.stringify(f));
}
// a publish time that is only a date is not a time: the file is not a valid alerts.json at all (levels unavailable)
{
  const f = alertsFreshness(null, alertsDoc(false, '2026-12-20'), NOW);
  check('no record, generated_at a date only', f.why === 'unverified' && !f.trusted && f.absence === 'unknown' && !alertsShapeOk(alertsDoc(true, '2026-12-20'))
    && !alertsUsable(null, alertsDoc(true, '2026-12-20'), NOW), JSON.stringify(f));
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
// #41 r6: what a place WITHOUT a row means (alertsFreshness `absence`, cdcFreshness `absence`, the CSV rows and the trip
// model's level): 'none' only for a trusted record, 'dated' (level 0 of an older download) only when the record shows a
// past successful download (ok a boolean, readable times, not in the future), else 'unknown' — never 0. The old code
// had no such notion: every row below with 'unknown' exported level 0 ("not_listed") and showed "none" on trip.html.
{
  const ABS = [
    ['confirmed, 1 h old', good(), 'none', 'current/'],
    ['ok true, 30 h old', rec((r) => { r.fetched_at = t8(NOW - 30 * H); r.attempted_at = t8(NOW - 30 * H); }), 'dated', 'stale/fetch_too_old'],
    ['ok false, last success 5 h ago', rec((r) => { r.ok = false; r.degraded = true; r.fetched_at = t8(NOW - 5 * H); }), 'dated', 'stale/refresh_failed'],
    ['degraded true (ok true)', rec((r) => { r.degraded = true; }), 'dated', 'stale/refresh_failed'],
    ['ok missing', rec((r) => { delete r.ok; }), 'unknown', 'unknown/download_unconfirmed'],
    ['ok "true"', rec((r) => { r.ok = 'true'; }), 'unknown', 'unknown/download_unconfirmed'],
    ['ok 1', rec((r) => { r.ok = 1; }), 'unknown', 'unknown/download_unconfirmed'],
    ['ok missing, 30 h old', rec((r) => { delete r.ok; r.fetched_at = t8(NOW - 30 * H); r.attempted_at = t8(NOW - 30 * H); }), 'unknown', 'unknown/download_unconfirmed'],
    ['ok missing, degraded true', rec((r) => { delete r.ok; r.degraded = true; }), 'unknown', 'unknown/download_unconfirmed'],
    ['ok "true", listed in meta degraded', rec((r) => { r.ok = 'true'; }), 'unknown', 'unknown/download_unconfirmed', ['alerts']],
    ['ok false, never downloaded (fetched_at null)', rec((r) => { r.ok = false; r.degraded = true; r.fetched_at = null; }), 'unknown', 'unknown/fetch_time_unknown'],
    ['degraded "false"', rec((r) => { r.degraded = 'false'; }), 'unknown', 'unknown/download_unconfirmed'],
    ['fetched_at +2 h', rec((r) => { r.fetched_at = t8(NOW + 2 * H); r.attempted_at = t8(NOW + 2 * H); }), 'unknown', 'unknown/fetch_time_future'],
    ['ok false, fetched_at +2 h', rec((r) => { r.ok = false; r.fetched_at = t8(NOW + 2 * H); }), 'unknown', 'unknown/fetch_time_future'],
    ['fetched_at 2 h after attempted_at', rec((r) => { r.attempted_at = t8(NOW - 3 * H); }), 'unknown', 'unknown/download_unconfirmed'],
    ['attempted_at unparsable', rec((r) => { r.attempted_at = 'soon'; }), 'unknown', 'unknown/download_unconfirmed'],
    ['fetched_at a date only', rec((r) => { r.fetched_at = '2026-12-20'; }), 'unknown', 'unknown/fetch_time_unknown'],
  ];
  // a full file without a row for NZ, one area-only row for US (national 0, area 2)
  const full = { generated_at: t8(NOW - 30 * M), levels: LEVELS, countries: { US: { max_level: 2, alerts: [{ level: 2, disease: 'x', area_zh: '內州', area_en: 'NE', iso_sub: 'US-NE' }] } }, country_count: 1 };
  const warn = { regions: {}, levels: {}, countries: { NZ: { source: 'mofa', region: 'AsiaPacific', name_zh: '紐西蘭', name_en: 'New Zealand', level: 0, max_level: 0 } } };
  const col = (row, c) => String(row[CSV_COLUMNS.indexOf(c)]);
  for (const [name, r, abs, csv, listed = []] of ABS) {
    for (const via of ['meta', 'alerts.source']) {
      const meta = via === 'meta' ? { generated_at: t8(NOW), sources: { alerts: r, epidemics: good() }, degraded: listed } : null;
      const a = via === 'meta' ? full : { ...full, source: r };
      if (via === 'alerts.source' && listed.length) continue; // meta.json `degraded` needs meta.json
      const f = alertsFreshness(meta, a, NOW);
      check(`r6 ${name} via ${via}: page absence`, f.absence === abs, `absence ${f.absence}, want ${abs}`);
      const c = cdcFreshness(meta, NOW, a);
      check(`r6 ${name} via ${via}: CSV absence/freshness`, c.absence === abs && `${c.freshness}/${c.reason}` === csv, `CSV ${c.absence} ${c.freshness}/${c.reason}, want ${abs} ${csv}`);
      const m = buildModel({ warnings: warn, alerts: a, countries: {}, meta, state: {}, now: NOW });
      const nz = m.dests.get('NZ');
      check(`r6 ${name} via ${via}: trip level of a place without a row`, abs === 'unknown' ? nz.cdc === null : nz.cdc === 0, `cdc ${nz.cdc}`);
      const rows = Object.fromEntries(csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: {}, now: NOW }).map((x) => [x[1], x]));
      const lv = ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'].map((k) => col(rows.NZ, k)).join(',');
      if (abs === 'unknown') {
        check(`r6 ${name} via ${via}: CSV place without a row`, col(rows.NZ, 'cdc_status') === 'unknown' && lv === ',,,' && col(rows.NZ, 'cdc_level_max_zh') === '' && col(rows.NZ, 'cdc_reason') !== '', `${col(rows.NZ, 'cdc_status')} [${lv}] ${col(rows.NZ, 'cdc_level_max_zh')}`);
        check(`r6 ${name} via ${via}: CSV zero scopes of a listed place`, col(rows.US, 'cdc_level_max') === '2' && col(rows.US, 'cdc_level_national') === '' && col(rows.US, 'cdc_level_area_max') === '2', `US ${col(rows.US, 'cdc_level_national')}/${col(rows.US, 'cdc_level_area_max')}`);
      } else {
        check(`r6 ${name} via ${via}: CSV true / dated zero`, col(rows.NZ, 'cdc_status') === 'not_listed' && lv === '0,0,0,0' && col(rows.US, 'cdc_level_national') === '0', `${col(rows.NZ, 'cdc_status')} [${lv}]`);
      }
    }
  }
  // no alerts.json at all: every level unknown on the trip page, never 0
  const none = buildModel({ warnings: warn, alerts: null, countries: {}, meta: null, state: {}, now: NOW });
  check('r6 no alerts.json: trip level unknown', none.dests.get('NZ').cdc === null, String(none.dests.get('NZ').cdc));
  // the epidemics download record decides what "no outbreak news" means
  const ep = (r, listed = []) => cdcDatasetAbsence({ sources: { alerts: good(), epidemics: r }, degraded: listed }, 'epidemics', NOW).absence;
  check('r6 epidemics trusted', ep(good()) === 'none', ep(good()));
  check('r6 epidemics ok missing', ep(rec((r) => { delete r.ok; })) === 'unknown', '');
  check('r6 epidemics future', ep(rec((r) => { r.fetched_at = t8(NOW + 2 * H); })) === 'unknown', '');
  check('r6 epidemics reused', ep(rec((r) => { r.ok = false; })) === 'dated', '');
  check('r6 epidemics listed in meta degraded', ep(good(), ['epidemics']) === 'dated', '');
  check('r6 epidemics no record / no meta.json', cdcDatasetAbsence({ sources: {} }, 'epidemics', NOW).absence === 'unknown' && cdcDatasetAbsence(null, 'epidemics', NOW).absence === 'unknown', '');
}
// the MOFA columns of the trip CSV for a place without an entry (GL) and one with (JP), exported at `now`
function mofaCsv(w, now) {
  const dests = [{ iso: 'GL', nameZh: '格陵蘭', nameEn: 'Greenland', region: 'Other', w: null },
    { iso: 'JP', nameZh: '日本', nameEn: 'Japan', region: 'AsiaPacific', w: w && !Array.isArray(w.countries) && w.countries?.JP ? { source: 'mofa', level: 1, max_level: 1 } : null }];
  const rows = Object.fromEntries(csvRows(dests, { warnings: w, alerts: null, meta: null, state: {}, now }).map((x) => [x[1], x]));
  const col = (r, c) => String(r[CSV_COLUMNS.indexOf(c)]);
  const pick = (r) => ({ status: col(r, 'mofa_status'), reason: col(r, 'mofa_reason'), lv: ['mofa_level', 'mofa_level_max', 'mofa_scope'].map((c) => col(r, c)).join(','),
    checked: col(r, 'mofa_source_checked_at'), zh: col(r, 'mofa_status_zh'), en: col(r, 'mofa_status_en') });
  return { gl: pick(rows.GL), jp: pick(rows.JP) };
}
// MOFA travel warnings follow the same rule through warnings.json's own record, sources.mofa (no attempted_at there)
{
  const mrec = (patch = () => {}) => { const r = { url: 'https://www.boca.gov.tw/sp-trwa-list-1.html', rss: 'x', fetched_at: t8(NOW - H), items: 260, ok: true }; patch(r); return r; };
  const W = (r, countries = { JP: { level: 1 } }) => ({ generated_at: genFor(r), sources: { mofa: r }, countries });
  const abs = (w) => mofaAbsence(w, NOW).absence;
  const MOFA = [
    ['trusted', W(mrec()), 'none', 'not_listed', ''],
    ['ok missing', W(mrec((r) => { delete r.ok; })), 'unknown', 'unknown', 'download_unconfirmed'],
    ['ok "true"', W(mrec((r) => { r.ok = 'true'; })), 'unknown', 'unknown', 'download_unconfirmed'],
    ['ok null', W(mrec((r) => { r.ok = null; })), 'unknown', 'unknown', 'download_unconfirmed'],
    ['ok false, past download (reused)', W(mrec((r) => { r.ok = false; r.fetched_at = t8(NOW - 5 * H); })), 'dated', 'not_listed', 'refresh_failed'],
    ['ok true, 30 h old', W(mrec((r) => { r.fetched_at = t8(NOW - 30 * H); })), 'dated', 'not_listed', 'fetch_too_old'],
    ['ok true, 25 h old', W(mrec((r) => { r.fetched_at = t8(NOW - 25 * H); })), 'none', 'not_listed', ''],
    ['ok missing, 30 h old', W(mrec((r) => { delete r.ok; r.fetched_at = t8(NOW - 30 * H); })), 'unknown', 'unknown', 'download_unconfirmed'],
    ['fetched_at empty (never downloaded)', W(mrec((r) => { r.fetched_at = ''; })), 'unknown', 'unknown', 'fetch_time_unknown'],
    ['fetched_at empty, ok false', W(mrec((r) => { r.fetched_at = ''; r.ok = false; })), 'unknown', 'unknown', 'fetch_time_unknown'],
    ['fetched_at a date only', W(mrec((r) => { r.fetched_at = '2026-12-20'; })), 'unknown', 'unknown', 'fetch_time_unknown'],
    ['fetched_at 2 h ahead of this device', W(mrec((r) => { r.fetched_at = t8(NOW + 2 * H); })), 'unknown', 'unknown', 'fetch_time_future'],
    [`fetched_at ${CDC_CLOCK_SKEW_MIN - 1} min ahead (clock tolerance)`, W(mrec((r) => { r.fetched_at = t8(NOW + (CDC_CLOCK_SKEW_MIN - 1) * 60e3); })), 'none', 'not_listed', ''],
    ['no sources.mofa', { generated_at: t8(NOW), sources: { mac: { manual: true } }, countries: { JP: { level: 1 } } }, 'unknown', 'unknown', 'fetch_time_unknown'],
    ['no sources', { generated_at: t8(NOW), countries: { JP: { level: 1 } } }, 'unknown', 'unknown', 'fetch_time_unknown'],
    ['record is a string', W('ok'), 'unknown', 'unknown', 'fetch_time_unknown'],
    ['countries not an object', { generated_at: t8(NOW), sources: { mofa: mrec() }, countries: [] }, 'unknown', 'unknown', 'fetch_time_unknown'],
    ['empty file, trusted', W(mrec(), {}), 'none', 'not_listed', ''],
    ['empty file, reused', W(mrec((r) => { r.ok = false; }), {}), 'unknown', 'unknown', 'refresh_failed'],
    ['no warnings.json', null, 'unknown', 'unavailable', 'warnings_load_failed'],
  ];
  for (const [name, w, want] of MOFA) check(`mofa ${name}`, abs(w) === want, `${abs(w)} (want ${want})`);
  // the trip CSV writes the same verdict in its MOFA columns (trip-csv.js mofaListing): a place without an entry is
  // "not_listed" only with a successful download on record (the reason says when it is not the latest), else
  // "unknown"; its level cells are empty either way, and a place WITH an entry keeps what the file says
  for (const [name, w, want, status, reason] of MOFA) {
    const { gl, jp } = mofaCsv(w, NOW);
    const at = isoTime(w?.sources?.mofa?.fetched_at);
    const checked = Number.isFinite(at) && at >= Date.UTC(2016, 0, 1) && status !== 'unavailable' && !Array.isArray(w.countries) ? t8(at) : '';
    check(`mofa CSV ${name}`, gl.status === status && gl.reason === reason && gl.lv === ',,' && gl.checked === checked
      && (status === 'unavailable' || (gl.status === 'unknown') === (want === 'unknown')), JSON.stringify({ gl, want: [status, reason, checked] }));
    const labelOk = status === 'unavailable' ? /^未取得：/.test(gl.zh)
      : (status === 'unknown' ? /^無法判定/.test(gl.zh) && /^Cannot be determined/.test(gl.en) : /^已取得，未列入/.test(gl.zh))
        && (reason === 'fetch_too_old' ? /外交部資料/.test(gl.zh) && /MOFA download/.test(gl.en) && !/疾管署|CDC/.test(gl.zh + gl.en) : true)
        && !!reason === /：/.test(gl.zh) && !!reason === /: /.test(gl.en);
    check(`mofa CSV ${name}: labels`, labelOk, JSON.stringify(gl));
    if (w && w.countries && !Array.isArray(w.countries) && w.countries.JP) check(`mofa CSV ${name}: a listed place keeps its level`, jp.status === 'ok' && jp.reason === '' && jp.lv.startsWith('1,'), JSON.stringify(jp));
  }
  check('mofa CSV listing: future says why', mofaListing(W(mrec((r) => { r.fetched_at = t8(NOW + 2 * H); })), NOW).reason === 'fetch_time_future', '');
  check('mofa future says why', mofaAbsence(W(mrec((r) => { r.fetched_at = t8(NOW + 2 * H); })), NOW).why === 'future', '');
  check('mofa dated keeps the download time', mofaAbsence(W(mrec((r) => { r.ok = false; r.fetched_at = t8(NOW - 5 * H); })), NOW).at === NOW - 5 * H, '');
}
// #46 r7: a time that is not a real moment never vouches. Date.parse rolls an impossible date over to a real one
// (02-30 → 03-02, 11-31 → 12-01, 24:00 → the next day 00:00, an offset of +23:59 a day back), so a damaged download
// time could land on "an hour ago" and turn every place without a row into "current, level 0". Each string below is
// judged at the very clock where the old reading made it one hour old.
{
  // the cases every reader must agree on (also pipeline/isotime.py and the mirror script's iso_time)
  const { cases } = JSON.parse(readFileSync(new URL('./fixtures/iso-times.json', import.meta.url), 'utf8'));
  let n = 0;
  for (const [v, want] of cases) {
    const got = isoTime(v);
    check(`isoTime ${JSON.stringify(v)}`, want === null ? Number.isNaN(got) : got === want, `${got}, want ${want}`);
    n += 1;
  }
  check('isoTime cases', n > 100, String(n));

  const ODD = ['2026-02-30T11:00:00+08:00', '2026-02-29T11:00:00+08:00', '2026-02-31T23:30:00+08:00', '2026-04-31T09:00:00+08:00',
    '2026-11-31T10:00:00+08:00', '2026-12-20T24:00:00+08:00', '2026-12-20T24:00+08:00', '2026-12-31T24:00:00Z',
    '2026-12-21T10:00:00+23:59', '2026-12-20T10:00:00-23:59', '2026-12-20T10:00:00-00:00', '2026-12-20T10:00:00+15:00'];
  const full = (gen) => ({ generated_at: gen, levels: LEVELS, countries: { US: { max_level: 2, alerts: [{ level: 2, disease: 'x' }] } }, country_count: 1 });
  const warn = (gen, mofa) => ({ generated_at: gen, regions: {}, levels: {}, sources: { mofa },
    countries: { NZ: { source: 'mofa', region: 'AsiaPacific', name_zh: '紐西蘭', name_en: 'New Zealand', level: 0, max_level: 0 } } });
  const col = (row, c) => String(row[CSV_COLUMNS.indexOf(c)]);
  const LV = ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'];
  const nzRow = (meta, a, now) => {
    const m = buildModel({ warnings: warn(t8(now), { fetched_at: t8(now - H), ok: true }), alerts: a, countries: {}, meta, state: {}, now });
    const r = Object.fromEntries(csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: m.state, now }).map((x) => [x[1], x])).NZ;
    return { level: m.dests.get('NZ').cdc, status: col(r, 'cdc_status'), lv: LV.map((k) => col(r, k)).join(','), fresh: col(r, 'cdc_freshness'), reason: col(r, 'cdc_reason'), fetched: col(r, 'cdc_fetched_at') };
  };
  for (const odd of ODD) {
    const rolled = Date.parse(odd); // what the old code read (finite for every string above in V8)
    check(`r7 ${odd}: the lenient reader would accept it`, Number.isFinite(rolled), 'Date.parse refuses it: not a case for this table');
    const now = (Number.isFinite(rolled) ? rolled : NOW) + H;
    const gen = t8(now - 5 * M);
    for (const [what, r] of [['fetched_at', { url: 'https://www.cdc.gov.tw/x', fetched_at: odd, ok: true, degraded: false }],
      ['fetched_at and attempted_at', { url: 'https://www.cdc.gov.tw/x', fetched_at: odd, attempted_at: odd, ok: true, degraded: false }]]) {
      for (const via of ['meta', 'alerts.source']) {
        const meta = via === 'meta' ? { generated_at: gen, sources: { alerts: r, epidemics: r }, degraded: [] } : null;
        const a = via === 'meta' ? full(gen) : { ...full(gen), source: r };
        const name = `r7 ${what} ${odd} via ${via}`;
        const f = alertsFreshness(meta, a, now);
        check(`${name}: page`, !f.trusted && f.why === 'unverified' && f.absence === 'unknown' && Number.isNaN(f.at), JSON.stringify(f));
        check(`${name}: an empty file is not "none"`, !alertsUsable(meta, { ...a, countries: {}, country_count: 0 }, now), 'usable');
        const c = cdcFreshness(meta, now, a);
        check(`${name}: CSV freshness`, c.freshness === 'unknown' && c.reason === 'fetch_time_unknown' && c.absence === 'unknown' && c.fetched === '', JSON.stringify(c));
        check(`${name}: CSV file name`, /-cdc-unknown\.csv$/.test(csvFileName('x', meta, now, a)), csvFileName('x', meta, now, a));
        const nz = nzRow(meta, a, now);
        check(`${name}: CSV row of a place without a row`, nz.level === null && nz.status === 'unknown' && nz.lv === ',,,' && nz.fresh === 'unknown' && nz.fetched === '', JSON.stringify(nz));
      }
    }
    // the attempt time alone is odd: the download is not confirmed
    {
      const r = { url: 'https://www.cdc.gov.tw/x', fetched_at: t8(now - H), attempted_at: odd, ok: true, degraded: false };
      const meta = { generated_at: gen, sources: { alerts: r, epidemics: r }, degraded: [] };
      const nz = nzRow(meta, full(gen), now);
      check(`r7 attempted_at ${odd}`, nz.status === 'unknown' && nz.lv === ',,,' && nz.reason === 'download_unconfirmed', JSON.stringify(nz));
    }
    // the stamps, outbreak news and MOFA read the same records
    const rr = { fetched_at: odd, ok: true, degraded: false };
    const st = cdcSourceState({ sources: { alerts: rr, epidemics: rr } }, now);
    check(`r7 ${odd}: stamp`, st.failed && st.unverified && st.at === null, JSON.stringify(st));
    check(`r7 ${odd}: outbreak news`, cdcDatasetAbsence({ sources: { epidemics: rr } }, 'epidemics', now).absence === 'unknown', '');
    check(`r7 ${odd}: MOFA`, mofaAbsence(warn(gen, { fetched_at: odd, ok: true }), now).absence === 'unknown', '');
    {
      const { gl } = mofaCsv(warn(gen, { fetched_at: odd, ok: true }), now);
      check(`r7 ${odd}: MOFA CSV`, gl.status === 'unknown' && gl.reason === 'fetch_time_unknown' && gl.checked === '' && gl.lv === ',,', JSON.stringify(gl));
    }
    // the file's own publish time is odd: not a valid alerts.json, the levels are unavailable (never 0)
    {
      const r = { url: 'https://www.cdc.gov.tw/x', fetched_at: t8(now - H), ok: true, degraded: false };
      const a = full(odd);
      check(`r7 generated_at ${odd}: file refused`, !alertsShapeOk(a) && !alertsUsable({ sources: { alerts: r } }, a, now), 'usable');
    }
    check(`r7 ${odd}: time cells`, isoTaipei(odd) === '', isoTaipei(odd));
  }
  // dates without a time: a day the calendar does not have is no day
  for (const d of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-12-00', '2026-12-32', '0000-01-01']) check(`r7 parseDay ${d}`, parseDay(d) === null, String(parseDay(d)));
  for (const d of ['2026-02-28', '2028-02-29', '2026-12-31', '2000-02-29']) check(`r7 parseDay ${d}`, parseDay(d) instanceof Date && parseDay(d).toISOString().slice(0, 10) === d, String(parseDay(d)));
  check('r7 parseDay of a non-string', parseDay(20261220) === null && parseDay(null) === null, '');

  // a download record of a LATER download than the file on screen was published describes another file (a cached
  // alerts.json next to a fresh meta.json, a half-copied mirror, a file with a damaged publish time): it does not
  // vouch for this file. The file's own record does, when it fits.
  const fresh = { url: 'https://www.cdc.gov.tw/x', fetched_at: t8(NOW - H), attempted_at: t8(NOW - H - 10e3), ok: true, degraded: false };
  const meta = { generated_at: t8(NOW - 50 * M), sources: { alerts: fresh, epidemics: fresh }, degraded: [] };
  const oldGen = t8(NOW - 72 * H);
  {
    const a = full(oldGen); // three days old, no record of its own
    const f = alertsFreshness(meta, a, NOW);
    check('r7 old file + fresh meta.json, no own record: page', !f.trusted && f.absence === 'unknown' && f.why === 'unverified', JSON.stringify(f));
    check('r7 old empty file + fresh meta.json: not "none"', !alertsUsable(meta, { ...a, countries: {}, country_count: 0 }, NOW), 'usable');
    const nz = nzRow(meta, a, NOW);
    check('r7 old file + fresh meta.json, no own record: CSV', nz.level === null && nz.status === 'unknown' && nz.lv === ',,,' && nz.fresh === 'unknown' && nz.reason === 'download_unconfirmed', JSON.stringify(nz));
    check('r7 old file + fresh meta.json: file name', /-cdc-unknown\.csv$/.test(csvFileName('x', meta, NOW, a)), '');
  }
  {
    const own = { fetched_at: t8(NOW - 73 * H), attempted_at: t8(NOW - 73 * H), ok: true, degraded: false };
    const a = { ...full(oldGen), source: own };
    const f = alertsFreshness(meta, a, NOW);
    check('r7 old file with its own record: judged by its own record', !f.trusted && f.why === 'old' && f.absence === 'dated' && f.at === NOW - 73 * H, JSON.stringify(f));
    const nz = nzRow(meta, a, NOW);
    check('r7 old file with its own record: CSV', nz.status === 'not_listed' && nz.lv === '0,0,0,0' && nz.fresh === 'stale' && nz.reason === 'fetch_too_old' && nz.fetched === t8(NOW - 73 * H), JSON.stringify(nz));
  }
  {
    // ten minutes after a new publish: this browser still holds the previous alerts.json (6 h old, its own record)
    const own = { fetched_at: t8(NOW - 6 * H), attempted_at: t8(NOW - 6 * H), ok: true, degraded: false };
    const a = { ...full(t8(NOW - 5 * H)), source: own };
    const f = alertsFreshness(meta, a, NOW);
    check('r7 previous publish still cached: trusted by its own record', f.trusted && f.absence === 'none' && f.at === NOW - 6 * H, JSON.stringify(f));
    check('r7 previous publish still cached: CSV', nzRow(meta, a, NOW).fetched === t8(NOW - 6 * H) && nzRow(meta, a, NOW).fresh === 'current', JSON.stringify(nzRow(meta, a, NOW)));
  }
  {
    // the usual case stays as it was: both files of one publish
    const a = { ...full(t8(NOW - 50 * M)), source: fresh };
    check('r7 one publish: trusted', alertsFreshness(meta, a, NOW).trusted && nzRow(meta, a, NOW).status === 'not_listed' && nzRow(meta, a, NOW).lv === '0,0,0,0' && nzRow(meta, a, NOW).fresh === 'current', JSON.stringify(nzRow(meta, a, NOW)));
    // a publish time a little earlier than the download (clocks of two steps): inside the tolerance
    check('r7 publish time 3 min before the download: fits', alertsFreshness(meta, full(t8(NOW - H - 3 * M)), NOW).trusted, '');
    check('r7 publish time 10 min before the download: does not fit', !alertsFreshness(meta, full(t8(NOW - H - 10 * M)), NOW).trusted, '');
  }
  // outbreak news and MOFA: the same condition against their own file
  check('r7 epidemics file older than the record', cdcDatasetAbsence(meta, 'epidemics', NOW, { generated_at: oldGen, items: [] }).absence === 'unknown', '');
  check('r7 epidemics file of the same publish', cdcDatasetAbsence(meta, 'epidemics', NOW, { generated_at: t8(NOW - 50 * M), items: [] }).absence === 'none', '');
  check('r7 epidemics file without a publish time', cdcDatasetAbsence(meta, 'epidemics', NOW, { items: [] }).absence === 'unknown', '');
  check('r7 MOFA record later than its own file', mofaAbsence(warn(oldGen, { fetched_at: t8(NOW - H), ok: true }), NOW).absence === 'unknown', '');
  check('r7 MOFA file without a publish time', mofaAbsence({ sources: { mofa: { fetched_at: t8(NOW - H), ok: true } }, countries: { JP: { level: 1 } } }, NOW).absence === 'unknown', '');
  check('r7 MOFA one publish', mofaAbsence(warn(t8(NOW - 50 * M), { fetched_at: t8(NOW - H), ok: true }), NOW).absence === 'none', '');
  {
    const older = mofaCsv(warn(oldGen, { fetched_at: t8(NOW - H), ok: true }), NOW).gl;
    const noGen = mofaCsv({ sources: { mofa: { fetched_at: t8(NOW - H), ok: true } }, countries: { JP: { level: 1 } } }, NOW).gl;
    const one = mofaCsv(warn(t8(NOW - 50 * M), { fetched_at: t8(NOW - H), ok: true }), NOW).gl;
    check('r7 MOFA CSV: record later than its own file', older.status === 'unknown' && older.reason === 'download_unconfirmed', JSON.stringify(older));
    check('r7 MOFA CSV: file without a publish time', noGen.status === 'unknown' && noGen.reason === 'download_unconfirmed', JSON.stringify(noGen));
    check('r7 MOFA CSV: one publish', one.status === 'not_listed' && one.reason === '' && one.checked === t8(NOW - H), JSON.stringify(one));
  }
}
// Round 8 (#41 #46 #56): every signal of a degraded Taiwan CDC source counts. One publish writes the same download
// record in meta.json (sources.alerts, and the `degraded` list) and in alerts.json (`source`). A simulated degradation
// that touched only one of them — the list without the record, the file's own record, a list in another shape — was
// judged by the other alone: a place without a row was "none" on the pages and "not_listed", level 0, freshness
// "current" in the CSV. Now the record that vouches for LESS decides, and anything in `degraded` that cannot be read
// as "this source is fine" marks it reused.
{
  const bad = () => ({ url: 'https://www.cdc.gov.tw/x', fetched_at: t8(NOW - 72 * H), attempted_at: t8(NOW - H), ok: false, degraded: true });
  const A = (source, extra = {}) => ({ ...alertsDoc(true), ...(source === undefined ? {} : { source }), ...extra });
  const Mt = (r, extra = {}) => ({ generated_at: t8(NOW - 30 * M), sources: r ? { alerts: r, epidemics: good() } : { epidemics: good() }, ...extra });
  const warn = { generated_at: t8(NOW - 30 * M), regions: {}, levels: {}, sources: { mofa: { fetched_at: t8(NOW - H), ok: true } },
    countries: { NZ: { source: 'mofa', region: 'AsiaPacific', name_zh: '紐西蘭', name_en: 'New Zealand', level: 0, max_level: 0 } } };
  const col = (r, c) => String(r[CSV_COLUMNS.indexOf(c)]);
  const verdict = (meta, a) => {
    const m = buildModel({ warnings: warn, alerts: a, countries: {}, meta, state: {}, now: NOW });
    const nz = Object.fromEntries(csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: m.state, now: NOW }).map((x) => [x[1], x])).NZ;
    const f = alertsFreshness(meta, a, NOW);
    return { page: f.absence, trusted: f.trusted, status: col(nz, 'cdc_status'), lv: ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background'].map((c) => col(nz, c)).join(','),
      fresh: col(nz, 'cdc_freshness'), reason: col(nz, 'cdc_reason'), fetched: col(nz, 'cdc_fetched_at'), url: col(nz, 'cdc_source_url'), name: csvFileName('x', meta, NOW, a), big: m.dests.get('NZ').cdc };
  };
  // [name, meta.json, alerts.json, page absence, CSV freshness/reason]
  const DEG = [
    ['a real degraded publish (both files)', Mt(bad(), { degraded: ['alerts'] }), A(bad()), 'dated', 'stale/refresh_failed'],
    ['listed in meta.degraded, the record says ok', Mt(good(), { degraded: ['alerts'] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['listed in meta.degraded, meta.json has no record of it', Mt(null, { degraded: ['alerts'] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['listed, meta.json has no sources at all', { generated_at: t8(NOW), degraded: ['alerts'] }, A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.degraded is the string "alerts"', Mt(good(), { degraded: 'alerts' }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.degraded is true', Mt(good(), { degraded: true }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.degraded is { alerts: true }', Mt(good(), { degraded: { alerts: true } }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.degraded lists "Alerts"', Mt(good(), { degraded: ['Alerts'] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.degraded lists a name that is no source ("cdc")', Mt(good(), { degraded: ['cdc'] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.degraded lists a non-string', Mt(good(), { degraded: [1] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.json fine, alerts.json carries the degraded record', Mt(good(), { degraded: [] }), A(bad()), 'dated', 'stale/refresh_failed'],
    ['meta.json fine, alerts.json source.degraded true', Mt(good(), { degraded: [] }), A({ ...good(), degraded: true }), 'dated', 'stale/refresh_failed'],
    ['meta.json fine, alerts.json source.ok false', Mt(good(), { degraded: [] }), A({ ...good(), ok: false }), 'dated', 'stale/refresh_failed'],
    ['meta.json fine, alerts.json source.ok "true"', Mt(good(), { degraded: [] }), A({ ...good(), ok: 'true' }), 'unknown', 'unknown/download_unconfirmed'],
    ['meta.json fine, alerts.json source without times', Mt(good(), { degraded: [] }), A({ ok: true }), 'unknown', 'unknown/fetch_time_unknown'],
    ['meta.json fine, alerts.json source is not a record', Mt(good(), { degraded: [] }), A('ok'), 'unknown', 'unknown/download_unconfirmed'],
    ['meta.json fine, alerts.json source tells of a download after the file', Mt(good(), { degraded: [] }), A({ ...good(), fetched_at: t8(NOW - 10 * M), attempted_at: t8(NOW - 11 * M) }), 'unknown', 'unknown/download_unconfirmed'],
    ['meta.json fine, alerts.json source 30 h old', Mt(good(), { degraded: [] }), A({ ...good(), fetched_at: t8(NOW - 30 * H), attempted_at: t8(NOW - 30 * H - 10e3) }), 'dated', 'stale/fetch_too_old'],
    ['meta.json fine, alerts.json says degraded: true', Mt(good(), { degraded: [] }), A(good(), { degraded: true }), 'dated', 'stale/refresh_failed'],
    ['meta.json degraded, alerts.json source fine', Mt(bad(), { degraded: ['alerts'] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.json record degraded, list empty', Mt({ ...good(), degraded: true }, { degraded: [] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['meta.json of a later download and listed, alerts.json source fine', Mt({ ...good(), fetched_at: t8(NOW - 5 * M), attempted_at: t8(NOW - 6 * M) }, { degraded: ['alerts'] }), A(good()), 'dated', 'stale/refresh_failed'],
    ['no meta.json, alerts.json carries the degraded record', null, A(bad()), 'dated', 'stale/refresh_failed'],
    ['never downloaded (fetched_at null)', Mt({ fetched_at: null, attempted_at: t8(NOW - H), ok: false, degraded: true }, { degraded: ['alerts'] }), A({ fetched_at: null, attempted_at: t8(NOW - H), ok: false, degraded: true }), 'unknown', 'unknown/fetch_time_unknown'],
  ];
  for (const [name, meta, a, page, fr] of DEG) {
    const v = verdict(meta, a);
    const dated = page === 'dated';
    check(`r8 degraded: ${name}`, !v.trusted && v.page === page && `${v.fresh}/${v.reason}` === fr && v.fresh !== 'current'
      && (dated ? v.status === 'not_listed' && v.lv === '0,0,0,0' && v.big === 0 && /-cdc-stale\.csv$/.test(v.name)
        : v.status === 'unknown' && v.lv === ',,,' && v.big === null && /-cdc-unknown\.csv$/.test(v.name)), JSON.stringify(v));
    // an empty file under any of these is no evidence of "no notices": the levels are unusable
    check(`r8 degraded: ${name}: empty file not usable`, !alertsUsable(meta, { ...a, countries: {}, country_count: 0 }, NOW), 'usable');
  }
  // controls: one consistent publish is current; another source's degradation does not touch the levels
  for (const [name, meta, a] of [
    ['one publish', Mt(good(), { degraded: [] }), A(good())],
    ['no `degraded` list', Mt(good()), A(good())],
    ['degraded: null / false', Mt(good(), { degraded: null }), A(good(), { degraded: false })],
    ['only epidemics and flights listed', { generated_at: t8(NOW - 30 * M), sources: { alerts: good(), epidemics: bad(), flights: { ok: false } }, degraded: ['epidemics', 'flights'] }, A(good())],
    ['an older alerts.json without its own record', Mt(good(), { degraded: [] }), A(undefined)],
    ['no meta.json, alerts.json source fine', null, A(good())],
  ]) {
    const v = verdict(meta, a);
    check(`r8 control: ${name}`, v.trusted && v.page === 'none' && v.status === 'not_listed' && v.lv === '0,0,0,0' && v.fresh === 'current' && v.reason === '' && /-2026-12-20\.csv$/.test(v.name), JSON.stringify(v));
  }
  // the source URL of the CSV does not depend on which copy of the record decided
  check('r8 CSV url when the file\'s own record decides', verdict(Mt(good(), { degraded: [] }), A(bad())).url === 'https://www.cdc.gov.tw/x' && verdict(Mt(good(), { degraded: [] }), A(bad())).fetched === t8(NOW - 72 * H), JSON.stringify(verdict(Mt(good(), { degraded: [] }), A(bad()))));
  // the list itself
  const L = (degraded, sources = { alerts: {}, epidemics: {}, flights: {} }) => degradedLists({ sources, degraded }, 'alerts');
  check('r8 degradedLists', !L(undefined) && !L(null) && !L(false) && !L([]) && !L(['epidemics', 'flights']) && L(['alerts']) && L(['epidemics', 'alerts'])
    && L(' alerts ') && L(true) && L({}) && L(0) && L('') && L(['ALERTS']) && L([' alerts']) && L(['cdc']) && L([null]) && L([['alerts']])
    && L(['epidemics'], null) && !degradedLists(null, 'alerts') && !degradedLists({}, 'alerts'), 'see cases');
  // the stamp and the outbreak news read the same list
  check('r8 stamp: degraded "alerts" as a string', cdcSourceState(Mt(good(), { degraded: 'alerts' }), NOW).degraded && cdcSourceState(Mt(good(), { degraded: 'alerts' }), NOW).failed, '');
  check('r8 stamp: control', !cdcSourceState(Mt(good(), { degraded: [] }), NOW).failed, '');
  check('r8 epidemics: list in another shape', cdcDatasetAbsence(Mt(good(), { degraded: true }), 'epidemics', NOW).absence === 'dated'
    && cdcDatasetAbsence(Mt(good(), { degraded: ['Epidemics'] }), 'epidemics', NOW).absence === 'dated' && cdcDatasetAbsence(Mt(good(), { degraded: ['alerts'] }), 'epidemics', NOW).absence === 'none', '');
}
// Round 8 (#41): CN / HK / MO are rated by the Mainland Affairs Council (a hand-kept list of exactly these three), not
// by MOFA. One of them WITHOUT its MAC entry used to fall under MOFA's title and MOFA's download record ("MOFA lists
// no warning for this destination" / "not listed by MOFA"). It is a gap in the MAC list: unknown, under MAC's name.
{
  const mofaRec = { fetched_at: t8(NOW - H), ok: true };
  const W = (countries) => ({ generated_at: t8(NOW - 30 * M), regions: {}, levels: {}, sources: { mofa: mofaRec, mac: { url: 'https://www.mac.gov.tw/x', confirmed: '2026-02-02', manual: true } }, countries });
  const hk = { source: 'mac', region: 'AsiaPacific', name_zh: '香港', name_en: 'Hong Kong', level: 3, max_level: 3, date: '2026-02-02' };
  const jp = { source: 'mofa', region: 'AsiaPacific', name_zh: '日本', name_en: 'Japan', level: 1, max_level: 1 };
  const full = { ...alertsDoc(true), countries: { JP: { alerts: [{ level: 2, disease: 'x' }], max_level: 2 }, HK: { alerts: [{ level: 1, disease: 'y' }], max_level: 1 }, CN: { alerts: [{ level: 1, disease: 'y' }], max_level: 1 }, MO: { alerts: [{ level: 1, disease: 'y' }], max_level: 1 } }, country_count: 4 };
  const meta = { generated_at: t8(NOW - 30 * M), sources: { alerts: good() }, degraded: [] };
  const col = (r, c) => String(r[CSV_COLUMNS.indexOf(c)]);
  const run = (countries) => {
    const m = buildModel({ warnings: W(countries), alerts: full, countries: {}, meta, state: {}, now: NOW });
    const rows = Object.fromEntries(csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: m.state, now: NOW }).map((x) => [x[1], x]));
    const pick = (iso) => ({ d: m.dests.get(iso), csv: ['mofa_status', 'mofa_reason', 'mofa_source', 'mofa_level', 'mofa_level_max', 'mofa_scope', 'mofa_source_checked_at'].map((c) => col(rows[iso], c)).join('|'),
      zh: col(rows[iso], 'mofa_status_zh'), en: col(rows[iso], 'mofa_status_en') });
    return { m, pick };
  };
  for (const iso of ['HK', 'CN', 'MO']) {
    for (const [how, entry] of [['missing', undefined], ['has an entry of another source', { ...hk, source: 'mofa' }], ['has an entry without a source', { level: 0, max_level: 0 }], ['entry is not an object', 'x']]) {
      const countries = { JP: jp, ...(entry === undefined ? {} : { [iso]: entry }) };
      const { pick } = run(countries);
      const x = pick(iso);
      check(`r8 MAC ${iso} ${how}: model`, x.d.w === null && x.d.source === 'mac' && x.d.mofaUnknown === true && x.d.mofa === null && x.d.region === 'AsiaPacific', JSON.stringify({ w: x.d.w, source: x.d.source, u: x.d.mofaUnknown, r: x.d.region }));
      check(`r8 MAC ${iso} ${how}: CSV`, x.csv === 'unknown|mac_entry_missing|mac||||' && /^無法判定：陸委會資料中缺少此地/.test(x.zh) && /^Cannot be determined: no entry in the Mainland Affairs Council data/.test(x.en) && !/外交部資料|MOFA download/.test(x.zh + x.en), JSON.stringify(x));
      const a = mofaAbsence(W(countries), NOW, iso);
      check(`r8 MAC ${iso} ${how}: absence`, a.absence === 'unknown' && a.why === 'mac' && warningEntry(W(countries), iso) === null, JSON.stringify(a));
      // a place MOFA does rate, and one it does not list, on the same data are judged by MOFA's record as before
      check(`r8 MAC ${iso} ${how}: others`, pick('JP').csv.startsWith('ok||mofa|1|1|national|') && mofaAbsence(W(countries), NOW, 'GL').absence === 'none', pick('JP').csv);
    }
  }
  // controls: the MAC entry is there → its level, source "mac", the confirmed day; a missing warnings.json is "unavailable"
  const ok = run({ JP: jp, HK: hk }).pick('HK');
  check('r8 MAC control: HK with its MAC entry', ok.d.w && ok.d.source === 'mac' && ok.d.mofaUnknown === false && ok.csv === 'ok||mac|3|3|national|2026-02-02', JSON.stringify(ok.csv));
  check('r8 MAC control: warningEntry', warningEntry(W({ HK: hk, JP: jp }), 'HK') === W({ HK: hk }).countries.HK || warningEntry(W({ HK: hk, JP: jp }), 'HK')?.level === 3, '');
  check('r8 MAC control: MOFA place keeps a plain entry', warningEntry(W({ JP: jp }), 'JP')?.level === 1 && warningEntry(W({ JP: jp }), 'KR') === null && warningEntry(null, 'JP') === null, '');
  {
    const m = buildModel({ warnings: null, alerts: full, countries: {}, meta, state: { warnings: 'load_failed' }, now: NOW });
    const r = Object.fromEntries(csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: m.state, now: NOW }).map((x) => [x[1], x])).HK;
    check('r8 MAC: no warnings.json', col(r, 'mofa_status') === 'unavailable' && col(r, 'mofa_reason') === 'warnings_load_failed' && m.dests.get('HK').source === 'mac' && m.dests.get('HK').mofaUnknown, col(r, 'mofa_status'));
  }
}
// #56 r9: the stamps judge the alerts.json on screen, by the same record as the "none" sentences and the CSV. Every
// record of the table as the file's OWN record, next to a meta.json that says all is well — and the other way round.
{
  const Mt = (r, extra = {}) => ({ sources: { alerts: r, epidemics: good() }, ...extra });
  const doc = (r, full = true) => ({ ...alertsDoc(full, genFor(r)), source: r });
  for (const [name, r, why] of CASES) {
    for (const [how, meta, a] of [['own record', Mt(good()), doc(r)], ['own record, empty file', Mt(good()), doc(r, false)], ['meta record', Mt(r), { ...doc(good()), generated_at: genFor(r) }]]) {
      const s = cdcSourceState(meta, NOW, a);
      const f = alertsFreshness(meta, a, NOW);
      check(`r9 stamp ${name} (${how})`, s.failed === !f.trusted && s.failed === !!why && s.future === (f.why === 'future') && s.unverified === (f.why === 'unverified'), JSON.stringify({ s, f }));
    }
  }
  // the older of the levels' and the outbreak news' downloads is still the time shown
  const older = rec((r) => { r.fetched_at = t8(NOW - 5 * H); r.attempted_at = t8(NOW - 5 * H); });
  check('r9 stamp: older own record gives the time', isoTime(cdcSourceState(Mt(good()), NOW, doc(older)).at) === NOW - 5 * H, '');
  check('r9 stamp: older epidemics give the time', isoTime(cdcSourceState({ sources: { alerts: good(), epidemics: older } }, NOW, doc(good())).at) === NOW - 5 * H, '');
  // a page still showing the previous file when meta.json is already newer: the time of the file on screen
  const prev = { ...alertsDoc(true, t8(NOW - 5 * H)), source: older };
  const s = cdcSourceState(Mt(good()), NOW, prev);
  check('r9 stamp: previous file on screen', !s.failed && isoTime(s.at) === NOW - 5 * H, JSON.stringify(s));
  check('r9 stamp: levels without any record', cdcSourceState({ sources: { epidemics: good() } }, NOW, alertsDoc(true)).unverified === true, '');
  check('r9 stamp: no alerts.json at hand = meta.json alone', JSON.stringify(cdcSourceState(Mt(good()), NOW, null)) === JSON.stringify(cdcSourceState(Mt(good()), NOW)) && !cdcSourceState(Mt(good()), NOW).failed, '');
  check('r9 stamp: listed in meta.degraded', cdcSourceState(Mt(good(), { degraded: ['alerts'] }), NOW, doc(good())).degraded === true, '');
}
// the record check on its own: a non-object record never vouches
check('null record', !cdcRecordCheck(null, NOW).trusted && !cdcRecordCheck(undefined, NOW).trusted, 'trusted');

const w = [0, 0, 0, 0];
for (const r of rows) r.forEach((c, i) => { if (i < 4) w[i] = Math.max(w[i], String(c).length); });
if (process.env.TABLE) for (const r of rows) console.log(r.map((c, i) => String(c).padEnd(w[i] || 0)).join(' | '));
assert.equal(fails.length, 0, `${fails.length} failures:\n${fails.join('\n')}`);
console.log(`cdc-trust: ok (${CASES.length} records × meta / alerts.source + CSV + stamp, ${rows.length} table rows)`);
