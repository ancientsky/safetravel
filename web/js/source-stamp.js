// Taiwan CDC data stamp (#56): when the advisory data on screen was last downloaded from CDC, and a plain warning
// when the latest update failed so an older snapshot is shown ("沿用 12/18 21:17 的疾管署資料（最近一次更新失敗）").
// It reads meta.json sources.alerts / sources.epidemics (fetched_at = last successful download, ok, degraded), never
// meta.json generated_at (the publish time): an unknown time stays unknown. A page that has alerts.json passes it on
// (stampAlerts(), or the `alerts` argument): the levels are then judged by the record that describes that file
// (util.js cdcSourceState, #56 r9), so the stamp and the page's "none" sentences never disagree.
//
// Pages put <p data-cdc-stamp> where the stamp belongs and load this module; it fills every such element, follows the
// language toggle, and re-reads meta.json about every 5 minutes (jittered, backing off on errors: js/poll.js).
// data-cdc-stamp="warn" (m.html, the arrivals board): those pages already show the normal data time in their data
// bar (#48), so the stamp stays hidden while the data is current and appears only as the warning.
// Other code can use cdcStamp() / cdcStampHtml() with a meta object it has.
import { t } from './i18n.js';
import { esc, cdcSourceState, isoTime } from './util.js';
import { poller } from './poll.js';

/** M/D HH:MM in Taipei time, the same in both languages; '' for a time that is not a real moment (util.js isoTime). */
export function mdhm(iso) {
  const d = new Date(isoTime(iso));
  if (!iso || Number.isNaN(+d)) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.month}/${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

/** {state: 'ok' | 'stale' | 'degraded' | 'future' | 'unverified' | 'unknown', text, at} for a meta.json (or null when it could not be read). */
export function cdcStamp(meta, now = Date.now(), alerts = null) {
  const s = cdcSourceState(meta, now, alerts);
  if (!s) return { state: 'unknown', text: t('cdc_stamp_unknown'), at: null };
  const time = mdhm(s.at);
  const failed = s.lastFailed || s.degraded;
  if (failed) return { state: 'degraded', text: time ? t('cdc_stamp_reused', { time }) : t('cdc_stamp_never'), at: s.at };
  // #41 r5: a time later than this device's clock, or a record that does not confirm the download, is not "downloaded
  // at <time>" — and not Taiwan CDC's failure either
  if (s.future) return { state: 'future', text: t('cdc_stamp_future', { time: time || t('cdc_stamp_time_unknown') }), at: s.at };
  if (s.unverified) return { state: 'unverified', text: time ? t('cdc_stamp_unverified', { time }) : t('cdc_stamp_unknown'), at: s.at };
  if (!time) return { state: 'unknown', text: t('cdc_stamp_unknown'), at: null };
  if (s.failed) return { state: 'stale', text: t('cdc_stamp_stale', { time }), at: s.at }; // ok but over 26 h old
  return { state: 'ok', text: t('cdc_stamp_ok', { time }), at: s.at };
}

/** The stamp as a paragraph; a warning (role=status) unless the data is current. */
export function cdcStampHtml(meta, { cls = 'cdc-stamp', always = true, alerts = null } = {}) {
  const st = cdcStamp(meta, Date.now(), alerts);
  if (!always && st.state === 'ok') return '';
  const warn = st.state !== 'ok';
  return `<p class="${esc(cls)}${warn ? ' is-degraded' : ''}"${warn ? ' role="status"' : ''} data-testid="cdc-stamp" data-state="${st.state}">${esc(st.text)}</p>`;
}

let meta = null;
let loaded = false;
let levels = null; // the page's alerts.json (null: none yet, or not usable)
/** The page's alerts.json, on every load of it; the stamps are repainted only when it is another file. */
export function stampAlerts(alerts) {
  if (alerts === levels) return;
  levels = alerts;
  paint();
}
function paint() {
  for (const el of document.querySelectorAll('[data-cdc-stamp]')) {
    const st = loaded ? cdcStamp(meta, Date.now(), levels) : null;
    if (!st) continue;
    el.textContent = st.text;
    el.dataset.state = st.state;
    el.dataset.testid = el.dataset.testid || 'cdc-stamp';
    el.hidden = el.dataset.cdcStamp === 'warn' && st.state === 'ok';
    el.classList.toggle('is-degraded', st.state !== 'ok');
    el.classList.toggle('is-stale', st.state !== 'ok'); // m.css .f-stamp.is-stale: the page's warning colour
    if (st.state !== 'ok') el.setAttribute('role', 'status'); else el.removeAttribute('role');
  }
}
async function read() {
  try {
    const r = await fetch(`data/meta.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    meta = await r.json();
    return true;
  } catch {
    return false; // keeps what is on screen; poll.js backs off
  } finally {
    loaded = true;
    paint();
  }
}
if (typeof document !== 'undefined' && document.querySelector('[data-cdc-stamp]')) {
  read();
  const p = poller(read, 5 * 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) p.now(); });
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
}
