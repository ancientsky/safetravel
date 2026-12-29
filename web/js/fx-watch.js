// Power-saving motion that switches itself on (map page): when this computer cannot draw the page in time for the screen,
// the decorative effects stop so that the gliding text keeps an even pace (<html data-fx="low">, see lowFx() in util.js).
// A 4K screen at 60 Hz, more so with HDR, can be too much for a graphics chip that manages 30 Hz with ease.
// Not on screens that are already in that mode, nor with ?fx=full (js/osk.js) or "reduce motion".
//
// The time between animation frames is judged in windows of 4 s. Only WINDOWS late ones in a row count: a map flight or
// a data load is over by then. Once on it stays on until the page is loaded again; trying the effects again and again
// would make the page switch to and fro.
import { lowFx, reducedMotion } from './util.js';

const START_MS = 5000; // let the page finish loading
const WINDOW_MS = 4000;
const WINDOWS = 4;
const LATE_SHARE = 0.1; // one frame in ten late: six hitches a second at 60 Hz
const FX_STORE = 'safetravel.fx'; // sessionStorage, written by js/osk.js

/** One window of gaps (ms) between frames → { period, late, behind }. The screen's own pace is read from the
 *  shortest tenth of the gaps, so an even 30 Hz screen is in time. Gaps under 25 ms are never late: a 120 Hz screen that sometimes
 *  runs at 60 looks fine. Without any fast frame a typical gap over 45 ms (no screen is that slow) means behind too. */
export function judgeFrames(gaps) {
  if (!gaps.length) return { period: 0, late: 0, behind: false };
  const s = [...gaps].sort((a, b) => a - b);
  const period = s[Math.floor(s.length * 0.1)];
  const limit = Math.max(25, period * 1.4);
  const late = gaps.filter((g) => g > limit).length / gaps.length;
  return { period, late, behind: late >= LATE_SHARE || s[Math.floor(s.length / 2)] > 45 };
}

/** Starts watching; `onLow` runs once when the effects were stopped. Returns what was measured last (diagnostics). */
export function watchFrames(onLow = () => {}) {
  const info = { period: 0, late: 0, behind: 0, auto: false };
  let asked = null;
  try { asked = sessionStorage.getItem(FX_STORE); } catch { /* storage blocked */ }
  if (lowFx() || asked === 'full' || reducedMotion()) return info;
  let gaps = [];
  let since = 0;
  let last = 0;
  const restart = () => { gaps = []; since = 0; last = 0; };
  function frame(ts) {
    if (lowFx()) return;
    if (last) gaps.push(ts - last);
    last = ts;
    since = since || ts;
    if (ts - since >= WINDOW_MS) {
      const r = judgeFrames(gaps);
      info.period = +r.period.toFixed(1);
      info.late = +r.late.toFixed(2);
      info.behind = r.behind ? info.behind + 1 : 0;
      gaps = [];
      since = ts;
      if (info.behind >= WINDOWS) {
        info.auto = true;
        document.documentElement.dataset.fx = 'low';
        onLow();
        return;
      }
    }
    requestAnimationFrame(frame);
  }
  // a hidden tab gets no frames: that gap says nothing about the computer
  document.addEventListener('visibilitychange', () => { restart(); info.behind = 0; });
  setTimeout(() => requestAnimationFrame(frame), START_MS);
  return info;
}
