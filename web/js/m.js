// m.html — 旅遊疫情快查: the personal / phone version. Search first, one country card at a time, no map.
// Two roles (localStorage 'safetravel.role', ?role=officer|public; a first visit without either is a traveller, #68):
//   officer  airport quarantine staff: inbound flights tab, flights from the country on its card, flight-number search
//   public   travellers: popular destinations, MOFA / MAC travel warning summary, link to the full trip check
// Data: alerts.json + countries.json at start; warnings.json, epidemics-recent.json, arrivals.json and the place
// index (places.js) only when a view needs them. Every data string is escaped (esc) before it reaches innerHTML.
import {
  state, levelOf, groupAlerts, warnLevel, warningOf, warnAreasAbove, levelsKnown, setAlerts, levelsState, levelsTime, CDC_LEVELS_URL,
  noneKey, levelsUnvouched, unvouchedKey, levelsFilterable,
} from './state.js';
import {
  setLang, getLang, isEn, t, applyStatic, bindData, countryName, countryAltName, diseaseName, levelShort, levelFull,
  levelInstruction, badge, wbadge, wLevelShort, wLevelFull, fmtDay, pick,
} from './i18n.js';
import {
  $, esc, storageGet, storageSet, safeUrl, levelNum, truncate, urlLang, syncUrlLang, alertsShapeOk, cdcDatasetAbsence, mofaAbsence, MAC_ISO,
} from './util.js';
import {
  findPlaces, placeName, COUNTRY_ALIASES, popRank, placeRank, placesState, followPlaces,
} from './places.js';
import { bindTextSize, TEXT_SIZES } from './textsize.js';
import {
  bestTime, flightKey, inCheckpoints, arrivalsStale, isCancelled, dayHm, boardPageHref, officialFlightsUrl, boardDiseases,
} from './arrivals.js';
import { autoReload } from './autoreload.js';
import { poller } from './poll.js';

// js/boot-guard.js: this module and all its imports loaded and linked (no half-updated cache)
document.documentElement.dataset.booted = '1';

const ROLE_KEY = 'safetravel.role';
const THEME_KEY = 'safetravel.m.theme';
const LANG_KEY = 'safetravel.lang';
const FCFG_KEY = 'safetravel.m.flights';
const TS_KEY = 'safetravel.textSize'; // textsize.js
const POPULAR = ['JP', 'KR', 'TH', 'VN', 'CN', 'HK', 'MO', 'PH', 'ID', 'MY', 'SG', 'KH', 'US', 'AU', 'GB'];
const POPULAR_FIRST = 8; // shown on the traveller home before 「更多目的地」 (#68)
const WINDOWS = [30, 60, 120, 0];
const MOFA_HOSTS = ['www.boca.gov.tw', 'boca.gov.tw', 'www.mac.gov.tw', 'mac.gov.tw'];
const BOCA_OFFICIAL = 'https://www.boca.gov.tw/sp-trwa-list-1.html'; // MOFA travel warning list (warnings.json failed)
const MAC_OFFICIAL = 'https://www.mac.gov.tw/';
const STATUSES = new Set(['arrived', 'on_time', 'early', 'delayed', 'changed', 'cancelled', 'other']);
const HM = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hm = (ms) => (Number.isFinite(ms) ? HM.format(ms) : '—');
const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\-‐-―_.,'’()（）・·]+/g, '');
const CJK = /[㐀-鿿]/;
const ISO2 = /^[A-Z]{2}$/;

const app = {
  role: null, view: 'home', iso: '', hotFlight: '', results: [], active: -1,
  morePop: false, levelsOpen: false, // traveller home: all popular destinations, the level 3 / 2 lists (#68)
  fcfg: { airport: 'TPE', win: 60, risk: false, cps: [] }, // cps: chosen quarantine checkpoints (none = all)
};

// ---------------------------------------------------------------- data (each file fetched at most once)
// Only a response that downloaded, parsed and passed its file's check is kept (#41): a failed, malformed or truncated
// one is dropped from the cache, so the next retry really downloads the file again. A request that hangs counts as
// failed after FETCH_TIMEOUT_MS, so no section stays "loading" forever.
const FETCH_TIMEOUT_MS = 20_000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const VALID = {
  'alerts.json': alertsShapeOk,
  'countries.json': isObj,
  'meta.json': isObj,
  'warnings.json': (w) => isObj(w) && isObj(w.countries),
  'epidemics-recent.json': (d) => isObj(d) && Array.isArray(d.items) && d.items.every(isObj),
  'arrivals.json': (d) => isObj(d) && Array.isArray(d.flights) && isObj(d.airports),
};
const cache = new Map();
function getJSON(file, { fresh = false } = {}) {
  if (fresh || !cache.has(file)) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS) : 0;
    cache.set(file, fetch(`data/${file}${fresh ? `?t=${Math.floor(Date.now() / 30000)}` : ''}`, { cache: fresh ? 'no-store' : 'no-cache', signal: ctl?.signal })
      .then((r) => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.json(); })
      .then((j) => { if (VALID[file] && !VALID[file](j)) throw new Error(`${file}: malformed`); return j; })
      .catch((e) => { cache.delete(file); throw e; })
      .finally(() => clearTimeout(timer)));
  }
  return cache.get(file);
}
let arrivals = null; // data/arrivals.json
let arrivalsFailedAt = 0; // the latest arrivals.json download failed (an older good copy may still be on screen)
let recent = null; // data/epidemics-recent.json
let warningsFailedAt = 0; // a failed warnings.json shows "could not be loaded" and is retried a minute later, not in a loop
function needWarnings(force = false) {
  if (state.data.warnings || cache.has('warnings.json') || (!force && Date.now() - warningsFailedAt < 60_000)) return;
  getJSON('warnings.json', { fresh: force }).then((w) => { state.data.warnings = w; warningsFailedAt = 0; rerender(); }, () => { warningsFailedAt = Date.now(); rerender(); });
}
/**
 * Levels unknown (alerts.json failed, malformed, or an empty snapshot the download record does not vouch for, #41 r4):
 * retried every minute and from the notice's button. meta.json is fetched again too: it decides whether a file is
 * trusted (#41 r4), and it may itself have failed at start. One request at a time.
 */
let alertsRetrying = false;
function retryAlerts() {
  if (levelsKnown() || alertsRetrying) return;
  alertsRetrying = true;
  const fresh = { fresh: true };
  Promise.all([getJSON('alerts.json', fresh), getJSON('meta.json', fresh).catch(() => null)]).then(([a, m]) => {
    if (m) state.data.meta = m;
    if (!setAlerts(a)) return; // (getJSON already rejected anything malformed)
    countryIndex = null; // search names come from alerts.json too
    rerender();
    renderDataBar();
  }, () => { rerender(); }).finally(() => { alertsRetrying = false; });
}
function needRecent(force = false) {
  if (recent || cache.has('epidemics-recent.json')) return;
  getJSON('epidemics-recent.json', { fresh: force }).then((d) => { recent = d; rerender(); }, () => { recent = { items: [], failed: true }; rerender(); });
}
// ---------------------------------------------------------------- data status line (#48)
// What the page shows and how old it is: the CDC data time (meta.json sources.alerts.fetched_at, else the publish time),
// when this page last checked for new data, an "update" button, and a notice that stays: "updated to …" after new data
// was applied in place, or "could not check — showing data of …" after a failed check, until the next good check.
const dstat = { checkedAt: 0, notice: '', noticeAt: 0, checking: false };
let reloader = null;
function renderDataBar() {
  let bar = $('#m-data');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'm-data';
    bar.className = 'm-data';
    bar.dataset.testid = 'm-databar';
    $('#m-main').prepend(bar);
  }
  const now = Date.now();
  const { at, basis, why } = levelsTime(now);
  const st = levelsState(now);
  const src = Number.isFinite(at) ? t(basis === 'fetched' ? 'm_data_src' : 'm_data_pub', { time: dayHm(at, now) }) : t('m_data_src_unknown');
  const checked = dstat.checkedAt ? t('m_data_checked', { time: dayHm(dstat.checkedAt, now) }) : '';
  // a new publish whose CDC download failed carries the old CDC data: "loaded", not "updated to" (#56)
  const notice = dstat.notice === 'applied' ? t(st === 'ok' ? 'm_data_applied' : 'm_data_applied_old', { time: Number.isFinite(at) ? dayHm(at, now) : '—' })
    : dstat.notice === 'failed' ? t('m_data_check_failed', { time: dayHm(dstat.noticeAt, now), data: Number.isFinite(at) ? dayHm(at, now) : t('m_time_unknown') })
      : dstat.notice === 'current' ? t(st === 'ok' ? 'm_data_current' : why === 'future' || why === 'unverified' ? 'm_data_current_unsure' : 'm_data_current_old') : ''; // nothing newer on the site is not "latest" while the CDC data is old or reused (#56), or its record cannot vouch (#41 r5)
  const bad = dstat.notice === 'failed' || st === 'stale' || st === 'failed';
  bar.dataset.state = dstat.notice || 'idle';
  bar.classList.toggle('is-stale', bad);
  const key = [src, checked, notice, dstat.checking, bad, getLang()].join('|');
  if (bar.dataset.key === key) return;
  bar.dataset.key = key;
  const hadFocus = bar.contains(document.activeElement);
  const top0 = bar.getBoundingClientRect().top;
  const h0 = bar.offsetHeight;
  const sy0 = window.scrollY;
  bar.innerHTML = `<p class="m-data-line"><span data-testid="m-data-src">${esc(src)}</span>${checked ? `<span class="m-data-chk" data-testid="m-data-checked">${esc(checked)}</span>` : ''}<button type="button" class="m-link-btn m-data-btn" data-testid="m-data-refresh" data-refresh-data${
    dstat.checking ? ' aria-busy="true" aria-disabled="true"' : ''}>${esc(dstat.checking ? t('m_data_checking') : t('m_data_refresh'))}</button></p>${
    notice ? `<p class="m-data-note${bad ? ' is-stale' : ''}" role="status" data-testid="m-data-notice">${esc(notice)}</p>` : ''}`;
  if (hadFocus) bar.querySelector('[data-refresh-data]')?.focus({ preventScroll: true });
  // scrolled past the line: what is on screen must not jump when it grows or shrinks (browsers with scroll anchoring
  // have done it already)
  const dh = bar.offsetHeight - h0;
  const done = window.scrollY - sy0;
  if (dh && top0 < 0 && Math.abs(dh - done) > 1) window.scrollBy(0, dh - done);
  // a new notice also pops up where it is seen, whatever the scroll position (#48)
  if (notice && (dstat.notice === 'applied' || dstat.notice === 'failed') && toastKey !== `${dstat.notice}|${dstat.noticeAt}|${at}`) {
    toastKey = `${dstat.notice}|${dstat.noticeAt}|${at}`;
    toast(notice, bad);
  }
}
let toastKey = '';
let toastTimer = 0;
/** A short notice above the bottom bar (polite status; gone after 10 s, the line at the top keeps it). */
function toast(text, warn) {
  let el = $('#m-toast');
  if (!el) {
    el = document.createElement('p');
    el.id = 'm-toast';
    el.className = 'm-toast';
    el.dataset.testid = 'm-data-toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.classList.toggle('is-stale', !!warn);
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 10_000);
}
/** autoreload.js onStatus: the outcome of each check for new data (timer or the update button). */
function onDataStatus(s) {
  dstat.checking = false;
  if (s.ok) {
    dstat.checkedAt = s.at;
    if (s.applied) dstat.notice = 'applied';
    else if (s.manual && dstat.notice !== 'applied') dstat.notice = 'current';
    else if (dstat.notice === 'failed') dstat.notice = '';
  } else {
    dstat.notice = 'failed';
    dstat.noticeAt = s.at;
  }
  renderDataBar();
}
async function refreshData() {
  if (dstat.checking || !reloader) return;
  dstat.checking = true;
  renderDataBar();
  if (!levelsKnown()) retryAlerts();
  if (app.role === 'officer') needArrivals(true);
  try { await reloader.checkNow(); } catch { onDataStatus({ ok: false, at: Date.now() }); }
}
/**
 * New advisory data published (meta.json generated_at changed, autoreload.js onData, #48): fetch the data files again
 * and re-render in place — same view, country card, tab, scroll position and keyboard focus; no page reload. A file
 * that fails or is malformed leaves the data on screen as it is (with a notice that stays), and the next poll retries.
 */
async function applyNewData(gen) {
  const fresh = { fresh: true };
  const [a, c, w, r, m] = await Promise.all([
    getJSON('alerts.json', fresh).catch(() => null),
    getJSON('countries.json', fresh).catch(() => null),
    state.data.warnings ? getJSON('warnings.json', fresh).catch(() => null) : null,
    recent && !recent.failed ? getJSON('epidemics-recent.json', fresh).catch(() => null) : null,
    getJSON('meta.json', fresh).catch(() => null),
  ]);
  if (!a) return false; // missing or malformed (getJSON's check): keep what is on screen
  setAlerts(a);
  if (c) state.data.countries = c;
  if (w) state.data.warnings = w;
  if (r) recent = r;
  if (m) state.data.meta = m;
  countryIndex = null; // search names come from alerts.json / countries.json
  const y = window.scrollY;
  rerender();
  window.scrollTo({ top: y });
  const input = $('#m-q');
  if (input.value.trim() && !$('#m-results').hidden) { app.results = search(input.value); app.active = Math.min(app.active, app.results.length - 1); renderResults(); }
  if (app.view === 'card') document.title = `${countryName(app.iso)} · ${t('m_title')}`;
  document.documentElement.dataset.dataVersion = gen; // visible to tests / diagnostics (the notice: onDataStatus)
  return true;
}
function needArrivals(force = false) {
  if (app.role !== 'officer') return;
  if (!force && (arrivals || cache.has('arrivals.json'))) return;
  return getJSON('arrivals.json', { fresh: true }).then((d) => {
    arrivals = d;
    arrivalsFailedAt = 0;
    rerender();
    return true;
  }, () => {
    // failed, malformed or hung (#42): an older good copy stays (its age decides "out of date"), else the failure notice
    arrivalsFailedAt = Date.now();
    if (!arrivals || arrivals.failed) arrivals = { flights: [], airports: {}, failed: true };
    rerender();
    return false;
  });
}

// ---------------------------------------------------------------- small renderers
const lvlBadge = (iso, cls = '') => {
  const l = levelOf(iso);
  // a zero from a snapshot that is not trusted (old / reused, #41 r4) is not a plain "no notice"
  // … and with no successful download on record a missing row is unknown, not "no notice (unconfirmed)" (#41 r6)
  const key = !levelsKnown() ? 'm_level_unknown' : levelsState() === 'ok' ? 'm_no_level' : !levelsFilterable() ? 'm_level_unknown' : 'm_no_level_unsure';
  return l ? badge(l, levelShort(l), cls) : `<span class="badge ${esc(cls)}">${esc(t(key))}</span>`;
};
const chip = (iso, extra = '') => `<button type="button" class="m-chip" data-iso="${esc(iso)}"><i class="dot lvl-${levelOf(iso)}" aria-hidden="true"></i>${
  esc(countryName(iso))}${extra}</button>`;
const sec = (title, body, { sub = '', more = '' } = {}) => `<section class="m-sec"><h2>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}${more}</h2>${body}</section>`;
const statusText = (f) => {
  const st = STATUSES.has(f.status) ? f.status : 'other';
  return st === 'other' ? ((isEn() ? f.status_en : f.status_zh) || t('arr_status_other')) : t(`arr_status_${st}`);
};

/** Levels unknown (alerts.json failed): say so, link Taiwan CDC's own list and offer a retry — never "none". */
const levelsFailed = (cls = 'm-empty') => `<div class="${esc(cls)} m-fail" role="status" data-testid="levels-failed"><p>${esc(t(levelsUnvouched() ? unvouchedKey('m_levels_unvouched') : 'm_levels_failed'))}</p><p class="m-fail-act"><a href="${
  esc(CDC_LEVELS_URL)}" target="_blank" rel="noopener noreferrer">${esc(t('m_cdc_official'))} ↗</a><button type="button" class="m-link-btn" data-retry-alerts>${esc(t('m_retry'))}</button></p></div>`;
/** The outbreak news file failed or is malformed (#41): one notice with a retry everywhere, never "no news". */
const newsFailed = (cls = 'm-empty') => `<div class="${esc(cls)} m-fail" role="status" data-testid="news-failed"><p>${esc(t('m_news_failed'))}</p><p class="m-fail-act"><button type="button" class="m-link-btn" data-retry-news>${
  esc(t('m_retry'))}</button></p></div>`;
/**
 * Levels from a snapshot that is not trusted (#41): shown with their date, never as current; official list + "check
 * again". The wording says why (state.js levelsWhy, #41 r4): an old snapshot ("stopped at <time>", levels-stale), one
 * reused after a failed update ("the latest update failed, showing the data of <time>", levels-reused) or one without a
 * download record (levels-unverified), or one whose time is later than this device's clock (levels-future, #41 r5).
 */
function levelsStale(cls = 'm-empty') {
  const { at, why } = levelsTime();
  const time = Number.isFinite(at) ? dayHm(at, Date.now()) : t('m_time_unknown');
  const kind = why === 'reused' || why === 'unverified' || why === 'future' ? why : 'stale';
  return `<div class="${esc(cls)} m-fail m-stale" role="status" data-testid="levels-${kind}"><p>${esc(t(`m_levels_${kind}`, { time }))}</p><p class="m-fail-act"><a href="${
    esc(CDC_LEVELS_URL)}" target="_blank" rel="noopener noreferrer">${esc(t('m_cdc_official'))} ↗</a><button type="button" class="m-link-btn" data-refresh-data>${esc(t('m_data_refresh'))}</button></p></div>`;
}
/** The levels notice for the current state ('' when the levels are current). */
const levelsNotice = (cls) => { const st = levelsState(); return st === 'stale' ? levelsStale(cls) : st === 'ok' ? '' : levelsFailed(cls); };
/** A "none" / 0 sentence: plain only for trusted levels, else dated or "cannot be determined" (state.js noneKey). */
function noneText(key) {
  const k = noneKey(key);
  if (k === key) return t(key);
  const { at } = levelsTime();
  return t(k, { time: Number.isFinite(at) ? dayHm(at, Date.now()) : t('m_time_unknown') });
}
/**
 * "No outbreak news" (#41 r6): plain only when meta.json's epidemics download record is trusted; a past successful
 * download dates it ("in the outbreak data of <time>"); no successful download on record (or no record) is "cannot be
 * determined", never "none".
 */
function newsNone(key) {
  // with the news file at hand, the record must be of a download not later than that file was published (#46 r7)
  const { absence, at } = cdcDatasetAbsence(state.data.meta, 'epidemics', Date.now(), recent && !recent.failed ? recent : undefined);
  if (absence === 'none') return t(key);
  if (absence === 'dated' && Number.isFinite(at)) return t(`${key}_dated`, { time: dayHm(at, Date.now()) });
  return t(`${key}_unknown`);
}
/** A level count that may be a "0" only when a missing row is a real zero (#41 r6): else "—". */
const levelCount = (n) => (n || levelsFilterable() ? n : '—');
/** Link to the airport's own flight information (#42). */
const officialFlights = (code = app.fcfg.airport) => `<a href="${esc(officialFlightsUrl(code))}" target="_blank" rel="noopener noreferrer" data-testid="m-flights-official">${esc(t('arr_official'))} ↗</a>`;
/**
 * The state of arrivals.json, the same on the officer home, the country card and the flights tab (#42): its data time
 * and age; out of date by the board's rule (arrivals.js arrivalsStale, configurable through refresh_minutes) or with no
 * readable time; or failed. Out of date / failed also link the airport's own flight page and offer a retry.
 * `extra`: more markup for the line (the flights tab adds its link to the full board).
 */
function flightStamp(now, extra = '') {
  const retry = `<button type="button" class="m-link-btn" data-retry-flights>${esc(t('m_retry'))}</button>`;
  if (!arrivals) return '';
  if (arrivals.failed) {
    return `<p class="f-stamp is-stale" role="status" data-testid="m-flights-stale" data-state="failed">${esc(t('m_flights_failed', { time: dayHm(arrivalsFailedAt, now) }))} ${officialFlights()} ${retry}${extra}</p>`;
  }
  const s = arrivalsStale(arrivals, now);
  const failedNote = arrivalsFailedAt ? ` ${t('m_flights_retry_failed', { time: dayHm(arrivalsFailedAt, now) })}` : '';
  if (s.unknown) return `<p class="f-stamp is-stale" role="status" data-testid="m-flights-stale" data-state="${s.future ? 'future' : 'unknown'}">${esc((s.future ? t('arr_time_future_bar', { time: dayHm(s.gen, now) }) : t('arr_time_unknown_bar')) + failedNote)} ${officialFlights()} ${retry}${extra}</p>`;
  if (s.stale) {
    return `<p class="f-stamp is-stale" role="status" data-testid="m-flights-stale" data-state="stale">${esc(t('arr_stale_bar', { time: dayHm(s.gen, now), ago: t('arr_ago', { n: s.ageMin }) }) + failedNote)} ${officialFlights()} ${retry}${extra}</p>`;
  }
  return `<p class="f-stamp" data-testid="m-flights-stamp" data-state="fresh">${esc(t('m_flights_time', { time: dayHm(s.gen, now), n: s.ageMin }) + failedNote)}${extra}</p>`;
}

/** One arriving flight. `dis`: the origin country's diseases as chips, in the order of the arrivals board
 *  (arrivals.js boardDiseases); off on a country card, which lists them itself. */
function flightRow(f, now, dis = true) {
  const iso = ISO2.test(f.country || '') ? f.country : '';
  const tm = bestTime(f);
  const st = STATUSES.has(f.status) ? f.status : 'other';
  const mins = Math.round((tm - now) / 60000);
  // a cancelled flight has no countdown: its time is the timetable's, it is not "in 10 min" nor "arrived"
  const rel = st === 'cancelled' ? t('arr_status_cancelled') : mins >= 0 && st !== 'arrived' ? t('arr_in', { n: mins }) : t('arr_ago', { n: -mins });
  const city = (isEn() ? f.from_en : f.from_zh) || f.from_en || f.from || '';
  const gate = String(f.gate || '').trim();
  const belt = st !== 'cancelled' && typeof f.carousel === 'string' && /^[0-9A-Z-]{1,4}$/.test(f.carousel) ? f.carousel : '';
  const dz = dis && iso && levelsKnown() ? boardDiseases(iso) : [];
  return `<li class="f-row lvl-${iso ? levelOf(iso) : 0} st-${st}${f.id === app.hotFlight ? ' is-hit' : ''}"${iso ? ` data-iso="${esc(iso)}"` : ''} data-fid="${esc(f.id)}" tabindex="0" role="button">
      <span class="f-time"><b class="mono">${esc(hm(tm))}</b><small>${esc(rel)}</small></span>
      <span class="f-main">
        <span class="f-city">${esc(city)}<span class="mono">${esc(f.from || '')}</span></span>
        <span class="f-sub"><span>${esc(iso ? countryName(iso) : '')}</span><span class="mono">${esc(f.flight || '')}</span>${iso && levelOf(iso) ? lvlBadge(iso, 'badge-sm') : ''}</span>
        ${dz.length ? `<span class="f-dis" data-testid="f-dis">${dz.map((g) => `<span class="f-dz lvl-${levelNum(g.level)}"><i class="dot lvl-${levelNum(g.level)}" aria-hidden="true"></i>${esc(diseaseName(g.disease))}</span>`).join('')}</span>` : ''}
      </span>
      <span class="f-gate"><b class="mono">${esc(gate || t('arr_gate_tbd'))}</b>${f.terminal ? esc(t('arr_terminal', { term: f.terminal })) : ''}${f.checkpoint ? ` · ${esc(f.checkpoint)}` : ''}${
        belt ? `<br>${esc(t('arr_carousel'))} ${esc(belt)}` : ''}<br><span class="f-st st-${st}">${esc(statusText(f))}</span></span>
    </li>`;
}

// ---------------------------------------------------------------- multi-country news on a country card (#58)
// One CDC notice may cover several countries (its official list, `countries`) while its short summary is about one of
// them. The pipeline cuts, by rule, the sentences of the official Chinese text that name each listed country (and an
// English passage only when the stored translation lines up) into epidemics/<ISO>.json "excerpt"; the card loads that
// file when it shows such a notice and puts this country's passage first. Without one: the visible "may be about
// another country" reminder and the link to the full text.
const details = new Map(); // iso -> { state: 'loading' | 'ready' | 'failed', body }
function needDetails(iso) {
  const cur = details.get(iso);
  if (cur && (cur.state !== 'failed' || Date.now() - cur.at < 60_000)) return cur;
  const dir = typeof recent?.details_dir === 'string' && /^[a-z-]+\/$/.test(recent.details_dir) ? recent.details_dir : 'epidemics/';
  const rec = { state: 'loading', body: null, at: Date.now() };
  details.set(iso, rec);
  fetch(`data/${dir}${iso}.json`, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((b) => { if (!isObj(b)) throw new Error('malformed'); rec.state = 'ready'; rec.body = b; }, () => { rec.state = 'failed'; rec.at = Date.now(); })
    .finally(() => { if (app.view === 'card' && app.iso === iso) rerender(); });
  return rec;
}
/** This country's verbatim passage of a multi-country notice in the page language, or null (none / not loaded). */
function excerptOf(it, iso) {
  const d = details.get(iso);
  const ex = d?.state === 'ready' ? d.body?.[it.id]?.excerpt : null;
  const segs = ex && Array.isArray(ex[isEn() ? 'en' : 'zh']) ? ex[isEn() ? 'en' : 'zh'].filter((x) => typeof x === 'string' && x.trim()) : [];
  return segs.length ? truncate(segs.join(isEn() ? ' … ' : '…'), 420) : null;
}
/**
 * Later notices on the same disease for this country go directly above the earlier ones (#58): a correction (the
 * Australian suspected Ebola case that tested negative, 12/11) sits next to the report it corrects (12/8), marked
 * 「後續更新」, the earlier one 「較早報導」 — nothing is removed. `list` is newest first.
 */
function threadNews(list) {
  const out = [];
  const used = new Set();
  for (const it of list) {
    if (used.has(it)) continue;
    used.add(it);
    const older = list.filter((o) => !used.has(o) && o.disease_zh && o.disease_zh === it.disease_zh);
    out.push({ it, role: older.length ? 'update' : '' });
    for (const o of older) { used.add(o); out.push({ it: o, role: 'earlier', of: it }); }
  }
  return out;
}

/** One outbreak news item; `sel` is the country of the card it is shown on (a string), when there is one. */
function newsItem(it, sel, role = '', of = null) {
  const h = pick(it, 'headline');
  const s = pick(it, 'summary');
  const url = safeUrl(it.url);
  const iso = typeof sel === 'string' && ISO2.test(sel) ? sel : ''; // .map(newsItem) passes the index here
  const all = [...new Set((Array.isArray(it.countries) ? it.countries : []).filter((c) => ISO2.test(c)))];
  // the card's own country first, so it is never cut off by the four-tag limit
  const isos = (all.includes(iso) ? [iso, ...all.filter((c) => c !== iso)] : all).slice(0, 4);
  const multi = all.length > 1;
  const ex = multi && iso ? excerptOf(it, iso) : null;
  // one CDC report about several countries has one short summary, which may be about another of them: this
  // country's own passage first when there is one, else the whole reminder as visible text, also on phones (#58)
  const tip = multi && !ex ? t(iso ? 'm_news_multi_tip' : 'm_news_multi_tip_all') : '';
  const tag = multi ? `<span class="n-multi" data-testid="news-multi">${esc(t('m_news_multi'))}</span>` : '';
  const thread = role === 'update' ? `<span class="n-update" data-testid="news-update">${esc(t('m_news_update'))}</span>`
    : role === 'earlier' ? `<span class="n-earlier" data-testid="news-earlier">${esc(t('m_news_earlier', { date: fmtDay(of?.date) }))}</span>` : '';
  const exBlock = ex ? `<div class="n-excerpt" data-testid="news-excerpt"${isEn() ? '' : ' lang="zh-Hant"'}><b>${esc(t('m_news_excerpt', { c: countryName(iso) }))}</b>${esc(ex)}</div>` : '';
  // #53: in English, an AI translation says so; an item not translated yet (or held back by the fact check) says the
  // Chinese original is shown; both link CDC's Chinese original
  const en = getLang() === 'en';
  const zhOnly = en && (!it.ai || h.fallback || s.fallback);
  const tr = !en ? (it.ai ? `<span class="n-ai">${esc(t('m_ai'))}</span>` : '')
    : `<span class="n-ai" data-testid="${zhOnly ? 'tr-pending' : 'tr-ai'}">${esc(t(zhOnly ? 'tr_pending_tag' : 'tr_ai_tag'))}</span>`;
  return `<li class="n-item${role === 'earlier' ? ' is-earlier' : ''}" data-nid="${esc(it.id)}">
      <div class="n-meta"><span class="mono">${esc(fmtDay(it.date))}</span>${tr}<span>${esc(pick(it, 'disease').text)}</span>${tag}${thread}</div>
      <h3${en && h.fallback ? ' lang="zh-Hant"' : ''}>${esc(h.text)}</h3>
      ${exBlock}
      ${tip ? `<p class="n-multi-note" data-testid="news-multi-note">${esc(tip)}</p>` : ''}
      <p${en && s.fallback ? ' lang="zh-Hant"' : ''}>${ex ? `<span class="n-sum-label"${en && s.fallback ? ' lang="en"' : ''}>${esc(t('m_news_sum_label'))}</span>` : ''}${esc(truncate(s.text, 220))}</p>
      <div class="n-foot">${isos.map((c) => chip(c)).join('')}${url ? `<a class="m-chip" href="${esc(url)}" target="_blank" rel="noopener">${esc(t(multi ? 'm_source_full' : en ? 'tr_source_orig' : 'm_source'))} ↗</a>` : ''}</div>
    </li>`;
}

// ---------------------------------------------------------------- flights helpers (officer)
const checkpointsOf = (code) => (Array.isArray(arrivals?.airports?.[code]?.checkpoints) ? arrivals.airports[code].checkpoints : []);
/** The chosen checkpoints that exist at this airport (a choice made at TPE does not apply at KHH). */
function chosenCps(code = app.fcfg.airport) {
  const ids = new Set(checkpointsOf(code).map((c) => c.id));
  return code === app.fcfg.airport ? (app.fcfg.cps || []).filter((id) => ids.has(id)) : [];
}
function airportFlights(code = app.fcfg.airport) {
  const cps = chosenCps(code);
  const all = checkpointsOf(code);
  return (arrivals?.flights || []).filter((f) => f.airport === code && Number.isFinite(bestTime(f)) && inCheckpoints(f, cps, all));
}
/** "A · B" style label of the chosen checkpoints, or '' for all. */
const cpText = (code) => chosenCps(code).join('·');
const saveFcfg = () => storageSet(FCFG_KEY, JSON.stringify(app.fcfg));
/** Flights in ±win minutes: arriving, arrived and (apart, never counted as either) cancelled. A risk filter while the
 *  levels are unknown is paused, not "nothing is risky". */
function windowed(list, now, win = app.fcfg.win, risk = app.fcfg.risk) {
  const lvlRisk = risk && levelsFilterable(); // … or a record that shows no successful download (#41 r6)
  const rows = list.filter((f) => (!win || Math.abs(bestTime(f) - now) <= win * 60000) && (!lvlRisk || levelOf(f.country) >= 2));
  const live = rows.filter((f) => !isCancelled(f));
  const isUp = (f) => f.status !== 'arrived' && bestTime(f) >= now;
  const up = live.filter(isUp).sort((a, b) => bestTime(a) - bestTime(b));
  const past = live.filter((f) => !isUp(f)).sort((a, b) => bestTime(b) - bestTime(a));
  const cancelled = rows.filter(isCancelled).sort((a, b) => bestTime(a) - bestTime(b));
  return { up, past, cancelled };
}

// ---------------------------------------------------------------- views
/** "桃園機場 TPE" — the airport's name from arrivals.json, or its code alone when the data has no such airport. */
function airportLabel(code) {
  const a = arrivals?.airports?.[code];
  return t('m_airport_label', { name: (a && (isEn() ? a.name_en : a.name_zh)) || '', code });
}

function renderHome() {
  const node = $('#view-home');
  const now = Date.now();
  const c = state.data.alerts?.countries || {};
  const byLevel = (l) => Object.keys(c).filter((iso) => ISO2.test(iso) && levelOf(iso) === l).sort((a, b) => countryName(a).localeCompare(countryName(b), getLang()));
  const l3 = byLevel(3);
  const l2 = byLevel(2);
  const parts = [];
  const levelList = (list) => (list.length ? `<div class="m-chips">${list.map((iso) => chip(iso)).join('')}</div>` : `<p class="m-empty">${esc(noneText('m_none'))}</p>`);
  if (app.role === 'officer') {
    // the airport (and checkpoints) chosen on the flights tab, not always Taoyuan (#72)
    needArrivals();
    const code = app.fcfg.airport;
    const known = Object.keys(arrivals?.airports || {});
    let body;
    if (!arrivals) body = `<p class="m-empty">${esc(t('arr_loading'))}</p>`;
    else if (arrivals.failed) body = `${flightStamp(now)}<p class="m-empty m-fail" data-testid="risky-failed">${esc(t('arr_error'))}</p>`;
    else if (known.length && !known.includes(code)) {
      body = `${flightStamp(now)}<p class="m-empty m-fail" role="status" data-testid="risky-nodata">${esc(t('m_airport_nodata', { ap: airportLabel(code) }))}</p>`;
    } else if (!levelsKnown()) body = `${flightStamp(now)}<p class="m-empty m-fail" role="status" data-testid="risky-unknown">${esc(t('m_risky_unknown'))}</p>`;
    // levels shown but no successful download on record: a flight from a place without a row is not "level 0" (#41 r6)
    else if (!levelsFilterable()) body = `${flightStamp(now)}<p class="m-empty m-fail" role="status" data-testid="risky-unconfirmed">${esc(t('m_risky_unconfirmed'))}</p>`;
    else {
      const { up } = windowed(airportFlights(code), now, 60, true);
      const stale = arrivalsStale(arrivals, now).stale; // an old snapshot is no evidence that nothing risky is coming
      body = `${flightStamp(now)}${up.length ? `<ol class="f-list">${up.slice(0, 6).map((f) => flightRow(f, now)).join('')}</ol>`
        : `<p class="m-empty">${esc(stale ? t('m_flights_stale_none') : noneText('m_no_risky'))}</p>`}`;
    }
    const cp = cpText(code);
    const ap = airportLabel(code);
    parts.push(sec(t('m_sec_risky'), body, { sub: cp ? t('m_sec_risky_sub_cp', { ap, cp }) : t('m_sec_risky_sub', { ap }), more: `<button type="button" class="m-link-btn more" data-go="flights">${esc(t('m_all_flights'))} →</button>` }));
    if (!levelsKnown()) parts.push(sec(t('m_sec_levels'), levelsFailed()));
    else {
      if (levelsState(now) === 'stale') parts.push(sec(t('m_sec_levels'), levelsStale()));
      parts.push(sec(t('m_sec_l3'), levelList(l3), { sub: t('m_count', { n: levelCount(l3.length) }) }));
      parts.push(sec(t('m_sec_l2'), levelList(l2), { sub: t('m_count', { n: levelCount(l2.length) }) }));
    }
  } else {
    // travellers (#68): the staff entry, a short row of popular destinations, the level lists behind one button
    parts.push(`<div class="m-staff"><button type="button" class="m-staff-btn" data-staff data-testid="staff-entry"><b>${esc(t('m_staff_entry'))}</b><span>${
      esc(t('m_staff_entry_d'))}</span><i class="arr" aria-hidden="true">→</i></button></div>`);
    const pop = POPULAR.filter((iso) => c[iso] || state.data.countries?.[iso]);
    const shown = app.morePop ? pop : pop.slice(0, POPULAR_FIRST);
    const more = pop.length > POPULAR_FIRST ? `<button type="button" class="m-chip m-more" data-more-pop aria-expanded="${app.morePop}" aria-controls="m-pop" data-testid="popular-more">${
      esc(app.morePop ? t('m_pop_less') : t('m_pop_more', { n: pop.length - POPULAR_FIRST }))}</button>` : '';
    parts.push(sec(t('m_sec_popular'), `<div class="m-chips" id="m-pop" data-testid="popular">${shown.map((iso) => chip(iso)).join('')}${more}</div>`));
    if (!levelsKnown()) parts.push(sec(t('m_sec_levels'), levelsFailed()));
    else {
      const open = app.levelsOpen;
      parts.push(sec(t('m_sec_warn'), `${levelsNotice()}<button type="button" class="m-disclose" data-levels aria-expanded="${open}" aria-controls="m-levels" data-testid="levels-toggle">${
        esc(t('m_levels_toggle', { l3: levelCount(l3.length), l2: levelCount(l2.length) }))}<span class="caret" aria-hidden="true"></span></button>
        <div id="m-levels" class="m-levels"${open ? '' : ' hidden'}><h3>${esc(t('m_sec_l3'))} <small>${esc(t('m_count', { n: levelCount(l3.length) }))}</small></h3>${levelList(l3)}
        <h3>${esc(t('m_sec_l2'))} <small>${esc(t('m_count', { n: levelCount(l2.length) }))}</small></h3>${levelList(l2)}</div>`));
    }
  }
  needRecent();
  const items = (recent?.items || []).slice(0, 3);
  parts.push(sec(t('m_sec_news'), !recent ? `<p class="m-empty">${esc(t('m_loading'))}</p>` : recent.failed ? newsFailed()
    : items.length ? `<ul class="n-list">${items.map(newsItem).join('')}</ul>` : `<p class="m-empty" data-testid="news-none">${esc(newsNone('m_news_none_all'))}</p>`,
  { more: `<button type="button" class="m-link-btn more" data-go="news">${esc(t('m_all_news'))} →</button>` }));
  node.innerHTML = parts.join('');
}

function renderCard() {
  const node = $('#view-card');
  const iso = app.iso;
  if (!ISO2.test(iso)) { node.innerHTML = ''; return; }
  needWarnings();
  needRecent();
  const now = Date.now();
  const lvl = levelOf(iso);
  const groups = groupAlerts(iso);
  const areaName = (r) => (isEn() ? r.area_en || r.area_zh : r.area_zh || r.area_en) || '';
  const listSep = isEn() ? ', ' : '、';
  /** Where a disease row applies: 全境, the area names, or "a, b, c … N areas" (#40). */
  const scope = (g) => {
    // #62: an area Taiwan CDC lists only by its code reads "unnamed area CN-GD", never as the whole country
    const names = g.areas.map((r) => areaName(r) || `${t('area_unnamed')} ${r.iso_sub || ''}`.trim());
    const areas = names.length > 3 ? `${names.slice(0, 3).join(listSep)} … ${t('panel_areas', { n: names.length })}` : names.join(listSep);
    // #62: a worldwide notice is attributed to Taiwan CDC's website on the scope line
    // one short label instead of "全境" + the source sentence: the card's next steps stay on the early screens at 320 px
    const worldwide = g.rows.some((r) => r.global === true) && !g.rows.some((r) => r.unlisted === true);
    return [worldwide ? t('m_src_global') : g.national ? t('panel_area_whole') : '', areas].filter(Boolean).join(isEn() ? '; ' : '；');
  };
  /** #62: a place Taiwan CDC's country list leaves out says where its worldwide notice comes from, with CDC's page. */
  const src = (g) => {
    if (!g.rows.some((r) => r.unlisted === true)) return '';
    return `<span class="d-src" data-testid="m-src-unlisted">${esc(t('adv_src_unlisted'))} <a href="${
      esc(CDC_LEVELS_URL)}" target="_blank" rel="noopener noreferrer">${esc(t('adv_src_link'))} ↗</a></span>`;
  };
  // the country's level is its highest row: say so when no nationwide row reaches it (CN: provinces L2, nationwide L1)
  const partial = lvl > 0 && !groups.some((g) => g.level === lvl && g.national);
  const baseLvl = Math.max(0, ...groups.filter((g) => g.national).map((g) => g.level));
  let cdcBody;
  if (!levelsKnown()) cdcBody = levelsFailed('c-text');
  else {
    cdcBody = `${levelsNotice('c-text')}<div class="c-level">${lvlBadge(iso)}${lvl ? `<span>${esc(levelFull(lvl))}</span>` : ''}${
      partial ? `<span class="c-scope" data-testid="cdc-partial">${esc(t('m_cdc_partial'))}</span>` : ''}</div>
      ${partial && baseLvl ? `<p class="m-note">${esc(t('m_cdc_base', { l: levelShort(baseLvl) }))}</p>` : ''}
      ${lvl ? `<p class="c-instr">${esc(levelInstruction(lvl))}</p>` : `<p class="c-text">${esc(noneText('m_no_advisory'))}</p>`}
      ${groups.length ? `<ul class="c-list">${groups.map((g) => `<li>${badge(g.level, `L${levelNum(g.level)}`, 'badge-sm')}<span class="d-name">${esc(diseaseName(g.disease))}</span>${
        g.effective ? `<span class="d-date">${esc(t('m_effective', { date: fmtDay(g.effective) }))}</span>` : ''}${
        scope(g) ? `<span class="d-area">${esc(scope(g))}</span>` : ''}${src(g)}</li>`).join('')}</ul>` : ''}`;
  }
  const cdc = `<div class="c-block">
      <h3>${esc(t('m_cdc_title'))}</h3>
      ${cdcBody}
    </div>`;
  let mofa;
  if (!state.data.warnings) {
    // loading, or failed / malformed (#41): a retry and the official list, never a confident "no warning"
    const mac = MAC_ISO.has(iso);
    mofa = warningsFailedAt ? `<div class="c-text m-fail" role="status" data-testid="wl-failed"><p>${esc(t('m_wl_failed'))}</p><p class="m-fail-act"><a href="${
      esc(mac ? MAC_OFFICIAL : BOCA_OFFICIAL)}" target="_blank" rel="noopener noreferrer">${esc(t(mac ? 'm_mac_link' : 'm_mofa_link'))} ↗</a><button type="button" class="m-link-btn" data-retry-warnings>${
      esc(t('m_retry'))}</button></p></div>` : `<p class="c-text" data-testid="wl-loading">${esc(t('m_loading'))}</p>`;
  }
  else {
    const w = warningOf(iso);
    const wl = warnLevel(iso);
    // CN / HK / MO belong to the Mainland Affairs Council also when their entry is missing: never MOFA's wording then
    const mac = MAC_ISO.has(iso) || w?.source === 'mac';
    const url = w ? safeUrl(w.url, MOFA_HOSTS) : '';
    const summary = w ? (isEn() ? w.summary_en || w.summary_zh : w.summary_zh) : '';
    // regional warnings above the national level (TH 2 → 3, PH 1 → 3 民答那峨; PS: areas only, 加薩走廊 4) (#40)
    const above = warnAreasAbove(iso);
    const national = w?.level != null;
    const areaRow = (a) => {
      const href = safeUrl(a.url, MOFA_HOSTS);
      const name = esc(areaName(a));
      return `<li>${wbadge(a.level, wLevelShort(a.level), 'badge-sm')}<span class="d-name"${isEn() && !a.area_en ? ' lang="zh-Hant"' : ''}>${
        href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${name} ↗</a>` : name}</span></li>`;
    };
    // a place WITHOUT an entry: "no warning issued" only when warnings.json's own download record is trusted;
    // an older successful download dates it, anything else cannot be determined (util.js mofaAbsence, #41)
    // (a missing CN / HK / MO entry is a gap in the MAC list: unknown, with the MAC link — util.js mofaAbsence)
    const gone = w ? null : mofaAbsence(state.data.warnings, now, iso);
    const official = `<a href="${esc(mac ? MAC_OFFICIAL : BOCA_OFFICIAL)}" target="_blank" rel="noopener noreferrer">${esc(t(mac ? 'm_mac_link' : 'm_mofa_link'))} ↗</a>`;
    const head = gone && gone.absence === 'unknown'
      ? `<div class="c-text m-fail" role="status" data-testid="${gone.why === 'mac' ? 'wl-mac-missing' : 'wl-unknown'}"><p>${esc(t(gone.why === 'mac' ? 'm_wl_none_mac' : gone.why === 'future' ? 'm_wl_none_future' : 'm_wl_none_unknown'))}</p><p class="m-fail-act">${official}</p></div>`
      : gone && gone.absence === 'dated'
      ? `<div class="c-text m-fail m-stale" role="status" data-testid="wl-dated"><p>${esc(t('m_wl_none_dated', { time: dayHm(gone.at, now) }))}</p><p class="m-fail-act">${official}</p></div>`
      : !national && above.length
      ? `<p class="c-text">${esc(t('m_wl_areas_only'))}</p>`
      : `<div class="c-level">${wbadge(wl)}<span>${esc(wLevelFull(wl, mac))}</span>${
        above.length ? `<span class="c-scope" data-testid="wl-higher">${esc(t('m_wl_higher'))} ${wbadge(above[0].level, wLevelShort(above[0].level), 'badge-sm')}</span>` : ''}</div>`;
    mofa = `${head}${above.length ? `<ul class="c-list c-wareas" data-testid="wl-areas">${above.map(areaRow).join('')}</ul>` : ''}${
      summary && app.role === 'public' ? `<p class="c-text">${esc(truncate(summary, 260))}</p>` : ''}${
      url ? `<p class="m-note"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(mac ? t('m_mac_link') : t('m_mofa_link'))} ↗</a>${w?.date ? ` · ${esc(fmtDay(w.date))}` : ''}</p>` : ''}`;
  }
  // CN / HK / MO: the Mainland Affairs Council's rating, under its own title (#40)
  const macSrc = MAC_ISO.has(iso) || warningOf(iso)?.source === 'mac';
  const mofaBlock = `<div class="c-block" data-testid="card-wl" data-src="${macSrc ? 'mac' : 'mofa'}"><h3>${esc(t(macSrc ? 'm_mac_title' : 'm_mofa_title'))}</h3>${mofa}</div>`;
  let flights = '';
  if (app.role === 'officer') {
    needArrivals();
    let body;
    if (!arrivals) body = `<p class="c-text">${esc(t('arr_loading'))}</p>`;
    else if (arrivals.failed) body = flightStamp(now);
    else {
      const list = (arrivals.flights || []).filter((f) => f.country === iso && Number.isFinite(bestTime(f)));
      const { up, past, cancelled } = windowed(list, now, 0, false);
      const rows = [...up, ...past, ...cancelled].slice(0, 10);
      const stale = arrivalsStale(arrivals, now).stale; // old rows stay as reference, an empty list is never "none" (#42)
      body = `${flightStamp(now)}${rows.length ? `<ol class="f-list">${rows.map((f) => flightRow(f, now, false)).join('')}</ol>`
        : `<p class="c-text">${esc(stale ? t('m_flights_stale_none') : t('m_no_flights_from'))}</p>`}`;
    }
    flights = `<div class="c-block"><h3>${esc(t('m_flights_from'))}<small class="f-stamp">${esc(t('arr_window_next_all'))} · ${esc(t('arr_window_past_all'))}</small></h3>${body}</div>`;
  }
  // this country's notices, newest first; later notices on the same disease directly above the earlier ones (#58);
  // five at most, but an update is never shown without the report right below it
  const mine = (recent?.items || []).filter((it) => Array.isArray(it.countries) && it.countries.includes(iso));
  const threaded = threadNews(mine);
  let cut = Math.min(5, threaded.length);
  if (cut < threaded.length && threaded[cut - 1].role === 'update') cut++; // its earlier report comes with it
  const items = threaded.slice(0, cut);
  if (items.some(({ it }) => Array.isArray(it.countries) && it.countries.length > 1)) needDetails(iso);
  const news = `<div class="c-block"><h3>${esc(t('m_news_country'))}</h3>${!recent ? `<p class="c-text">${esc(t('m_loading'))}</p>`
    : recent.failed ? newsFailed('c-text') : items.length ? `<ul class="n-list">${items.map(({ it, role, of }) => newsItem(it, iso, role, of)).join('')}</ul>` : `<p class="c-text" data-testid="news-none">${esc(newsNone('m_news_none'))}</p>`}</div>`;
  const mapLink = `<a class="m-btn" href="./#/country/${esc(iso)}">${esc(t('m_on_map'))}</a>`;
  const tripLink = (cls = 'm-btn') => `<a class="${cls}" href="trip.html#${esc(iso)}" data-testid="card-trip">${esc(t('m_trip_full'))}</a>`;
  // travellers: what to do before the trip comes right after the two official ratings, before news and the map (#68)
  const next = `<div class="c-block c-next" data-testid="card-next"><h3>${esc(t('m_next_title'))}</h3><div class="c-actions">
      ${tripLink('m-btn m-btn-primary')}
      <a class="m-btn" href="trip.html#clinics" data-testid="card-clinics">${esc(t('m_clinics'))}</a>
    </div></div>`;
  const blocks = app.role === 'officer'
    ? [cdc, flights, news, mofaBlock, `<div class="c-actions">${mapLink}${tripLink()}</div>`]
    : [cdc, mofaBlock, next, news, `<div class="c-actions">${mapLink}</div>`];
  node.innerHTML = `<div class="c-back"><button type="button" class="m-link-btn" data-back>← ${esc(t('m_back'))}</button></div>
    <article class="m-card" data-testid="country-card" data-iso="${esc(iso)}">
      <div class="c-head"><div><h2>${esc(countryName(iso))}</h2><div class="alt">${esc(countryAltName(iso))}</div></div><span class="iso mono">${esc(iso)}</span></div>
      ${blocks.join('')}
    </article>`;
}

/** The full-screen board with the filters in effect here: airport, checkpoints, window, "L2+ only" (#72). */
function boardHref(known = levelsKnown()) {
  // l2=0 too: arrivals.html keeps its own stored filter, which must not override what is in effect here
  return boardPageHref({ airport: app.fcfg.airport, cps: chosenCps(), win: app.fcfg.win, risk: !!app.fcfg.risk && known });
}

/** Heading of the flights / outbreaks views: where the keyboard lands after a bottom-bar tab (#43). */
const viewHead = (key) => `<h2 class="m-view-h" data-view-h tabindex="-1">${esc(t(key))}</h2>`;

function renderFlights() {
  const node = $('#view-flights');
  needArrivals();
  if (!arrivals) { node.innerHTML = `${viewHead('m_tab_flights')}<p class="m-empty">${esc(t('arr_loading'))}</p>`; return; }
  const now = Date.now();
  const airports = Object.keys(arrivals.airports || {});
  if (airports.length && !airports.includes(app.fcfg.airport)) app.fcfg.airport = airports.includes('TPE') ? 'TPE' : airports[0];
  const { up, past, cancelled } = windowed(airportFlights(), now);
  const risky = windowed(airportFlights(), now, app.fcfg.win, false);
  const known = levelsFilterable(); // the L2+ filter and its count need a successful download on record (#41 r6)
  const fresh = arrivalsStale(arrivals, now); // the board's rule: older than 2× the refresh interval + 5 min
  const nRisk0 = [...risky.up, ...risky.past].filter((f) => levelOf(f.country) >= 2).length;
  const nRisk = !nRisk0 && (fresh.stale || arrivals.failed) ? '—' : nRisk0; // no "0" from an unusable snapshot (#41 r6)
  const opts = (airports.length ? airports : [app.fcfg.airport]).map((code) => {
    const a = arrivals.airports?.[code];
    const name = a ? (isEn() ? a.name_en : a.name_zh) : code;
    return `<option value="${esc(code)}"${code === app.fcfg.airport ? ' selected' : ''}>${esc(name)} ${esc(code)}</option>`;
  }).join('');
  const cps = chosenCps();
  const cpBtns = checkpointsOf(app.fcfg.airport).map((c) => `<button type="button" data-fcp="${esc(c.id)}" aria-pressed="${cps.includes(c.id)}" aria-label="${esc(t('arr_cp_aria', { id: c.id, term: c.terminal }))}">${esc(t('arr_cp_label', { id: c.id, term: c.terminal }))}</button>`).join('');
  const cpRow = cpBtns ? `<div class="seg f-cps" role="group" aria-label="${esc(t('m_cp_label'))}" data-testid="m-checkpoints"><button type="button" data-fcp="" aria-pressed="${!cps.length}">${esc(t('arr_cp_all'))}</button>${cpBtns}</div>` : '';
  const list = (rows) => (rows.length ? `<ol class="f-list">${rows.map((f) => flightRow(f, now)).join('')}</ol>`
    : `<p class="m-empty">${esc(fresh.stale || arrivals.failed ? t('m_flights_stale_none') : app.fcfg.risk && known ? noneText('arr_empty_risk') : t('arr_empty'))}</p>`);
  const winText = (dir) => (app.fcfg.win ? t(`arr_window_${dir}`, { n: app.fcfg.win }) : t(`arr_window_${dir}_all`));
  node.innerHTML = `${viewHead('m_tab_flights')}
    <div class="f-tools">
      <label><span class="sr-only">${esc(t('arr_airport'))}</span><select data-fairport>${opts}</select></label>
      <div class="seg" role="group" aria-label="${esc(t('arr_win_label'))}">${WINDOWS.map((w) => `<button type="button" data-fwin="${w}" aria-pressed="${app.fcfg.win === w}">${
        esc(w ? t('arr_win_btn', { n: w }) : t('arr_win_all'))}</button>`).join('')}</div>
      ${known ? `<button type="button" class="f-risk" data-frisk aria-pressed="${app.fcfg.risk === true}">${esc(app.fcfg.risk ? t('arr_risk_on', { n: nRisk }) : t('arr_risk', { n: nRisk }))}</button>` : ''}
      ${cpRow}
    </div>
    ${cps.length ? `<p class="f-cpnote">${esc(t('m_cp_note'))}</p>` : ''}
    ${levelsNotice('m-empty')}
    ${flightStamp(now, ` · <a href="${esc(boardHref(known))}" data-testid="m-board-link">${esc(t('m_full_board'))} ↗</a>`)}
    <h3 class="f-head">${esc(t('arr_upcoming'))} · ${esc(winText('next'))} · ${up.length}</h3>${list(up)}
    <h3 class="f-head">${esc(t('arr_arrived'))} · ${esc(winText('past'))} · ${past.length}</h3>${list(past)}${
    cancelled.length ? `<h3 class="f-head f-head-cx">${esc(t('arr_cancelled'))} · ${cancelled.length}</h3><ol class="f-list">${cancelled.map((f) => flightRow(f, now)).join('')}</ol>` : ''}`;
}

function renderNews() {
  const node = $('#view-news');
  needRecent();
  if (!recent) { node.innerHTML = `${viewHead('m_tab_news')}<p class="m-empty">${esc(t('m_loading'))}</p>`; return; }
  const onlyRisk = !!app.newsRisk;
  // levels unknown: the level 2+ filter is paused — every item is listed with a notice, the choice is kept and applies
  // again once the levels load (#41); "none right now" only from loaded news and current levels
  const paused = onlyRisk && !levelsFilterable(); // … also with no successful download on record (#41 r6)
  const items = (recent.items || []).filter((it) => !onlyRisk || paused || (Array.isArray(it.countries) ? it.countries : []).some((c) => levelOf(c) >= 2));
  let body;
  if (recent.failed) body = newsFailed();
  else {
    const list = items.length ? `<ul class="n-list">${items.map(newsItem).join('')}</ul>` : `<p class="m-empty">${esc(onlyRisk ? noneText('m_news_none_l2') : t('m_news_none_all'))}</p>`;
    const pausedNote = levelsKnown() ? `${levelsNotice()}<p class="m-note" data-testid="news-filter-paused">${esc(t('m_news_filter_paused_unconfirmed'))}</p>`
      : `${levelsFailed()}<p class="m-note" data-testid="news-filter-paused">${esc(t('m_news_filter_paused'))}</p>`;
    body = `${paused ? pausedNote : onlyRisk ? levelsNotice() : ''}${list}`;
  }
  node.innerHTML = `${viewHead('m_tab_news')}<div class="f-tools"><div class="seg" role="group" aria-label="${esc(t('m_news_filter'))}">
      <button type="button" data-nrisk="0" aria-pressed="${!onlyRisk}">${esc(t('m_news_all'))}</button>
      <button type="button" data-nrisk="1" aria-pressed="${onlyRisk}">${esc(t('m_news_l2'))}</button></div>
      <span class="f-stamp">${esc(t('m_news_since', { n: recent.days || 60 }))}</span></div>
    ${body}`;
}

function rerender(key = focusKey()) {
  if (!app.role) return;
  if (app.view === 'card') renderCard();
  else if (app.view === 'flights') renderFlights();
  else if (app.view === 'news') renderNews();
  else renderHome();
  restoreFocus(key);
}

// ---------------------------------------------------------------- keyboard focus across re-renders
// Views are rebuilt with innerHTML (officers: every minute when the flights refresh), which would drop the keyboard
// focus to <body>. Remember which control had it, by its data attribute, and put it back on the new copy.
const FOCUS_ATTRS = ['data-fid', 'data-fwin', 'data-fcp', 'data-frisk', 'data-fairport', 'data-nrisk', 'data-go', 'data-back', 'data-iso',
  'data-more-pop', 'data-levels', 'data-staff', 'data-retry-alerts', 'data-retry-news', 'data-retry-warnings', 'data-retry-flights', 'data-refresh-data', 'href'];
function focusKey() {
  const el = document.activeElement;
  const view = el?.closest?.('#m-main [data-view]');
  if (!view) return null;
  if (el.matches('.c-head h2')) return { heading: 'card' };
  if (el.matches('[data-view-h]')) return { heading: 'view' };
  const a = FOCUS_ATTRS.find((x) => el.hasAttribute(x));
  if (!a) return { sel: '' };
  const sel = `[${a}="${CSS.escape(el.getAttribute(a))}"]`;
  return { sel, i: [...view.querySelectorAll(sel)].indexOf(el) };
}
function focusCardHeading() {
  const h = $('#view-card .c-head h2');
  if (!h || app.view !== 'card') return false;
  h.tabIndex = -1;
  h.focus({ preventScroll: true });
  return true;
}
/** The heading of the view on screen (flights / outbreaks: their title; home: its first section; card: the country). */
function focusViewHeading() {
  if (app.view === 'card') return focusCardHeading();
  const h = $(`#view-${app.view} [data-view-h]`) || $(`#view-${app.view} .m-sec > h2`);
  if (!h) return false;
  h.dataset.viewH = '';
  h.tabIndex = -1;
  h.focus({ preventScroll: true });
  return true;
}
function restoreFocus(key) {
  if (!key) return;
  const cur = document.activeElement;
  if (cur && cur !== document.body && cur.isConnected) return; // still on a live control
  if (key.heading === 'card' && focusCardHeading()) return;
  if (key.heading === 'view' && focusViewHeading()) return;
  const all = key.sel ? [...$(`#view-${app.view}`).querySelectorAll(key.sel)] : [];
  const el = all[Math.min(Math.max(key.i, 0), all.length - 1)];
  (el || $('#m-main')).focus({ preventScroll: true });
}

// ---------------------------------------------------------------- routing: #/c/XX · #/flights · #/news · (home)
function route() {
  const key = focusKey();
  const prev = app.view;
  const h = location.hash;
  let m;
  if ((m = /^#\/c\/([A-Z]{2})$/.exec(h))) { app.view = 'card'; app.iso = m[1]; }
  else if (h === '#/flights' && app.role === 'officer') app.view = 'flights';
  else if (h === '#/news') app.view = 'news';
  else app.view = 'home';
  for (const v of ['home', 'card', 'flights', 'news']) $(`#view-${v}`).hidden = app.view !== v;
  const tab = app.view === 'card' ? 'home' : app.view;
  document.querySelectorAll('.m-tab[data-tab]').forEach((b) => { if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  rerender(prev === app.view ? key : null);
  // a bottom-bar tab chosen with the keyboard: on to the new view's heading (#43); a destination chosen (search, list
  // row, country chip): the keyboard / screen reader goes to its heading; focus left behind in a view that was just
  // hidden goes to <main> rather than to <body>
  if (app.focusView && focusViewHeading()) { /* done */ } else if (!(app.focusCard && focusCardHeading()) && key && prev !== app.view) $('#m-main').focus({ preventScroll: true });
  app.focusCard = false;
  app.focusView = false;
  if (app.view === 'card') document.title = `${countryName(app.iso)} · ${t('m_title')}`;
  else document.title = `${t('m_title')} · SafeTravel TW`;
}
// History (#69): every in-page step is a history entry (pushState) whose state holds its depth `d`; the entry being
// left keeps its scroll position `y` and, when a search result was chosen, the query `mq` ({ q, i, kb }). Back — the
// browser's or the card's — returns to that entry with the query and its results shown again and the list where it was.
// Nothing about the search goes into the URL.
try { history.scrollRestoration = 'manual'; } catch { /* ignore */ }
const depth = () => (Number.isInteger(history.state?.d) && history.state.d > 0 ? history.state.d : 0);
function saveHere(extra) {
  try { history.replaceState({ ...(history.state || {}), y: Math.round(window.scrollY), ...extra }, ''); } catch { /* ignore */ }
}
const go = (hash, { mq = null } = {}) => {
  const to = hash || '#/';
  if (location.hash !== to) {
    const d = depth();
    saveHere({ mq });
    history.pushState({ d: d + 1 }, '', to);
  }
  if (to.startsWith('#/c/')) clearSearch(); // a query typed but not chosen does not follow onto the card
  route();
  window.scrollTo({ top: 0 });
};
/** Card "back": the previous in-page step when there is one, else (a shared link opened fresh) the start view. */
function goBack() {
  if (depth() > 0) history.back();
  else go('#/');
}
/** Arrived at an entry by Back / Forward (or a typed hash): its view, query and scroll position. */
function onHistory() {
  route();
  const s = history.state || {};
  if (app.view === 'home' && s.mq && typeof s.mq.q === 'string' && s.mq.q.trim()) restoreSearch(s.mq);
  window.scrollTo({ top: Number.isFinite(s.y) ? s.y : 0 });
}

// ---------------------------------------------------------------- role
function setRole(role, { save = true, manual = false } = {}) {
  app.role = role === 'officer' ? 'officer' : 'public';
  if (save) storageSet(ROLE_KEY, app.role);
  if (manual) dropRoleParam(); // a reload keeps the role just chosen, not the one in the link (#69)
  document.documentElement.dataset.role = app.role;
  $('.m-role .role-name').textContent = t(`m_role_${app.role}`);
  $('[data-testid="role-toggle"]').setAttribute('aria-label', t('m_role_switch', { role: t(`m_role_${app.role}`) }));
  $('[data-tab="flights"]').hidden = app.role !== 'officer';
  $('#m-q').placeholder = t(app.role === 'officer' ? 'm_search_ph_officer' : 'm_search_ph_public');
  document.querySelectorAll('.role-opt').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.role === app.role)));
  if (app.role !== 'officer' && location.hash === '#/flights') { try { history.replaceState(history.state, '', '#/'); } catch { /* ignore */ } }
  route();
}
/** Removes ?role= from the address (history.replaceState): the stored role decides from now on. */
function dropRoleParam() {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has('role')) return;
    u.searchParams.delete('role');
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  } catch { /* ignore */ }
}
// a native modal <dialog>, opened from the role button in the header (no longer on the first visit, #68): the page
// behind it is inert, and closing it returns the focus to the button.
let roleOpener = null;
function openRoleDialog() {
  const d = $('#role-dialog');
  if (d.open) return;
  roleOpener = $('[data-testid="role-toggle"]');
  d.showModal();
  (d.querySelector('[aria-pressed="true"]') || d.querySelector('.role-opt')).focus();
}
function bindRoleDialog() {
  const d = $('#role-dialog');
  d.addEventListener('close', () => {
    const to = roleOpener?.isConnected ? roleOpener : $('#m-q');
    roleOpener = null;
    to.focus({ preventScroll: true });
  });
  d.addEventListener('click', (e) => {
    const b = e.target.closest('[data-role]');
    if (b) { setRole(b.dataset.role, { manual: true }); d.close(); return; }
    if (e.target === d) d.close(); // the backdrop
  });
}

// ---------------------------------------------------------------- display settings on narrow phones (#68)
// The header has no room for the text-size and theme buttons below 420 px; one button opens both choices.
function bindSettings(textSize) {
  const btn = $('[data-testid="m-settings"]');
  const panel = $('#m-settings-panel');
  if (!btn || !panel) return { refresh() {} };
  const refresh = () => {
    const ts = document.documentElement.dataset.ts;
    panel.querySelectorAll('[data-set-ts]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setTs === ts)));
    const th = document.documentElement.dataset.theme;
    panel.querySelectorAll('[data-set-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setTheme === th)));
    panel.querySelectorAll('[data-set-ts]').forEach((b) => { b.textContent = t(`ts_${b.dataset.setTs}`); });
    btn.setAttribute('aria-label', t('m_settings'));
    btn.title = t('m_settings');
  };
  const show = (open, { focusBtn = false } = {}) => {
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) { refresh(); panel.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true }); } else if (focusBtn) btn.focus({ preventScroll: true });
  };
  btn.addEventListener('click', () => show(panel.hidden));
  panel.addEventListener('click', (e) => {
    const s = e.target.closest('[data-set-ts]');
    if (s && TEXT_SIZES.includes(s.dataset.setTs)) {
      document.documentElement.dataset.ts = s.dataset.setTs;
      storageSet(TS_KEY, s.dataset.setTs);
      textSize.refresh();
      refresh();
      return;
    }
    const th = e.target.closest('[data-set-theme]');
    if (th) { storageSet(THEME_KEY, th.dataset.setTheme); applyTheme(th.dataset.setTheme); refresh(); }
  });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); show(false, { focusBtn: true }); } });
  document.addEventListener('pointerdown', (e) => { if (!panel.hidden && !e.target.closest('#m-settings-panel, [data-testid="m-settings"]')) show(false); });
  document.addEventListener('focusin', (e) => { if (!panel.hidden && !e.target.closest('#m-settings-panel, [data-testid="m-settings"]')) show(false); });
  return { refresh };
}

// ---------------------------------------------------------------- search
let countryIndex = null;
function countries() {
  if (countryIndex) return countryIndex;
  const isos = new Set([...Object.keys(state.data.alerts?.countries || {}), ...Object.keys(state.data.countries || {})].filter((x) => ISO2.test(x) && x !== 'TW'));
  countryIndex = [...isos].map((iso) => {
    const a = state.data.alerts?.countries?.[iso];
    const c = state.data.countries?.[iso];
    return { iso, keys: [...new Set([iso, a?.name_zh, a?.name_en, c?.zh, c?.en, ...(COUNTRY_ALIASES[iso] || [])].filter(Boolean).map(norm))] };
  });
  return countryIndex;
}
function search(q) {
  const s = norm(q);
  if (!s) return [];
  const cjk = CJK.test(s);
  const out = [];
  for (const c of countries()) {
    let best = Infinity;
    for (const k of c.keys) {
      if (k === s) { best = 0; break; }
      if (k.startsWith(s)) best = Math.min(best, 1);
      else if ((cjk || s.length >= 3) && k.includes(s)) best = Math.min(best, 2);
    }
    if (best < Infinity && (cjk || s.length >= 2 || best === 0)) out.push({ kind: 'country', iso: c.iso, score: best });
  }
  // airports / cities after countries of the same quality; a lower-case "jap" means Japan, not airport JAP
  for (const { place, score } of findPlaces(q, 5)) out.push({ kind: 'place', iso: place.iso, place, score: placeRank(place, score, q) });
  if (app.role === 'officer' && arrivals) {
    const fk = flightKey(q);
    if (fk.length >= 3 && /\d/.test(fk)) {
      for (const f of arrivals.flights || []) {
        if (![f.flight, ...(Array.isArray(f.codeshares) ? f.codeshares : [])].some((x) => flightKey(x).startsWith(fk))) continue;
        if (ISO2.test(f.country || '')) out.push({ kind: 'flight', iso: f.country, f, score: flightKey(f.flight) === fk ? -1 : 0.2 });
      }
    }
  }
  out.sort((a, b) => a.score - b.score || popRank(a.iso) - popRank(b.iso));
  return out.slice(0, 8);
}
function renderResults() {
  const list = $('#m-results');
  const input = $('#m-q');
  const q = input.value.trim();
  if (!q) { list.hidden = true; input.setAttribute('aria-expanded', 'false'); return; }
  list.innerHTML = app.results.length ? app.results.map((r, i) => {
    let name;
    let sub;
    let kind;
    if (r.kind === 'flight') {
      name = `${r.f.flight} · ${(isEn() ? r.f.from_en : r.f.from_zh) || r.f.from}`;
      sub = `${hm(bestTime(r.f))} · ${countryName(r.iso)}${r.f.gate ? ` · ${r.f.gate}` : ''}`;
      kind = t('m_kind_flight');
    } else if (r.kind === 'place') {
      name = placeName(r.place, isEn());
      sub = `${r.place.code ? `${r.place.code} · ` : ''}${countryName(r.iso)}`;
      kind = r.place.code ? t('m_kind_airport') : t('m_kind_city');
    } else {
      name = countryName(r.iso);
      sub = countryAltName(r.iso);
      kind = r.iso;
    }
    const idAttr = r.kind === 'flight' ? ` data-fid="${esc(r.f.id)}"` : '';
    return `<li role="option" id="m-opt-${i}" data-i="${i}" data-iso="${esc(r.iso)}"${idAttr} aria-selected="${i === app.active}">
        <span class="r-main"><span class="r-name">${esc(name)}</span><span class="r-sub">${esc(sub)}</span></span>${lvlBadge(r.iso, 'badge-sm')}<span class="r-kind mono">${esc(kind)}</span></li>`;
  }).join('') + placesNote() : placesNote() || `<li class="r-empty" role="presentation">${esc(t('m_search_none'))}</li>`;
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', app.active >= 0 ? `m-opt-${app.active}` : '');
}
/** Cities / airports not searchable yet (#47): "loading" or "unavailable, retrying" instead of "no results". */
function placesNote() {
  const st = placesState();
  return st === 'ready' ? '' : `<li class="r-empty r-wait" role="presentation" data-testid="places-status" data-state="${st}">${esc(t(st === 'loading' ? 'places_loading' : 'places_failed'))}</li>`;
}
/** Loads the place index (again after a failure) and refreshes the open results each time it settles (#47). */
const kickPlaces = followPlaces(() => {
  const input = $('#m-q');
  const q = input.value.trim();
  if (!q || ($('#m-results').hidden && document.activeElement !== input)) return;
  const keep = app.active;
  app.results = search(input.value);
  app.active = app.results.length ? Math.min(Math.max(keep, 0), app.results.length - 1) : -1;
  renderResults();
}, () => !!$('#m-q').value.trim());

/** kb: chosen with Enter (back then puts the keyboard focus in the search box again). */
function choose(i, { kb = false } = {}) {
  const r = app.results[i];
  if (!r) return;
  const mq = { q: $('#m-q').value, i, kb }; // kept in the history entry of this step, not in the URL (#69)
  app.hotFlight = r.kind === 'flight' ? r.f.id : '';
  clearSearch();
  $('#m-q').blur();
  app.focusCard = true; // the keyboard / screen reader continues on the card's heading
  go(`#/c/${r.iso}`, { mq });
}
function clearSearch() {
  $('#m-q').value = '';
  app.results = [];
  renderResults();
}
let blurTimer = 0; // the list closes a moment after the box loses focus (a tap on a result lands first)
function hideResults() {
  $('#m-results').hidden = true;
  $('#m-q').setAttribute('aria-expanded', 'false');
}
/** Back to the step where a result was chosen: the same query, its results open, the chosen one marked. */
function restoreSearch(mq) {
  const input = $('#m-q');
  clearTimeout(blurTimer); // left a moment ago: the pending close must not hide the restored list
  const show = () => {
    if (input.value !== mq.q || app.view !== 'home') return;
    app.results = search(mq.q);
    app.active = app.results.length ? Math.min(Math.max(Number(mq.i) || 0, 0), app.results.length - 1) : -1;
    renderResults();
  };
  input.value = mq.q;
  if (mq.kb) input.focus({ preventScroll: true });
  show();
  kickPlaces(); // airports and cities: loaded already, unless the page was reloaded (then the results fill in)
}

// ---------------------------------------------------------------- boot
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = $('[data-testid="theme-toggle"]');
  btn.setAttribute('aria-label', t(theme === 'dark' ? 'theme_toggle_label_dark' : 'theme_toggle_label_light'));
  btn.title = btn.getAttribute('aria-label');
}

async function main() {
  setLang(urlLang() || (storageGet(LANG_KEY) === 'en' ? 'en' : 'zh-Hant'));
  bindData(state.data);
  applyStatic();
  document.documentElement.classList.remove('i18n-pending');
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const textSize = bindTextSize($('[data-testid="textsize-toggle"]'), { t });
  const settings = bindSettings(textSize);
  // stored settings are untrusted input (anything on this origin can write them): take known keys only, by type
  try {
    const s = JSON.parse(storageGet(FCFG_KEY) || '{}') || {};
    if (typeof s.airport === 'string' && /^[A-Z]{3}$/.test(s.airport)) app.fcfg.airport = s.airport;
    if (WINDOWS.includes(s.win)) app.fcfg.win = s.win;
    app.fcfg.risk = s.risk === true;
    app.fcfg.cps = Array.isArray(s.cps) ? s.cps.filter((id) => typeof id === 'string' && /^[A-D]$/.test(id)) : [];
  } catch { /* ignore */ }

  const [alerts, countriesJson, meta] = await Promise.all([getJSON('alerts.json').catch(() => null), getJSON('countries.json').catch(() => null),
    getJSON('meta.json').catch(() => null)]);
  setAlerts(alerts); // missing / malformed / truncated = levels unknown, retried (#41)
  state.data.countries = countriesJson;
  state.data.meta = meta; // CDC download time of the levels: an old snapshot is marked (#41, #48)
  dstat.checkedAt = Date.now();

  bindRoleDialog();
  // ?role= from a link sets the role (and is remembered); a reload or Back / Forward keeps the role stored since,
  // so a role changed by hand is not undone by an old address (#69). No role at all: traveller, no chooser (#68).
  const qRole = new URLSearchParams(location.search).get('role');
  const stored = storageGet(ROLE_KEY);
  const storedOk = stored === 'officer' || stored === 'public';
  const navType = performance.getEntriesByType?.('navigation')?.[0]?.type;
  const revisit = navType === 'reload' || navType === 'back_forward';
  if ((qRole === 'officer' || qRole === 'public') && !(revisit && storedOk)) setRole(qRole);
  else if (storedOk) setRole(stored, { save: false, manual: !!qRole && qRole !== stored });
  else setRole('public', { save: false });
  { // reloaded on a step that was left for a chosen result: the query comes back too
    const s0 = history.state || {};
    if (app.view === 'home' && typeof s0.mq?.q === 'string' && s0.mq.q.trim()) restoreSearch({ ...s0.mq, kb: false });
    if (Number.isFinite(s0.y)) requestAnimationFrame(() => window.scrollTo({ top: s0.y }));
  }

  window.addEventListener('hashchange', onHistory);
  $('[data-testid="role-toggle"]').addEventListener('click', openRoleDialog);
  // Enter / Space on a tab (a keyboard "click" has detail 0) moves the focus to the new view's heading; a tap leaves
  // it where it is (#43)
  document.querySelectorAll('.m-tab[data-tab]').forEach((b) => b.addEventListener('click', (e) => {
    app.focusView = e.detail === 0;
    go(b.dataset.tab === 'home' ? '#/' : `#/${b.dataset.tab}`);
  }));

  // clicks inside the views: countries, flights, "more" links, flight tools, news filter, back
  $('#m-main').addEventListener('click', (e) => {
    if (e.target.closest('[data-back]')) { goBack(); return; }
    if (e.target.closest('[data-retry-alerts]')) { retryAlerts(); return; }
    if (e.target.closest('[data-retry-news]')) { recent = null; needRecent(true); rerender(); return; }
    if (e.target.closest('[data-retry-warnings]')) { warningsFailedAt = 0; needWarnings(true); rerender(); return; }
    if (e.target.closest('[data-retry-flights]')) { needArrivals(true); return; }
    if (e.target.closest('[data-refresh-data]')) { refreshData(); return; }
    if (e.target.closest('[data-staff]')) { setRole('officer', { manual: true }); window.scrollTo({ top: 0 }); return; }
    if (e.target.closest('[data-more-pop]')) { app.morePop = !app.morePop; rerender(); return; }
    if (e.target.closest('[data-levels]')) { app.levelsOpen = !app.levelsOpen; rerender(); return; }
    const more = e.target.closest('[data-go]');
    if (more) { go(`#/${more.dataset.go}`); return; }
    const w = e.target.closest('[data-fwin]');
    if (w) { app.fcfg.win = Number(w.dataset.fwin); saveFcfg(); rerender(); return; }
    if (e.target.closest('[data-frisk]')) { app.fcfg.risk = !app.fcfg.risk; saveFcfg(); rerender(); return; }
    const cp = e.target.closest('[data-fcp]');
    if (cp) { // several checkpoints can be on at once; 「全部」 clears the choice
      const id = cp.dataset.fcp;
      const cur = new Set(chosenCps());
      if (!id) cur.clear(); else if (cur.has(id)) cur.delete(id); else cur.add(id);
      app.fcfg.cps = [...cur].sort();
      saveFcfg();
      rerender();
      $('[data-testid="m-checkpoints"] [aria-pressed="true"]')?.focus({ preventScroll: true });
      return;
    }
    const nr = e.target.closest('[data-nrisk]');
    if (nr) { app.newsRisk = nr.dataset.nrisk === '1'; rerender(); return; }
    if (e.target.closest('a')) return;
    const row = e.target.closest('[data-iso]');
    if (row && ISO2.test(row.dataset.iso)) { app.hotFlight = row.dataset.fid || ''; app.focusCard = true; go(`#/c/${row.dataset.iso}`); }
  });
  $('#m-main').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.f-row[data-iso]')) { e.preventDefault(); e.target.click(); }
  });
  $('#m-main').addEventListener('change', (e) => {
    if (e.target.matches('[data-fairport]')) { app.fcfg.airport = e.target.value; app.fcfg.cps = []; saveFcfg(); rerender(); }
  });

  const input = $('#m-q');
  const update = () => { app.results = search(input.value); app.active = app.results.length ? 0 : -1; renderResults(); };
  input.addEventListener('focus', () => { kickPlaces(); needArrivals(); if (input.value.trim()) update(); });
  input.addEventListener('input', () => { kickPlaces(); update(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!app.results.length) return;
      e.preventDefault();
      app.active = (app.active + (e.key === 'ArrowDown' ? 1 : -1) + app.results.length) % app.results.length;
      renderResults();
    } else if (e.key === 'Enter') {
      if (app.active >= 0) { e.preventDefault(); choose(app.active, { kb: true }); }
    } else if (e.key === 'Escape') {
      input.value = ''; app.results = []; renderResults();
    }
  });
  input.addEventListener('blur', () => { clearTimeout(blurTimer); blurTimer = setTimeout(hideResults, 150); });
  // results shown again by Back (#69) without the focus in the box: a tap anywhere else closes them
  document.addEventListener('pointerdown', (e) => { if (!$('#m-results').hidden && document.activeElement !== input && !e.target.closest('.m-search-box')) hideResults(); });
  $('#m-results').addEventListener('pointerdown', (e) => e.preventDefault()); // keep the focus in the box
  $('#m-results').addEventListener('click', (e) => { const li = e.target.closest('[data-i]'); if (li) choose(+li.dataset.i); });

  $('[data-testid="lang-toggle"]').addEventListener('click', () => {
    setLang(getLang() === 'en' ? 'zh-Hant' : 'en');
    storageSet(LANG_KEY, getLang() === 'en' ? 'en' : 'zh-Hant');
    syncUrlLang(getLang());
    applyStatic();
    applyTheme(document.documentElement.dataset.theme);
    textSize.refresh();
    settings.refresh();
    if (app.role) setRole(app.role, { save: false });
    if (input.value.trim()) update();
    renderDataBar();
  });
  $('[data-testid="theme-toggle"]').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    storageSet(THEME_KEY, next);
    applyTheme(next);
    settings.refresh();
  });

  // a snapshot that has just become old is re-rendered with its date (#41); no request
  let lastLevels = levelsState();
  setInterval(() => {
    const ls = levelsState();
    if (ls !== lastLevels) { lastLevels = ls; rerender(); renderDataBar(); }
  }, 60_000);
  // officers: arrivals refresh about every minute while the page is visible; levels that failed to load are retried
  // (#41). Up to 20 % early, and backing off while arrivals.json fails (js/poll.js, #60).
  poller(async () => {
    if (!document.hidden) retryAlerts();
    if (document.hidden || app.role !== 'officer') return true;
    if (app.view === 'flights' || app.view === 'home' || app.view === 'card') return (await needArrivals(true)) !== false;
    return true;
  }, 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && app.role === 'officer' && arrivals) needArrivals(true); });
  // new site code: reload at an idle moment; new advisory data (meta.json, twice a day): updated in place, with a
  // visible "updated to …" notice, and a check that fails leaves a notice that stays (#48)
  reloader = autoReload({ data: true, idleMs: 5 * 60_000, onData: applyNewData, onStatus: onDataStatus });
  renderDataBar();
  window.__safetravel = { app, state };
  document.body.dataset.ready = '1';
}

main();
