// Unattended screens (kiosks): reload the page when the site changes underneath it.
//
// version.json {"code": "<hash>"} is stamped by every deploy (.github/scripts/stamp-version.sh, and by the intranet
// mirror, scripts/mirror/safetravel-sync.sh): the hash covers the site's code files only, so it changes when the
// pages' code changes, not when data is refreshed. The committed file says "dev" (local preview: never reloads).
// data/meta.json generated_at changes with every data refresh (pages that show data can watch it too).
//
// A change only marks a reload as pending; the page reloads at a harmless moment: no pointer / keyboard activity for
// `idleMs` and the page's own quiet() check. Pages with a natural boundary (the poster carousel between two
// posters) call reloadIfPending() there instead. Hidden tabs do not poll.
//
// Many screens, one server (#60): the polls come up to 20 % early (js/poll.js), so screens switched on together drift
// apart; a poll that fails (server error, offline) waits twice as long each time (up to 30 min) and returns to the
// normal interval after a success; and a pending reload waits a further random part of the interval (up to 1 min at
// the default 5 min), so a deploy does not make every idle kiosk download the site in the same second.

import { poller, JITTER } from './poll.js';

const POLL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];

let readFailed = false; // a poll hit a server error / network failure: the poller backs off
async function readJSON(url) {
  try {
    const r = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) { if (r.status !== 404) readFailed = true; return null; }
    return await r.json();
  } catch {
    readFailed = true;
    return null; // offline / server hiccup: try again later
  }
}
/** The deployed code version, or null when unknown; "dev" in a local checkout. */
export async function readCodeVersion() {
  const v = await readJSON('version.json');
  return typeof v?.code === 'string' && v.code ? v.code : null;
}
async function readDataVersion() {
  const m = await readJSON('data/meta.json');
  return typeof m?.generated_at === 'string' ? m.generated_at : null;
}

/**
 * @param {object} o
 * @param {boolean} [o.data]     also reload when data/meta.json generated_at changes
 * @param {number}  [o.idleMs]   no user activity for this long before reloading
 * @param {() => boolean} [o.quiet]  extra page-specific condition (e.g. "not paused on purpose")
 * @param {boolean} [o.daily]    reload once the page has been open for a day (long-running kiosks)
 * @param {() => void} [o.reload]
 * @param {(gen: string) => Promise<boolean>} [o.onData]  with `data`: apply new data in place instead of reloading
 *        (#48): fetch the page's data files again and re-render, keeping the view and focus; resolve true once applied
 *        (the new generated_at becomes the baseline), false / throw to try again at the next poll. New site code
 *        still reloads the page.
 * @param {(s: {ok: boolean, applied: boolean, manual: boolean, gen: string|null, at: number}) => void} [o.onStatus]
 *        with `data`: told the outcome of every data check (#48) — ok false when meta.json could not be read or onData
 *        failed (the page then shows a notice that stays), applied true when new data was put on screen; manual = the
 *        check came from checkNow() (the page's "update" button).
 */
/** Reload after re-downloading the page's scripts and stylesheets (js/boot-guard.js), so new site code never runs next
 *  to a stale cached module; plain reload when the guard script is missing. */
export const freshReload = () => (typeof window.safetravelFreshReload === 'function' ? window.safetravelFreshReload() : location.reload());

export function autoReload({
  data = false, idleMs = 60_000, quiet = () => true, daily = true, reload = freshReload, onData = null, onStatus = null,
  rand = Math.random,
} = {}) {
  const q = Number(new URLSearchParams(location.search).get('refreshEvery')); // seconds; testing aid, as on index.html
  const pollMs = Number.isFinite(q) && q >= 1 ? q * 1000 : POLL_MS;
  const bootAt = Date.now();
  let lastActivity = 0;
  let base = { code: null, data: null };
  let pending = null;
  let gate = 0;
  let applying = null; // onData in progress (one at a time)
  ACTIVITY.forEach((type) => window.addEventListener(type, () => { lastActivity = Date.now(); }, { capture: true, passive: true }));

  const ready = (async () => {
    base = { code: await readCodeVersion(), data: data ? await readDataVersion() : null };
  })();

  // spread pending reloads over a random part of the poll interval (at most a minute)
  const spreadMs = Math.min(60_000, pollMs * JITTER);
  function mark(reason) {
    if (pending) return;
    const since = Date.now();
    pending = { reason, since, notBefore: since + Math.round(rand() * spreadMs) };
    document.documentElement.dataset.reloadPending = reason; // visible to tests / diagnostics
    gate = setInterval(() => {
      if (Date.now() >= pending.notBefore && Date.now() - lastActivity >= idleMs && quiet()) doReload();
    }, 1000);
  }
  function doReload() {
    clearInterval(gate);
    pending.reloading = true;
    reload();
  }

  const status = (ok, applied, manual, gen) => { try { onStatus?.({ ok, applied, manual, gen, at: Date.now() }); } catch { /* page bug */ } };

  async function check({ manual = false } = {}) {
    await ready;
    if (pending || (document.hidden && !manual)) return pending?.reason || null;
    if (daily && Date.now() - bootAt > DAY_MS) { mark('daily'); return 'daily'; }
    const code = await readCodeVersion();
    if (code && code !== 'dev') {
      if (!base.code || base.code === 'dev') base.code = code; // first stamp seen: adopt as the baseline
      else if (code !== base.code) { mark('code'); return 'code'; }
    }
    if (data) {
      const gen = await readDataVersion();
      if (!gen) { status(false, false, manual, null); return null; } // meta.json unreadable: say so (#48)
      if (!base.data) base.data = gen;
      if (gen !== base.data && onData) {
        if (!applying) {
          applying = Promise.resolve().then(() => onData(gen)).then((ok) => { if (ok) base.data = gen; return !!ok; }, () => false)
            .finally(() => { applying = null; });
        }
        const ok = await applying;
        status(ok, ok, manual, gen);
        return ok ? 'data-applied' : null;
      }
      if (gen !== base.data) { mark('data'); return 'data'; }
      status(true, false, manual, gen);
    }
    return null;
  }

  const poll = poller(async () => {
    readFailed = false;
    await check();
    return !readFailed; // a failed read backs off (js/poll.js)
  }, pollMs, { rand });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });

  return {
    check,
    /** generated_at of the data on screen (the baseline new data is compared with). */
    get dataVersion() { return base.data; },
    get pending() { return pending && { ...pending }; },
    /** The page's "update" button (#48): check for new data now (hidden or not); with new site code waiting, reload. */
    checkNow() {
      if (pending && !pending.reloading) { doReload(); return Promise.resolve(pending.reason); }
      return check({ manual: true });
    },
    /** Polls that failed in a row (0 after a success). */
    get failures() { return poll.failures; },
    /** At a natural boundary (e.g. the next poster): reload now if an update is waiting. */
    reloadIfPending() {
      if (!pending || pending.reloading) return false;
      doReload();
      return true;
    },
  };
}
