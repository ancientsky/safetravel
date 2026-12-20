// trip.html destination search: ARIA 1.2 combobox over zh / en names and ISO codes, plus airports and cities
// (zh / en / IATA code, js/places.js, loaded on first use), each opening its country.
import { h, mofaChip, cdcChip } from './trip-dom.js';
import { t, nameOf, altNameOf } from './trip-i18n.js';
import { normKey } from './trip-data.js';
import {
  findPlaces, placeName, COUNTRY_ALIASES, popRank, placeRank, placesState, followPlaces,
} from './places.js';
import { isEn } from './trip-i18n.js';

const MAX = 8;

export function createSearch({ input, listEl, statusEl, onOpen }) {
  let model = null;
  let results = [];
  let active = -1;

  // names people type that are not in the data ("uk", "korea", "america"), in the destinations' key form
  const aliasKeys = (iso) => (COUNTRY_ALIASES[iso] || []).map(normKey);

  function find(raw) {
    const q = normKey(raw);
    if (!q || !model) return [];
    const out = [];
    for (const d of model.dests.values()) {
      let score = Infinity;
      if (d.iso.toLowerCase() === q) score = 0;
      for (const k of [...d.keys, ...aliasKeys(d.iso)]) {
        if (k === q) score = Math.min(score, 0);
        else if (k.startsWith(q)) score = Math.min(score, 1);
        else if (k.includes(q)) score = Math.min(score, 2);
      }
      if (score < Infinity) out.push([score + (d.listed ? 0 : 0.5), d]);
    }
    // equally good matches: common destinations from Taiwan first ("ind" → India, Indonesia), then the shorter name
    out.sort((a, b) => a[0] - b[0] || popRank(a[1].iso) - popRank(b[1].iso) || nameOf(a[1]).length - nameOf(b[1]).length);
    const countries = out.slice(0, MAX).map(([score, d]) => ({ d, score }));
    // airports / cities: the destination is their country; a country that fits as well comes first, and a
    // three-letter airport code only wins when typed as a code in capitals (places.js placeRank)
    const places = findPlaces(raw, 5).map(({ place, score }) => ({ d: model.dests.get(place.iso), place, score: placeRank(place, score, raw) }))
      .filter((r) => r.d);
    return [...countries, ...places].sort((a, b) => a.score - b.score).slice(0, MAX + 2);
  }

  function close() {
    listEl.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function setActive(i) {
    active = i;
    listEl.querySelectorAll('[role="option"]').forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    if (i >= 0) {
      const li = listEl.children[i];
      input.setAttribute('aria-activedescendant', li.id);
      li.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function update() {
    const q = input.value.trim();
    results = find(q);
    active = -1;
    if (!q) { close(); statusEl.textContent = ''; return; }
    // cities / airports not searchable yet: "loading" / "unavailable, retrying", never "no results" (#47)
    const st = placesState();
    const note = st === 'ready' ? null : h('li', {
      class: 'opt-empty opt-wait', role: 'presentation', 'data-testid': 'places-status', dataset: { state: st }, text: t(st === 'loading' ? 'search_places_loading' : 'search_places_failed'),
    });
    if (!results.length) {
      listEl.replaceChildren(note || h('li', { class: 'opt-empty', role: 'presentation', text: t('search_empty') }));
    } else {
      listEl.replaceChildren(...results.map(({ d, place }, i) => h('li', {
        id: `opt-${i}`, role: 'option', 'aria-selected': 'false', class: place ? 'opt opt-place' : 'opt', dataset: { i: String(i) },
      },
      place
        ? h('span', { class: 'opt-names' },
          h('span', { class: 'opt-name' }, h('span', { class: 'opt-kind', 'aria-hidden': 'true', text: place.kind === 'airport' ? '✈ ' : '● ' }), placeName(place, isEn())),
          h('span', { class: 'opt-alt', text: `${place.code ? `${place.code} · ` : ''}${nameOf(d)}` }))
        : h('span', { class: 'opt-names' }, h('span', { class: 'opt-name', text: nameOf(d) }), h('span', { class: 'opt-alt', text: `${altNameOf(d)} · ${d.iso}` })),
      h('span', { class: 'opt-chips' },
        d.w ? mofaChip(d.mofa, { size: 'xs', text: d.mofa == null ? t('mofa_regional_only') : undefined }) : mofaChip(null, { size: 'xs', text: d.mofaUnknown ? t('mofa_unknown') : undefined }),
        cdcChip(d.cdc, { size: 'xs' })))), ...(note ? [note] : []));
    }
    listEl.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    statusEl.textContent = results.length ? t('search_count', { n: results.length }) : note ? note.textContent : t('search_empty');
  }

  function choose(i) {
    const d = results[i]?.d;
    if (!d) return;
    input.value = nameOf(d);
    close();
    onOpen(d.iso);
  }

  // the place index loads on first use; the query re-runs when it arrives, and a failed file is fetched again while a
  // query is shown (#47)
  const warm = followPlaces(() => {
    if (!input.value.trim() || (listEl.hidden && document.activeElement !== input)) return;
    const keep = active;
    update();
    if (keep >= 0 && results.length) setActive(Math.min(keep, results.length - 1));
  }, () => !!input.value.trim());
  input.addEventListener('focus', warm);
  input.addEventListener('input', () => { warm(); update(); });
  input.addEventListener('focus', () => { if (input.value.trim()) update(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (listEl.hidden) update();
      if (results.length) setActive((active + 1) % results.length);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (results.length) setActive(active <= 0 ? results.length - 1 : active - 1);
    } else if (ev.key === 'Enter') {
      if (!input.value.trim()) return;
      ev.preventDefault();
      if (!results.length) update();
      choose(active >= 0 ? active : 0);
    } else if (ev.key === 'Escape') {
      if (!listEl.hidden) { ev.preventDefault(); close(); } else input.value = '';
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  // pointerdown keeps focus in the input; click picks
  listEl.addEventListener('pointerdown', (ev) => { if (ev.target.closest('[role="option"]')) ev.preventDefault(); });
  listEl.addEventListener('click', (ev) => {
    const li = ev.target.closest('[role="option"]');
    if (li) choose(+li.dataset.i);
  });

  return {
    setModel(m) { model = m; },
    refresh() { if (!listEl.hidden) update(); },
  };
}
