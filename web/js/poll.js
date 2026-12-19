// Polling helpers for unattended screens (#60). Dozens of kiosks that load at the same moment (a power cut, a deploy,
// a morning switch-on) must not ask the server for the same file at the same second, and a server that answers
// with errors must be asked less often, not more:
//   early(ms)                 the normal interval shortened by up to 20 %, chosen anew for every wait: screens drift
//                             apart, yet data is never asked for later than the page promises (the 60 s board poll)
//   jittered(ms)              a wait stretched or shrunk by up to ±20 % (used for the backoff waits)
//   backoff(n, baseMs, maxMs) after n failures in a row: baseMs × 2^n, at most maxMs, then jittered
//   poller(fn, ms, opts)      calls fn() every ~ms; fn resolves false (or throws) for a failure, which backs off;
//                             a success resets to the normal interval. Never two calls at once.

export const JITTER = 0.2;

export function jittered(ms, frac = JITTER, rand = Math.random) {
  return Math.max(1, Math.round(ms * (1 - frac + 2 * frac * rand())));
}

export function early(ms, frac = JITTER, rand = Math.random) {
  return Math.max(1, Math.round(ms * (1 - frac * rand())));
}

export function backoff(failures, baseMs, maxMs = 30 * 60_000, rand = Math.random) {
  const n = Math.max(0, Math.min(failures | 0, 20));
  return jittered(Math.min(maxMs, baseMs * 2 ** n), JITTER, rand);
}

/**
 * @param {() => Promise<boolean|void>|boolean|void} fn  false / throw = failed (backs off); anything else = ok
 * @param {number} ms   normal interval
 * @param {object} [o]
 * @param {number} [o.maxMs]     longest wait after repeated failures (default 30 min, or ms if larger)
 * @param {number} [o.firstMs]   first wait (default: a jittered ms, so screens started together drift apart at once)
 * @param {() => number} [o.rand]
 */
export function poller(fn, ms, { maxMs = Math.max(ms, 30 * 60_000), firstMs, rand = Math.random } = {}) {
  let failures = 0;
  let timer = 0;
  let stopped = false;
  let running = false;
  const next = (wait) => { if (!stopped) timer = setTimeout(tick, wait); };
  async function tick() {
    if (running) return;
    running = true;
    let ok = true;
    try { ok = (await fn()) !== false; } catch { ok = false; }
    running = false;
    failures = ok ? 0 : failures + 1;
    next(failures ? backoff(failures, ms, maxMs, rand) : early(ms, JITTER, rand));
  }
  next(firstMs ?? early(ms, JITTER, rand));
  return {
    stop() { stopped = true; clearTimeout(timer); },
    get failures() { return failures; },
    /** Run now (e.g. the tab became visible again), then carry on from there. */
    now() { clearTimeout(timer); return tick(); },
  };
}
