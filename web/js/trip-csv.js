// trip.html "all destinations" CSV for research use (#46). Pure functions, no DOM, independent of the page language:
// the same data exported from the Chinese and the English page gives the same bytes.
//
// Layout (docs/DATA_CONTRACT.md "trip CSV"): UTF-8 with BOM, CRLF, every cell quoted; one header row of fixed ASCII
// snake_case names; coded values in ASCII (levels as digits, ISO dates, status / reason codes); lists joined with ";"
// in data order; rows sorted by ISO code. A level cell is empty when the level is unknown: the source could not be read
// (status "unavailable"), or the place has no row in a file whose download record shows no successful download
// (status "unknown", #41 r6; a 0 for a scope without rows is left empty too). A CDC level 0 with status "not_listed" is
// a true zero (no row for the place in a file whose download is on record; cdc_freshness says how current it is).
// The MOFA columns follow the same rule through warnings.json's own download record (util.js mofaAbsence): a place
// without an entry is "not_listed" only when a successful download is on record (mofa_reason says when it is not the
// latest), otherwise "unknown".
// Human-readable Chinese / English label columns follow the machine columns (suffix _zh / _en).
import zh from '../i18n/trip-zh-Hant.js';
import en from '../i18n/trip-en.js';
import { clean, cdcRecordCheck, alertsRecord, mofaAbsence, isoTime, parseDay, ALERTS_STALE_HOURS, MAC_ISO } from './util.js';

export const CSV_SCHEMA = 'safetravel-trip-csv/3';

/** Machine columns, then label columns. Order and names are part of the schema (bump CSV_SCHEMA when they change). */
export const CSV_COLUMNS = [
  'schema_version', 'iso2', 'name_zh', 'name_en', 'region',
  // MOFA / MAC travel warning (warnings.json)
  'mofa_status', 'mofa_reason', 'mofa_source', 'mofa_level', 'mofa_level_max', 'mofa_scope', 'mofa_updated',
  'mofa_url', 'mofa_source_checked_at',
  // Taiwan CDC travel health notice (alerts.json + meta.json sources.alerts)
  'cdc_status', 'cdc_reason', 'cdc_freshness', 'cdc_level_max', 'cdc_level_national', 'cdc_level_area_max',
  'cdc_level_global_background', 'cdc_max_scope', 'cdc_effective', 'cdc_diseases_national', 'cdc_diseases_area',
  'cdc_diseases_global', 'cdc_fetched_at', 'cdc_attempted_at', 'cdc_source_url',
  // labels (both languages, whatever the page language)
  'region_zh', 'region_en', 'mofa_level_zh', 'mofa_level_en', 'cdc_level_max_zh', 'cdc_level_max_en',
  'cdc_diseases_en', 'mofa_status_zh', 'mofa_status_en', 'cdc_status_zh', 'cdc_status_en',
  // #62 (schema 3, added at the end): where the global notices come from — Taiwan CDC's website lists them as
  // worldwide ("cdc_website_worldwide"); "cdc_website_worldwide_unlisted" = the place is not in CDC's country list
  'cdc_global_basis', 'cdc_global_basis_zh', 'cdc_global_basis_en',
];

const SEP = ';';
const DAY_RE = /^\d{4}-\d{2}-\d{2}/;
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
// a date cell holds a real calendar day or nothing: a day the calendar does not have (02-30) is left empty (#46 r7)
const day = (s) => { const d = (DAY_RE.exec(String(s || '')) || [''])[0]; return d && parseDay(d) ? d : ''; };
const lv3 = (v) => { const n = Number(v); return n === 1 || n === 2 || n === 3 ? n : 0; };
const lv4 = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 4 ? n : null; };

/** ISO 8601 in Asia/Taipei with seconds ("2026-12-19T16:46:17+08:00") of a moment in ms or a time string of the data
 *  (util.js isoTime: a real moment, never a rolled-over 02-30 or 24:00); '' when missing or not a time. */
export function isoTaipei(ts) {
  if (!ts) return '';
  const t = typeof ts === 'number' ? ts : isoTime(ts);
  if (!Number.isFinite(t) || Math.abs(t) > 8.64e15 - 864e5) return '';
  return `${new Date(t + 8 * 3600e3).toISOString().slice(0, 19)}+08:00`;
}

/** Scope of one alerts.json row: global background (flag set by the pipeline), one area, or the whole country. */
export function cdcRowScope(x) {
  if (x.global === true) return 'global';
  return clean(x.area_zh) || clean(x.iso_sub) ? 'area' : 'national';
}

/**
 * Freshness of the CDC download, judged at `now` (the export moment, not when the page loaded its data) by THE rule of
 * the pages (util.js cdcRecordCheck / alertsFreshness, #41 r5, r6). The record is meta.json sources.alerts, or — like
 * the pages — alerts.json's own `source` when meta.json has none. In this order: a download or attempt time later than
 * the export moment (beyond util.js CDC_CLOCK_SKEW_MIN) → "unknown" / fetch_time_future; no readable fetched_at →
 * "unknown" / fetch_time_unknown; a record that does not show a successful download (ok not a boolean, an unreadable
 * attempted_at, a download that ends long after its attempt, degraded not a boolean) → "unknown" /
 * download_unconfirmed; ok:false, degraded:true or listed in meta.json `degraded` → "stale" / refresh_failed (the kept
 * file is the last successful download); a successful download ALERTS_STALE_HOURS (26 h) old or more → "stale" /
 * fetch_too_old (#46, #56). Only a record cdcRecordCheck trusts is "current". `absence` = util.js alertsFreshness
 * `absence`: what a place without a row means ('none' → 0, 'dated' → 0 of an older download, 'unknown' → empty).
 */
export function cdcFreshness(meta, now = Date.now(), alerts = null) {
  // the record that describes THIS alerts.json (util.js alertsRecord, #46 r7): a record of a download later than the
  // file was published speaks of another file, and vouches for nothing here
  const { s, listed, fits } = alertsRecord(meta, alerts, now);
  if (!s) return { freshness: 'unknown', reason: obj(meta) ? 'fetch_time_unknown' : 'meta_unavailable', fetched: '', attempted: '', url: '', absence: 'unknown' };
  const c = cdcRecordCheck(s, now, listed, fits);
  // times as the record has them, '' when not a readable download time (a date alone, epoch 0, a number …)
  const fetched = Number.isFinite(c.at) ? isoTaipei(s.fetched_at) : '';
  const attempted = Number.isFinite(c.attempted) ? isoTaipei(s.attempted_at) : '';
  // (alerts.json's own copy of the record has no URL: the one of meta.json's record is the same source)
  const u = s.url ?? meta?.sources?.alerts?.url;
  const url = typeof u === 'string' && /^https:\/\//.test(u) ? u : '';
  const absence = c.trusted ? 'none' : c.recorded ? 'dated' : 'unknown';
  const [freshness, reason] = recordVerdict(c, !!fetched);
  return { freshness, reason, fetched, attempted, url, absence };
}

/** [freshness, reason code] of one checked download record (util.js cdcRecordCheck), in the order of the contract. */
function recordVerdict(c, hasTime) {
  if (c.future) return ['unknown', 'fetch_time_future'];
  if (!hasTime) return ['unknown', 'fetch_time_unknown'];
  // #41 r6: an old or reused record that does not even show its download is unconfirmed, not "an older download"
  if (!c.recorded) return ['unknown', 'download_unconfirmed'];
  if (c.reused) return ['stale', 'refresh_failed'];
  if (c.ageH >= ALERTS_STALE_HOURS) return ['stale', 'fetch_too_old'];
  if (!c.trusted) return ['unknown', 'download_unconfirmed'];
  return ['current', ''];
}

/**
 * What a place WITHOUT an entry in warnings.json means at `now`, by the rule of the quick-check page (util.js
 * mofaAbsence, #41): judged by the file's own record sources.mofa, which must fit the file's generated_at. `absence`
 * 'none' → "not_listed"; 'dated' → "not_listed" with the reason it is not the latest (refresh_failed / fetch_too_old);
 * 'unknown' → status "unknown". `reason` uses the codes of cdcFreshness; `fetched` = the download time, '' when not
 * readable. Places WITH an entry are not touched by this: their level is what the file says.
 */
export function mofaListing(warnings, now = Date.now()) {
  const m = mofaAbsence(warnings, now);
  if (!m.check) return { absence: 'unknown', reason: 'fetch_time_unknown', fetched: '' };
  const fetched = Number.isFinite(m.at) ? isoTaipei(warnings.sources.mofa.fetched_at) : '';
  return { absence: m.absence, reason: recordVerdict(m.check, !!fetched)[1], fetched };
}

/** Download name: `<base>-<export day, Taipei>.csv`, plus `-cdc-stale` / `-cdc-unknown` when the CDC part is not
 *  current at `now`, so a file kept for later still says so on its name (#46, #56). */
export function csvFileName(base, meta, now = Date.now(), alerts = null) {
  const f = cdcFreshness(meta, now, alerts).freshness;
  return `${base}-${isoTaipei(now).slice(0, 10)}${f === 'current' ? '' : `-cdc-${f}`}.csv`;
}

function labels(dict, key, p = {}) {
  const v = dict[key] ?? zh[key];
  if (v == null) return '';
  return typeof v === 'function' ? v(p) : String(v);
}

/**
 * Rows (arrays of strings/numbers in CSV_COLUMNS order) for `dests` (model records from trip-data.js buildModel).
 * state: { warnings: 'ok'|'load_failed'|'malformed', alerts: 'ok'|'load_failed'|'malformed' }; now: the export moment
 * (freshness is judged then, so a page left open for hours does not export its old data as current).
 */
export function csvRows(dests, { warnings, alerts, meta, state = {}, now = Date.now() }) {
  const W = obj(warnings);
  const A = obj(alerts);
  const wState = W ? 'ok' : (state.warnings === 'malformed' ? 'malformed' : 'load_failed');
  const aState = A ? 'ok' : (state.alerts === 'malformed' ? 'malformed' : 'load_failed');
  const fresh = cdcFreshness(meta, now, A);
  const mList = W ? mofaListing(W, now) : null;
  const regionOf = (key, L) => (key === 'Other' ? labels(L === 'en' ? en : zh, 'region_Other') : (W?.regions?.[key]?.[L] || key));
  const disease = (n, L) => clean(A?.diseases?.[n]?.[L] || n);
  const mofaText = (lv, src, L) => {
    const dict = L === 'en' ? en : zh;
    if (lv == null) return '';
    if (src === 'mac' && lv >= 1) return labels(dict, `mac_full_${lv}`);
    return W?.levels?.[lv]?.[L] || labels(dict, `mofa_full_${lv}`);
  };
  const cdcText = (lv, L) => (lv ? A?.levels?.[lv]?.[L] || labels(L === 'en' ? en : zh, `cdc_full_${lv}`) : labels(L === 'en' ? en : zh, 'cdc_full_0'));
  // `src` 'mofa': a reason whose wording names its source has a MOFA wording too (csv_rs_mofa_<reason>)
  const statusText = (L, status, reason, src = '') => {
    const dict = L === 'en' ? en : zh;
    // (a missing MAC entry is unknown for a reason of its own, not for an unconfirmed download)
    const s = labels(dict, reason === 'mac_entry_missing' ? 'mofa_unknown' : `csv_st_${status}`);
    const why = reason ? (src && labels(dict, `csv_rs_${src}_${reason}`)) || labels(dict, `csv_rs_${reason}`) : '';
    return why ? `${s}${labels(dict, 'csv_st_sep')}${why}` : s;
  };

  return [...dests].sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0)).map((d) => {
    let w = obj(d.w);
    // ---- MOFA / MAC
    // no entry in a file whose own download record shows no successful download is unknown, not "not listed"; an
    // older successful download keeps "not_listed" and says why it is not the latest (same rule as the quick check)
    // CN / HK / MO are rated by the Mainland Affairs Council only (a hand-kept list): without their MAC entry the
    // rating is unknown and the source is still MAC — MOFA's list and download record say nothing about them
    const macGap = !!W && MAC_ISO.has(d.iso) && !(w && w.source === 'mac');
    if (macGap) w = null;
    const mStatus = !W ? 'unavailable' : w ? 'ok' : macGap || mList.absence === 'unknown' ? 'unknown' : 'not_listed';
    const mReason = !W ? `warnings_${wState}` : w ? '' : macGap ? 'mac_entry_missing' : mList.reason;
    const mSource = w ? (w.source === 'mac' ? 'mac' : 'mofa') : macGap ? 'mac' : '';
    const mLevel = w ? lv4(w.level) : null;
    const mMax = w ? lv4(w.max_level) : null;
    const mScope = !w ? '' : mLevel != null ? 'national' : mMax != null ? 'areas_only' : '';
    const srcInfo = w ? obj(W?.sources?.[mSource]) : null;
    // when the source was read: of a place without an entry, the MOFA download its absence is judged by
    const mChecked = srcInfo ? (isoTaipei(srcInfo.fetched_at) || day(srcInfo.confirmed)) : W && !w && !macGap ? mList.fetched : '';
    const mUrl = w && typeof w.url === 'string' && /^https:\/\//.test(w.url) ? w.url : '';

    // ---- Taiwan CDC
    const rows = A ? (Array.isArray(obj(A.countries?.[d.iso])?.alerts) ? A.countries[d.iso].alerts.filter(obj) : []) : [];
    // #41 r6: no row in a file whose download record shows no successful download is unknown, not a true zero
    const cStatus = !A ? 'unavailable' : rows.length ? 'ok' : fresh.absence === 'unknown' ? 'unknown' : 'not_listed';
    const cReason = !A ? `alerts_${aState}` : fresh.reason;
    const by = { national: [], area: [], global: [] };
    for (const x of rows) by[cdcRowScope(x)].push(x);
    const maxOf = (list) => list.reduce((m, x) => Math.max(m, lv3(x.level)), 0);
    const cMax = maxOf(rows);
    const top = rows.filter((x) => cMax && lv3(x.level) === cMax);
    const scopes = ['national', 'area', 'global'].filter((k) => top.some((x) => cdcRowScope(x) === k));
    const since = top.map((x) => day(x.effective)).filter(Boolean).sort()[0] || '';
    const names = (list) => [...new Set(list.map((x) => clean(x.disease)).filter(Boolean))];
    const allDiseases = names(rows);
    // CDC level cells stay empty (unknown) without a usable alerts.json, never 0; and with no successful download on
    // record a 0 (no row for the place, or none for a scope) is unknown too (#41 r6)
    const A_ = (v) => (!A || cStatus === 'unknown' || (v === 0 && fresh.absence === 'unknown') ? '' : v);
    const lvLabel = (L) => (!A || cStatus === 'unknown' ? '' : cdcText(cMax, L));
    const basis = !by.global.length ? '' : by.global.some((x) => x.unlisted === true) ? 'cdc_website_worldwide_unlisted' : 'cdc_website_worldwide';
    const basisKey = basis === 'cdc_website_worldwide_unlisted' ? 'csv_gb_worldwide_unlisted' : 'csv_gb_worldwide';

    const machine = [
      CSV_SCHEMA, d.iso, d.nameZh, d.nameEn, d.region,
      mStatus, mReason, mSource, mLevel ?? '', mMax ?? '', mScope, day(w?.date), mUrl, mChecked,
      cStatus, cReason, A ? fresh.freshness : '', A_(cMax), A_(maxOf(by.national)), A_(maxOf(by.area)), A_(maxOf(by.global)),
      scopes.join(SEP), since, names(by.national).join(SEP), names(by.area).join(SEP), names(by.global).join(SEP),
      A ? fresh.fetched : '', A ? fresh.attempted : '', A ? fresh.url : '',
    ];
    const label = [
      regionOf(d.region, 'zh'), regionOf(d.region, 'en'),
      w ? (mLevel == null ? (mMax != null ? labels(zh, 'mofa_regional_only') : '') : mofaText(mLevel, mSource, 'zh')) : '',
      w ? (mLevel == null ? (mMax != null ? labels(en, 'mofa_regional_only') : '') : mofaText(mLevel, mSource, 'en')) : '',
      lvLabel('zh'), lvLabel('en'),
      allDiseases.map((n) => disease(n, 'en')).join(SEP),
      statusText('zh', mStatus, mReason, 'mofa'), statusText('en', mStatus, mReason, 'mofa'),
      statusText('zh', cStatus, cReason), statusText('en', cStatus, cReason),
      basis, basis ? labels(zh, basisKey) : '', basis ? labels(en, basisKey) : '',
    ];
    return [...machine, ...label];
  });
}

/** One quoted cell; a leading = + - @ tab or CR gets a ' so spreadsheets do not run it as a formula. */
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Whole file: BOM + header + rows, CRLF line ends (opens directly in Excel). */
export function csvText(rows) {
  return `\uFEFF${[CSV_COLUMNS, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
