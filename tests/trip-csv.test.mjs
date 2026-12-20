// trip.html research CSV (web/js/trip-csv.js, #46): fixed ASCII columns + schema version, national / area / global
// background levels apart, source times and "why not obtained". No browser: node tests/trip-csv.test.mjs
import assert from 'node:assert/strict';
import { buildModel } from '../web/js/trip-data.js';
import { csvRows, csvText, csvFileName, CSV_COLUMNS, CSV_SCHEMA, cdcFreshness, isoTaipei } from '../web/js/trip-csv.js';

const LEVELS = { 1: { zh: '第一級：注意（Watch）', en: 'Level 1: Watch' }, 2: { zh: '第二級：警示（Alert）', en: 'Level 2: Alert' }, 3: { zh: '第三級：警告（Warning）', en: 'Level 3: Warning' } };
const g = { disease: '新冠併發重症', level: 1, effective: '2023-11-01', area_zh: '', area_en: '', iso_sub: '', global: true };
const alerts = {
  generated_at: '2026-12-19T16:46:40+08:00',
  levels: LEVELS,
  diseases: { 麻疹: { zh: '麻疹', en: 'Measles' }, 新型A型流感: { zh: '新型A型流感', en: 'Novel influenza A' }, 新冠併發重症: { zh: '新冠併發重症', en: 'Severe COVID-19' } },
  countries: {
    // nationwide L1, one area L2 (area higher than national), global background L1
    US: { name_zh: '美國', name_en: 'United States', max_level: 2, alerts: [
      { disease: '麻疹', level: 1, effective: '2026-11-17', area_zh: '', area_en: '', iso_sub: '' },
      { disease: '新型A型流感', level: 2, effective: '2026-05-19', area_zh: '內布拉斯加州', area_en: 'Nebraska', iso_sub: 'US-NE' }, g] },
    // global background only
    JP: { name_zh: '日本', name_en: 'Japan', max_level: 1, alerts: [g] },
  },
};
const warnings = {
  // one publish: the file is written after the MOFA download it records (a record later than its file vouches for nothing)
  generated_at: '2026-12-19T16:46:40+08:00',
  regions: { AsiaPacific: { zh: '亞太地區', en: 'Asia-Pacific' }, NorthAmerica: { zh: '北美地區', en: 'North America' } },
  levels: { 0: { zh: '未發布旅遊警示分級', en: 'No warning issued' }, 1: { zh: '第一級：灰色提醒', en: 'Level 1: Grey – be aware' }, 2: { zh: '第二級：黃色注意', en: 'Level 2: Yellow – exercise caution' } },
  sources: { mofa: { fetched_at: '2026-12-19T08:46:27Z', ok: true }, mac: { confirmed: '2026-02-02', manual: true } },
  countries: {
    US: { source: 'mofa', region: 'NorthAmerica', name_zh: '美國', name_en: 'United States', level: 1, max_level: 1, date: '2026-01-02', url: 'https://www.boca.gov.tw/x' },
    JP: { source: 'mofa', region: 'AsiaPacific', name_zh: '日本', name_en: 'Japan', level: 1, max_level: 1, date: '2026-03-04' },
    KR: { source: 'mofa', region: 'AsiaPacific', name_zh: '韓國', name_en: 'Korea', level: null, max_level: 2, date: '2026-05-06' },
    NZ: { source: 'mofa', region: 'AsiaPacific', name_zh: '紐西蘭', name_en: 'New Zealand', level: 0, max_level: 0, date: '2026-05-06' },
    HK: { source: 'mac', region: 'AsiaPacific', name_zh: '香港', name_en: 'Hong Kong', level: 3, max_level: 3, date: '2026-02-02' },
  },
};
const meta = { sources: { alerts: { url: 'https://www.cdc.gov.tw/CountryEpidLevel/ExportCSV', fetched_at: '2026-12-19T16:46:17+08:00', ok: true } } };

// the export moment of these fixtures: two hours after the download in `meta`. Fixed, never the real clock: the file
// is judged at the export moment, so with Date.now() every assertion below would turn "stale" 26 h after that download
const NOW = Date.parse('2026-12-19T18:46:17+08:00');
const run = (o) => {
  const m = buildModel({ warnings: o.warnings, alerts: o.alerts, countries: {}, meta: o.meta, state: o.state, now: NOW });
  const rows = csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: m.state, now: NOW });
  const by = Object.fromEntries(rows.map((r) => [r[1], Object.fromEntries(CSV_COLUMNS.map((c, i) => [c, String(r[i])]))]));
  return { rows, by, text: csvText(rows) };
};

// header: ASCII snake_case, unique, schema version first; every row has the same width
assert.ok(CSV_COLUMNS.every((c) => /^[a-z][a-z0-9_]*$/.test(c)), 'ASCII snake_case columns');
assert.equal(new Set(CSV_COLUMNS).size, CSV_COLUMNS.length, 'unique column names');
assert.equal(CSV_COLUMNS[0], 'schema_version');
const ok = run({ warnings, alerts, meta, state: { warnings: 'ok', alerts: 'ok' } });
assert.ok(ok.rows.every((r) => r.length === CSV_COLUMNS.length));
assert.ok(ok.text.startsWith('\uFEFF"schema_version","iso2",'), 'BOM + ASCII header');
assert.ok(ok.text.endsWith('\r\n') && !/[^\r]\n/.test(ok.text), 'CRLF');
assert.deepEqual(ok.rows.map((r) => r[1]), ['HK', 'JP', 'KR', 'NZ', 'US'], 'rows sorted by ISO code');
assert.ok(ok.rows.every((r) => r[0] === CSV_SCHEMA));

// area higher than national: national 1, area 2, global 1; max scope = area; diseases split by scope
const us = ok.by.US;
assert.deepEqual([us.cdc_status, us.cdc_level_max, us.cdc_level_national, us.cdc_level_area_max, us.cdc_level_global_background, us.cdc_max_scope, us.cdc_effective],
  ['ok', '2', '1', '2', '1', 'area', '2026-05-19']);
assert.deepEqual([us.cdc_diseases_national, us.cdc_diseases_area, us.cdc_diseases_global], ['麻疹', '新型A型流感', '新冠併發重症']);
assert.equal(us.cdc_diseases_en, 'Measles;Novel influenza A;Severe COVID-19');
assert.deepEqual([us.cdc_fetched_at, us.cdc_freshness, us.cdc_reason, us.cdc_source_url], ['2026-12-19T16:46:17+08:00', 'current', '', meta.sources.alerts.url]);
assert.deepEqual([us.mofa_status, us.mofa_source, us.mofa_level, us.mofa_level_max, us.mofa_scope, us.mofa_updated, us.mofa_source_checked_at, us.region],
  ['ok', 'mofa', '1', '1', 'national', '2026-01-02', '2026-12-19T16:46:27+08:00', 'NorthAmerica']);
assert.deepEqual([us.region_zh, us.region_en, us.cdc_level_max_zh, us.cdc_level_max_en], ['北美地區', 'North America', '第二級：警示（Alert）', 'Level 2: Alert']);

// global background only: national 0, area 0, global 1, scope global
const jp = ok.by.JP;
assert.deepEqual([jp.cdc_status, jp.cdc_level_max, jp.cdc_level_national, jp.cdc_level_area_max, jp.cdc_level_global_background, jp.cdc_max_scope, jp.cdc_effective, jp.cdc_diseases_national, jp.cdc_diseases_global],
  ['ok', '1', '0', '0', '1', 'global', '2023-11-01', '', '新冠併發重症']);

// true zero: complete alerts.json, no row → not_listed, all levels 0 (not empty)
const nz = ok.by.NZ;
assert.deepEqual([nz.cdc_status, nz.cdc_reason, nz.cdc_level_max, nz.cdc_level_national, nz.cdc_level_area_max, nz.cdc_level_global_background, nz.cdc_max_scope],
  ['not_listed', '', '0', '0', '0', '0', '']);
assert.deepEqual([nz.mofa_level, nz.mofa_level_max, nz.mofa_scope], ['0', '0', 'national'], 'MOFA level 0 is a value');
assert.equal(nz.cdc_status_en, 'Obtained, not listed (level 0)');
// MOFA areas only; MAC row with its confirmed date
assert.deepEqual([ok.by.KR.mofa_level, ok.by.KR.mofa_level_max, ok.by.KR.mofa_scope, ok.by.KR.mofa_level_en], ['', '2', 'areas_only', 'No nationwide level']);
assert.deepEqual([ok.by.HK.mofa_source, ok.by.HK.mofa_level, ok.by.HK.mofa_source_checked_at, ok.by.HK.mofa_level_zh], ['mac', '3', '2026-02-02', '橙色燈號：避免非必要旅行']);

// MOFA columns of a place WITHOUT an entry in warnings.json (JP removed; its row comes from alerts.json): the file's
// own download record decides, by the rule of the quick-check page. Level cells are empty in every case, never 0
{
  const without = (patch = (w) => w) => {
    const w = structuredClone(warnings);
    delete w.countries.JP;
    return run({ warnings: patch(w) || w, alerts, meta, state: { warnings: 'ok', alerts: 'ok' } }).by;
  };
  const M = (x) => [x.mofa_status, x.mofa_reason, x.mofa_source, x.mofa_level, x.mofa_level_max, x.mofa_scope, x.mofa_source_checked_at];
  // a successful download on record, under 26 h old at export → not listed, with the time of that download
  const cur = without();
  assert.deepEqual(M(cur.JP), ['not_listed', '', '', '', '', '', '2026-12-19T16:46:27+08:00']);
  assert.deepEqual([cur.JP.mofa_status_zh, cur.JP.mofa_status_en], ['已取得，未列入（等級 0）', 'Obtained, not listed (level 0)']);
  assert.deepEqual(M(cur.US).slice(0, 2), ['ok', ''], 'a listed place is not touched');
  // the last update failed, or the last successful download is 26 h old or more → still not listed, and says why
  const failed = without((w) => { w.sources.mofa.ok = false; });
  assert.deepEqual(M(failed.JP).slice(0, 2), ['not_listed', 'refresh_failed']);
  const old = without((w) => { w.sources.mofa.fetched_at = '2026-12-18T10:00:00+08:00'; });
  assert.deepEqual(M(old.JP), ['not_listed', 'fetch_too_old', '', '', '', '', '2026-12-18T10:00:00+08:00']);
  assert.match(old.JP.mofa_status_zh, /^已取得，未列入（等級 0）：外交部資料最後一次成功下載已超過 26 小時/);
  assert.match(old.JP.mofa_status_en, /: last successful MOFA download is more than 26 hours old/);
  // no successful download on record → unknown, never "not listed"
  for (const [name, patch, reason, checked] of [
    ['ok not a boolean', (w) => { w.sources.mofa.ok = 'true'; }, 'download_unconfirmed', '2026-12-19T16:46:27+08:00'],
    ['no fetched_at', (w) => { delete w.sources.mofa.fetched_at; }, 'fetch_time_unknown', ''],
    ['02-30', (w) => { w.sources.mofa.fetched_at = '2026-02-30T11:00:00+08:00'; }, 'fetch_time_unknown', ''],
    ['24:00', (w) => { w.sources.mofa.fetched_at = '2026-12-18T24:00:00+08:00'; }, 'fetch_time_unknown', ''],
    ['later than the export', (w) => { w.sources.mofa.fetched_at = '2026-12-19T20:00:00+08:00'; w.generated_at = '2026-12-19T20:00:10+08:00'; }, 'fetch_time_future', '2026-12-19T20:00:00+08:00'],
    ['no record', (w) => { delete w.sources.mofa; }, 'fetch_time_unknown', ''],
    ['file published before the download it records', (w) => { w.generated_at = '2026-12-16T16:46:40+08:00'; }, 'download_unconfirmed', '2026-12-19T16:46:27+08:00'],
    ['file without a publish time', (w) => { delete w.generated_at; }, 'download_unconfirmed', '2026-12-19T16:46:27+08:00'],
  ]) {
    const r = without(patch);
    assert.deepEqual(M(r.JP), ['unknown', reason, '', '', '', '', checked], name);
    assert.match(r.JP.mofa_status_zh, /^無法判定（資料中沒有此地，但無法確認下載成功）：/, name);
    assert.deepEqual([r.US.mofa_status, r.US.mofa_reason, r.US.mofa_level], ['ok', '', '1'], `${name}: listed place`);
    assert.deepEqual([r.JP.cdc_status, r.JP.cdc_level_max], ['ok', '1'], `${name}: the CDC columns are judged on their own`);
  }
}

// not obtained: alerts.json failed to load → CDC cells empty, status unavailable + reason, never 0
for (const [st, reason] of [['load_failed', 'alerts_load_failed'], ['malformed', 'alerts_malformed']]) {
  const r = run({ warnings, alerts: null, meta, state: { warnings: 'ok', alerts: st } }).by;
  for (const iso of ['US', 'NZ']) {
    const x = r[iso];
    assert.deepEqual([x.cdc_status, x.cdc_reason], ['unavailable', reason], `${iso} ${st}`);
    for (const c of ['cdc_level_max', 'cdc_level_national', 'cdc_level_area_max', 'cdc_level_global_background', 'cdc_fetched_at', 'cdc_freshness', 'cdc_level_max_zh']) assert.equal(x[c], '', `${iso} ${c} empty`);
  }
  assert.match(r.US.cdc_status_zh, /^未取得：/);
}
// warnings.json failed: MOFA columns empty + reason; rows come from alerts.json only
const nw = run({ warnings: null, alerts, meta, state: { warnings: 'load_failed', alerts: 'ok' } }).by;
assert.deepEqual(Object.keys(nw), ['JP', 'US']);
assert.deepEqual([nw.US.mofa_status, nw.US.mofa_reason, nw.US.mofa_level, nw.US.mofa_level_max, nw.US.mofa_source, nw.US.cdc_level_max], ['unavailable', 'warnings_load_failed', '', '', '', '2']);
// CDC refresh failed (meta ok:false): data kept, freshness stale, reason refresh_failed, last-success time + attempt
const stale = run({ warnings, alerts, meta: { sources: { alerts: { ...meta.sources.alerts, ok: false, fetched_at: '2026-01-02T03:04:00+08:00', attempted_at: '2026-12-19T16:46:00+08:00' } } }, state: {} }).by;
assert.deepEqual([stale.US.cdc_status, stale.US.cdc_freshness, stale.US.cdc_reason, stale.US.cdc_fetched_at, stale.US.cdc_attempted_at, stale.US.cdc_level_max],
  ['ok', 'stale', 'refresh_failed', '2026-01-02T03:04:00+08:00', '2026-12-19T16:46:00+08:00', '2']);
assert.match(stale.US.cdc_status_zh, /沿用上次成功下載/);
// unknown download time: never the export time
const nometa = run({ warnings, alerts, meta: null, state: {} }).by;
assert.deepEqual([nometa.US.cdc_fetched_at, nometa.US.cdc_freshness, nometa.US.cdc_reason], ['', 'unknown', 'meta_unavailable']);
assert.deepEqual(cdcFreshness({ sources: {} }).reason, 'fetch_time_unknown');
assert.equal(isoTaipei('2026-12-19T08:46:27Z'), '2026-12-19T16:46:27+08:00');
assert.equal(isoTaipei('garbage'), '');
// #46/#56 round 4: an OLD snapshot is never labelled current. The last download succeeded (ok:true) but long ago (the
// update job stopped, or the page was opened hours ago and exports now): judged at export time with the same 26 h as
// the page stamp (util.cdcSourceState), so the file says stale / fetch_too_old, and the file name says so too.
const at = (h) => new Date(Date.parse('2026-12-19T16:46:17+08:00') + h * 3600e3).getTime();
const runAt = (o, now) => {
  const m = buildModel({ warnings: o.warnings, alerts: o.alerts, countries: {}, meta: o.meta, state: o.state, now });
  const rows = csvRows(m.list, { warnings: m.warnings, alerts: m.alerts, meta: m.meta, state: m.state, now });
  return Object.fromEntries(rows.map((r) => [r[1], Object.fromEntries(CSV_COLUMNS.map((c, i) => [c, String(r[i])]))]));
};
const F = ['cdc_freshness', 'cdc_reason', 'cdc_fetched_at'];
const fresh2h = runAt({ warnings, alerts, meta, state: {} }, at(2)).US;
assert.deepEqual(F.map((k) => fresh2h[k]), ['current', '', '2026-12-19T16:46:17+08:00'], 'a recent download is current');
const old3d = runAt({ warnings, alerts, meta, state: {} }, at(72));
assert.deepEqual(F.map((k) => old3d.US[k]), ['stale', 'fetch_too_old', '2026-12-19T16:46:17+08:00'], 'ok:true but 3 days old is stale');
assert.deepEqual(F.map((k) => old3d.NZ[k]), ['stale', 'fetch_too_old', '2026-12-19T16:46:17+08:00'], 'true-zero rows too');
assert.match(old3d.US.cdc_status_zh, /超過 26 小時/);
assert.match(old3d.US.cdc_status_en, /more than 26 hours/);
assert.equal(runAt({ warnings, alerts, meta, state: {} }, at(25.9)).US.cdc_freshness, 'current');
assert.equal(runAt({ warnings, alerts, meta, state: {} }, at(26)).US.cdc_freshness, 'stale');
// degraded:true (the published snapshot is not a successful download of the latest attempt) is never current
const deg = runAt({ warnings, alerts, meta: { sources: { alerts: { ...meta.sources.alerts, degraded: true } } }, state: {} }, at(1)).US;
assert.deepEqual([deg.cdc_freshness, deg.cdc_reason], ['stale', 'refresh_failed']);
// a rolled-back download (#56, error rolled_back) is a failed refresh like any other
const rb = runAt({ warnings, alerts, meta: { sources: { alerts: { ...meta.sources.alerts, ok: false, error: 'rolled_back', degraded: true } } }, state: {} }, at(1)).US;
assert.deepEqual([rb.cdc_freshness, rb.cdc_reason], ['stale', 'refresh_failed']);
// default `now` is the export moment (Date.now()), not the page-load moment
assert.equal(cdcFreshness(meta, at(30)).freshness, 'stale');
assert.equal(cdcFreshness({ sources: { alerts: { ...meta.sources.alerts, fetched_at: new Date().toISOString() } } }).freshness, 'current');
// file name: the export day, and a marker when the CDC part is not current
assert.equal(csvFileName('safetravel-destinations', meta, at(2)), 'safetravel-destinations-2026-12-19.csv');
assert.equal(csvFileName('safetravel-destinations', meta, at(72)), 'safetravel-destinations-2026-12-22-cdc-stale.csv');
assert.equal(csvFileName('safetravel-destinations', null, at(2)), 'safetravel-destinations-2026-12-19-cdc-unknown.csv');

// #62: where a global notice comes from (columns added at the end, schema 3): CDC's website lists it as worldwide;
// a place CDC's country-by-country list leaves out ("unlisted") says so; no global row = empty
assert.equal(CSV_SCHEMA, 'safetravel-trip-csv/3');
assert.deepEqual(CSV_COLUMNS.slice(-3), ['cdc_global_basis', 'cdc_global_basis_zh', 'cdc_global_basis_en']);
assert.deepEqual([jp.cdc_global_basis, jp.cdc_global_basis_zh, jp.cdc_global_basis_en],
  ['cdc_website_worldwide', '疾管署官網列為全球', 'listed as worldwide on Taiwan CDC’s website']);
assert.equal(us.cdc_global_basis, 'cdc_website_worldwide');
assert.deepEqual([nz.cdc_global_basis, nz.cdc_global_basis_zh, nz.cdc_global_basis_en], ['', '', '']);
{
  const ps = run({ warnings, alerts: { ...alerts, countries: { ...alerts.countries,
    PS: { name_zh: '巴勒斯坦地區', name_en: 'Palestinian Territories', max_level: 1, alerts: [{ ...g, unlisted: true }] } } }, meta, state: {} }).by.PS;
  assert.deepEqual([ps.cdc_status, ps.cdc_level_max, ps.cdc_max_scope, ps.cdc_diseases_global, ps.cdc_global_basis],
    ['ok', '1', 'global', '新冠併發重症', 'cdc_website_worldwide_unlisted']);
  assert.equal(ps.cdc_global_basis_zh, '疾管署官網列為全球；疾管署逐國清單未列出此地');
  assert.equal(ps.cdc_global_basis_en, 'listed as worldwide on Taiwan CDC’s website; not in CDC’s country-by-country list');
}
// unavailable alerts.json: no basis either
assert.equal(run({ warnings, alerts: null, meta, state: {} }).by.US.cdc_global_basis, '');

// no cell depends on the page language: the module has no language input, and running twice gives the same bytes
assert.equal(run({ warnings, alerts, meta, state: {} }).text, ok.text);
// formula guard still applies
assert.ok(csvText([['=1+1']]).includes('"\'=1+1"'));
console.log('trip-csv: ok');
