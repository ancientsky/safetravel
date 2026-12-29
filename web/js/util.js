// Small DOM / text / date helpers shared by all modules.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

// Source text sometimes carries CJK radical look-alikes; normalise for display.
export function clean(text) {
  // Fold only the radical blocks; full NFKC would turn CJK full-width punctuation into ASCII.
  return String(text ?? '')
    .replace(/[\u2F00-\u2FDF]/g, (ch) => ch.normalize('NFKC'))
    .replace(/⺠/g, '民')
    .replace(/⻔/g, '門')
    .trim();
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function debounce(fn, ms) {
  let id;
  return (...args) => {
    clearTimeout(id);
    id = setTimeout(() => fn(...args), ms);
  };
}

export const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Power-saving motion (<html data-fx="low">, set by js/osk.js on kiosk screens or with ?fx=low, and by js/fx-watch.js on
 *  a computer that cannot keep up): decorative CSS loops
 *  stand still (styles.css), the map's canvases redraw every second beat and gliding text moves on every beat. Without a
 *  working GPU every frame of the full-screen map is composited by the CPU. */
export const lowFx = () => document.documentElement.dataset.fx === 'low';
const BEAT_MS = 1000 / 30; // two frames of a 60 Hz screen
export const LOW_FX_MS = 2 * BEAT_MS;
/** requestAnimationFrame for the page's own loops. With power-saving motion a frame is asked for only when a beat is due:
 *  one shared clock, so all loops redraw in the same frame and the browser rests in between (a loop that asks for every
 *  frame and skips most of them keeps it working 60 times a second). `every`: 1 = each beat (gliding text), 2 = each
 *  second beat. The timer aims a quarter beat before the wanted frame, counted from the last one, so beats stay exactly
 *  two screen frames apart: uneven gaps are what makes slow scrolling look jerky. Returns a handle for cancelFxFrame(). */
const fxQueue = new Map(); // handle → { cb, every }
let fxTimer = 0;
let fxAsked = false; // the frame of the current beat is on its way
let beat = 0;
let beatAt = 0;
function armFx() {
  clearTimeout(fxTimer);
  if (fxAsked || !fxQueue.size) return;
  const beats = beat % 2 || [...fxQueue.values()].some((q) => q.every === 1) ? 1 : 2;
  fxTimer = setTimeout(() => { fxAsked = true; requestAnimationFrame(runFx); }, Math.max(0, beatAt + (beats - 0.25) * BEAT_MS - performance.now()));
}
function runFx(ts) {
  if (ts - beatAt < 0.75 * BEAT_MS && ts >= beatAt) { requestAnimationFrame(runFx); return; } // a late frame of the time before
  fxAsked = false;
  beat += Math.max(1, Math.round((ts - beatAt) / BEAT_MS));
  beatAt = ts;
  const due = [...fxQueue].filter(([, q]) => q.every === 1 || beat % 2 === 0);
  for (const [h] of due) fxQueue.delete(h);
  for (const [, q] of due) { try { q.cb(ts); } catch (e) { setTimeout(() => { throw e; }); } } // one failing loop never stops the others
  armFx();
}
export function fxFrame(cb, every = 2) {
  if (!lowFx()) return { raf: requestAnimationFrame(cb) };
  const h = { raf: 0 };
  fxQueue.set(h, { cb, every });
  armFx();
  return h;
}
export function cancelFxFrame(h) {
  if (!h) return;
  fxQueue.delete(h);
  cancelAnimationFrame(h.raf);
}

/** Auto-scroll step for `dt` ms at `pxPerS`. With power-saving motion whole pixels, at least one a beat: text can only
 *  stand on whole pixels, so equal steps at equal gaps look smooth and rounded fractions do not. */
export const glideStep = (dt, pxPerS) => {
  const px = (pxPerS * dt) / 1000;
  return lowFx() ? Math.max(1, Math.round(px)) : px;
};

/** Longest gap (ms) a gliding text makes up for in one step; after a longer one (another tab) it just goes on. */
export const GLIDE_GAP_MS = 250;
/** Pace of a gliding text that is `behind` px from where it should be: a little faster or slower for a while, never a
 *  double step now and then, which is seen as jerking. */
export const chasePace = (behind) => clamp(1 + behind / 60, 0.5, 1.5);

/** Parse YYYY-MM-DD as a UTC midnight Date (dates in the data are calendar days). null for a day the calendar does not
 *  have (02-30, 11-31, month 13): Date.UTC would roll it over to another, real day (#46 r7). */
export function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof s === 'string' ? s : '');
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 100 ? d : null;
}

/** Today's calendar day in Asia/Taipei, as a UTC-midnight Date. */
export function todayTaipei(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  return parseDay(parts);
}

/** Elapsed calendar time between a YYYY-MM-DD date and today (Taipei). */
export function elapsed(dateStr, now = new Date()) {
  const d = parseDay(dateStr);
  const t = todayTaipei(now);
  if (!d || !t) return null;
  const days = Math.round((t - d) / 86400000);
  let months = (t.getUTCFullYear() - d.getUTCFullYear()) * 12 + (t.getUTCMonth() - d.getUTCMonth());
  if (t.getUTCDate() < d.getUTCDate()) months -= 1;
  return { days, months: Math.max(0, months) };
}

/** Current text-size factor (data-ts on <html>, js/textsize-boot.js), for layout math done in JS. */
export function textScale() {
  return { s: 1, m: 1.12, l: 1.25, xl: 1.4 }[document.documentElement.dataset.ts] || 1;
}

/** Auto-scroll pace shared by the wall-screen lists (arrivals board, country panel), px per second. */
export const AUTO_SCROLL_PX_S = 30; // one pixel every second frame of a 60 Hz screen

export function storageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/** Weighted random pick; `weight(item)` must be >= 0. */
export function weightedPick(items, weight, rnd = Math.random) {
  let total = 0;
  for (const it of items) total += weight(it);
  if (total <= 0) return items[Math.floor(rnd() * items.length)];
  let r = rnd() * total;
  for (const it of items) {
    r -= weight(it);
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}

export function truncate(text, n) {
  const s = String(text ?? '');
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

/** Data-sourced links: only https Taiwan CDC pages (or exactly the given `hosts`) may become an href; anything else → ''. */
export function safeUrl(u, hosts = null) {
  try {
    const x = new URL(String(u));
    const host = x.hostname.toLowerCase();
    if (x.protocol !== 'https:') return '';
    if (hosts) return hosts.includes(host) ? x.href : ''; // exact host allow-list (BOCA / MAC links)
    if (host === 'cdc.gov.tw' || host.endsWith('.cdc.gov.tw')) return x.href;
  } catch { /* not a URL */ }
  return '';
}

/** Advisory level coerced to 0..3 before it is interpolated into markup. */
export function levelNum(level) {
  const lv = +level;
  return [1, 2, 3].includes(lv) ? lv : 0;
}

/** Finite number or a fallback, before it is interpolated into markup. */
export function finiteNum(v, fallback = 0) {
  return Number.isFinite(+v) ? +v : fallback;
}

/** ?lang=en | ?lang=zh in the address: 'en' / 'zh-Hant', or null. Pins the language for this visit (not stored). */
export function urlLang() {
  let v = '';
  try { v = (new URLSearchParams(location.search).get('lang') || '').toLowerCase(); } catch { return null; }
  if (v === 'en') return 'en';
  if (/^(zh|zh[-_](hant|tw)|tw|cht)$/.test(v)) return 'zh-Hant'; // same list as js/lang-boot.js
  return null;
}

/** After the language button: keep a ?lang= in the address in step, so a reload (kiosks) keeps the new choice. */
export function syncUrlLang(lang) {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has('lang')) return;
    u.searchParams.set('lang', lang === 'en' ? 'en' : 'zh');
    history.replaceState(history.state, '', u);
  } catch { /* ignore */ }
}

/**
 * A link to another page of this site, carrying this visit's ?lang= (#67): only when the address has one (a stored
 * language needs nothing), only for .html pages or the site folder under this page's folder, keeping the link's own
 * parameters and hash. A link to this same page with no query of its own keeps the whole current query, so it stays
 * an in-page jump. Anything else (other sites, data files, hash-only links) comes back unchanged.
 */
export function langHref(href) {
  const raw = String(href ?? '');
  const lang = urlLang();
  if (!lang || !raw || raw.startsWith('#')) return raw;
  try {
    const here = new URL(location.href);
    const u = new URL(raw, here);
    const dir = new URL('.', here).pathname;
    if (u.origin !== here.origin || !u.pathname.startsWith(dir)) return raw;
    if (!/(\.html|\/)$/.test(u.pathname)) return raw;
    if (u.pathname === here.pathname && !u.search) u.search = here.search;
    u.searchParams.set('lang', lang === 'en' ? 'en' : 'zh');
    return u.pathname === here.pathname && u.search === here.search
      ? `${u.search}${u.hash}` // same document: stays relative (?…#…)
      : u.href;
  } catch { return raw; }
}

/** Rewrites a same-site link's href just before it is followed / copied / shown (see langHref). */
function pinLangLink(e) {
  const a = e.target?.closest?.('a[href], area[href]');
  if (!a || a.hasAttribute('download')) return;
  const raw = a.getAttribute('href');
  const next = langHref(raw);
  if (next !== raw && new URL(next, location.href).href !== a.href) a.setAttribute('href', next);
}
// Installed once by every page that loads this module (all pages with a language switch), before page handlers and
// the kiosk link guard (js/osk.js, which still sees a same-site link and lets it through).
if (typeof document !== 'undefined' && typeof window !== 'undefined' && !window.__stLangLinks) {
  window.__stLangLinks = true;
  for (const type of ['pointerdown', 'mouseover', 'focusin', 'click', 'auxclick', 'contextmenu']) {
    window.addEventListener(type, pinLangLink, { capture: true, passive: true });
  }
}

/**
 * Taiwan CDC download state from meta.json (sources.alerts / sources.epidemics), each record judged by
 * cdcRecordCheck (#41 r5): `at` = the oldest last *successful* download (null when unknown), `failed` = not every
 * record vouches for current data (latest attempt failed or reused, over 26 h old, a time later than this device's
 * clock, or a record that does not positively confirm the download), `lastFailed` = the latest attempt failed,
 * `degraded` = the published snapshot is reused (#56: latest attempt failed, never downloaded, or listed in meta.json
 * `degraded`), `future` = a time later than this device's clock (beyond CDC_CLOCK_SKEW_MIN), `unverified` = a record
 * that does not confirm a successful download (ok not the boolean true, unreadable times), `attempted` = the latest
 * attempt (null when unknown). null for a meta.json written before these fields existed (no `ok` in any record); once
 * one record has `ok`, every record is judged (a record without it does not confirm its download).
 * `alerts` = the alerts.json on screen, when the caller has it (#56 r9): the levels are then judged by the record that
 * describes that file (alertsRecord), like every "none" on the page and the CSV, so a stamp never shows a plain time
 * for levels the same page calls unconfirmed.
 */
export function cdcSourceState(meta, now = Date.now(), alerts = null) {
  const has = (k) => isObj(meta?.sources?.[k]);
  if (!['alerts', 'epidemics'].some((k) => has(k) && 'ok' in meta.sources[k])) return null; // a meta.json from before the download state
  const checks = [];
  if (isObj(alerts)) {
    const { s, listed, fits } = alertsRecord(meta, alerts, now);
    checks.push(cdcRecordCheck(s, now, listed, fits));
  } else if (has('alerts')) checks.push(cdcRecordCheck(meta.sources.alerts, now, degradedLists(meta, 'alerts')));
  if (has('epidemics')) checks.push(cdcRecordCheck(meta.sources.epidemics, now, degradedLists(meta, 'epidemics')));
  const known = checks.map((c) => c.at).filter(Number.isFinite);
  const at = known.length === checks.length ? new Date(Math.min(...known)).toISOString() : null;
  const lastFailed = checks.some((c) => c.failed);
  const degraded = checks.some((c) => c.reused);
  const future = checks.some((c) => c.why === 'future');
  const unverified = checks.some((c) => c.why === 'unverified');
  const failed = checks.some((c) => !c.trusted);
  const att = checks.map((c) => c.attempted).filter(Number.isFinite);
  const attempted = att.length ? new Date(Math.max(...att)).toISOString() : null;
  return { at, failed, lastFailed, degraded, attempted, future, unverified };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Does meta.json `degraded` mark source `key` as reused (#56)? The pipeline writes a list of the keys of `sources`
 * whose latest update failed (validate.py: exactly those). Anything else that is there cannot be read as "this source
 * is fine", so it marks the source too: a value that is not a list (a string, true, an object), an entry that is not
 * a string, a name in another letter case, or a name that is not a key of `sources` (["cdc"]). Missing, null, false
 * or a list of other known sources: not marked.
 */
export function degradedLists(meta, key) {
  const d = meta?.degraded;
  if (d == null || d === false) return false;
  if (!Array.isArray(d)) return true;
  const known = isObj(meta.sources) ? Object.keys(meta.sources) : [];
  return d.some((x) => typeof x !== 'string' || x.trim().toLowerCase() === key || !known.includes(x));
}

/** A full ISO 8601 time with an offset (what the pipeline writes); a date alone or a bare local time is not. */
const ISO_TS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
/**
 * THE reader of every time in the published data (#46 r7): ms since the epoch of a string that is a REAL moment written
 * as YYYY-MM-DDTHH:MM[:SS[.fraction]] followed by Z or ±HH:MM, else NaN. Date.parse is not used: it rolls an
 * impossible date over to a real one (02-30 becomes 03-02, 11-31 becomes 12-01, 24:00 the next day), so a damaged
 * download time could land on "a moment ago" and vouch for data nobody downloaded. Refused here: a month outside
 * 01–12, a day that month does not have (02-29 outside a leap year), an hour above 23, a minute or second above 59, an
 * offset outside −12:00 … +14:00 or written −00:00, the year 0000, anything that is not a string or has other
 * characters (a space, a newline, full-width digits). The same rule is pipeline/isotime.py and iso_time() in
 * scripts/mirror/safetravel-sync.sh; tests/fixtures/iso-times.json holds the cases all three must agree on.
 */
export function isoTime(v) {
  const m = typeof v === 'string' ? ISO_TS.exec(v) : null;
  if (!m) return NaN;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const s = m[6] ? Number(m[6]) : 0;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > days || h > 23 || mi > 59 || s > 59) return NaN;
  let off = 0;
  if (m[8]) {
    const [oh, om] = [Number(m[9]), Number(m[10])];
    off = (m[8] === '-' ? -1 : 1) * (oh * 60 + om);
    if (om > 59 || off > 14 * 60 || off < -12 * 60 || (off === 0 && m[8] === '-')) return NaN;
  }
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d); // not Date.UTC: it reads the years 0–99 as 1900–1999
  at.setUTCHours(h, mi, s, m[7] ? Number(`${m[7]}00`.slice(0, 3)) : 0);
  return at.getTime() - off * 60000;
}
/**
 * Is this a valid alerts.json (DATA_CONTRACT.md)? Only then may a country without a row count as "no notice"
 * (level 0). A file that loaded but is malformed or incomplete means the levels are unknown, like a failed download
 * (#41): an object with `generated_at` (a real time, isoTime), `levels` 1–3, and a `countries` map of ISO-2 codes whose entries each
 * have an `alerts` array (every row a level 1–3) and a `max_level` equal to the highest row level (0 or null with no
 * rows). A small or even empty map is valid (a real "no notices"); a cut-off file is caught by `country_count`, the
 * number of countries the pipeline wrote: when present it must be an integer equal to the keys in `countries`.
 */
export function alertsShapeOk(a) {
  if (!isObj(a) || !Number.isFinite(isoTime(a.generated_at))) return false;
  if (!isObj(a.levels) || ![1, 2, 3].every((l) => isObj(a.levels[l]))) return false;
  if (!isObj(a.countries)) return false;
  const entries = Object.entries(a.countries);
  if ('country_count' in a && !(Number.isInteger(a.country_count) && a.country_count === entries.length)) return false; // truncated
  for (const [iso, c] of entries) {
    if (!/^[A-Z]{2}$/.test(iso) || !isObj(c) || !Array.isArray(c.alerts)) return false;
    let top = 0;
    for (const r of c.alerts) {
      if (!isObj(r) || ![1, 2, 3].includes(r.level)) return false;
      if (r.level > top) top = r.level;
    }
    const m = c.max_level;
    if (top ? m !== top : !(m === null || m === 0)) return false;
  }
  return true;
}

/** CDC data older than this (hours since the last successful download) is an old snapshot: shown with its date, never
 *  as a confident "none" (#41). Same 26 h as the freshness pill (cdcSourceState): the CDC runs twice a day. */
export const ALERTS_STALE_HOURS = 26;
/** Clock tolerance (#41 r5): a download time up to this many minutes later than this device's clock is accepted (the
 *  pipeline runner's clock and the device's differ by seconds to a few minutes). Further ahead the record cannot vouch
 *  for anything (reason 'future'): either the record is wrong or this device's clock is behind. The same number is
 *  pipeline/published.py CLOCK_SKEW_MIN and scripts/mirror/safetravel-sync.sh CDC_CLOCK_SKEW_MIN. */
export const CDC_CLOCK_SKEW_MIN = 5;
const SKEW_MS = CDC_CLOCK_SKEW_MIN * 60_000;
/** Earliest believable download time: anything earlier (epoch 0, a placeholder) is not a download time. */
const CDC_TIME_FLOOR = Date.UTC(2016, 0, 1);
/** ms of a download-record time, NaN unless it is a real time in the pipeline's format (isoTime) and believable. */
export function recordTime(v) {
  const t = isoTime(v);
  return t >= CDC_TIME_FLOOR ? t : NaN;
}
/**
 * THE check of one Taiwan CDC download record (meta.json sources.alerts / .epidemics, or alerts.json `source`), #41 r5.
 * The record vouches for its data (`trusted`) ONLY when it positively says the latest download succeeded:
 *   - `ok` is the boolean true (missing, null, "true", 1 … do not confirm anything);
 *   - not reused: `degraded` is not true and the source is not listed in meta.json `degraded` (`listed`);
 *     `degraded`, when present, is a boolean;
 *   - `fetched_at` is a readable time (recordTime) not later than `now` + CDC_CLOCK_SKEW_MIN, and under
 *     ALERTS_STALE_HOURS old;
 *   - `attempted_at`, when present, is a readable time, not later than `now` + the tolerance, and the download did not
 *     end more than the tolerance after the attempt began (fetched_at <= attempted_at + tolerance).
 * `fits` (#46 r7): false when the record is of a download LATER than the file it is asked about was published
 * (recordFits): it describes another, newer file, and confirms nothing about this one (never trusted, never recorded).
 * Otherwise `why`: 'future' (a time later than this device's clock), 'old' (a known download 26 h ago or more),
 * 'reused' (the latest update failed, or never succeeded), 'unverified' (the record does not confirm a successful
 * download: ok not true, no / unreadable / inconsistent times). `at` = the download time (NaN when unreadable).
 */
export function cdcRecordCheck(s, now = Date.now(), listed = false, fits = true) {
  const failed = s?.ok === false;
  const reused = failed || s?.degraded === true || listed === true;
  const at = recordTime(s?.fetched_at);
  const hasAtt = s?.attempted_at != null;
  const attempted = hasAtt ? recordTime(s.attempted_at) : NaN;
  const future = at > now + SKEW_MS || attempted > now + SKEW_MS;
  const confirmed = fits === true && s?.ok === true && Number.isFinite(at) && (!hasAtt || Number.isFinite(attempted))
    && !(s && 'degraded' in s && typeof s.degraded !== 'boolean') && !(at > attempted + SKEW_MS);
  const ageH = Number.isFinite(at) ? Math.max(0, (now - at) / 3.6e6) : null;
  const old = ageH != null && ageH >= ALERTS_STALE_HOURS;
  const why = future ? 'future' : old ? 'old' : reused ? 'reused' : !confirmed ? 'unverified' : '';
  // #41 r6: does the record at least show a successful download at `at` (now or earlier), even an old one or one
  // followed by a failed attempt? Only then is a place without a row "none in the data of <time>"; otherwise a
  // missing row is unknown, never 0 (ok not a boolean, unreadable / inconsistent / future times)
  const recorded = fits === true && typeof s?.ok === 'boolean' && Number.isFinite(at) && !future && (!hasAtt || Number.isFinite(attempted))
    && !(s && 'degraded' in s && typeof s.degraded !== 'boolean') && !(at > attempted + SKEW_MS);
  return { at, attempted, ageH, failed, reused, future, why, trusted: !why, recorded };
}
/** Was the file published at `generated_at` written at or after the download `s` records (within the clock tolerance)?
 *  A record of a LATER download describes another, newer file. A record without a readable time fits (it is judged
 *  unverified by cdcRecordCheck); a file without a readable publish time fits no record. */
function recordFits(s, generatedAt) {
  const at = recordTime(s?.fetched_at);
  return !Number.isFinite(at) || at <= recordTime(generatedAt) + SKEW_MS;
}
/**
 * Which download record describes THE alerts.json on screen (#46 r7)? meta.json sources.alerts when that file was
 * published at or after the download it records; otherwise (an alerts.json older than meta.json's download: a cached
 * copy, a half-copied mirror, a damaged publish time) the file's own copy of its record (`source`), under the same
 * condition. When neither fits, the record is still returned (its times explain what is wrong) with `fits` false:
 * nothing vouches for the file, and a place without a row is unknown, never 0. Without an alerts.json to compare
 * (`alerts` not an object) meta.json's record is returned as it is. `listed`: meta.json lists the source as degraded
 * (only meaningful for its own record). Pass `listed` and `fits` on to cdcRecordCheck.
 */
export function alertsRecord(meta, alerts, now = Date.now()) {
  const m = isObj(meta?.sources?.alerts) ? meta.sources.alerts : null;
  // marked as reused by meta.json's list — whichever record is judged, and also when meta.json has no record of its
  // own — or by the file itself (`degraded` is not a field of alerts.json; a file that carries it is not a current one)
  const listed = degradedLists(meta, 'alerts') || (isObj(alerts) && alerts.degraded != null && alerts.degraded !== false);
  if (!isObj(alerts)) return { s: m, listed, fits: true };
  const own = isObj(alerts.source) ? alerts.source : null;
  // the file's own record is written with it: one that is not a record, or tells of a download later than the file
  // itself, contradicts the file — nothing vouches for it, whatever meta.json says
  if (alerts.source != null && !(own && recordFits(own, alerts.generated_at))) return { s: own || m, listed, fits: false };
  const mFits = !!m && recordFits(m, alerts.generated_at);
  if (mFits && own) {
    // one publish writes the same record in both files. When they differ, the one that vouches for less decides
    // (a record that shows no download < one that shows an older or reused download < a trusted one); of two that
    // vouch alike, the older download
    const rank = (r) => { const c = cdcRecordCheck(r, now, listed, true); return c.trusted ? 2 : c.recorded ? 1 : 0; };
    const [rm, ro] = [rank(m), rank(own)];
    const ownDecides = ro < rm || (ro === rm && recordTime(own.fetched_at) < recordTime(m.fetched_at));
    return { s: ownDecides ? own : m, listed, fits: true };
  }
  if (mFits) return { s: m, listed, fits: true };
  if (own) return { s: own, listed, fits: true };
  return { s: m, listed, fits: false };
}
/**
 * How old are the advisory levels on screen (#41, #48), and may an empty answer be trusted (#41 r4, r5)?
 * The download record is the one that describes this alerts.json (alertsRecord: meta.json sources.alerts, or — when
 * meta.json could not be read or speaks of a later download than this file — alerts.json's own copy, `source`, written
 * with it by the pipeline), judged by cdcRecordCheck. `at` = the last successful CDC download of the
 * levels (its `fetched_at`), or, with no record at all (an older alerts.json and no meta.json), the time alerts.json was
 * published (generated_at, which is never earlier than the download). `stale`: at least ALERTS_STALE_HOURS old, or no
 * usable time (`unknown`). `failed`: the latest download attempt failed (ok:false). `reused`: the snapshot is not a
 * successful download of the latest attempt. `future`: a time later than this device's clock. `basis`: 'fetched' |
 * 'published' | 'none'.
 * `trusted` is THE rule for "none" / 0 on every page (and in pipeline/published.py for the pages without JavaScript):
 * cdcRecordCheck(...).trusted. Without a record nothing is trusted. Otherwise `why` says why not: 'old', 'reused',
 * 'future' or 'unverified' (see cdcRecordCheck; a publish time with no record is 'unverified', or 'future').
 * `absence` (#41 r6) = what a place WITHOUT a row in a usable file means: 'none' (trusted: a real "no notice", 0),
 * 'dated' (the record shows a past successful download: "none in the data of <time>"), 'unknown' (the record does not
 * show any successful download — ok not a boolean, no / unreadable / inconsistent / future times, no record at all:
 * "cannot be determined", never 0, and a level filter must not drop such a place).
 */
export function alertsFreshness(meta, alerts, now = Date.now()) {
  const { s, listed, fits } = alertsRecord(meta, alerts, now);
  if (s) {
    const c = cdcRecordCheck(s, now, listed, fits);
    const unknown = !Number.isFinite(c.at);
    return { stale: unknown || c.ageH >= ALERTS_STALE_HOURS, unknown, at: c.at, ageH: c.ageH, failed: c.failed, reused: c.reused,
      future: c.future, basis: unknown ? 'none' : 'fetched', trusted: c.trusted, why: c.why,
      absence: c.trusted ? 'none' : c.recorded ? 'dated' : 'unknown' };
  }
  const at = recordTime(alerts?.generated_at);
  const unknown = !Number.isFinite(at);
  const ageH = unknown ? null : Math.max(0, (now - at) / 3.6e6);
  const future = at > now + SKEW_MS;
  return { stale: unknown || ageH >= ALERTS_STALE_HOURS, unknown, at, ageH, failed: false, reused: false, future,
    basis: unknown ? 'none' : 'published', trusted: false, why: future ? 'future' : 'unverified', absence: 'unknown' };
}
/**
 * Can this alerts.json answer "which level is X?" at all (#41)? It must pass alertsShapeOk, and an EMPTY one (no
 * countries) only counts when alertsFreshness says it is trusted: an empty snapshot the pipeline reused after a failed
 * or never-successful download, or one with no download record, is no evidence of "no notices" (#41 r4) — the levels
 * are unknown. A reused snapshot WITH rows is usable: shown with its date, never as a confident "none".
 */
export function alertsUsable(meta, alerts, now = Date.now()) {
  if (!alertsShapeOk(alerts)) return false;
  return Object.keys(alerts.countries).length > 0 || alertsFreshness(meta, alerts, now).trusted;
}

/**
 * The download record of one more Taiwan CDC dataset (#41 r6), e.g. 'epidemics' (meta.json sources.epidemics, also
 * listed in meta.json `degraded`), judged by cdcRecordCheck: what an EMPTY answer from that dataset means ("no outbreak
 * news for this place"): 'none' (trusted), 'dated' (a past successful download at `at`) or 'unknown' (no record, meta.json
 * missing, or a record that does not show a successful download). `at` = the download time (NaN when unknown).
 */
export function cdcDatasetAbsence(meta, key, now = Date.now(), doc = undefined) {
  const s = isObj(meta?.sources?.[key]) ? meta.sources[key] : null;
  // #46 r7: with the dataset's own file at hand, a record of a download later than that file was published describes
  // a newer file, not this one
  if (!s) return { absence: 'unknown', at: NaN, why: 'unverified' };
  const fits = doc === undefined || (isObj(doc) && recordFits(s, doc.generated_at));
  const c = cdcRecordCheck(s, now, degradedLists(meta, key), fits);
  return { absence: c.trusted ? 'none' : c.recorded ? 'dated' : 'unknown', at: c.at, why: c.why };
}

/** Rated by the Mainland Affairs Council (warnings.json source "mac", a hand-kept list of exactly these), not by MOFA (#40). */
export const MAC_ISO = new Set(['CN', 'HK', 'MO']);
/**
 * The warnings.json entry that rates `iso`, or null. CN / HK / MO are rated only by their MAC entry: an entry of
 * another source for one of them is not their rating (and a missing one is not "MOFA lists no warning", see
 * mofaAbsence).
 */
export function warningEntry(warnings, iso) {
  const w = warnings?.countries?.[iso];
  if (!isObj(w)) return null;
  return MAC_ISO.has(iso) && w.source !== 'mac' ? null : w;
}

/**
 * The same rule for MOFA travel warnings (#41): warnings.json carries its own download record, `sources.mofa`
 * ({ fetched_at, ok }), judged by cdcRecordCheck like a Taiwan CDC record. What a place WITHOUT an entry in
 * warnings.json means: 'none' (the record is trusted: MOFA really lists no warning for it), 'dated' (the record shows
 * a past successful download at `at`: "none in the data of <time>") or 'unknown' (no record, a record that does not
 * show a successful download, a time later than this device's clock, or an EMPTY file nobody vouches for: "cannot be
 * determined", never "no warning"). `why` as in cdcRecordCheck ('' when trusted).
 */
export function mofaAbsence(warnings, now = Date.now(), iso = '') {
  // CN / HK / MO are not rated by MOFA (MAC_ISO): one of them without an entry is a gap in the Mainland Affairs
  // Council's hand-kept list, which MOFA's download record says nothing about — unknown, never "MOFA lists none"
  if (MAC_ISO.has(iso)) return { absence: 'unknown', at: NaN, why: 'mac', check: null };
  const s = isObj(warnings?.sources?.mofa) ? warnings.sources.mofa : null;
  // the record and the list travel in one file: a download later than the file's own publish time cannot be its source
  if (!s || !isObj(warnings.countries)) return { absence: 'unknown', at: NaN, why: 'unverified', check: null };
  const c = cdcRecordCheck(s, now, false, recordFits(s, warnings.generated_at));
  const empty = Object.keys(warnings.countries).length === 0;
  // `check`: the record check itself, for the trip CSV's reason codes (trip-csv.js)
  return { absence: c.trusted ? 'none' : c.recorded && !empty ? 'dated' : 'unknown', at: c.at, why: c.why, check: c };
}
