// #62: alerts.json as the export writes it once data/manual/global_scope.json registers 新冠併發重症 Level 1 as worldwide
// with apply_to_unlisted (CDC's website lists 國家/區域 「全球」): the rows CDC lists carry `global: true`, and each place
// CDC's CSV leaves out gets one national item with `global: true, unlisted: true`. Browser checks mock alerts.json with
// this so they pass on the committed web/data (exported before the declaration) and on re-exported data alike.
export const COVID = '新冠併發重症';
export const CDC_LEVELS_URL = 'https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09';
// the places countries.json knows that CDC's CSV does not list for it (data of 2026-12-20)
export const UNLISTED = {
  AQ: ['南極洲', 'Antarctica'], AX: ['奧蘭群島', 'Åland Islands'], BV: ['布維島', 'Bouvet Island'], GG: ['根西島', 'Guernsey'],
  HM: ['赫德島和麥當勞群島', 'Heard Island and McDonald Islands'], IM: ['馬恩島', 'Isle of Man'], JE: ['澤西島', 'Jersey'],
  PS: ['巴勒斯坦地區', 'Palestinian Territories'], SH: ['聖赫勒拿、阿森松和特里斯坦-達庫尼亞', 'Saint Helena, Ascension and Tristan da Cunha'],
  SJ: ['斯瓦爾巴特', 'Svalbard and Jan Mayen'], TF: ['法國南部和南極土地', 'French Southern and Antarctic Lands'],
};

/** `real` (alerts.json as on disk) with the declaration applied; returned unchanged in content when it already is. */
export function declaredAlerts(real) {
  const a = structuredClone(real);
  const g = (a.global || []).find((x) => x.disease === COVID && Number(x.level) === 1);
  if (g && g.status === 'confirmed' && g.applied_to_all === true) return a;
  const isos = Object.keys(UNLISTED).filter((iso) => !a.countries[iso]);
  const entry = {
    disease: COVID, level: 1, effective: g?.effective || '2023-11-01', countries: g?.countries ?? 244, applied_to_all: true,
    status: 'confirmed', source_url: CDC_LEVELS_URL, source_text: '第一級:注意(Watch)|新冠併發重症|全球',
    verified_by: 'OASIS', verified_at: '2026-12-20', excluded: [], unlisted: isos.sort(),
  };
  a.global = [...(a.global || []).filter((x) => x !== g), entry];
  for (const c of Object.values(a.countries)) {
    for (const r of c.alerts) if (r.disease === COVID && Number(r.level) === 1) r.global = true;
  }
  for (const iso of isos) {
    a.countries[iso] = { name_zh: UNLISTED[iso][0], name_en: UNLISTED[iso][1], max_level: 1, alerts: [
      { disease: COVID, level: 1, effective: '2023-11-01', area_zh: '', area_en: '', iso_sub: '', global: true, unlisted: true }] };
  }
  a.countries = Object.fromEntries(Object.entries(a.countries).sort(([x], [y]) => (x < y ? -1 : 1)));
  a.country_count = Object.keys(a.countries).length;
  return a;
}

/** The reverse, for checks about the count-based candidate: `real` as exported without any declaration (confirmed
 *  entries become "unconfirmed" candidates, rows lose `global`, the places only an `unlisted` item put in are dropped). */
export function undeclaredAlerts(real) {
  const a = structuredClone(real);
  a.global = (a.global || []).map((g) => (g.status !== 'confirmed' ? g : {
    disease: g.disease, level: g.level, effective: g.effective, countries: g.countries, applied_to_all: false,
    status: 'unconfirmed', basis: `listed for ${g.countries} places; no verified Taiwan CDC statement of worldwide scope in data/manual/global_scope.json`,
  }));
  for (const [iso, c] of Object.entries(a.countries)) {
    c.alerts = c.alerts.filter((r) => r.unlisted !== true);
    for (const r of c.alerts) delete r.global;
    if (!c.alerts.length) delete a.countries[iso];
    else c.max_level = Math.max(...c.alerts.map((r) => Number(r.level) || 0));
  }
  a.country_count = Object.keys(a.countries).length;
  return a;
}

// #62 round 4: alerts.json as the export writes it after Taiwan CDC lifts the worldwide notice (every 新冠併發重症 L1
// row 解除) and issues a NEW Level 1 notice of the same disease for three countries only (effective 2026-12-21). The
// declaration in global_scope.json covers the 2023-11-01 notice it was checked against, so it is stale: no row carries
// `global`, no place CDC does not list gets an item, and alerts.json `global` has no entry (3 places: not a candidate).
export const REISSUED = ['JP', 'TH', 'US'];
export const REISSUED_DAY = '2026-12-21';
export function staleLiftedAlerts(real) {
  const a = structuredClone(real);
  a.global = (a.global || []).filter((g) => !(g.disease === COVID && Number(g.level) === 1));
  for (const [iso, c] of Object.entries(a.countries)) {
    c.alerts = c.alerts.filter((r) => !(r.disease === COVID && Number(r.level) === 1) && r.unlisted !== true);
    for (const r of c.alerts) delete r.global;
    if (REISSUED.includes(iso)) {
      c.alerts.push({ disease: COVID, level: 1, effective: REISSUED_DAY, area_zh: '', area_en: '', iso_sub: '' });
      c.alerts.sort((x, y) => (Number(y.level) - Number(x.level)) || String(y.effective).localeCompare(String(x.effective)));
    }
    if (!c.alerts.length) delete a.countries[iso];
    else c.max_level = Math.max(...c.alerts.map((r) => Number(r.level) || 0));
  }
  a.country_count = Object.keys(a.countries).length;
  return a;
}

// #62 round 6: CDC lists a local notice with an administrative-area CODE but no area NAME (areaDetail empty). The export
// writes it as its own item with area_zh "" and the code in iso_sub: a local notice whose area is not named, never
// the whole country, never worldwide. Mocked as the export writes it: KH keeps its national 登革熱 L2 row and gets a
// code-only 登革熱 L3 row (KH-12); CN gets a code-only 新冠併發重症 L1 row (CN-GD) on the worldwide notice's own day.
export const CODE_ONLY_DAY = '2026-12-21';
export function codeOnlyAlerts(real) {
  const a = declaredAlerts(real);
  const kh = a.countries.KH;
  kh.alerts = kh.alerts.filter((r) => !(r.disease === '登革熱' && r.iso_sub));
  if (!kh.alerts.some((r) => r.disease === '登革熱' && !r.iso_sub && !r.area_zh)) {
    kh.alerts.push({ disease: '登革熱', level: 2, effective: '2026-12-04', area_zh: '', area_en: '', iso_sub: '' });
  }
  kh.alerts.unshift({ disease: '登革熱', level: 3, effective: CODE_ONLY_DAY, area_zh: '', area_en: '', iso_sub: 'KH-12' });
  kh.max_level = 3;
  const cn = a.countries.CN;
  const g = (a.global || []).find((x) => x.disease === COVID && Number(x.level) === 1);
  cn.alerts.push({ disease: COVID, level: 1, effective: g?.effective || '2023-11-01', area_zh: '', area_en: '', iso_sub: 'CN-GD' });
  cn.alerts.sort((x, y) => y.level - x.level || y.effective.localeCompare(x.effective));
  return a;
}
