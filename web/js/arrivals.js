// Inbound flights board for airport quarantine stations: passenger flights arriving within ±60 min (±30 / ±120 /
// the whole published window on request) at the
// chosen Taiwan airport / checkpoint, with the origin country's advisory level, plus a map layer of their routes.
// Data: data/arrivals.json (docs/ARRIVALS.md), published every 10 min (30 min at night) outside git.
import {
  state, emit, levelOf, groupAlerts, isBackgroundRow, levelsKnown, levelsState, levelsTime, CDC_LEVELS_URL, noneKey, levelsUnvouched, unvouchedKey,
  levelsFilterable,
} from './state.js';
import {
  t, isEn, countryName, diseaseName, badge, levelShort,
} from './i18n.js';
import {
  esc, storageGet, storageSet, debounce, clamp, levelNum, reducedMotion, fxFrame, cancelFxFrame, glideStep, GLIDE_GAP_MS, AUTO_SCROLL_PX_S, CDC_CLOCK_SKEW_MIN, isoTime,
} from './util.js';
import { loadPlaces, airportMatches, placesComplete } from './places.js';
import { boardOrder } from './disease-routes.js';
import { poller } from './poll.js';

const d3 = window.d3;

/**
 * The diseases of a flight's origin country for its row (the board, and the quick check's flight rows): level
 * 3 → 2 → 1, vector-borne / respiratory first within level 2 and 1 (disease-routes.js), at most `n`. A notice listed
 * for nearly every place (state.js isBackgroundRow) is the same for every flight, so it takes no chip.
 */
export function boardDiseases(iso, n = 3) {
  if (!iso) return [];
  return boardOrder(groupAlerts(iso).filter((g) => !g.rows.every(isBackgroundRow))).slice(0, n);
}
const ON_KEY = 'safetravel.arrivals';
const CFG_KEY = 'safetravel.arrivals.cfg';
const POS_KEY = 'safetravel.arrivals.pos';
const MIN_FLOAT_H = 240; // a floating board always shows its controls and a flight
const WINDOWS = [30, 60, 120, 0]; // ± minutes around now; 0 = the whole published window (2 h back … 4 h ahead)
const POLL_MS = 60 * 1000;
const TICK_MS = 20 * 1000;
// unattended wall screens: the list glides down at a reading pace, rests at both ends, then starts over
const SCROLL_PX_S = AUTO_SCROLL_PX_S; // same pace as the country panel's auto-scroll (util.js)
const REST_TOP_MS = 5000;
const REST_BOTTOM_MS = 6000;
const HOLD_MS = 15000; // pause after a person touches / scrolls / clicks the list
const HOVER_HOLD_MS = 8000; // pause while a mouse is actually moving over it (a parked cursor does not block)
const STATUSES = new Set(['arrived', 'on_time', 'early', 'delayed', 'changed', 'cancelled', 'other']);
const AIRPORT_ORDER = ['TPE', 'TSA', 'KHH', 'RMQ', 'TNN', 'HUN'];
const PLANE = 'M0-5.5 1.1-1.6 5.5 1.3V2.6L1.1 1.1.8 4 2.3 5.1V6L0 5.3-2.3 6V5.1L-.8 4-1.1 1.1-5.5 2.6V1.3L-1.1-1.6Z';

const HM = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hm = (ms) => (Number.isFinite(ms) ? HM.format(ms) : '—');
const MD = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit' });
/** "07:03", or "11-09 07:03" when that moment is not today (Taipei). */
export const dayHm = (ms, now) => (!Number.isFinite(ms) ? '—' : MD.format(ms) === MD.format(now) ? hm(ms) : `${MD.format(ms)} ${hm(ms)}`);
const ts = (s) => isoTime(s); // a real time or NaN: 02-30 or 24:00 is not rolled over to another moment (#46 r7)

function readJSON(key) {
  try { return JSON.parse(storageGet(key) || 'null'); } catch { return null; }
}

/** ?arr=TPE-C (airport + checkpoint), ?arr=TPE-BC (several), ?arr=KHH, &big=1, &win=30|60|120|all, &l2=1|0 (only L2+) */
function fromUrl(standalone) {
  const q = new URLSearchParams(location.search);
  const m = /^([A-Za-z]{3})(?:-([A-Da-d]{1,4}))?$/.exec(q.get('arr') || '');
  const w = q.get('win');
  const win = w === 'all' ? 0 : WINDOWS.includes(Number(w)) && w ? Number(w) : undefined;
  const big = q.get('big') === '1' ? true : undefined;
  const l2 = q.get('l2');
  const risk = l2 === '1' ? true : l2 === '0' ? false : undefined; // like the L2+ button, for this visit only (#72)
  if (!m) return standalone && (win !== undefined || big || risk !== undefined) ? { win, big, risk } : null;
  return {
    airport: m[1].toUpperCase(), cps: m[2] ? [...new Set(m[2].toUpperCase())].sort() : [], big, win, risk,
  };
}

/**
 * The full-screen board (arrivals.html) on the same airport, checkpoints, time window and "only L2+" choice (#72):
 * boardPageHref({ airport: 'TPE', cps: ['A', 'C'], win: 0, risk: true }) → 'arrivals.html?arr=TPE-AC&win=all&l2=1'.
 * A plain URL (escape it before putting it into markup). Shared by the map page's board and m.html.
 */
export function boardPageHref({ airport, cps = [], win, risk = false } = {}) {
  const ap = /^[A-Za-z]{3}$/.test(airport || '') ? airport.toUpperCase() : 'TPE';
  const cp = (Array.isArray(cps) ? cps : []).filter((c) => /^[A-D]$/.test(c)).sort().join('');
  const w = WINDOWS.includes(Number(win)) && Number(win) ? Number(win) : 'all';
  return `arrivals.html?arr=${ap}${cp ? `-${cp}` : ''}&win=${w}&l2=${risk ? 1 : 0}`;
}

/** Canonical flight key: upper-case letters and digits only, leading zeros of the number dropped (CI0006 = CI 6). */
export const flightKey = (s) => String(s || '').normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '')
  .replace(/^([A-Z][A-Z0-9]|[0-9][A-Z])0+(?=\d)/, '$1');

/**
 * Does flight f belong to the chosen checkpoints? (no choice = all). A flight without a checkpoint (gate not yet
 * assigned, remote stand) belongs to every checkpoint of its terminal. Shared by the board and m.html.
 */
export function inCheckpoints(f, cps, checkpoints) {
  if (!cps?.length || !checkpoints?.length) return true;
  if (f.checkpoint) return cps.includes(f.checkpoint);
  const terms = checkpoints.filter((c) => cps.includes(c.id)).map((c) => String(c.terminal));
  return !terms.length || !f.terminal || terms.includes(String(f.terminal));
}
export const bestTime = (f) => ts(f.status === 'cancelled' ? f.scheduled : (f.actual || f.estimated || f.scheduled));
/** A cancelled flight never arrives: it is kept out of "arriving", the level 2+ counts and any countdown. */
export const isCancelled = (f) => f?.status === 'cancelled';
/** The airports whose flight data names baggage carousels (TDX BaggageClaim): Taoyuan only; the others never do. */
const BELT_AIRPORTS = new Set(['TPE']);
/**
 * Baggage-claim carousel of a flight (assigned before landing): { no } with its number; { no: '', tbd: true } when the
 * airport publishes carousels but the source has none for this flight yet (「轉盤 未公布」: not a fault of the board);
 * null = nothing to say: a cancelled flight, another airport, or a file from before the field existed.
 */
export function beltOf(f) {
  if (isCancelled(f) || typeof f?.carousel !== 'string') return null;
  if (/^[0-9A-Z-]{1,4}$/.test(f.carousel)) return { no: f.carousel, tbd: false };
  return BELT_AIRPORTS.has(f.airport) ? { no: '', tbd: true } : null;
}

/**
 * Freshness rule for arrivals.json, shared by the board (map page and arrivals.html) and every m.html view (#42):
 * out of date once older than STALE_FACTOR × the refresh interval + STALE_GRACE_MIN. The interval comes from the file
 * itself (refresh_minutes.day / .night, written by pipeline/arrivals.py from the same REFRESH it is scheduled with); the
 * night interval applies before refresh_minutes.night_until o'clock Taipei (NIGHT_UNTIL_DEFAULT when absent). An interval
 * that is not a whole number of minutes from 1 to REFRESH_MAX_MIN is not believed (REFRESH_DEFAULT_MIN is used), so a
 * file that claims "updated every 99999 minutes" cannot keep an old snapshot looking current (#49).
 */
export const STALE_FACTOR = 2;
export const STALE_GRACE_MIN = 5;
export const REFRESH_DEFAULT_MIN = 10;
export const NIGHT_UNTIL_DEFAULT = 5;
export const REFRESH_MAX_MIN = 180; // pipeline/validate.py ARR_REFRESH_MAX, the mirror's ARR_REFRESH_MAX
/** Minutes between two arrivals.json updates at this moment (Taipei day / night), from the file's refresh_minutes. */
export function refreshEvery(data, now = Date.now()) {
  const rm = data?.refresh_minutes;
  const nu = Number(rm?.night_until);
  const nightUntil = Number.isInteger(nu) && nu >= 0 && nu <= 23 ? nu : NIGHT_UNTIL_DEFAULT;
  const hour = Number(hm(now).slice(0, 2));
  const v = Number(hour < nightUntil ? rm?.night : rm?.day);
  return Number.isInteger(v) && v >= 1 && v <= REFRESH_MAX_MIN ? v : REFRESH_DEFAULT_MIN;
}
/**
 * Is arrivals.json out of date (rule above)? Data time = tdx_updated, else generated_at; when neither parses the age is
 * unknown, and unknown is never fresh: stale + unknown (#42), so an empty list cannot read as "no risky flights".
 * @returns {{ stale: boolean, unknown: boolean, ageMin: number|null, gen: number, limit: number }} gen = the data time
 *          (ms), NaN when unknown; limit = the age in minutes after which it counts as out of date
 */
export function arrivalsStale(data, now = Date.now()) {
  const a = ts(data?.tdx_updated);
  const gen = Number.isFinite(a) ? a : ts(data?.generated_at);
  const limit = refreshEvery(data, now) * STALE_FACTOR + STALE_GRACE_MIN;
  if (!Number.isFinite(gen)) return { stale: true, unknown: true, ageMin: null, gen: NaN, limit };
  // a data time later than this device's clock (beyond util.js CDC_CLOCK_SKEW_MIN, the mirror's 5 min, #49) has no
  // age: it is never "fresh", so an empty list cannot read as "no flights" / "0 risky flights" (#41 r6)
  if (gen > now + CDC_CLOCK_SKEW_MIN * 60000) return { stale: true, unknown: true, future: true, ageMin: null, gen, limit };
  const ageMin = Math.max(0, Math.round((now - gen) / 60000));
  return { stale: ageMin > limit, unknown: false, ageMin, gen, limit };
}

/** The airports' own flight information pages (official source to check when our copy is out of date or failed, #42). */
export const OFFICIAL_FIDS = {
  TPE: 'https://www.taoyuan-airport.com/',
  TSA: 'https://www.tsa.gov.tw/flights/international/regular?id=405402e8-1961-49f3-b2b7-13966e7b65a9&culture=1',
  RMQ: 'https://www.tca.gov.tw/?act=fids&code=regular_flight',
  TNN: 'https://www.tna.gov.tw/FlightSchedule/International',
  KHH: 'https://www.kia.gov.tw/FLIPLAN.html',
};
/** Official flight information page for an airport (Taoyuan's when the airport has none listed). */
export const officialFlightsUrl = (code) => OFFICIAL_FIDS[code] || OFFICIAL_FIDS.TPE;

/**
 * The board. `standalone` (arrivals.html): always open, fills its page, no map layer / dock / drag / close.
 * `onUser(open)`: the board was opened / closed by a person (button, close, menu, country panel), not on page load
 * (the map page gives it a browser history entry, #73).
 */
export function createArrivals({ root, button, map, openCountry, onLayout, onUser, standalone = false }) {
  const head = root.querySelector('.arr-head');
  const selAirport = root.querySelector('.arr-airport');
  const cpBtn = root.querySelector('.arr-cp-btn');
  const cpPop = root.querySelector('.arr-cp-pop');
  const statusNode = root.querySelector('.arr-status');
  const body = root.querySelector('.arr-body');
  const qInput = root.querySelector('.arr-q');
  const btnBig = root.querySelector('.arr-big');
  const btnDock = root.querySelector('.arr-dock');
  const btnMin = root.querySelector('.arr-min');
  const btnClose = root.querySelector('.arr-close');
  const swScroll = root.querySelector('.arr-scroll');

  // Flights from areas at CDC level 2 or higher: a compact filter button beside the checkpoint control (the only
  // control left on a collapsed board), and a banner under the title when the flight data has stopped updating.
  const SVG = 'http://www.w3.org/2000/svg';
  const l2Btn = document.createElement('button');
  l2Btn.type = 'button';
  l2Btn.className = 'arr-l2';
  l2Btn.dataset.risk = '';
  l2Btn.dataset.testid = 'arrivals-l2';
  l2Btn.hidden = true;
  const l2Icon = document.createElementNS(SVG, 'svg');
  l2Icon.setAttribute('viewBox', '0 0 24 24');
  l2Icon.setAttribute('aria-hidden', 'true');
  const l2Path = document.createElementNS(SVG, 'path');
  l2Path.setAttribute('d', 'M4 5.5h16l-6.2 7.3v5.4l-3.6 1.8v-7.2z');
  l2Icon.append(l2Path);
  const l2Text = document.createElement('span');
  const l2Num = document.createElement('b');
  l2Num.className = 'mono';
  l2Btn.append(l2Icon, l2Text, l2Num);
  (root.querySelector('.arr-cpf') || selAirport.closest('.arr-field'))?.after(l2Btn);
  const staleBar = document.createElement('p');
  staleBar.className = 'arr-stale-bar';
  staleBar.dataset.testid = 'arrivals-stale';
  staleBar.setAttribute('role', 'status');
  staleBar.hidden = true;
  head.after(staleBar);
  // origin levels unknown (alerts.json failed): say so instead of a board where no flight looks risky
  const levelsBar = document.createElement('p');
  levelsBar.className = 'arr-stale-bar arr-levels-bar';
  levelsBar.dataset.testid = 'arrivals-levels-failed';
  levelsBar.setAttribute('role', 'status');
  levelsBar.hidden = true;
  levelsBar.dataset.key = '';
  staleBar.after(levelsBar);
  function renderLevelsBar() {
    const st = levelsState();
    const known = levelsKnown();
    root.classList.toggle('levels-unknown', !known);
    root.classList.toggle('levels-stale', st === 'stale');
    const show = st === 'failed' || st === 'stale';
    const { at: at0, why } = levelsTime();
    const at = show ? at0 : NaN;
    const paused = known && !levelsFilterable(); // levels shown, but no successful download on record (#41 r6)
    const key = show ? `${st}|${why}|${levelsUnvouched()}|${paused}|${isEn() ? 'en' : 'zh'}|${at}` : '';
    if (levelsBar.dataset.key === key) return; // rebuilt only when it appears, goes or changes language / time
    levelsBar.dataset.key = key;
    levelsBar.dataset.state = st;
    levelsBar.hidden = !show;
    levelsBar.textContent = '';
    if (!show) return;
    const a = document.createElement('a');
    a.href = CDC_LEVELS_URL;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = `${t('m_cdc_official')} ↗`;
    // an old snapshot (#41): the levels are still shown and filtered, with their date, never as current
    // … reused after a failed update, or without a download record, says so (#41 r4)
    // … or one whose time is later than this device's clock (#41 r5): never blamed on Taiwan CDC
    const kind = why === 'reused' || why === 'unverified' || why === 'future' ? why : 'stale';
    // … and with no successful download on record the L2+ filter is paused: a flight from a place without a row is not
    // "level 0" (#41 r6)
    const time = Number.isFinite(at) ? dayHm(at, Date.now()) : t('m_time_unknown');
    const msg = st === 'stale' ? t(paused ? `arr_levels_paused_${why === 'future' ? 'future' : 'unverified'}` : `arr_levels_${kind}`, { time })
      : t(levelsUnvouched() ? unvouchedKey('arr_levels_unvouched') : 'arr_levels_failed');
    levelsBar.dataset.paused = paused ? '1' : '';
    levelsBar.append(`${msg} `, a);
  }
  function renderL2(n) {
    l2Btn.hidden = n == null;
    root.classList.toggle('has-l2', n != null);
    if (n == null) return;
    const on = !!cfg.risk;
    l2Btn.setAttribute('aria-pressed', String(on));
    l2Btn.classList.toggle('is-zero', !n || n === '—');
    l2Text.textContent = t('arr_l2');
    l2Num.textContent = String(n);
    const label = t('arr_l2_title', { n, on });
    l2Btn.title = label;
    l2Btn.setAttribute('aria-label', label);
  }

  const winNode = root.querySelector('.arr-win');
  const url = fromUrl(standalone);
  const cfg = { airport: 'TPE', cps: [], big: false, scroll: true, win: 60, risk: false, ...(readJSON(CFG_KEY) || {}) };
  if (!WINDOWS.includes(cfg.win)) cfg.win = 60;
  // checkpoints: a set (empty = all); older saved settings had a single 'cp'
  if (!Array.isArray(cfg.cps)) cfg.cps = [];
  if (typeof cfg.cp === 'string' && cfg.cp !== 'ALL' && !cfg.cps.length) cfg.cps = [cfg.cp];
  delete cfg.cp;
  if (url) Object.assign(cfg, Object.fromEntries(Object.entries(url).filter(([, v]) => v !== undefined)));
  let positions = readJSON(POS_KEY) || {};
  let fitted = null; // size applyLayout() gave a floating board (smaller than the remembered one on a small screen)
  let on = standalone || (url ? true : storageGet(ON_KEY) === 'on');
  let minimized = false;
  let data = null;
  let status = 'idle'; // idle | loading | ready | none | error
  let pollTimer = 0;
  let tickTimer = 0;
  let hotId = null;

  // ---------------------------------------------------------------- layout
  const mq = (q) => typeof matchMedia === 'function' && matchMedia(q).matches;
  const mode = () => (mq('(max-width: 760px)') ? 'phone' : window.innerHeight > window.innerWidth ? 'portrait' : 'landscape');
  const floating = () => !standalone && mode() !== 'phone' && !!positions[mode()];

  function measureTop() {
    const tb = document.querySelector('.toolbar')?.getBoundingClientRect();
    document.documentElement.style.setProperty('--arr-top', `${Math.round((tb?.bottom || 220) + 10)}px`);
  }

  function applyLayout() {
    const m = mode();
    const fl = floating();
    root.classList.toggle('is-floating', fl);
    root.dataset.mode = m;
    document.body.classList.toggle('arr-open', on);
    document.body.classList.toggle('arr-dock-left', on && !fl && m === 'landscape' && !minimized);
    document.body.classList.toggle('arr-dock-top', on && !fl && m === 'portrait');
    if (fl) {
      const p = positions[m];
      const w = clamp(p.w || 420, 300, window.innerWidth - 16);
      // a place remembered from a larger screen: the whole board stays above the footer, shorter if need be
      const floor = (document.querySelector('.foot')?.getBoundingClientRect().top || window.innerHeight) - 8;
      const top = clamp(p.y, 8, Math.max(8, floor - (minimized ? 60 : MIN_FLOAT_H)));
      const h = clamp(p.h || 520, MIN_FLOAT_H, Math.max(MIN_FLOAT_H, floor - top));
      fitted = { w, h };
      root.style.width = `${w}px`;
      root.style.height = minimized ? '' : `${h}px`;
      root.style.left = `${clamp(p.x, 8, window.innerWidth - w - 8)}px`;
      root.style.top = `${top}px`;
    } else {
      root.style.width = root.style.height = root.style.left = root.style.top = '';
    }
    clearHud();
  }

  /** A floating board over the legend / route box: stack the two in one column at the left edge, else right of the board.
   *  With no room for either the board stays on top of them (styles.css). */
  function clearHud() {
    if (standalone) return;
    const cls = document.body.classList;
    cls.remove('arr-float-beside');
    if (!on || !floating()) return;
    const b = root.getBoundingClientRect();
    const free = () => ['#legend', '#flight-hud'].every((id) => {
      const r = document.querySelector(id)?.getBoundingClientRect();
      if (!r?.width) return true;
      return r.right <= window.innerWidth - 8 && (r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom);
    });
    if (free()) return;
    cls.add('arr-float-beside');
    const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gutter')) || 16;
    for (const left of [gap, b.right + gap]) {
      document.documentElement.style.setProperty('--arr-clear', `${Math.round(left)}px`);
      if (free()) return;
    }
    cls.remove('arr-float-beside');
  }

  /** Map insets so the world refits around a docked board (null = no board / floating / phone). */
  function insets() {
    if (standalone || !on || minimized || floating()) return null;
    const m = mode();
    if (m === 'phone') return null;
    const r = root.getBoundingClientRect();
    if (m === 'landscape') return { left: r.right + 8 };
    return { top: r.bottom + 8 };
  }

  // ---------------------------------------------------------------- data
  async function load() {
    if (status !== 'ready') status = 'loading';
    try {
      const res = await fetch(`data/arrivals.json?t=${Math.floor(Date.now() / 30000)}`, { cache: 'no-store' });
      if (res.status === 404) { data = null; status = 'none'; } else {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json();
        if (!d || !Array.isArray(d.flights) || !d.airports || typeof d.airports !== 'object') throw new Error('bad arrivals.json');
        data = d;
        status = 'ready';
      }
    } catch {
      status = data ? 'ready' : 'error'; // keep showing the last good board
      render();
      return false; // the poll backs off (js/poll.js, #60)
    }
    render();
    return true;
  }

  function startPolling() {
    stopPolling();
    load();
    // up to 20 % early and backing off on errors, so many screens do not ask in step (#60)
    pollTimer = poller(() => (document.hidden ? true : load()), POLL_MS);
    tickTimer = setInterval(() => { if (!document.hidden) render(); }, TICK_MS);
  }
  // ---------------------------------------------------------------- auto-scroll
  const glide = { raf: null, last: 0, pos: 0, phase: 'rest-top', until: 0, holdUntil: 0 };
  function glideFrame(ts) {
    glide.raf = fxFrame(glideFrame, glide.phase === 'down' ? 1 : 2); // at rest there is nothing to glide
    const dt = glide.last ? clamp(ts - glide.last, 0, GLIDE_GAP_MS) : 0;
    glide.last = ts;
    const max = body.scrollHeight - body.clientHeight;
    if (!on || !cfg.scroll || minimized || document.hidden || max < 8) { glide.phase = 'rest-top'; glide.until = ts + REST_TOP_MS; return; }
    const now = Date.now();
    if (now < glide.holdUntil) { glide.pos = body.scrollTop; return; }
    if (Math.abs(body.scrollTop - glide.pos) > 3) glide.pos = body.scrollTop; // re-render or manual change
    if (glide.phase === 'rest-top' || glide.phase === 'rest-bottom') {
      if (ts < glide.until) return;
      if (glide.phase === 'rest-bottom') {
        glide.pos = 0;
        body.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
        glide.phase = 'rest-top';
        glide.until = ts + REST_TOP_MS;
        return;
      }
      glide.phase = 'down';
    }
    if (reducedMotion()) { // no gliding: turn a page every few seconds
      glide.pos = Math.min(max, glide.pos + body.clientHeight * 0.8);
      body.scrollTop = glide.pos;
      glide.phase = glide.pos >= max - 1 ? 'rest-bottom' : 'rest-top';
      glide.until = ts + (glide.phase === 'rest-bottom' ? REST_BOTTOM_MS : REST_TOP_MS);
      return;
    }
    glide.pos = Math.min(max, glide.pos + glideStep(dt, SCROLL_PX_S));
    body.scrollTop = glide.pos;
    if (glide.pos >= max - 0.5) { glide.phase = 'rest-bottom'; glide.until = ts + REST_BOTTOM_MS; }
  }
  function startGlide() {
    if (glide.raf) return;
    glide.last = 0;
    glide.pos = body.scrollTop;
    glide.phase = 'rest-top';
    glide.until = performance.now() + REST_TOP_MS;
    glide.raf = fxFrame(glideFrame);
  }
  function stopGlide() { cancelFxFrame(glide.raf); glide.raf = null; }
  const holdGlide = (ms = HOLD_MS) => { glide.holdUntil = Math.max(glide.holdUntil, Date.now() + ms); };
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((ev) => body.addEventListener(ev, () => holdGlide(), { passive: true }));
  body.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') holdGlide(HOVER_HOLD_MS); }, { passive: true });
  function renderScrollSwitch() {
    if (!swScroll) return;
    swScroll.setAttribute('aria-pressed', String(!!cfg.scroll));
    swScroll.title = `${t('arr_autoscroll')}${isEn() ? ': ' : '：'}${t(cfg.scroll ? 'menu_on' : 'menu_off')} — ${t('arr_autoscroll_title')}`;
  }

  function stopPolling() {
    if (pollTimer) pollTimer.stop();
    clearInterval(tickTimer);
    pollTimer = tickTimer = 0;
  }
  document.addEventListener('visibilitychange', () => { if (on && !document.hidden) load(); });

  // ---------------------------------------------------------------- selection
  function airports() {
    const a = data?.airports || {};
    return Object.keys(a).sort((x, y) => {
      const ix = AIRPORT_ORDER.indexOf(x);
      const iy = AIRPORT_ORDER.indexOf(y);
      return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || x.localeCompare(y);
    });
  }
  const airportInfo = () => data?.airports?.[cfg.airport] || null;
  const checkpoints = () => (Array.isArray(airportInfo()?.checkpoints) ? airportInfo().checkpoints : []);

  const matchesCp = (f) => inCheckpoints(f, cfg.cps, checkpoints());

  // ---------------------------------------------------------------- flight search ("JK202", "jk-202", "JK 0202", "NRT", "東京", "名古屋")
  const placeKey = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\-_.]+/g, '');
  let query = '';
  function matchesQuery(f) {
    const q = flightKey(query);
    if (q && [f.flight, ...(Array.isArray(f.codeshares) ? f.codeshares : [])].some((x) => flightKey(x).startsWith(q))) return true;
    const p = placeKey(query);
    if (p.length < 2) return false;
    // the board's own names, then every name the place index knows for the airport ("名古屋", "Nagoya" for NGO 中部)
    if ([f.from, f.from_zh, f.from_en].some((x) => placeKey(x).includes(p)) || airportMatches(f.from, query)) return true;
    // the origin country in either language ("日本", "Colombia"): the country panel's "show on the board" uses this
    const c = /^[A-Z]{2}$/.test(f.country || '') ? f.country : '';
    return !!c && [countryName(c, 'zh-Hant'), countryName(c, 'en')].some((x) => placeKey(x).startsWith(p));
  }

  function visible(now = Date.now()) {
    const up = [];
    const past = [];
    const cancelled = [];
    const searching = !!query.trim();
    const risk = cfg.risk && levelsFilterable(); // unknown levels (or unconfirmed, #41 r6): the filter is paused, not "nothing is risky"
    for (const f of data?.flights || []) {
      // a search looks at every checkpoint and the whole published window (2 h back … 4 h ahead), not just ±60 min
      if (f.airport !== cfg.airport || (searching ? !matchesQuery(f) : !matchesCp(f))) continue;
      const tm = bestTime(f);
      if (!Number.isFinite(tm) || (!searching && cfg.win && Math.abs(tm - now) > cfg.win * 60000)) continue;
      if (!searching && risk && levelOf(f.country) < 2) continue;
      const row = { f, tm };
      if (isCancelled(f)) cancelled.push(row);
      else if (f.status === 'arrived' || tm < now) past.push(row);
      else up.push(row);
    }
    up.sort((a, b) => a.tm - b.tm);
    past.sort((a, b) => b.tm - a.tm);
    cancelled.sort((a, b) => a.tm - b.tm);
    return { up, past, cancelled };
  }

  // ---------------------------------------------------------------- render
  const shown = { airport: '', cpBtn: '', cpPop: '', win: '' }; // markup last written into each control
  function renderControls() {
    const list = airports();
    if (data && list.length && !list.includes(cfg.airport)) cfg.airport = list[0];
    const opts = (list.length ? list : [cfg.airport]).map((code) => {
      const a = data?.airports?.[code];
      const name = a ? (isEn() ? a.name_en : a.name_zh) : code;
      // the rows the file carries for this airport, not its own count field (#49 r6: a forged file can disagree)
      const n = a ? ` · ${(data?.flights || []).filter((f) => f.airport === code).length}` : '';
      return `<option value="${esc(code)}"${code === cfg.airport ? ' selected' : ''}>${esc(name)} ${esc(code)}${esc(n)}</option>`;
    }).join('');
    // the controls are rebuilt only when their markup changed (the 20 s re-render and the 60 s poll must not reset a
    // control someone is using, #66); compared with the last markup written, not innerHTML (serialised differently)
    if (shown.airport !== opts) { shown.airport = opts; selAirport.innerHTML = opts; }
    selAirport.value = cfg.airport;
    const cps = checkpoints();
    if (cps.length) cfg.cps = cfg.cps.filter((id) => cps.some((c) => c.id === id));
    if (cps.length && cfg.cps.length === cps.length) cfg.cps = []; // every checkpoint = all
    // one filter button ("檢疫站：B、C ⌄" / "Checkpoint B, C ⌄") with a small list of toggles: several checkpoints at once
    if (cpBtn) {
      const label = cfg.cps.length ? cfg.cps.join(isEn() ? ', ' : '、') : t('arr_cp_all');
      const btnHtml = `<span class="arr-cp-k">${esc(t('arr_checkpoint'))}</span><b>${esc(label)}</b><span class="chev" aria-hidden="true"></span>`;
      if (shown.cpBtn !== btnHtml) { shown.cpBtn = btnHtml; cpBtn.innerHTML = btnHtml; } // the button itself stays (and keeps focus)
      cpBtn.classList.toggle('is-on', cfg.cps.length > 0);
      const item = (id, text, on) => `<button type="button" class="arr-cp-opt" data-cp="${esc(id)}" aria-pressed="${on}"><i aria-hidden="true"></i>${esc(text)}</button>`;
      const popHtml = item('ALL', t('arr_cp_all'), !cfg.cps.length)
        + cps.map((c) => item(c.id, t('arr_cp_aria', { id: c.id, term: c.terminal }), cfg.cps.includes(c.id))).join('');
      const act = document.activeElement;
      const focusedCp = act && (act === cpBtn || cpPop.contains(act)) ? act.closest('[data-cp]')?.dataset.cp || '' : null;
      if (shown.cpPop !== popHtml) { shown.cpPop = popHtml; cpPop.innerHTML = popHtml; }
      cpBtn.hidden = !cps.length;
      if (!cps.length && !cpPop.hidden) openCp(false); // no checkpoints at this airport (any more)
      // focus was on an option that was rebuilt or went away: the same option, else the filter button, else the airport
      const here = document.activeElement;
      if (focusedCp !== null && (cpBtn.hidden || (here !== cpBtn && !cpPop.contains(here)))) {
        const same = !cpPop.hidden && focusedCp && cpPop.querySelector(`[data-cp="${CSS.escape(focusedCp)}"]`);
        (same || (!cpBtn.hidden ? cpBtn : selAirport)).focus({ preventScroll: true });
      }
    }
    if (winNode && winNode.tagName === 'SELECT') {
      const opts = WINDOWS.map((w) => `<option value="${w}"${cfg.win === w ? ' selected' : ''}>${esc(w ? t('arr_win_btn', { n: w }) : t('arr_win_all_long'))}</option>`).join('');
      if (shown.win !== opts) { shown.win = opts; winNode.innerHTML = opts; }
      winNode.value = String(cfg.win);
    }
    const pageLink = root.querySelector('.arr-page'); // the full-screen page opens with the same airport / checkpoints / window / L2+
    if (pageLink) pageLink.setAttribute('href', boardPageHref(cfg));
    btnBig.setAttribute('aria-pressed', String(!!cfg.big));
    renderScrollSwitch();
    root.classList.toggle('is-big', !!cfg.big);
  }

  /** Link to the chosen airport's own flight information (stale / failed flight data, #42). */
  function officialLink() {
    const a = document.createElement('a');
    a.href = officialFlightsUrl(cfg.airport);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.dataset.testid = 'arrivals-official';
    a.textContent = `${t('arr_official')} ↗`;
    return a;
  }

  function renderStatus(now) {
    if (!data) staleBar.hidden = true;
    if (status === 'loading' && !data) { statusNode.textContent = t('arr_loading'); statusNode.className = 'arr-status'; return; }
    if (!data) { statusNode.textContent = ''; return; }
    const { stale, unknown, future, ageMin: mins, gen } = arrivalsStale(data, now);
    const ago = t('arr_ago', { n: mins ?? NaN });
    statusNode.className = `arr-status${stale ? ' is-stale' : ''}`;
    root.classList.toggle('is-stale', stale);
    statusNode.textContent = future ? t('arr_time_future') : unknown ? t('arr_time_unknown') : stale ? t('arr_stale', { ago }) : t('arr_updated', { time: hm(gen), ago });
    const barText = future ? t('arr_time_future_bar', { time: dayHm(gen, now) }) : unknown ? t('arr_time_unknown_bar') : stale ? t('arr_stale_bar', { time: dayHm(gen, now), ago }) : '';
    const barKey = `${barText}|${cfg.airport}`;
    staleBar.hidden = !stale;
    if (staleBar.dataset.key !== barKey) { // the official flight page to check instead (#42)
      staleBar.dataset.key = barKey;
      staleBar.textContent = barText;
      if (stale) staleBar.append(' ', officialLink());
    }
    // TDX API usage is for whoever runs the site: a quiet line at the end of the menu (map page), else the status tooltip
    const q = data.quota;
    const quota = q?.cap_month ? t('arr_quota', { used: q.calls_month ?? 0, cap: q.cap_month }) : '';
    const slot = document.querySelector('[data-arr-quota]');
    if (slot) { slot.textContent = quota; slot.hidden = !quota; }
    statusNode.title = quota;
  }

  // up to 3 chips (boardDiseases), the third only when it fits on the chips' first line (fitChips)
  const diseasesFor = (iso) => boardDiseases(iso);

  // a third disease chip shows only when the row has room for it: hide it when it wraps onto a second line
  function fitChips() {
    for (const x of body.querySelectorAll('.arr-dz-x')) {
      x.hidden = false;
      const first = x.parentElement.firstElementChild;
      // ... or, on the one-line rows of the full-page board, when it squeezes the first two
      x.hidden = x.offsetTop > first.offsetTop + 2 || [...x.parentElement.children].some((c) => c.scrollWidth > c.clientWidth + 1);
    }
  }

  function rowHtml({ f, tm }, now) {
    const iso = /^[A-Z]{2}$/.test(f.country || '') ? f.country : '';
    const lvl = iso ? levelOf(iso) : 0;
    const st = STATUSES.has(f.status) ? f.status : 'other';
    const mins = Math.round((tm - now) / 60000);
    const rel = st === 'cancelled' ? t('arr_status_cancelled') : mins >= 0 && st !== 'arrived' ? t('arr_in', { n: mins }) : t('arr_ago', { n: -mins });
    const sched = ts(f.scheduled);
    const shifted = Number.isFinite(sched) && Math.abs(sched - tm) >= 60000 && st !== 'cancelled';
    const city = (isEn() ? f.from_en : f.from_zh) || f.from_en || f.from || '';
    const cname = iso ? countryName(iso) : '';
    const cs = Array.isArray(f.codeshares) ? f.codeshares : [];
    const dis = diseasesFor(iso);
    const gate = (f.gate || '').trim();
    const belt = beltOf(f);
    const statusText = st === 'other' ? ((isEn() ? f.status_en : f.status_zh) || t('arr_status_other')) : t(`arr_status_${st}`);
    const lvlBadge = lvl >= 2 ? badge(lvl, levelShort(lvl), 'badge-sm') : lvl === 1 ? `<span class="arr-l1 mono" title="${esc(levelShort(1))}"><i class="dot lvl-1"></i>L1</span>` : '';
    return `<li class="arr-row lvl-${lvl} st-${st}${f.id === hotId ? ' is-hot' : ''}" data-id="${esc(f.id)}">
      <button type="button" class="arr-hit"${iso ? ` data-iso="${esc(iso)}" aria-label="${esc(`${f.flight} ${city} ${hm(tm)} — ${t('arr_open_country', { name: cname })}`)}"` : ' disabled'}>
        <span class="arr-time"><b class="mono">${esc(hm(tm))}</b>${shifted ? `<s class="mono" title="${esc(t('arr_sched', { time: hm(sched) }))}">${esc(hm(sched))}</s>` : ''}<span class="arr-rel">${esc(rel)}</span></span>
        <span class="arr-main">
          <span class="arr-origin"><span class="arr-city">${esc(city)}</span><span class="arr-iata mono">${esc(f.from || '')}</span>${lvlBadge}</span>
          <span class="arr-sub"><span class="arr-country">${esc(cname)}</span><span class="arr-flight mono">${esc(f.flight || '')}</span>${
            cs.length ? `<span class="arr-cs mono" title="${esc(t('arr_codeshare_title', { list: cs.join(', ') }))}">${esc(t('arr_codeshare', { n: cs.length }))}</span>` : ''}${
            f.aircraft ? `<span class="arr-ac mono">${esc(f.aircraft)}</span>` : ''}</span>
          ${dis.length ? `<span class="arr-dis">${dis.map((g, i) => `<span class="arr-dz lvl-${levelNum(g.level)}${i > 1 ? ' arr-dz-x' : ''}"><i class="dot lvl-${levelNum(g.level)}"></i>${esc(diseaseName(g.disease))}</span>`).join('')}</span>` : ''}
        </span>
        <span class="arr-gate${gate ? '' : ' is-tbd'}"${gate ? '' : ` title="${esc(t('arr_gate_tbd_title'))}"`}>
          <b class="mono">${esc(gate || t('arr_gate_tbd'))}</b>
          <span class="mono">${f.terminal ? esc(t('arr_terminal', { term: f.terminal })) : ''}${f.checkpoint && cfg.cps.length !== 1 ? ` · ${esc(f.checkpoint)}` : ''}</span>
          ${belt ? `<span class="arr-belt${belt.tbd ? ' is-tbd' : ''}" title="${esc(belt.tbd ? t('arr_carousel_tbd_title') : t('arr_carousel_title', { n: belt.no }))}"><span class="arr-belt-k">${esc(t('arr_carousel'))}</span><span class="arr-belt-n${belt.tbd ? '' : ' mono'}">${esc(belt.tbd ? t('arr_carousel_tbd') : belt.no)}</span></span>` : ''}
          <span class="arr-st st-${st}">${esc(statusText)}</span>
        </span>
      </button>
    </li>`;
  }

  function render() {
    if (!on) return;
    const now = Date.now();
    renderControls();
    renderStatus(now);
    renderLevelsBar();
    if (!data) {
      const msg = status === 'none' ? t('arr_none') : status === 'error' ? t('arr_error') : t('arr_loading');
      body.innerHTML = `<p class="arr-empty">${esc(msg)}</p>`;
      if (status === 'error' || status === 'none') body.firstChild.append(' ', officialLink()); // #42
      renderL2(null);
      layer.update([]);
      return;
    }
    const { up, past, cancelled } = visible(now);
    const risky = [...up, ...past].filter(({ f }) => levelOf(f.country) >= 2).length;
    const winText = (dir) => (query.trim() ? t(`arr_window_${dir}_search`) : cfg.win ? t(`arr_window_${dir}`, { n: cfg.win }) : t(`arr_window_${dir}_all`));
    // column titles of the full-page board (shown only when its rows are one line each, styles.css)
    const cols = standalone ? `<div class="arr-cols" aria-hidden="true">${['arr_col_time', 'arr_col_from', 'arr_col_flight', 'arr_col_disease', 'arr_gate', 'arr_col_terminal', 'arr_carousel', 'arr_col_status']
      .map((k) => `<span>${esc(t(k))}</span>`).join('')}</div>` : '';
    const section = (key, win, rows) => `<section class="arr-sec arr-sec-${key}">
        <h3><span>${esc(t(`arr_${key}`))}</span><small class="mono">${esc(winText(win))}</small><b class="mono">${rows.length}</b></h3>
        ${rows.length ? `${cols}<ol class="arr-list">${rows.map((r) => rowHtml(r, now)).join('')}</ol>` : ''}
      </section>`;
    const empty = !up.length && !past.length && !cancelled.length;
    const q = query.trim();
    // a focused row (or the widen button) is rebuilt below: put focus back on the same flight afterwards
    const act = document.activeElement;
    const inBody = !!act && act !== body && body.contains(act);
    const focusRow = inBody ? act.closest('.arr-row')?.dataset.id || null : null;
    root.classList.toggle('is-empty', empty); // a docked board with nothing to list shrinks to its content
    // nothing in this time window: one tap widens it to everything published (2 h back … 4 h ahead)
    const widen = empty && !q && cfg.win ? `<button type="button" class="btn arr-widen" data-widen data-testid="arrivals-widen">${esc(t('arr_widen'))}</button>` : '';
    // cancelled flights: their own list at the end (findable, never "arriving" or "arrived")
    const cancelledSec = cancelled.length ? `<section class="arr-sec arr-sec-cancelled">
        <h3><span>${esc(t('arr_cancelled'))}</span><b class="mono">${cancelled.length}</b></h3>
        ${cols}<ol class="arr-list">${cancelled.map((r) => rowHtml(r, now)).join('')}</ol>
      </section>` : '';
    body.innerHTML = `${q ? `<p class="arr-found mono">${esc(t('arr_find_count', { q, n: up.length + past.length + cancelled.length }))}</p>` : ''}<p class="arr-summary"><span>${esc(t('arr_count', { up: up.length, past: past.length }))}</span></p>${
      empty ? `<p class="arr-empty">${esc(q ? t('arr_find_none') : arrivalsStale(data, now).stale ? t('m_flights_stale_none') // old or undated snapshot: never "none" (#42)
        : cfg.risk && levelsFilterable() ? t(noneKey('arr_empty_risk', now), { time: Number.isFinite(levelsTime(now).at) ? dayHm(levelsTime(now).at, now) : t('m_time_unknown') }) : cfg.cps.length ? t('arr_empty_cp') : t('arr_empty'))}</p>${widen}` : ''}${
      empty ? '' : section('upcoming', 'next', up) + section('arrived', 'past', past) + cancelledSec}`;
    fitChips();
    if (inBody && !body.contains(document.activeElement)) {
      const back = (focusRow && body.querySelector(`.arr-row[data-id="${CSS.escape(focusRow)}"] .arr-hit:not([disabled])`)) || body.querySelector('[data-widen]') || body;
      back.focus({ preventScroll: true });
    }
    // no count of risky flights from unconfirmed levels, and no "0" from an old / undated / future flight snapshot (#41 r6)
    renderL2(levelsFilterable() ? (!risky && arrivalsStale(data, now).stale ? '—' : risky) : null);
    layer.update([...up, ...past, ...cancelled]);
  }

  // ---------------------------------------------------------------- map layer
  const layer = !map ? { update() {}, hot() {}, hide() {} } : (() => {
    const wrap = document.createElement('div');
    wrap.className = 'arr-layer';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = '<svg class="arr-svg"><g class="zt"><g class="arr-arcs"></g><g class="arr-hub"></g><g class="arr-planes"></g></g></svg>';
    document.querySelector('#map')?.append(wrap);
    const svg = wrap.querySelector('svg');
    const zt = svg.querySelector('.zt');
    const gArcs = d3.select(svg.querySelector('.arr-arcs'));
    const gHub = d3.select(svg.querySelector('.arr-hub'));
    const gPlanes = d3.select(svg.querySelector('.arr-planes'));
    let rows = [];
    const geomCache = new Map();

    function geom(f, hub) {
      const key = `${f.from}|${hub.code}|${map.size().join('x')}`;
      if (geomCache.has(key)) return geomCache.get(key);
      const interp = d3.geoInterpolate([f.lon, f.lat], [hub.lon, hub.lat]);
      const proj = map.projection;
      const [w] = map.size();
      const N = 48;
      const pts = [];
      let d = '';
      let prev = null;
      for (let i = 0; i < N; i++) {
        const p = proj(interp(i / (N - 1)));
        pts.push(p);
        d += `${!prev || Math.abs(p[0] - prev[0]) > w * 0.4 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`;
        prev = p;
      }
      const km = d3.geoDistance([f.lon, f.lat], [hub.lon, hub.lat]) * 6371;
      const g = { d, pts, km };
      geomCache.set(key, g);
      return g;
    }

    function update(next = rows) {
      rows = next;
      const a = airportInfo();
      const show = on && a && Number.isFinite(a.lat) && Number.isFinite(a.lon) && !!map.size()[0];
      wrap.hidden = !show;
      if (!show) return;
      const hub = { code: cfg.airport, lat: a.lat, lon: a.lon };
      const now = Date.now();
      const [w, h] = map.size();
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      const valid = rows.filter(({ f }) => Number.isFinite(f.lat) && Number.isFinite(f.lon) && f.status !== 'cancelled');
      gArcs.selectAll('path').data(valid, ({ f }) => f.id).join('path')
        .attr('class', ({ f }) => `arr-arc lvl-${levelOf(f.country)}${f.id === hotId ? ' is-hot' : ''}${f.status === 'arrived' ? ' is-done' : ''}`)
        .attr('d', ({ f }) => geom(f, hub).d);
      const hp = map.projection([hub.lon, hub.lat]);
      gHub.selectAll('g').data([hub.code]).join((en) => {
        const g = en.append('g').attr('class', 'arr-hubmark');
        g.append('circle').attr('class', 'arr-hub-ring').attr('r', 12);
        g.append('circle').attr('class', 'arr-hub-dot').attr('r', 3.2);
        return g;
      }).attr('data-x', hp[0]).attr('data-y', hp[1]);
      // planes: arriving flights placed along their arc by remaining time (≈ 780 km/h + 25 min taxi/approach)
      const flying = valid.filter(({ f, tm }) => tm >= now && f.status !== 'arrived');
      gPlanes.selectAll('path').data(flying, ({ f }) => f.id).join('path')
        .attr('class', ({ f }) => `arr-plane lvl-${levelOf(f.country)}${f.id === hotId ? ' is-hot' : ''}`)
        .attr('d', PLANE)
        .each(function ({ f, tm }) {
          const g = geom(f, hub);
          const total = (g.km / 780) * 60 + 25;
          const left = (tm - now) / 60000;
          const u = clamp(1 - left / total, 0.04, 0.97);
          const i = Math.min(g.pts.length - 2, Math.floor(u * (g.pts.length - 1)));
          const [x0, y0] = g.pts[i];
          const [x1, y1] = g.pts[i + 1];
          const ang = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI + 90;
          this.dataset.x = x0;
          this.dataset.y = y0;
          this.dataset.a = ang;
        });
      scale();
    }

    function scale() {
      const tr = map.transform();
      zt.setAttribute('transform', tr.toString());
      const k = tr.k;
      gHub.selectAll('g').attr('transform', function () { return `translate(${this.dataset.x},${this.dataset.y}) scale(${1 / k})`; });
      gPlanes.selectAll('path').attr('transform', function () {
        return `translate(${this.dataset.x},${this.dataset.y}) rotate(${this.dataset.a}) scale(${(cfg.big ? 1.9 : 1.5) / k})`;
      });
    }

    function hot(id) {
      gArcs.selectAll('path').classed('is-hot', ({ f }) => f.id === id);
      gPlanes.selectAll('path').classed('is-hot', ({ f }) => f.id === id);
      if (id) gArcs.selectAll('path.is-hot').raise();
    }

    map.onZoom(scale);
    map.onResize(() => { geomCache.clear(); update(); });
    return { update, hot, hide: () => { wrap.hidden = true; } };
  })();

  // ---------------------------------------------------------------- interactions
  function setOn(v, { persist = true } = {}) {
    on = !!v;
    if (persist) storageSet(ON_KEY, on ? 'on' : 'off');
    button?.setAttribute('aria-pressed', String(on));
    root.hidden = !on;
    measureTop();
    applyLayout();
    if (on) { startPolling(); render(); startGlide(); } else { stopPolling(); stopGlide(); layer.hide(); }
    emit(on ? 'arrivals:open' : 'arrivals:close');
    onLayout?.();
  }
  const saveCfg = () => storageSet(CFG_KEY, JSON.stringify(cfg));

  button?.addEventListener('click', () => { setOn(!on); onUser?.(on); });
  btnClose?.addEventListener('click', () => { setOn(false); button?.focus(); onUser?.(false); });
  btnBig.addEventListener('click', () => { cfg.big = !cfg.big; saveCfg(); render(); });
  // other names of the origin airports (js/places.js): loaded the first time the search is used, never at page load
  let placesAsked = false;
  const warmPlaces = () => {
    if (placesAsked) return;
    placesAsked = true;
    // a file that failed is asked for again on later use (places.js limits how often)
    loadPlaces().then(() => { placesAsked = placesComplete(); if (query.trim()) render(); }).catch(() => { placesAsked = false; });
  };
  qInput?.addEventListener('focus', warmPlaces);
  qInput?.addEventListener('input', () => {
    warmPlaces();
    query = qInput.value;
    holdGlide(); // someone is typing: keep the list still and at the top
    body.scrollTop = 0;
    render();
  });
  qInput?.addEventListener('keydown', (e) => { if (e.key === 'Escape' && qInput.value) { e.stopPropagation(); qInput.value = ''; query = ''; render(); } });
  swScroll?.addEventListener('click', () => { cfg.scroll = !cfg.scroll; saveCfg(); renderScrollSwitch(); glide.holdUntil = 0; glide.until = 0; }); // on: moves at once, without the rest at the top
  btnMin?.addEventListener('click', () => {
    minimized = !minimized;
    root.classList.toggle('is-min', minimized);
    btnMin.setAttribute('aria-expanded', String(!minimized));
    const k = minimized ? 'arr_max_title' : 'arr_min_title';
    btnMin.title = t(k);
    btnMin.setAttribute('aria-label', t(k));
    applyLayout();
    onLayout?.();
  });
  btnDock?.addEventListener('click', () => {
    delete positions[mode()];
    storageSet(POS_KEY, JSON.stringify(positions));
    applyLayout();
    onLayout?.();
  });
  const toTop = () => { body.scrollTop = 0; glide.pos = 0; glide.phase = 'rest-top'; glide.until = performance.now() + REST_TOP_MS; };
  selAirport.addEventListener('change', () => {
    cfg.airport = selAirport.value; cfg.cps = []; saveCfg(); hotId = null; render(); toTop();
    emit('arrivals:airport', cfg.airport); // the map switches that airport's routes on
  });
  // checkpoint filter: the button opens the list; each checkpoint toggles, "all" clears
  const openCp = (v) => {
    if (!cpPop) return;
    cpPop.hidden = !v;
    cpBtn.setAttribute('aria-expanded', String(v));
    if (v) cpPop.querySelector('[data-cp]')?.focus();
  };
  cpBtn?.addEventListener('click', () => openCp(cpPop.hidden));
  cpPop?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cp]');
    if (!b) return;
    const id = b.dataset.cp;
    if (id === 'ALL') cfg.cps = [];
    else cfg.cps = cfg.cps.includes(id) ? cfg.cps.filter((x) => x !== id) : [...cfg.cps, id].sort();
    saveCfg();
    render();
    toTop();
    cpPop.querySelector(`[data-cp="${CSS.escape(id)}"]`)?.focus();
  });
  document.addEventListener('pointerdown', (e) => { if (cpPop && !cpPop.hidden && !e.target.closest('.arr-cpf')) openCp(false); });
  cpPop?.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); openCp(false); cpBtn.focus(); } });
  l2Btn.addEventListener('click', () => {
    cfg.risk = !cfg.risk;
    saveCfg();
    render();
    toTop();
  });
  body.addEventListener('click', (e) => {
    if (e.target.closest('[data-widen]')) { cfg.win = 0; saveCfg(); render(); toTop(); return; }
    const b = e.target.closest('.arr-hit[data-iso]');
    if (b) openCountry(b.dataset.iso);
  });
  winNode?.addEventListener('change', () => {
    cfg.win = Number(winNode.value);
    saveCfg();
    render();
    toTop();
  });
  const setHot = (id) => {
    if (id === hotId) return;
    hotId = id;
    root.querySelectorAll('.arr-row.is-hot').forEach((n) => n.classList.remove('is-hot'));
    if (id) root.querySelector(`.arr-row[data-id="${CSS.escape(id)}"]`)?.classList.add('is-hot');
    layer.hot(id);
  };
  body.addEventListener('pointerover', (e) => setHot(e.target.closest('.arr-row')?.dataset.id || null));
  body.addEventListener('pointerleave', () => setHot(null));
  body.addEventListener('focusin', (e) => setHot(e.target.closest('.arr-row')?.dataset.id || null));

  // drag the title bar to float the board (position remembered per orientation)
  head.addEventListener('pointerdown', (e) => {
    if (standalone || e.button !== 0 || mode() === 'phone' || e.target.closest('button, select, a')) return;
    const r = root.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const m = mode();
    const wasDocked = !positions[m];
    let moved = false;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      moved = true;
      positions[m] = { ...(positions[m] || {}), x: ev.clientX - dx, y: ev.clientY - dy, w: r.width, h: positions[m]?.h || r.height };
      applyLayout();
    };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      head.removeEventListener('pointercancel', up);
      if (!moved) return;
      storageSet(POS_KEY, JSON.stringify(positions));
      if (wasDocked) onLayout?.(); // the map gets its space back
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    head.addEventListener('pointercancel', up);
  });
  // floating boards can be resized (CSS resize); remember the size
  if ('ResizeObserver' in window) {
    const save = debounce(() => {
      const m = mode();
      if (!floating() || minimized || root.hidden) return;
      const r = root.getBoundingClientRect();
      if (fitted && Math.abs(r.width - fitted.w) < 2 && Math.abs(r.height - fitted.h) < 2) return; // made to fit this screen, not resized by hand
      if (Math.abs(r.width - (positions[m].w || 0)) < 2 && Math.abs(r.height - (positions[m].h || 0)) < 2) return;
      positions[m] = { ...positions[m], w: Math.round(r.width), h: Math.round(r.height) };
      storageSet(POS_KEY, JSON.stringify(positions));
    }, 300);
    new ResizeObserver(save).observe(root);
    // the legend opened / closed, the route box came or went, the board was resized: look for room again
    if (!standalone) {
      const clear = new ResizeObserver(debounce(() => { if (on && floating()) clearHud(); }, 60));
      ['#legend', '#flight-hud'].forEach((id) => { const n = document.querySelector(id); if (n) clear.observe(n); });
      clear.observe(root);
    }
    // re-fit the third disease chip when the list's width changes (window, board resize, docking)
    let lastW = 0;
    const refit = debounce(() => { if (on && body.clientWidth !== lastW) { lastW = body.clientWidth; fitChips(); } }, 150);
    new ResizeObserver(refit).observe(body);
  }

  function resize() {
    if (!on) return;
    measureTop();
    applyLayout();
  }

  function init() {
    root.classList.toggle('no-motion', reducedMotion());
    if (standalone) root.classList.add('is-standalone');
    if (on) setOn(true, { persist: !url && !standalone });
    else button?.setAttribute('aria-pressed', 'false');
  }

  return {
    init,
    resize,
    insets,
    refresh: () => { if (on) render(); },
    /** Open the board on one Taiwan airport (menu → airport routes → arrivals board). */
    showAirport(code) {
      if (!/^[A-Z]{3}$/.test(code || '')) return;
      if (minimized) btnMin?.click();
      const changed = cfg.airport !== code;
      cfg.airport = code;
      if (changed) { cfg.cps = []; hotId = null; }
      saveCfg();
      if (qInput) qInput.value = '';
      query = '';
      if (!on) { setOn(true); onUser?.(true); } else render();
      toTop();
      emit('arrivals:airport', code);
    },
    airport: () => cfg.airport,
    /** Open the board searched for flights from one country (the country panel's direct-flights section). */
    showCountry(iso) {
      const name = countryName(iso);
      if (!name || name === iso) return;
      if (minimized) btnMin?.click();
      if (qInput) qInput.value = name;
      query = name;
      if (!on) { setOn(true); onUser?.(true); } else render();
      holdGlide();
      body.scrollTop = 0;
    },
    isOn: () => on,
    /** Browser Back closed the board (#73): focus goes back to its button when it was on the board (or nowhere). */
    closeFromHistory() {
      if (!on) return;
      const act = document.activeElement;
      const lost = !act || act === document.body || root.contains(act);
      setOn(false);
      if (lost) button?.focus({ preventScroll: true });
    },
    debug: { data: () => data, cfg: () => ({ ...cfg }), visible: () => visible(), setOn },
  };
}
