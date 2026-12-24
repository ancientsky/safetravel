// trip.html data layer: fetch helpers, link/level validation and the per-destination model.
import { clean, todayTaipei, cdcSourceState, alertsFreshness, mofaAbsence, warningEntry, MAC_ISO } from './util.js';

export async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

// Lazily loaded, cached once per page.
let textPromise = null;
let epiPromise = null;
export function loadWarningsText() {
  textPromise ||= getJSON('data/warnings-text.json').catch((e) => { textPromise = null; throw e; });
  return textPromise;
}
export function loadEpidemics() {
  epiPromise ||= getJSON('data/epidemics.json').catch((e) => { epiPromise = null; throw e; });
  return epiPromise;
}

// CDC travel medicine (travelmed.json + travelmed/<ISO>.json): loaded on demand
let tmPromise = null;
const tmDetail = new Map();
export function loadTravelmed() {
  tmPromise ||= getJSON('data/travelmed.json').catch((e) => { tmPromise = null; throw e; });
  return tmPromise;
}
export function loadTravelmedDetail(iso) {
  const k = String(iso || '');
  if (!/^[A-Z]{2}$/.test(k)) return Promise.reject(new Error('bad ISO'));
  if (!tmDetail.has(k)) tmDetail.set(k, getJSON(`data/travelmed/${k}.json`).catch((e) => { tmDetail.delete(k); throw e; }));
  return tmDetail.get(k);
}

/** tel: link for one phone number ("(04)22294411", "+66-81-666-4006"); '' when it does not look like one. */
export function telHref(s) {
  const d = String(s || '').replace(/[^\d+]/g, '');
  return /^\+?\d{6,16}$/.test(d) ? `tel:${d}` : '';
}
/** Hospital websites (from CDC's clinic list): http(s) without credentials; not every hospital serves https. */
export function webHref(u) {
  try {
    const x = new URL(String(u));
    if ((x.protocol === 'https:' || x.protocol === 'http:') && !x.username && !x.password) return x.href;
  } catch { /* not a URL */ }
  return '';
}
/** Map search for a coordinate pair (numbers only, so nothing from the data reaches the URL as text). */
export function mapsHref(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return '';
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lon.toFixed(6)}`;
}

const LINK_HOSTS = ['boca.gov.tw', 'mac.gov.tw', 'cdc.gov.tw', 'cwa.gov.tw'];
/** Data-sourced links: only https pages of BOCA, MAC, Taiwan CDC or CWA may become an href; anything else → ''. */
export function safeHref(u) {
  try {
    const x = new URL(String(u));
    const host = x.hostname.toLowerCase();
    if (x.protocol === 'https:' && !x.username && !x.password
      && LINK_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) return x.href;
  } catch { /* not a URL */ }
  return '';
}

/** MOFA level 0..4, or null for "no nationwide level / not listed". */
export function mofaLv(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 4 ? n : null;
}
/** Taiwan CDC level 0..3. */
export function cdcLv(v) {
  const n = Number(v);
  return n === 1 || n === 2 || n === 3 ? n : 0;
}

export const REGIONS = ['AsiaPacific', 'AsiaMiddleEast', 'Europe', 'Africa', 'NorthAmerica', 'LatinAmerica', 'Other'];
const ISO_RE = /^[A-Z]{2}$/;
const SKIP = new Set(['TW', 'AQ']);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

/** Highest nationwide CDC level of a destination: its own country-wide rows and the global background advisory,
 *  without the rows for one area (areaDetail / ISO 3166-2). */
export function cdcNational(alertRows) {
  return alertRows.reduce((mx, x) => (clean(x.area_zh) || clean(x.iso_sub) ? mx : Math.max(mx, cdcLv(x.level))), 0);
}

/**
 * One record per ISO code found in warnings.json, alerts.json or countries.json (minus TW / AQ).
 * `listed` = present in warnings or alerts (these make up the table); the rest are search-only.
 * `cdcTime` = when the CDC data was downloaded (meta.json sources); '' when unknown or without alerts.json.
 * `state` = { warnings, alerts }: 'ok' | 'load_failed' | 'malformed' (trip.js), kept for the CSV (#46).
 */
export function buildModel({ warnings, alerts, countries, meta, state = {}, now = Date.now() }) {
  // #41 r6: what a place WITHOUT a CDC row means (util.js alertsFreshness `absence`): 'none' / 'dated' → level 0;
  // 'unknown' (no alerts.json, or no successful download on record) → level null ("cannot be determined"), never 0
  const absence = obj(alerts) ? alertsFreshness(meta, alerts, now).absence : 'unknown';
  // likewise a place WITHOUT a MOFA entry (util.js mofaAbsence, by warnings.json's own download record): 'unknown'
  // (no warnings.json, or no successful download on record) → "cannot be determined", never "not listed"
  const mofaGone = obj(warnings) ? mofaAbsence(warnings, now).absence : 'unknown';
  const W = obj(warnings?.countries) || {};
  const A = obj(alerts?.countries) || {};
  const C = obj(countries) || {};
  const dests = new Map();
  for (const iso of new Set([...Object.keys(W), ...Object.keys(A), ...Object.keys(C)])) {
    if (!ISO_RE.test(iso) || SKIP.has(iso)) continue;
    // CN / HK / MO are rated only by their Mainland Affairs Council entry; without it the source is still MAC and the
    // rating unknown — MOFA's list and download record say nothing about them
    const macPlace = MAC_ISO.has(iso);
    const w = warningEntry(warnings, iso);
    const a = obj(A[iso]);
    const c = obj(C[iso]);
    const nameZh = tidyName(w?.name_zh || a?.name_zh || c?.zh || c?.en || iso);
    const nameEn = tidyName(w?.name_en || a?.name_en || c?.en || nameZh);
    let region = 'Other';
    if (macPlace || w?.source === 'mac') region = 'AsiaPacific';
    else if (w) region = REGIONS.includes(w.region) ? w.region : 'Other';
    const mofa = w ? mofaLv(w.level) : null;
    const mofaMax = w ? mofaLv(w.max_level) : null;
    const areas = Array.isArray(w?.areas) ? w.areas.filter(obj) : [];
    const alertRows = Array.isArray(a?.alerts) ? a.alerts.filter(obj) : [];
    const local = alertRows.filter((x) => !x.global);
    dests.set(iso, {
      iso, nameZh, nameEn, region, w, a, c,
      listed: !!(w || a),
      source: macPlace || w?.source === 'mac' ? 'mac' : 'mofa',
      mofa, mofaMax,
      mofaUnknown: !w && (macPlace || mofaGone === 'unknown'),
      // nationwide level is lower than an area's (or only areas are rated)
      partial: !!w && mofaMax != null && mofaMax > (mofa ?? 0),
      areas,
      cdc: alertRows.length ? cdcLv(a.max_level) : absence === 'unknown' ? null : 0,
      cdcNational: cdcNational(alertRows),
      alerts: alertRows,
      local,
      diseases: [...new Set(local.map((x) => clean(x.disease)).filter(Boolean))],
      // search keys (NFKC, lower-case, 臺→台, no spaces)
      keys: [nameZh, nameEn, w?.name_zh, w?.name_en, a?.name_zh, a?.name_en, c?.zh, c?.en]
        .filter(Boolean).map(normKey),
    });
  }
  const list = [...dests.values()].filter((d) => d.listed);
  // the source's own download time only: unknown stays '' (alerts.json's export time is not a CDC time, #56)
  const cdcTime = obj(alerts) ? (cdcSourceState(meta, now, alerts)?.at || '') : '';
  // meta + state: for the research CSV (trip-csv.js): source clocks and why a file is missing (#46)
  return { dests, list, warnings: obj(warnings), alerts: obj(alerts), cdcTime, meta: obj(meta), state, cdcAbsence: absence, mofaAbsence: mofaGone };
}

// BOCA titles occasionally leak a trailing "(YYYY-MM-DD)" into a name.
const tidyName = (s) => clean(s).replace(/\s*[(（]\d{4}-\d{2}-\d{2}[)）]\s*$/, '');

export function normKey(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/臺/g, '台').replace(/[\s·・,，.'’()（）-]+/g, '');
}

/** YYYY-MM-DD of today (Taipei) shifted by -days / -months. */
export function dayAgo({ days = 0, months = 0 } = {}) {
  const d = todayTaipei();
  if (months) d.setUTCMonth(d.getUTCMonth() - months);
  if (days) d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
