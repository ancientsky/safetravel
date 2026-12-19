// js/poll.js under a fake clock (#60): jittered intervals, exponential backoff on errors, reset after a success, one
// call at a time.   node --test tests/poll.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { early, jittered, backoff, poller } from '../web/js/poll.js';

const flush = () => new Promise((r) => setImmediate(r));

test('jittered stays within ±20 % and spreads screens apart', () => {
  assert.equal(jittered(300_000, 0.2, () => 0), 240_000);
  assert.equal(jittered(300_000, 0.2, () => 1), 360_000);
  const many = new Set(Array.from({ length: 50 }, () => jittered(300_000)));
  assert.ok(many.size > 40, 'random waits differ from screen to screen');
  for (const v of many) assert.ok(v >= 240_000 && v <= 360_000);
});

test('normal polls come early, never late: within 80-100 % of the interval', () => {
  assert.equal(early(60_000, 0.2, () => 0), 60_000);
  assert.equal(early(60_000, 0.2, () => 1), 48_000);
  const many = new Set(Array.from({ length: 50 }, () => early(300_000)));
  assert.ok(many.size > 40, 'random waits differ from screen to screen');
  for (const v of many) assert.ok(v >= 240_000 && v <= 300_000);
});

test('backoff doubles per failure, capped, still jittered', () => {
  const mid = () => 0.5;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((n) => backoff(n, 60_000, 30 * 60_000, mid)),
    [60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000]);
  assert.equal(backoff(50, 60_000, 30 * 60_000, () => 0), 1_440_000);
});

test('poller: failures back off, a success returns to the normal interval, never two calls at once', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let ok = false;
    const calls = [];
    let now = 0;
    const p = poller(async () => { calls.push(now); return ok; }, 60_000, { rand: () => 0.5 });
    const advance = async (ms) => { for (let i = 0; i < ms / 1000; i++) { now += 1000; mock.timers.tick(1000); await flush(); } };
    await advance(60 * 60_000); // one hour with the server failing
    const gaps = calls.slice(1).map((t, i) => t - calls[i]);
    assert.deepEqual(gaps.slice(0, 4), [120_000, 240_000, 480_000, 960_000], `gaps ${gaps}`);
    assert.ok(calls.length <= 6, `${calls.length} calls in an hour of errors (60 without backoff)`);
    assert.equal(p.failures, calls.length);
    ok = true; // recovery
    const n = calls.length;
    await advance(40 * 60_000);
    const after = calls.slice(n);
    assert.ok(after.length >= 2, 'polls again after recovery');
    const g2 = after.slice(1).map((t, i) => t - after[i]);
    assert.ok(g2.every((g) => g === 54_000), `normal (early) interval after a success: ${g2}`);
    assert.equal(p.failures, 0);
    p.stop();
    const m = calls.length;
    await advance(10 * 60_000);
    assert.equal(calls.length, m, 'stopped');
  } finally {
    mock.timers.reset();
  }
});

test('poller: a slow call is not overlapped by the next one', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let running = 0; let max = 0; let release;
    const p = poller(() => { running++; max = Math.max(max, running); return new Promise((r) => { release = () => { running--; r(true); }; }); }, 1000, { rand: () => 0.5 });
    mock.timers.tick(1000); await flush();
    mock.timers.tick(5000); await flush();
    assert.equal(max, 1);
    release(); await flush();
    p.stop();
  } finally {
    mock.timers.reset();
  }
});
