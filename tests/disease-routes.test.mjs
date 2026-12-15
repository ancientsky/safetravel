// Arrival-board disease chip order (web/js/disease-routes.js): level 3 → 2 → 1, and within level 2 and level 1
// vector-borne / respiratory diseases first, then the newest advisory. No browser: node tests/disease-routes.test.mjs
import assert from 'node:assert/strict';
import { diseaseRoute, boardOrder } from '../web/js/disease-routes.js';

const g = (level, disease, effective = '2026-12-01') => ({ level, disease, effective });
const names = (gs) => boardOrder(gs).map((x) => `${x.level}${x.disease}`);

assert.equal(diseaseRoute('登革熱'), 'vector');
assert.equal(diseaseRoute('瘧疾'), 'vector');
assert.equal(diseaseRoute('新型A型流感'), 'respiratory');
assert.equal(diseaseRoute('麻疹'), 'respiratory');
assert.equal(diseaseRoute('霍亂'), '');
assert.equal(diseaseRoute('M痘'), '');

// level always first: a level-1 vector disease does not pass a level-2 one
assert.deepEqual(names([g(1, '登革熱'), g(2, '霍亂'), g(3, '伊波拉病毒感染')]), ['3伊波拉病毒感染', '2霍亂', '1登革熱']);
// within level 2: vector / respiratory before the others, even when the other advisory is newer
assert.deepEqual(names([g(2, '霍亂', '2026-12-10'), g(2, '小兒麻痺症/急性無力肢體麻痺', '2026-12-09'), g(2, '瘧疾', '2026-01-01')]),
  ['2瘧疾', '2霍亂', '2小兒麻痺症/急性無力肢體麻痺']);
// within level 1 the same; between two priority diseases the newer one first
assert.deepEqual(names([g(1, 'M痘', '2026-12-10'), g(1, '麻疹', '2026-03-01'), g(1, '黃熱病', '2026-05-01')]), ['1黃熱病', '1麻疹', '1M痘']);
// level 3 keeps plain newest-first order (no route bonus)
assert.deepEqual(names([g(3, '登革熱', '2026-01-01'), g(3, '伊波拉病毒感染', '2026-12-01')]), ['3伊波拉病毒感染', '3登革熱']);
// a disease listed at two levels (sub-national rows) appears once, at its highest level
assert.deepEqual(names([g(1, '新型A型流感'), g(2, '新型A型流感'), g(1, '霍亂')]), ['2新型A型流感', '1霍亂']);
// does not reorder the caller's array
const src = [g(1, '霍亂'), g(2, '麻疹')];
boardOrder(src);
assert.equal(src[0].disease, '霍亂');
console.log('disease-routes: all checks passed');
