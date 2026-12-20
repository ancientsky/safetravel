// Shared application state and a tiny event bus.
import { levelNum, alertsShapeOk, alertsFreshness, alertsUsable, warningEntry, mofaAbsence, MAC_ISO } from './util.js';

export const state = {
  lang: 'zh-Hant',
  theme: 'dark',
  data: {
    alerts: null, meta: null, flights: null, world: null, countries: null, epidemics: null,
    warnings: null, // MOFA (BOCA) / MAC travel warnings, loaded after the critical data
    worldNames: new Map(),
  },
  epidemicsStatus: 'idle', // idle | loading | ready | error
  alertsStatus: 'loading', // loading | ready | failed (alerts.json: setAlerts), for levelsState() (#41)
  byCountry: new Map(), // iso -> epidemic items (date desc)
  selected: null,
  filter: new Set(), // CDC levels to highlight; empty = all
  layer: 'cdc', // map colouring: 'cdc' (CDC health advisories) | 'mofa' (MOFA/MAC travel warnings)
  wfilter: new Set(), // travel-warning levels to highlight (MOFA layer); empty = all
  flightsOn: true,
  flightDir: 'in', // routes: 'in' arrivals only (default) | 'both' directions
  hubs: ['TPE'], // airports whose routes are on the map (menu → airport routes); Taoyuan by default
  patterns: true, // levels 2 and 3 also carry a pattern on the map, so they do not rely on colour alone
  legendMin: false, // legend collapsed to its title bar
  legendDockOpen: false, // legend opened by hand while a left-docked arrivals board collapses it
  spotlight: { iso: null, playing: true },
  mapPinned: false, // true while an overlay owns the map view (outbreak route watch): the tour does not move the map
  fps: 0,
  errors: [],
};

const bus = new EventTarget();
export function on(type, fn) {
  const h = (e) => fn(e.detail);
  bus.addEventListener(type, h);
  return () => bus.removeEventListener(type, h);
}
export function emit(type, detail) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}

// Taiwan airports with a route layer: Taoyuan (flights.json top level) and flights.json `hubs`
export const HUB_ORDER = ['TPE', 'TSA', 'RMQ', 'TNN', 'KHH'];
/** { code, hub, routes, totals, date } of one airport, or null when flights.json has nothing for it. */
export function hubData(code) {
  const f = state.data.flights;
  if (!f) return null;
  if (code === 'TPE') return Array.isArray(f.routes) && f.hub ? { code, hub: f.hub, routes: f.routes, totals: f.totals, date: f.date } : null;
  const h = f.hubs?.[code];
  return h && h.hub && Array.isArray(h.routes) ? { code, hub: h.hub, routes: h.routes, totals: h.totals, date: h.date } : null;
}
/** The airports that have routes to draw (a day without international flights has none), in map order. */
const drawable = (c) => hubData(c)?.routes.length > 0;
export const availableHubs = () => HUB_ORDER.filter(drawable);
/** The switched-on airports that have routes, in map order. */
export const activeHubs = () => HUB_ORDER.filter((c) => state.hubs.includes(c) && drawable(c));

export function levelOf(iso) {
  return levelNum(state.data.alerts?.countries?.[iso]?.max_level); // always 0..3
}
/** MOFA/MAC travel-warning entry of a country (null when none is published). */
export function warningOf(iso) {
  // CN / HK / MO only by their MAC entry (util.js warningEntry)
  return warningEntry(state.data.warnings, iso);
}
/** Whether the place is rated by the Mainland Affairs Council (CN / HK / MO, with or without their entry). */
export const warnMac = (iso) => MAC_ISO.has(iso) || warningOf(iso)?.source === 'mac';
/**
 * What a place WITHOUT a travel-warning entry means now (util.js mofaAbsence, the rule of m.html and trip.html, #41):
 * null when it has an entry or warnings.json is not loaded, else { absence: 'none' | 'dated' | 'unknown', at, why }.
 * 'none' = MOFA really lists no warning; 'dated' = none in an older download of time `at`; 'unknown' = cannot be
 * determined (an unconfirmed download, or CN / HK / MO missing from the MAC list: why 'mac').
 */
export function warnGone(iso, now = Date.now()) {
  if (!state.data.warnings || warningOf(iso)) return null;
  return mofaAbsence(state.data.warnings, now, iso);
}
/** Whole-country travel-warning level, always 0..4 (0 = none issued / regional only). */
export function warnLevel(iso) {
  const l = Number(warningOf(iso)?.level);
  return Number.isInteger(l) && l >= 0 && l <= 4 ? l : 0;
}
/** Highest level of a regional warning when it is above the whole-country level, else 0. */
export function warnPartial(iso) {
  const l = Number(warningOf(iso)?.max_level);
  return Number.isInteger(l) && l > warnLevel(iso) && l <= 4 ? l : 0;
}
/**
 * The regional MOFA warnings rated above the whole-country level (every rated area when there is no national
 * level, e.g. PS 加薩走廊), highest first. Areas at or below the national level add nothing and are left out.
 */
export function warnAreasAbove(iso) {
  const areas = warningOf(iso)?.areas;
  const base = warnLevel(iso);
  return (Array.isArray(areas) ? areas : [])
    .filter((a) => { const l = Number(a?.level); return Number.isInteger(l) && l > base && l <= 4; })
    .sort((a, b) => b.level - a.level);
}
export const mofaMode = () => state.layer === 'mofa' && !!state.data.warnings;

/**
 * alerts.json is loaded and complete (util.js alertsShapeOk): levelOf() 0 then means "no notice". False after a failed
 * load, and for a file that loaded but is malformed or incomplete (#41): levels are unknown, not 0. Also false for an
 * EMPTY file that the download record does not vouch for (util.js alertsUsable, #41 r4): a reused or never-downloaded
 * empty snapshot is not "no notices anywhere".
 */
const shapeSeen = new WeakMap();
export function levelsKnown(now = Date.now()) {
  const a = state.data.alerts;
  if (!a || typeof a !== 'object') return false;
  if (!shapeSeen.has(a)) shapeSeen.set(a, alertsShapeOk(a));
  if (!shapeSeen.get(a)) return false;
  return Object.keys(a.countries).length > 0 || alertsUsable(state.data.meta, a, now);
}
/** Store a downloaded alerts.json, only when it is valid (else null: levels unknown, #41). True when stored. */
export function setAlerts(a) {
  const ok = alertsShapeOk(a);
  if (a && !ok) state.errors.push('alerts.json: incomplete or malformed');
  state.data.alerts = ok ? a : null;
  state.alertsStatus = ok ? 'ready' : 'failed';
  return ok;
}
/**
 * The four states of the advisory levels on screen (#41): 'loading' (not downloaded yet), 'failed' (download failed,
 * the file is malformed / truncated, or an empty snapshot nobody vouches for: levels unknown, never 0), 'stale' (a
 * usable snapshot that util.js alertsFreshness does not trust — old, reused after a failed update, or without a
 * download record; levelsWhy() says which: shown with its date, never as a confident "none") and 'ok'. Only 'ok' may
 * show a plain zero.
 */
export function levelsState(now = Date.now()) {
  if (!levelsKnown(now)) return state.alertsStatus === 'loading' && !state.data.alerts ? 'loading' : 'failed';
  return alertsFreshness(state.data.meta, state.data.alerts, now).trusted ? 'ok' : 'stale';
}
/** A valid but EMPTY alerts.json that the download record does not vouch for (#41 r4): levels unknown, and the notice
 *  says the latest update failed rather than "could not be loaded". */
export const levelsUnvouched = (now = Date.now()) => !!state.data.alerts && !levelsKnown(now);
/** The i18n key for the notice about an EMPTY snapshot nobody vouches for (#41 r5): `base` ("the latest Taiwan CDC
 *  update failed") when the record says so, else `${base}_old` / `_future` / `_unverified`, so the notice never blames
 *  Taiwan CDC for an old record, this device's clock or a record that just does not confirm the download. */
export function unvouchedKey(base, now = Date.now()) {
  const why = alertsFreshness(state.data.meta, state.data.alerts, now).why;
  return why === 'old' || why === 'future' || why === 'unverified' ? `${base}_${why}` : base;
}
/** Why the levels on screen are not trusted (#41 r4, r5): 'old' | 'reused' | 'unverified' | 'future' ('' when trusted). */
export function levelsWhy(now = Date.now()) {
  return alertsFreshness(state.data.meta, state.data.alerts, now).why;
}
/**
 * The i18n key for a "none" / 0 sentence (#41 r4): `key` itself when the levels are trusted; `${key}_stale` for an old
 * snapshot ("in the old data of <time>"); `${key}_unsure` for a reused or unrecorded one ("in the data of <time>, the
 * latest update failed"). With no known data time a zero cannot be dated at all: 'levels_none_unknown' ("cannot be
 * determined"). A data time later than this device's clock (#41 r5) cannot be dated either: 'levels_none_future'
 * ("cannot be confirmed; check this device's clock"). Use with levelsTime().at as {time}.
 */
export function noneKey(key, now = Date.now()) {
  const f = alertsFreshness(state.data.meta, state.data.alerts, now);
  if (f.trusted) return key;
  if (f.why === 'future') return 'levels_none_future';
  if (f.unknown) return 'levels_none_unknown';
  if (f.absence === 'unknown') return 'levels_none_unconfirmed'; // #41 r6: no successful download on record → unknown
  return f.why === 'old' ? `${key}_stale` : `${key}_unsure`;
}
/**
 * May the levels on screen drop a place (an "only level 2+" filter, a count of risky flights) or call a missing row
 * level 0 (#41 r6)? Only when they are known AND the download record shows a successful download (util.js
 * alertsFreshness `absence` is not 'unknown'). Otherwise a filter is paused, like for unknown levels: a flight from a
 * place without a row must not disappear as "level 0".
 */
export function levelsFilterable(now = Date.now()) {
  return levelsKnown(now) && alertsFreshness(state.data.meta, state.data.alerts, now).absence !== 'unknown';
}
/** Data time of the levels on screen (ms, NaN when unknown) and whether it comes from the CDC download or the publish. */
export function levelsTime(now = Date.now()) {
  const f = alertsFreshness(state.data.meta, state.data.alerts, now);
  return { at: f.at, basis: f.basis, failed: f.failed, why: f.why };
}
/** Taiwan CDC's own page of travel health notice levels (shown when alerts.json could not be read). */
export const CDC_LEVELS_URL = 'https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09';

export function alertsOf(iso) {
  return state.data.alerts?.countries?.[iso]?.alerts || [];
}
/**
 * Is this alerts.json row a local (sub-national) notice? It names an area, or carries only an area code (`iso_sub`,
 * e.g. CN-GD) with no name: a local notice whose area Taiwan CDC did not name, never the whole country (#62).
 */
export function isAreaRow(r) {
  const s = (v) => String(v ?? '').trim();
  return !!(r && (s(r.area_zh) || s(r.area_en) || s(r.iso_sub)));
}
/**
 * Is this a nationwide notice Taiwan CDC lists for nearly every place? Either a confirmed worldwide advisory (row flag
 * `global`, also on the `unlisted` items a declaration adds to places CDC's country list leaves out) or a candidate in alerts.json `global` (the same disease + level listed for 150 places or more, scope not
 * confirmed, #62). Such a notice says nothing about one origin in particular, so the board's three disease chips and
 * the spotlight leave it out. That is a choice of what to show first, never a claim about scope: the row still counts
 * towards the country's level and is listed on its card as the country's own notice.
 */
export function isBackgroundRow(r) {
  if (!r) return false;
  if (r.global === true) return true;
  if (isAreaRow(r)) return false;
  // a candidate (count only, scope not confirmed) covers the national rows of its disease + level. A CONFIRMED entry
  // covers exactly the rows the export marked `global` (the notice version the maintainer checked): another national
  // row of that disease + level is the place's own notice (e.g. re-issued for it) and keeps its chip.
  const gl = state.data.alerts?.global;
  return Array.isArray(gl) && gl.some((g) => g && g.status !== 'confirmed' && g.disease === r.disease && Number(g.level) === Number(r.level));
}
/**
 * Group a country's advisories by (disease, level): sub-national rows of the same disease/level
 * (e.g. 新型A型流感 L2 in many Chinese provinces) collapse into one group.
 * Groups are sorted by level desc, then newest effective date desc.
 */
export function groupAlerts(iso) {
  const byKey = new Map();
  for (const a of alertsOf(iso)) {
    const level = levelNum(a.level); // always 0..3, safe to interpolate into class names
    const k = `${level}|${a.disease}`;
    if (!byKey.has(k)) byKey.set(k, { disease: a.disease, level, effective: a.effective || '', rows: [] });
    const g = byKey.get(k);
    g.rows.push(a);
    if ((a.effective || '') > g.effective) g.effective = a.effective;
  }
  const groups = [...byKey.values()];
  for (const g of groups) {
    g.rows.sort((x, y) => (y.effective || '').localeCompare(x.effective || ''));
    g.areas = g.rows.filter(isAreaRow); // #62: a code-only row is an (unnamed) area, not the whole country
    g.national = g.rows.some((r) => !isAreaRow(r));
  }
  groups.sort((a, b) => b.level - a.level || b.effective.localeCompare(a.effective));
  return groups;
}

export function routesTo(iso) {
  return (state.data.flights?.routes || []).filter((r) => r.country === iso);
}
