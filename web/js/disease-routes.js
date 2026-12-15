// Transmission route of the diseases in CDC travel advisories, for ordering the arrival board's disease chips:
// quarantine staff screen for fever / mosquito bites and for coughs first, so vector-borne and respiratory
// diseases go ahead of the others at the same advisory level. Names are the CDC Chinese names (data/manual/diseases.json).
const VECTOR = new Set([
  '登革熱', '瘧疾', '屈公病', '茲卡病毒感染症', '黃熱病', '西尼羅熱', '恙蟲病', '日本腦炎', '裂谷熱',
  '克里米亞-剛果出血熱', '萊姆病', '奧羅普切熱', '鼠疫', '發熱伴血小板減少綜合症',
]);
const RESPIRATORY = new Set([
  '新型A型流感', '禽流感', '流感', '季節性流感', '流感併發重症', '麻疹', '德國麻疹', '水痘', '猩紅熱',
  '中東呼吸症候群冠狀病毒感染症', '嚴重特殊傳染性肺炎', '新冠併發重症', '嚴重急性呼吸道症候群',
  '白喉', '百日咳', '流行性腮腺炎', '流行性腦脊髓膜炎', '結核病', '侵襲性b型嗜血桿菌感染症',
  '侵襲性肺炎鏈球菌感染症', '肺炎黴漿菌感染症', '不明原因肺炎', '退伍軍人病', '鸚鵡熱',
]);

/** 'vector' | 'respiratory' | '' for a CDC disease name. */
export function diseaseRoute(name) {
  const n = String(name || '').normalize('NFKC').trim();
  return VECTOR.has(n) ? 'vector' : RESPIRATORY.has(n) ? 'respiratory' : '';
}

/**
 * Arrival-board order: level 3 → 2 → 1; within level 2 and level 1, vector-borne and respiratory diseases first;
 * then newest effective date. Each disease is kept once, at its highest level.
 */
export function boardOrder(groups) {
  const pri = (g) => (g.level <= 2 && diseaseRoute(g.disease) ? 1 : 0);
  const seen = new Set();
  return [...groups]
    .sort((a, b) => b.level - a.level || pri(b) - pri(a) || (b.effective || '').localeCompare(a.effective || ''))
    .filter((g) => !seen.has(g.disease) && seen.add(g.disease));
}
