// Shared application state and a tiny event bus.
import { levelNum, alertsShapeOk, alertsFreshness } from './util.js';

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
  return state.data.warnings?.countries?.[iso] || null;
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
 * load, and for a file that loaded but is malformed or incomplete (#41): levels are unknown, not 0.
 */
const shapeSeen = new WeakMap();
export function levelsKnown() {
  const a = state.data.alerts;
  if (!a || typeof a !== 'object') return false;
  if (!shapeSeen.has(a)) shapeSeen.set(a, alertsShapeOk(a));
  return shapeSeen.get(a);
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
 * or the file is malformed / truncated: levels unknown, never 0), 'stale' (a valid but old snapshot, util.js
 * alertsFreshness: show it with its date, never as a confident "none") and 'ok'. Only 'ok' may show a plain zero.
 */
export function levelsState(now = Date.now()) {
  if (!levelsKnown()) return state.alertsStatus === 'loading' && !state.data.alerts ? 'loading' : 'failed';
  return alertsFreshness(state.data.meta, state.data.alerts, now).stale ? 'stale' : 'ok';
}
/** Data time of the levels on screen (ms, NaN when unknown) and whether it comes from the CDC download or the publish. */
export function levelsTime(now = Date.now()) {
  const f = alertsFreshness(state.data.meta, state.data.alerts, now);
  return { at: f.at, basis: f.basis, failed: f.failed };
}
/** Taiwan CDC's own page of travel health notice levels (shown when alerts.json could not be read). */
export const CDC_LEVELS_URL = 'https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09';

export function alertsOf(iso) {
  return state.data.alerts?.countries?.[iso]?.alerts || [];
}
/**
 * Is this a nationwide notice Taiwan CDC lists for nearly every place? Either a confirmed worldwide advisory (row flag
 * `global`) or a candidate in alerts.json `global` (the same disease + level listed for 150 places or more, scope not
 * confirmed, #62). Such a notice says nothing about one origin in particular, so the board's three disease chips and
 * the spotlight leave it out. That is a choice of what to show first, never a claim about scope: the row still counts
 * towards the country's level and is listed on its card as the country's own notice.
 */
export function isBackgroundRow(r) {
  if (!r) return false;
  if (r.global === true) return true;
  if (r.area_zh || r.iso_sub) return false;
  const gl = state.data.alerts?.global;
  return Array.isArray(gl) && gl.some((g) => g && g.disease === r.disease && Number(g.level) === Number(r.level));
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
    g.areas = g.rows.filter((r) => r.area_zh || r.area_en);
    g.national = g.rows.some((r) => !(r.area_zh || r.area_en));
  }
  groups.sort((a, b) => b.level - a.level || b.effective.localeCompare(a.effective));
  return groups;
}

export function routesTo(iso) {
  return (state.data.flights?.routes || []).filter((r) => r.country === iso);
}
