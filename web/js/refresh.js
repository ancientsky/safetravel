// Unattended auto-refresh: poll meta.json and version.json, and reload the page at a quiet moment when new data
// or new site code has been published (or once the page has been open for more than a day).
// Many kiosks, one server (#60): polls come up to 20 % early (screens drift apart) and back off (×2, up to 30 min) while meta.json cannot be
// read; the reload after a change waits a further random part of the interval (at most a minute), see js/poll.js.
import { on, emit } from './state.js';
import { t } from './i18n.js';
import { toast } from './toast.js';
import { readCodeVersion, freshReload } from './autoreload.js';
import { poller, JITTER } from './poll.js';

const CHECK_EVERY_S = 300; // poll interval; override with ?refreshEvery=<seconds> for manual testing
const FALLBACK_MS = 60_000; // reload after this long if no spotlight cycle comes along
const IDLE_MS = 30_000; // pointer/keyboard activity within this window counts as "in use"
const MAX_DEFER_MS = 120_000; // activity can postpone the reload by at most this much
const MAX_AGE_MS = 24 * 3600_000; // daily safety net
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];

export function startRefresh({ generatedAt, reload = freshReload, rand = Math.random } = {}) {
  const override = Number(new URLSearchParams(location.search).get('refreshEvery'));
  const everyMs = (Number.isFinite(override) && override >= 1 ? override : CHECK_EVERY_S) * 1000;
  const bootAt = Date.now();
  let lastActivity = 0;
  let lastMeta = generatedAt || null;
  let lastCode = null; // version.json "code": changes when a deploy changes the site's code
  readCodeVersion().then((c) => { lastCode = c; });
  let pending = null; // { reason, since, cycled, deferStart, spread }
  let gate = 0;
  let failed = false;
  const spreadMs = Math.min(60_000, everyMs * JITTER);

  ACTIVITY_EVENTS.forEach((type) => window.addEventListener(type, () => { lastActivity = Date.now(); }, { capture: true, passive: true }));

  async function check() {
    const code = await readCodeVersion();
    if (code && code !== 'dev') {
      if (!lastCode || lastCode === 'dev') lastCode = code;
      else if (code !== lastCode) { schedule('code'); return true; }
    }
    try {
      const res = await fetch(`data/meta.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) { failed = true; return false; }
      const meta = await res.json();
      const gen = meta?.generated_at;
      if (!gen) return false;
      if (!lastMeta) { lastMeta = gen; return false; } // startup meta was missing: adopt as baseline
      if (gen !== lastMeta) {
        schedule('data', gen);
        return true;
      }
    } catch { failed = true; /* offline / server hiccup: try again later (backs off) */ }
    return false;
  }

  function schedule(reason, gen) {
    if (pending) return;
    pending = { reason, gen, since: Date.now(), cycled: false, deferStart: 0, spread: Math.round(rand() * spreadMs) };
    if (reason === 'data') {
      toast(t('refresh_new_data'), 'info', 0);
      emit('refresh:pending');
    }
    gate = setInterval(maybeReload, 1000);
  }

  // A quiet moment = the next spotlight cycle boundary, or FALLBACK_MS after detection;
  // recent user activity postpones it, but never by more than MAX_DEFER_MS.
  function maybeReload() {
    if (!pending) return;
    const now = Date.now();
    if (now - pending.since < pending.spread) return; // not every kiosk in the same second
    if (!pending.cycled && now - pending.since < FALLBACK_MS + pending.spread) return;
    if (now - lastActivity < IDLE_MS) {
      if (!pending.deferStart) pending.deferStart = now;
      if (now - pending.deferStart < MAX_DEFER_MS) return;
    }
    clearInterval(gate);
    pending.reloading = true;
    reload();
  }

  on('spotlight:cycle', () => {
    if (!pending) return;
    pending.cycled = true;
    maybeReload();
  });

  const poll = poller(async () => {
    failed = false;
    if (!pending && Date.now() - bootAt > MAX_AGE_MS) schedule('daily');
    else await check();
    return !failed;
  }, everyMs, { rand });

  return {
    check,
    everyMs,
    get lastMeta() { return lastMeta; },
    get pending() { return pending && { ...pending }; },
    get failures() { return poll.failures; },
  };
}
