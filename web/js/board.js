// arrivals.html: the inbound flights board on its own page (tablets and screens at the quarantine counters).
// Same board as the map page (js/arrivals.js, standalone mode): no map, so it only needs alerts.json (origin
// levels) and countries.json (names) besides data/arrivals.json. A row opens the destination card on trip.html.
import { state, setAlerts, levelsKnown, levelsState, levelsTime } from './state.js';
import { setLang, t, applyStatic, bindData, getLang } from './i18n.js';
import {
  $, storageGet, storageSet, urlLang, syncUrlLang, langHref, alertsShapeOk,
} from './util.js';
import { bindTextSize } from './textsize.js';
import { startClock } from './hud.js';
import { createArrivals, dayHm } from './arrivals.js';
import { autoReload } from './autoreload.js';
import { poller } from './poll.js';
import { stampAlerts } from './source-stamp.js';

// js/boot-guard.js: this module and all its imports loaded and linked (no half-updated cache)
document.documentElement.dataset.booted = '1';

const LANG_KEY = 'safetravel.lang';
const THEME_KEY = 'safetravel.theme';

async function getJSON(file, { fresh = false } = {}) {
  const res = await fetch(`data/${file}${fresh ? `?t=${Date.now()}` : ''}`, { cache: fresh ? 'no-store' : 'no-cache' });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.json();
}
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- advisory data line (#48)
// Under the header: the CDC data time of the levels, when the board last checked for new data, an "update" button,
// and a notice that stays — "updated to …" once new data was applied in place, or "could not check — showing data
// of …" after a failed check, until the next good check.
const dstat = { checkedAt: 0, notice: '', noticeAt: 0, checking: false };
function renderDataBar() {
  stampAlerts(state.data.alerts); // the warning line judges the same file (#56 r9)
  const bar = $('#board-data');
  if (!bar) return;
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
  const key = [src, checked, notice, dstat.checking, getLang()].join('|');
  if (bar.dataset.key === key) return;
  bar.dataset.key = key;
  const hadFocus = bar.contains(document.activeElement);
  bar.textContent = '';
  const line = document.createElement('span');
  line.dataset.testid = 'm-data-src';
  line.textContent = src;
  bar.append(line);
  if (checked) { const c = document.createElement('span'); c.className = 'board-data-chk'; c.dataset.testid = 'm-data-checked'; c.textContent = checked; bar.append(c); }
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'board-data-btn';
  btn.dataset.testid = 'm-data-refresh';
  if (dstat.checking) { btn.setAttribute('aria-disabled', 'true'); btn.setAttribute('aria-busy', 'true'); }
  btn.textContent = t(dstat.checking ? 'm_data_checking' : 'm_data_refresh');
  btn.addEventListener('click', () => refreshData());
  bar.append(btn);
  if (notice) { const n = document.createElement('span'); n.className = 'board-data-note'; n.setAttribute('role', 'status'); n.dataset.testid = 'm-data-notice'; n.textContent = notice; bar.append(n); }
  if (hadFocus) btn.focus({ preventScroll: true });
}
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
let reloader = null;
let retryLevels = () => {};
async function refreshData() {
  if (dstat.checking || !reloader) return;
  dstat.checking = true;
  renderDataBar();
  retryLevels();
  try { await reloader.checkNow(); } catch { onDataStatus({ ok: false, at: Date.now() }); }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = $('[data-testid="theme-toggle"]');
  btn.setAttribute('aria-label', t(theme === 'dark' ? 'theme_toggle_label_dark' : 'theme_toggle_label_light'));
  btn.title = btn.getAttribute('aria-label');
  btn.setAttribute('aria-pressed', String(theme === 'light'));
}

async function main() {
  setLang(urlLang() || (storageGet(LANG_KEY) === 'en' ? 'en' : 'zh-Hant'));
  bindData(state.data);
  applyStatic();
  document.title = `${t('board_title')} · SafeTravel TW`;
  document.documentElement.classList.remove('i18n-pending');
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const clockTick = startClock($('#clock'));
  // the board starts right under the header, whose height depends on the text size and wrapping
  const head = $('.board-head');
  const syncTop = () => document.documentElement.style.setProperty('--board-top', `${Math.ceil(head.getBoundingClientRect().height)}px`);
  if ('ResizeObserver' in window) new ResizeObserver(syncTop).observe(head);
  syncTop();
  const textSize = bindTextSize($('[data-testid="textsize-toggle"]'), { t });

  // origin levels and names; the board still works if they fail, and then says the levels are unknown (#41)
  const [alerts, countries, meta] = await Promise.all([getJSON('alerts.json').catch(() => null), getJSON('countries.json').catch(() => null),
    getJSON('meta.json').catch(() => null)]);
  setAlerts(alerts); // a malformed / truncated file counts as failed: levels unknown, retried below (#41)
  state.data.countries = countries;
  state.data.meta = isObj(meta) ? meta : null; // CDC download time: an old snapshot of the levels is marked (#41)
  dstat.checkedAt = Date.now();
  // the data line under the header (#48)
  if (!$('#board-data')) {
    const bar = document.createElement('p');
    bar.id = 'board-data';
    bar.className = 'board-data';
    bar.dataset.testid = 'board-databar';
    $('.board-disc').after(bar);
  }
  const board = createArrivals({
    root: $('#arrivals'),
    button: null,
    map: null,
    standalone: true,
    openCountry: (iso) => { location.href = langHref(`trip.html#${encodeURIComponent(iso)}`); }, // keeps ?lang= (#67)
  });
  board.init();
  window.__safetravel = { state, arrivals: board.debug };
  // levels unknown: alerts.json is downloaded again (a fresh copy, never a cached failure) about every minute and from
  // the update button, until a valid file arrives; the flights stay, the L2+ filter is paused meanwhile and applies
  // again by itself (#41). While the download keeps failing the wait doubles, up to 30 min (js/poll.js, #60).
  let busy = null;
  retryLevels = () => {
    if (levelsKnown()) return Promise.resolve(true);
    if (!busy) {
      // meta.json too: it decides whether an empty file can be trusted (#41 r4), and it may have failed at start
      busy = Promise.all([getJSON('alerts.json', { fresh: true }), getJSON('meta.json', { fresh: true }).catch(() => null)]).then(([a, m]) => {
        if (levelsKnown()) return true;
        if (isObj(m)) state.data.meta = m;
        if (!setAlerts(a)) return false;
        board.refresh();
        renderDataBar();
        return true;
      }, () => false).finally(() => { busy = null; });
    }
    return busy;
  };
  poller(() => (document.hidden ? true : retryLevels()), 60_000);
  // no request: a snapshot that has just become old is re-rendered with its date (#41)
  let lastLevels = levelsState();
  setInterval(() => {
    if (document.hidden) return;
    const ls = levelsState();
    if (ls !== lastLevels) { lastLevels = ls; board.refresh(); renderDataBar(); }
  }, 60_000);

  $('[data-testid="lang-toggle"]').addEventListener('click', () => {
    setLang(getLang() === 'en' ? 'zh-Hant' : 'en');
    storageSet(LANG_KEY, getLang() === 'en' ? 'en' : 'zh-Hant');
    syncUrlLang(getLang());
    applyStatic();
    document.title = `${t('board_title')} · SafeTravel TW`;
    applyTheme(document.documentElement.dataset.theme);
    textSize.refresh();
    clockTick();
    board.refresh();
    renderDataBar();
  });
  $('[data-testid="theme-toggle"]').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    storageSet(THEME_KEY, next);
    applyTheme(next);
  });
  // kiosks: new site code reloads the page at a quiet moment; new advisory data (meta.json, twice a day) is applied in
  // place (#48): origin levels and names fetched again, the board re-rendered with its filters, scroll and focus (#66)
  reloader = autoReload({
    data: true,
    idleMs: 60_000,
    onData: async (gen) => {
      const [a, c, m] = await Promise.all([getJSON('alerts.json', { fresh: true }).catch(() => null), getJSON('countries.json', { fresh: true }).catch(() => null),
        getJSON('meta.json', { fresh: true }).catch(() => null)]);
      if (!alertsShapeOk(a)) return false; // keep what is on screen (with a notice that stays); the next poll tries again
      setAlerts(a);
      if (isObj(c)) state.data.countries = c;
      if (isObj(m)) state.data.meta = m;
      board.refresh();
      document.documentElement.dataset.dataVersion = gen;
      return true;
    },
    onStatus: onDataStatus,
  });
  renderDataBar();
  document.body.dataset.ready = '1';
}

main();
