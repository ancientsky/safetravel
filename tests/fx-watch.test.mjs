// js/fx-watch.js: when does a run of frame gaps mean that the computer cannot keep up?   node --test tests/fx-watch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeFrames } from '../web/js/fx-watch.js';
import { chasePace, glideStep } from '../web/js/util.js';

const run = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const T = 1000 / 60;

test('a screen that is served in time is never behind, at any refresh rate', () => {
  for (const hz of [24, 25, 30, 50, 60, 75, 120, 144]) assert.equal(judgeFrames(run(hz * 4, () => 1000 / hz)).behind, false, `${hz} Hz`);
  assert.equal(judgeFrames([]).behind, false);
});
test('a rare late frame is no reason', () => assert.equal(judgeFrames(run(240, (i) => (i % 20 ? T : 2 * T))).behind, false));
test('60 Hz with one frame in eight late is behind', () => assert.equal(judgeFrames(run(240, (i) => (i % 8 ? T : 2 * T))).behind, true));
test('30 Hz with late frames is behind', () => assert.equal(judgeFrames(run(120, (i) => (i % 6 ? 2 * T : 4 * T))).behind, true));
test('evenly slow (no screen is that slow) is behind', () => assert.equal(judgeFrames(run(40, () => 100)).behind, true));
test('a 120 Hz screen that sometimes runs at 60 is not behind', () => assert.equal(judgeFrames(run(400, (i) => (i % 3 ? T / 2 : T))).behind, false));

test('a glide that fell behind catches up without a double step', () => {
  globalThis.document = { documentElement: { dataset: {} } };
  for (const gap of [T, 2 * T, 130]) {
    let pos = 0; let target = 20; const steps = []; // starts 20 px behind
    for (let i = 0; i < 12000 / gap; i++) { target += 0.03 * gap; const s = glideStep(gap, 30 * chasePace(target - pos)); pos += s; steps.push(s); }
    assert.ok(Math.abs(target - pos) < 0.03 * gap + 0.5, `${gap}: still ${target - pos} px off`);
    for (let i = 1; i < steps.length; i++) assert.ok(Math.abs(steps[i] / steps[i - 1] - 1) < 0.06, `${gap}: ${steps[i - 1]} -> ${steps[i]}`);
  }
  assert.equal(chasePace(1000), 1.5);
  assert.equal(chasePace(-1000), 0.5);
});
