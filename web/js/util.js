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

/** Parse YYYY-MM-DD as a UTC midnight Date (dates in the data are calendar days). */
export function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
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
export const AUTO_SCROLL_PX_S = 28;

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
 * Taiwan CDC download state from meta.json (sources.alerts / sources.epidemics): `at` = the oldest last *successful*
 * download (null when unknown), `failed` = the latest attempt failed or that download is over 26 h old,
 * `lastFailed` = the latest attempt failed, `degraded` = meta.json marks the published snapshot as reused (#56: latest
 * attempt failed, or never downloaded), `attempted` = the latest attempt (null when unknown).
 * null for a meta.json written before these fields existed.
 */
export function cdcSourceState(meta, now = Date.now()) {
  const srcs = ['alerts', 'epidemics'].map((k) => meta?.sources?.[k]).filter((s) => s && typeof s.ok === 'boolean');
  if (!srcs.length) return null;
  const times = srcs.map((s) => (s.fetched_at ? new Date(s.fetched_at).getTime() : NaN));
  const known = times.filter(Number.isFinite);
  const oldest = known.length === times.length ? Math.min(...known) : NaN;
  const at = Number.isFinite(oldest) ? new Date(oldest).toISOString() : null;
  const lastFailed = srcs.some((s) => s.ok === false);
  const failed = lastFailed || (at != null && (now - oldest) / 3.6e6 >= 26);
  const degraded = lastFailed || srcs.some((s) => s.degraded === true);
  const att = srcs.map((s) => (s.attempted_at ? new Date(s.attempted_at).getTime() : NaN)).filter(Number.isFinite);
  const attempted = att.length ? new Date(Math.max(...att)).toISOString() : null;
  return { at, failed, lastFailed, degraded, attempted };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * Is this a valid alerts.json (DATA_CONTRACT.md)? Only then may a country without a row count as "no notice"
 * (level 0). A file that loaded but is malformed or incomplete means the levels are unknown, like a failed download
 * (#41): an object with `generated_at` (a date), `levels` 1–3, and a `countries` map of ISO-2 codes whose entries each
 * have an `alerts` array (every row a level 1–3) and a `max_level` equal to the highest row level (0 or null with no
 * rows). A small or even empty map is valid (a real "no notices"); a cut-off file is caught by `country_count`, the
 * number of countries the pipeline wrote: when present it must be an integer equal to the keys in `countries`.
 */
export function alertsShapeOk(a) {
  if (!isObj(a) || typeof a.generated_at !== 'string' || !Number.isFinite(Date.parse(a.generated_at))) return false;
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
/**
 * How old are the advisory levels on screen (#41, #48), and may an empty answer be trusted (#41 r4)?
 * The download record is meta.json sources.alerts, or — when meta.json could not be read — alerts.json's own copy of it
 * (`source`, written with it by the pipeline). `at` = the last successful CDC download of the levels (its `fetched_at`),
 * or, with no record at all (an older alerts.json and no meta.json), the time alerts.json was published (generated_at,
 * which is never earlier than the download). `stale`: at least ALERTS_STALE_HOURS old, or no usable time (`unknown`).
 * `failed`: the latest download attempt failed (ok:false). `reused`: the snapshot is not a successful download of the
 * latest attempt (ok:false or degraded:true, e.g. a first run that never downloaded). `basis`: 'fetched' | 'published'
 * | 'none'.
 * `trusted` is THE rule for "none" / 0 on every page (and in pipeline/published.py for the pages without JavaScript):
 * the record says the latest download succeeded and is not reused, and that download is under 26 h old. Otherwise
 * `why` says why not: 'old' (a known download over 26 h ago), 'reused' (the latest update failed, or never
 * succeeded), 'unverified' (no download record at all).
 */
export function alertsFreshness(meta, alerts, now = Date.now()) {
  const s = isObj(meta?.sources?.alerts) ? meta.sources.alerts : isObj(alerts?.source) ? alerts.source : null;
  const failed = s?.ok === false;
  const reused = failed || s?.degraded === true;
  let at = NaN;
  let basis = 'none';
  if (s && ('fetched_at' in s || typeof s.ok === 'boolean')) {
    at = typeof s.fetched_at === 'string' ? Date.parse(s.fetched_at) : NaN;
    if (Number.isFinite(at)) basis = 'fetched';
  } else {
    at = typeof alerts?.generated_at === 'string' ? Date.parse(alerts.generated_at) : NaN;
    if (Number.isFinite(at)) basis = 'published';
  }
  const unknown = !Number.isFinite(at);
  const ageH = unknown ? null : Math.max(0, (now - at) / 3.6e6);
  const stale = unknown || ageH >= ALERTS_STALE_HOURS;
  const trusted = basis === 'fetched' && !reused && !stale;
  const why = trusted ? '' : basis === 'fetched' && stale ? 'old' : reused ? 'reused' : 'unverified';
  return { stale, unknown, at: unknown ? NaN : at, ageH, failed, reused, basis, trusted, why };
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
