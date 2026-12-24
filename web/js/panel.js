// Country detail panel: advisories, MOFA/MAC travel warning, AI overview (typewriter), epidemic timeline.
import {
  state, emit, levelOf, alertsOf, routesTo, groupAlerts, warningOf, warnLevel, warnPartial, warnMac, warnGone, mofaMode, levelsKnown, CDC_LEVELS_URL,
  levelsState, levelsTime, noneKey, levelsFilterable,
} from './state.js';
import {
  t, isEn, countryName, countryAltName, diseaseName, levelFull, levelShort, levelInstruction,
  badge, fmtDay, fmtAge, fmtNum, pick, wLevelShort, wLevelFull, wbadge,
} from './i18n.js';
import {
  esc, clean, reducedMotion, fxFrame, safeUrl, levelNum, $, storageGet, storageSet, todayTaipei, textScale,
} from './util.js';
import { toast } from './toast.js';
import { cdcStampHtml, mdhm } from './source-stamp.js';
import { qrSvg } from './qr.js';
import { flagParam } from './params.js';
import { consumeBack, panelEntryId, markDeadPanel } from './backstack.js';

const BOCA_OFFICIAL = 'https://www.boca.gov.tw/sp-trwa-list-1.html'; // MOFA travel warning list
const MAC_OFFICIAL = 'https://www.mac.gov.tw/';
const PAGE = 20;
// Epidemic timeline range in months (the data covers two years). Default 6; per-screen choice in localStorage;
// ?months=3|6|12|24 overrides it for a kiosk without being stored.
const RANGES = [3, 6, 12, 24];
const RANGE_KEY = 'safetravel.timelineMonths';
function initialRange() {
  const q = Number(new URLSearchParams(location.search).get('months'));
  if (RANGES.includes(q)) return q;
  const v = Number(storageGet(RANGE_KEY));
  return RANGES.includes(v) ? v : 6;
}
const GROUPS_SHOWN = 5; // advisory groups visible before "show all"
const AREA_CHIPS = 6; // area chips visible per group before "+N"

export function createPanel({ root, map }) {
  const body = $('.panel-body', root);
  const head = $('.panel-head', root);
  let iso = null;
  let shown = PAGE;
  let months = initialRange();
  let typer = null;
  let lastFocus = null;
  let hideTimer = 0;
  let showAllGroups = false;
  const expandedAreas = new Set();

  // ---- lazy full texts: data/<details_dir><ISO>.json = { "<item id>": { zh, en } } ----
  const details = new Map(); // iso -> { status: 'loading'|'ready'|'error', data, ctrl }
  let detailsErrorShown = false;

  function loadDetails(code) {
    if (details.has(code)) return;
    const items = state.byCountry.get(code) || [];
    if (!items.some((it) => it.has_full)) return;
    const dir = state.data.epidemics?.details_dir || 'epidemics/';
    const entry = { status: 'loading', data: null, ctrl: new AbortController() };
    details.set(code, entry);
    fetch(`data/${dir}${encodeURIComponent(code)}.json`, { cache: 'no-cache', signal: entry.ctrl.signal })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((data) => { entry.status = 'ready'; entry.data = data || {}; })
      .catch((err) => {
        if (err?.name === 'AbortError') { details.delete(code); return; } // panel moved on; retry next time
        entry.status = 'error';
        if (!detailsErrorShown) { detailsErrorShown = true; toast(t('error_load', { file: `${dir}${code}.json` })); }
      })
      .finally(() => { if (code === iso) fillDetails(); });
  }

  // ---- lazy BOCA warning texts: data/warnings-text.json = { "<content id>": "full text" } (~370 KB) ----
  let wtext = { status: 'idle', data: null };
  function loadWarnText() {
    if (wtext.status !== 'idle') return;
    wtext = { status: 'loading', data: null };
    fetch('data/warnings-text.json', { cache: 'no-cache' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((data) => { wtext = { status: 'ready', data: data || {} }; })
      .catch(() => {
        wtext = { status: 'error', data: null };
        toast(t('error_load', { file: 'warnings-text.json' }));
      })
      .finally(fillWarnText);
  }
  function warnTextHtml(id) {
    if (wtext.status === 'loading' || wtext.status === 'idle') return `<span class="tl-loading mono">${esc(t('panel_full_loading'))}</span>`;
    const txt = wtext.data?.[id];
    if (!txt) return `<p class="empty">—</p>`;
    // paragraphs are newline-separated; render them as separate blocks
    return `${isEn() ? `<p class="wl-zh-note">${esc(t('panel_wl_zh_only'))}</p>` : ''}<div class="wl-text" lang="zh-Hant">${String(txt).split(/\n+/).filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('')}</div>`;
  }
  function fillWarnText() {
    body.querySelectorAll('details.wl-full[open] .wl-full-body[data-id]').forEach((el) => {
      el.innerHTML = warnTextHtml(el.dataset.id);
    });
  }
  // <details> toggle does not bubble: listen in the capture phase
  body.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('wl-full') || !d.open) return;
    if (wtext.status === 'idle') loadWarnText();
    else fillWarnText();
  }, true);

  /** Abort an in-flight full-text fetch when the panel switches to another country. */
  function abortOtherDetails(code) {
    for (const [k, e] of details) if (k !== code && e.status === 'loading') e.ctrl.abort();
  }

  function fullHtml(it) {
    const e = details.get(iso);
    if (!e || e.status === 'loading') return `<span class="tl-loading mono">${esc(t('panel_full_loading'))}</span>`;
    const d = e.status === 'ready' ? e.data[it.id] : null;
    if (!d) return ''; // failed or missing: keep the summary only
    const zh = clean(d.zh);
    const en = clean(d.en);
    const text = isEn() ? en || zh : zh || en;
    if (!text || text === pick(it, 'summary').text) return '';
    const zhOnly = isEn() && (!en || en === zh);
    return `<details><summary>${esc(t('panel_full_text'))}</summary><p${zhOnly ? ' lang="zh-Hant"' : ''}>${esc(text)}</p></details>`;
  }

  function fillDetails() {
    const byId = new Map((state.byCountry.get(iso) || []).map((it) => [it.id, it]));
    body.querySelectorAll('.tl-full[data-id]').forEach((el) => {
      const it = byId.get(el.dataset.id);
      el.innerHTML = it ? fullHtml(it) : '';
    });
  }

  // Delegated handlers survive re-renders (language switch, digests arriving).
  body.addEventListener('click', (ev) => {
    const more = ev.target.closest('.area-more');
    if (more) {
      expandedAreas.add(+more.dataset.group);
      const ul = more.closest('.area-chips');
      ul.classList.add('is-open');
      more.parentElement.remove();
      return;
    }
    const all = ev.target.closest('.show-all-groups');
    if (all) {
      showAllGroups = true;
      body.querySelectorAll('.adv.is-extra').forEach((li) => li.classList.remove('is-extra'));
      all.remove();
    }
  });

  $('.panel-close', root).addEventListener('click', () => close());
  // Any hands-on use of the panel holds the spotlight auto-tour for a while.
  const touched = () => emit('user:interact');
  ['pointerdown', 'keydown'].forEach((type) => root.addEventListener(type, touched));
  ['wheel', 'touchstart'].forEach((type) => root.addEventListener(type, touched, { passive: true }));

  function aiChip(ov) {
    if (!ov) return '';
    // #55: the AI overview no longer matches the CDC notices; the text says so and the notices are listed below
    // #53: held for a person's review (its figures do not match the notices) is not "being updated"
    if (ov.pending === true && ov.held === true) return `<span class="chip chip-pending" data-testid="ov-held-chip">${esc(t('ov_held_chip'))}</span>`;
    if (ov.pending === true) return `<span class="chip chip-pending" data-testid="ov-pending-chip">${esc(t('ov_pending_chip'))}</span>`;
    const meta = state.data.meta;
    const ai = ov.ai === true || (ov.ai !== false && (meta?.counts?.ai_translated ?? 0) > 0);
    return ai
      ? `<span class="chip chip-ai"><i aria-hidden="true">✦</i>${esc(t('panel_ai_chip'))}</span>`
      : `<span class="chip chip-auto">${esc(t('panel_auto_chip'))}</span>`;
  }

  /** The other official rating (never merged with the one at the top): the head's badge and kicker already show the
   *  active one, so this line is the MOFA/MAC travel warning in health mode and the CDC level in travel-warning mode. */
  function renderRates() {
    if (!state.data.warnings) return '';
    const lvl = levelNum(levelOf(iso));
    const mac = warnMac(iso);
    const wl = warnLevel(iso);
    const part = warnPartial(iso);
    const cdc = `<div class="rate"><span class="rate-src">${esc(t('panel_cdc_head'))}</span>${cdcBadge(lvl, 'badge-sm')}</div>`;
    const mofa = `<div class="rate"><span class="rate-src">${esc(t('panel_wl_head', { src: t(mac ? 'tip_mac' : 'tip_mofa') }))}</span>${warnBadge(wl, mac, 'badge-sm')}${part ? `<span class="rate-part">${esc(t('tip_wl_partial', { l: '' }))}${wbadge(part, wLevelShort(part), 'badge-xs')}</span>` : ''}</div>`;
    return `<div class="panel-rates">${mofaMode() ? cdc : mofa}</div>`;
  }

  /** Travel-warning badge; for a place WITHOUT an entry "none" only when the list's download record is trusted
   *  (state.js warnGone, #41 r8): an older download reads "none (unconfirmed)", anything else "cannot be determined". */
  const warnBadge = (wl, mac, cls) => {
    const gone = warnGone(iso);
    if (gone?.absence === 'unknown') return `<span class="badge lvl-unknown ${esc(cls)}" data-testid="panel-wl-unknown">${esc(t('wl_short_unknown'))}</span>`;
    return wbadge(wl, gone?.absence === 'dated' ? t('wl_short_0_unsure') : wLevelShort(wl, mac), cls);
  };
  /** A "none" sentence for this place (#41 r5): plain only when the levels are trusted (state.js levelsState 'ok'),
   *  else dated / "cannot be confirmed" (state.js noneKey, the same wording as m.html). */
  const noneSentence = (plainKey) => {
    if (levelsState() === 'ok') return t(plainKey);
    const k = noneKey('m_no_advisory');
    const { at } = levelsTime();
    return t(k, { time: Number.isFinite(at) ? mdhm(new Date(at).toISOString()) : t('m_time_unknown') });
  };
  /** CDC level badge; "level unknown" (never "none") while alerts.json is missing or incomplete (#41); a level 0 from
   *  data that is not trusted reads "no notice (to be confirmed)" (#41 r5). */
  const cdcBadge = (lvl, cls) => (levelsKnown() ? badge(lvl, lvl ? levelShort(lvl) : t(levelsState() === 'ok' ? 'level_short_0' : levelsFilterable() ? 'm_no_level_unsure' : 'm_level_unknown'), cls) // #41 r6
    : `<span class="badge lvl-unknown ${esc(cls)}" data-testid="panel-level-unknown">${esc(t('m_level_unknown'))}</span>`);
  const levelsFailedNote = (cls) => `<p class="${esc(cls)} levels-failed" role="status" data-testid="panel-levels-failed">${esc(t('m_levels_failed'))} <a href="${
    esc(CDC_LEVELS_URL)}" target="_blank" rel="noopener noreferrer">${esc(t('m_cdc_official'))} ↗</a></p>`;

  function renderHead() {
    const lvl = levelNum(levelOf(iso));
    const mofa = mofaMode();
    const mac = warnMac(iso);
    const wl = warnLevel(iso);
    head.className = mofa ? `panel-head wl-${wl}` : `panel-head lvl-${lvl}`;
    const big = mofa
      ? warnBadge(wl, mac, 'badge-lg')
      : cdcBadge(lvl, 'badge-lg');
    let instr = '';
    if (!mofa && !levelsKnown()) instr = levelsFailedNote('panel-instr');
    else if (mofa && wl) instr = `<p class="panel-instr wl-text-${wl}">${esc(wLevelFull(wl, mac))}</p>`;
    else if (!mofa && lvl) instr = `<p class="panel-instr lvl-text-${lvl}">${esc(levelInstruction(lvl))}</p>`; // the badge above names the level
    head.innerHTML = `
      <div class="panel-kicker"><span class="mono">ISO ${esc(iso)}</span><span class="sep">//</span><span>${esc(mofa ? t(mac ? 'wl_legend_title_mac' : 'wl_legend_title') : t('panel_max_level'))}</span></div>
      <div class="panel-title-row">
        ${big}
        <div class="panel-names">
          <h2 id="panel-title" tabindex="-1">${esc(countryName(iso))}</h2>
          <p class="panel-alt">${esc(countryAltName(iso))}</p>
        </div>
      </div>
      ${instr}
      ${renderRates()}
      ${renderJump()}`;
    spy();
  }

  // ---- section bar: one chip per section below (same order and letters), with its count; a tap scrolls there ----
  let sections = []; // [{ key, idx }] in render order
  function jumpChip({ key, idx }) {
    let label;
    let n = null;
    let title = '';
    if (key === 'adv') { label = t('panel_jump_adv'); n = levelsKnown() ? groupAlerts(iso).length : '?'; }
    else if (key === 'wl') label = t(warnMac(iso) ? 'panel_jump_mac' : 'panel_jump_mofa');
    else if (key === 'ai') label = t('panel_jump_ai');
    else if (key === 'wx') label = t('panel_jump_wx');
    else if (key === 'fl') { label = t('panel_jump_fl'); n = inbound(); title = t('panel_fl_count', { n }); }
    else {
      label = t('panel_jump_tl');
      n = state.epidemicsStatus === 'ready' ? timelineItems().length : state.epidemicsStatus === 'loading' ? '…' : null;
      title = t('panel_sec_timeline_range', { m: months });
    }
    const num = n == null ? '' : `<b class="mono">${esc(typeof n === 'number' ? fmtNum(n) : n)}</b>`;
    return `<button type="button" class="pj pj-${key}" data-jump="${idx}" aria-controls="psec-${idx.toLowerCase()}"${title ? ` title="${esc(title)}"` : ''}>${key === 'fl' ? '<i aria-hidden="true">✈</i>' : ''}${esc(label)}${num}</button>`;
  }
  function renderJump() {
    return sections.length ? `<nav class="panel-jump" aria-label="${esc(t('panel_jump_label'))}" data-testid="panel-jump">${sections.map(jumpChip).join('')}</nav>` : '';
  }
  const secEl = (idx) => body.querySelector(`.psec[aria-labelledby="psec-${idx.toLowerCase()}"]`);
  function jumpTo(idx) {
    const sec = secEl(idx);
    if (!sec) return;
    const top = sec.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 2;
    body.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? 'auto' : 'smooth' });
    const h = sec.querySelector('h3');
    if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
    current = idx; // mark it now; the scroll-spy agrees once the smooth scroll lands
    markJump();
  }
  // scroll-spy: the chip of the section at the top of the panel body is marked as current
  let current = null;
  let spyQueued = false;
  function spy() {
    if (!iso || !sections.length) return;
    const top = body.getBoundingClientRect().top + 24;
    let at = sections[0].idx;
    for (const { idx } of sections) {
      const el = secEl(idx);
      if (el && el.getBoundingClientRect().top <= top) at = idx;
    }
    if (body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2) at = sections.at(-1).idx; // short last section
    current = at;
    markJump();
  }
  function markJump() {
    const nav = $('.panel-jump', head);
    if (!nav) return;
    nav.querySelectorAll('.pj').forEach((b) => {
      const on = b.dataset.jump === current;
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
      if (on && nav.scrollWidth > nav.clientWidth) { // keep the marked chip visible in a bar that scrolls sideways
        const l = b.offsetLeft - nav.offsetLeft;
        if (l < nav.scrollLeft || l + b.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = l - 12;
      }
    });
  }
  body.addEventListener('scroll', () => {
    if (spyQueued) return;
    spyQueued = true;
    fxFrame(() => { spyQueued = false; spy(); });
  }, { passive: true });
  head.addEventListener('click', (ev) => {
    const b = ev.target.closest('.pj[data-jump]');
    if (b) jumpTo(b.dataset.jump);
  });

  // ---- for travellers: the essentials in plain words before the details, and a QR code to take them along ----
  /** Absolute address of a destination's trip check (vaccines, medicine, clinics) on the public site. */
  function tripUrl(code) {
    const here = new URL('.', location.href);
    let base = here;
    try { base = new URL(document.querySelector('meta[name="safetravel-public-url"]')?.content || '.', here); } catch (e) { /* keep this site */ }
    const u = new URL('trip.html', /^https?:$/.test(base.protocol) ? base : here);
    if (isEn()) u.searchParams.set('lang', 'en');
    u.hash = code;
    return u.href;
  }
  const noStop = (s) => clean(s).replace(/[。.．]+$/, '');
  function renderBrief() {
    if (iso === 'TW') return '';
    const lvl = levelNum(levelOf(iso));
    const names = [...new Set(groupAlerts(iso).map((g) => diseaseName(g.disease)).filter(Boolean))];
    const health = !levelsKnown() ? t('panel_brief_health_unknown') : lvl && names.length
      ? t('panel_brief_health', {
        level: levelShort(lvl), full: noStop(levelFull(lvl)), instr: noStop(levelInstruction(lvl)), diseases: names.slice(0, 3).join(isEn() ? ', ' : '、'), n: names.length,
      })
      : noneSentence('panel_brief_health_none');
    let safety = '';
    if (state.data.warnings) {
      const mac = warnMac(iso);
      const src = t(mac ? 'tip_mac' : 'tip_mofa');
      const gone = warnGone(iso);
      const wl = warnLevel(iso);
      const part = warnPartial(iso);
      const partText = part ? t('panel_brief_part', { level: wLevelShort(part, mac) }) : '';
      safety = wl ? t('panel_brief_safety', { src, level: noStop(wLevelFull(wl, mac)), part: partText })
        : part ? t('panel_brief_safety_part', { src, level: wLevelShort(part, mac) })
          : gone?.absence === 'unknown' ? t('panel_brief_safety_unknown', { src })
            : gone?.absence === 'dated' ? t('panel_brief_safety_dated', { src, time: mdhm(new Date(gone.at).toISOString()) })
              : t('panel_brief_safety_none', { src });
    }
    const name = countryName(iso);
    // each line is typed out like the AI overview; the full text sits invisibly underneath so nothing moves
    const row = (key, text, extra = '') => `<li><b>${esc(t(key))}</b><span class="pb-cell"><span class="pb-t"><span class="tw-ghost" aria-hidden="true">${esc(text)}</span><span class="pb-tw" data-full="${esc(text)}"></span></span>${extra}</span></li>`;
    return `
      <section class="panel-brief" data-testid="panel-brief" aria-label="${esc(t('panel_brief_title'))}">
        <div class="pb-main">
          <h3 class="pb-title">${esc(t('panel_brief_title'))}</h3>
          <ul class="pb-list">
            ${row('panel_brief_k_health', health)}
            ${safety ? row('panel_brief_k_safety', safety) : ''}
            ${row('panel_brief_k_prep', t('panel_brief_prep'), `<a class="pb-link" href="trip.html#${esc(iso)}" data-testid="panel-trip-link">${esc(t('panel_brief_link'))}<span aria-hidden="true"> →</span></a>`)}
          </ul>
        </div>
        ${qrOn ? `<figure class="pb-qr" data-qr="${esc(tripUrl(iso))}" data-testid="panel-qr">
          <span class="pb-qr-img" role="img" aria-label="${esc(t('panel_brief_qr_label', { name }))}"></span>
          <figcaption>${esc(t('panel_brief_qr'))}</figcaption>
        </figure>` : ''}
      </section>`;
  }
  // The lines type themselves once per country and language; a re-render (data arriving, layer switch) carries on
  // from where the text was instead of starting again.
  const briefType = { key: '', pos: 0, timer: null };
  function typeBrief() {
    if (briefType.timer) { clearInterval(briefType.timer); briefType.timer = null; }
    const box = $('.panel-brief', body);
    if (!box) return;
    const spans = [...box.querySelectorAll('.pb-tw')];
    const texts = spans.map((el) => Array.from(el.dataset.full || ''));
    const total = texts.reduce((n, x) => n + x.length, 0);
    const key = `${iso}|${isEn() ? 'en' : 'zh'}|${spans.map((el) => el.dataset.full).join('|')}`;
    if (key !== briefType.key) { briefType.key = key; briefType.pos = 0; box.classList.add('is-new'); } // fades in once
    const paint = () => {
      let left = briefType.pos;
      spans.forEach((el, i) => {
        const n = Math.min(texts[i].length, Math.max(0, left));
        el.textContent = texts[i].slice(0, n).join('');
        el.classList.toggle('is-typing', left > 0 && left < texts[i].length);
        left -= texts[i].length;
      });
      box.classList.toggle('is-typed', briefType.pos >= total);
    };
    if (reducedMotion()) briefType.pos = total;
    paint();
    if (briefType.pos >= total) return;
    const perTick = Math.max(1, Math.ceil(total / 90));
    briefType.timer = setInterval(() => {
      briefType.pos = Math.min(total, briefType.pos + perTick);
      paint();
      if (briefType.pos >= total) { clearInterval(briefType.timer); briefType.timer = null; }
    }, 22);
  }

  const qrOn = flagParam('qr') === true; // the QR code is off by default: ?qr=1 shows it (kiosk address)
  const qrCache = new Map(); // address → <svg>
  const qrWide = window.matchMedia('(min-width: 761px)'); // on a phone the reader is already holding the phone
  async function fillQr() {
    const fig = $('.pb-qr', body);
    if (!fig || !qrWide.matches) return;
    const url = fig.dataset.qr;
    try {
      let svg = qrCache.get(url);
      if (!svg) {
        svg = await qrSvg(url);
        if (qrCache.size >= 40) qrCache.delete(qrCache.keys().next().value);
        qrCache.set(url, svg);
      }
      const now = $('.pb-qr', body); // the panel may have moved on while the generator loaded
      if (!now || now.dataset.qr !== url) return;
      $('.pb-qr-img', now).replaceChildren(svg.cloneNode(true));
      now.classList.add('is-ready');
    } catch (e) {
      fig.classList.add('is-failed'); // no code: the link beside it still opens the page
    }
  }
  qrWide.addEventListener('change', () => { if (iso) fillQr(); });

  // ---- direct flights with Taoyuan today (data/flights.json, TDX FIDS) ----
  const inbound = () => routesTo(iso).reduce((sum, r) => sum + (r.arrivals || 0), 0);
  let showOnBoard = null; // (iso) => void, set by the map page when the arrivals board is available
  function renderFlights(idx) {
    const routes = routesTo(iso).slice().sort((a, b) => (b.arrivals + b.departures) - (a.arrivals + a.departures));
    const f = state.data.flights;
    const stale = f?.date && f.date !== todayTaipei().toISOString().slice(0, 10);
    const rows = routes.map((r) => {
      const city = clean(isEn() ? r.city_en || r.city_zh : r.city_zh || r.city_en);
      const air = (r.airlines || []).slice(0, 8).map((a) => `<span class="fl-air mono">${esc(a)}</span>`).join('');
      return `
          <li class="fl-row">
            <div class="fl-city"><b>${esc(city)}</b><span class="mono">${esc(r.iata)}</span></div>
            <div class="fl-n mono"><span title="${esc(t('panel_fl_in_title'))}">${esc(t('panel_fl_in', { n: fmtNum(r.arrivals || 0) }))}</span><span title="${esc(t('panel_fl_out_title'))}">${esc(t('panel_fl_out', { n: fmtNum(r.departures || 0) }))}</span></div>
            ${air ? `<div class="fl-airs">${air}</div>` : ''}
          </li>`;
    }).join('');
    return `
      <section class="psec psec-fl" aria-labelledby="psec-${idx.toLowerCase()}" data-testid="panel-flights">
        ${secHead(idx, 'panel_sec_flights', `<span class="count mono">${esc(t('panel_fl_count', { n: inbound() }))}</span>`)}
        <p class="fl-note">${esc(t('panel_fl_note', { date: f?.date ? fmtDay(f.date, 'short') : '—' }))}${stale ? ` <span class="warn">${esc(t('flights_stale'))}</span>` : ''}</p>
        <ul class="fl-list">${rows}</ul>
        ${showOnBoard ? `<button type="button" class="btn fl-board" data-testid="panel-flights-board">${esc(t('panel_fl_board', { name: countryName(iso) }))}</button>` : ''}
      </section>`;
  }
  body.addEventListener('click', (ev) => {
    if (ev.target.closest('.fl-board') && iso && showOnBoard) {
      const code = iso;
      if (window.innerWidth < 760) close(); // phones: the board and the sheet cannot share the screen
      showOnBoard(code);
    }
  });

  function areaLabel(r) {
    // #62: an area Taiwan CDC lists only by its code (shown next to the label) is "unnamed area", never nationwide
    return clean(isEn() ? r.area_en || r.area_zh : r.area_zh || r.area_en) || t('area_unnamed');
  }

  function areaChip(r, extra = false) {
    return `<li class="area-chip${extra ? ' is-extra' : ''}">${esc(areaLabel(r))}${r.iso_sub ? `<span class="mono">${esc(r.iso_sub)}</span>` : ''}</li>`;
  }

  /** #62: where a worldwide notice comes from (Taiwan CDC's website lists it as 全球); for a place CDC's
   *  country-by-country list leaves out, say so — the source of the row, not a doubt about it. */
  function advSource(g) {
    if (!g.rows.some((r) => r.global === true)) return '';
    const unlisted = g.rows.some((r) => r.unlisted === true);
    return `<p class="adv-src" data-testid="adv-src${unlisted ? '-unlisted' : ''}">${esc(t(unlisted ? 'adv_src_unlisted' : 'adv_src_global'))} <a href="${
      esc(CDC_LEVELS_URL)}" target="_blank" rel="noopener noreferrer">${esc(t('adv_src_link'))} ↗</a></p>`;
  }

  function renderGroup(g, gi) {
    const single = g.rows.length === 1;
    const lone = single && g.areas.length === 1 ? g.areas[0] : null; // one sub-national row: inline, as before
    const showChips = !single && g.areas.length > 0;
    let chips = '';
    if (showChips) {
      const open = expandedAreas.has(gi);
      const list = [];
      if (g.national) list.push(`<li class="area-chip area-whole">${esc(t('panel_area_whole'))}</li>`);
      g.areas.forEach((r, i) => list.push(areaChip(r, i >= AREA_CHIPS)));
      const rest = g.areas.length - AREA_CHIPS;
      if (rest > 0 && !open) {
        list.push(`<li class="area-more-li"><button type="button" class="area-more" data-group="${gi}" title="${esc(t('panel_areas_more_label', { n: rest }))}">${esc(t('panel_areas_more', { n: rest }))}<span class="sr-only"> — ${esc(t('panel_areas_more_label', { n: rest }))}</span></button></li>`);
      }
      chips = `<ul class="area-chips${open ? ' is-open' : ''}">${list.join('')}</ul>`;
    }
    return `
        <li class="adv lvl-${levelNum(g.level)}${gi >= GROUPS_SHOWN && !showAllGroups ? ' is-extra' : ''}">
          <div class="adv-disease">${levelNum(g.level) === 1 ? `<span class="adv-l1" title="${esc(levelShort(1))}"><i class="dot lvl-1"></i><span class="sr-only">${esc(levelShort(1))}</span></span>` : badge(g.level, undefined, 'badge-sm')}${esc(diseaseName(g.disease))}${lone ? `<span class="adv-area">${esc(areaLabel(lone))}${lone.iso_sub ? ` <span class="mono">${esc(lone.iso_sub)}</span>` : ''}</span>` : ''}${showChips ? `<span class="adv-count mono">${esc(t('panel_areas', { n: g.areas.length }))}</span>` : ''}</div>
          <div class="adv-foot"><span class="adv-meta">${esc(t('panel_effective'))} <time class="mono" datetime="${esc(g.effective)}">${esc(fmtDay(g.effective, 'short'))}</time><span class="adv-age"> · ${esc(fmtAge(g.effective))}</span></span>${
            // the head already gives the advice of the country's own level
            !mofaMode() && levelNum(g.level) === levelNum(levelOf(iso)) ? '' : `<span class="adv-instr">${esc(levelInstruction(g.level))}</span>`}</div>
          ${advSource(g)}
          ${chips}
        </li>`;
  }

  const secHead = (idx, key, extra = '') => `<h3 id="psec-${idx.toLowerCase()}"><span class="psec-idx mono">${idx}</span>${esc(t(key))}${extra}</h3>`;

  function renderAdvisories(idx) {
    const list = alertsOf(iso);
    const groups = groupAlerts(iso);
    const items = groups.map(renderGroup).join('');
    const hidden = showAllGroups ? 0 : Math.max(0, groups.length - GROUPS_SHOWN);
    return `
      <section class="psec" aria-labelledby="psec-${idx.toLowerCase()}">
        ${secHead(idx, 'panel_sec_advisories', levelsKnown() ? `<span class="count mono">${fmtNum(groups.length)}</span>` : '')}
        ${cdcStampHtml(state.data.meta, { cls: 'cdc-stamp empty', always: false, alerts: state.data.alerts }) /* #56: reused CDC snapshot */}
        ${!levelsKnown() ? levelsFailedNote('empty') : list.length ? `<ol class="adv-list">${items}</ol>` : `<p class="empty" data-testid="panel-no-advisory">${esc(noneSentence('panel_no_advisory'))}</p>`}
        ${hidden ? `<button type="button" class="btn show-all-groups">${esc(t('panel_show_all', { n: groups.length }))}</button>` : ''}
      </section>`;
  }

  /** BOCA summary in the UI language: English translation when there is one, else the Chinese original. */
  function wlSum(zh, en) {
    const e = clean(en);
    if (isEn() && e) return `<p class="wl-sum">${esc(e)}</p>`;
    return zh ? `<p class="wl-sum" lang="zh-Hant">${esc(clean(zh))}</p>` : '';
  }

  function wlArea(a) {
    const name = clean(isEn() ? a.area_en || a.area_zh : a.area_zh);
    const href = safeUrl(a.url, ['www.boca.gov.tw']);
    return `
          <li class="wl-area wl-${[1, 2, 3, 4].includes(+a.level) ? +a.level : 0}">
            <div class="adv-top">${wbadge(a.level, wLevelShort(a.level))}${a.date ? `<time class="adv-age mono" datetime="${esc(a.date)}">${esc(fmtDay(a.date, 'short'))}</time>` : ''}</div>
            <div class="wl-area-name"${isEn() && !a.area_en ? ' lang="zh-Hant"' : ''}>${esc(name)}</div>
            ${wlSum(a.summary_zh, a.summary_en)}
            ${a.id ? `<details class="wl-full"><summary>${esc(t('panel_full_text'))}</summary><div class="wl-full-body" data-id="${esc(a.id)}"></div></details>` : ''}
            ${href ? `<a class="tl-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(t('panel_wl_source'))} ↗</a>` : ''}
          </li>`;
  }

  function renderWarning(idx) {
    const w = warningOf(iso);
    const mac = warnMac(iso);
    const key = mac ? 'panel_sec_warning_mac' : 'panel_sec_warning';
    if (!w) {
      // "no warning issued" only when warnings.json's own download record is trusted; an older successful download
      // dates it, anything else cannot be determined; CN / HK / MO without their MAC entry: unknown, under MAC's
      // name and link (state.js warnGone = util.js mofaAbsence, the rule of m.html and trip.html, #41 r8)
      const gone = warnGone(iso);
      const official = `<a class="tl-link" href="${esc(mac ? MAC_OFFICIAL : BOCA_OFFICIAL)}" target="_blank" rel="noopener noreferrer">${esc(t(mac ? 'm_mac_link' : 'm_mofa_link'))} ↗</a>`;
      const body = gone?.absence === 'unknown'
        ? `<p class="empty levels-failed" role="status" data-testid="${gone.why === 'mac' ? 'panel-wl-mac-missing' : 'panel-wl-none-unknown'}">${esc(t(gone.why === 'mac' ? 'm_wl_none_mac' : gone.why === 'future' ? 'm_wl_none_future' : 'm_wl_none_unknown'))}</p>${official}`
        : gone?.absence === 'dated'
          ? `<p class="empty levels-failed" role="status" data-testid="panel-wl-none-dated">${esc(t('m_wl_none_dated', { time: mdhm(new Date(gone.at).toISOString()) }))}</p>${official}`
          : `<p class="empty" data-testid="panel-wl-none">${esc(t('panel_wl_none'))}</p>`;
      return `
      <section class="psec psec-wl" aria-labelledby="psec-${idx.toLowerCase()}">
        ${secHead(idx, key)}
        ${body}
        <p class="wl-note">${esc(t(mac ? 'panel_wl_note_mac' : 'panel_wl_note'))}</p>
      </section>`;
    }
    const wl = warnLevel(iso);
    const national = w.level != null;
    const href = mac ? safeUrl(w.url, ['www.mac.gov.tw']) : safeUrl(w.url, ['www.boca.gov.tw']);
    const areas = w.areas || [];
    const main = national ? `
        <div class="wl-main wl-${wl}">
          <div class="adv-top">${wbadge(wl, wLevelFull(wl, mac))}${w.date ? `<span class="adv-meta">${esc(t(mac ? 'panel_wl_since' : 'panel_wl_updated', { date: fmtDay(w.date, 'short') }))}${mac ? '' : ` <time class="mono" datetime="${esc(w.date)}">${esc(fmtDay(w.date, 'short'))}</time>`}</span>` : ''}</div>
          ${wlSum(w.summary_zh, w.summary_en)}
          ${!mac && w.id ? `<details class="wl-full"><summary>${esc(t('panel_full_text'))}</summary><div class="wl-full-body" data-id="${esc(w.id)}"></div></details>` : ''}
          ${href ? `<a class="tl-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(t(mac ? 'panel_wl_source_mac' : 'panel_wl_source'))} ↗</a>` : ''}
          ${mac && w.confirmed ? `<p class="wl-confirmed mono">${esc(t('panel_wl_confirmed', { date: fmtDay(w.confirmed, 'short') }))}</p>` : ''}
        </div>` : `<p class="empty">${esc(t('panel_wl_only_areas'))}</p>`;
    return `
      <section class="psec psec-wl" aria-labelledby="psec-${idx.toLowerCase()}">
        ${secHead(idx, key, areas.length ? `<span class="count mono">${esc(t('panel_wl_areas', { n: areas.length }))}</span>` : '')}
        ${main}
        ${areas.length ? `<ol class="wl-areas">${areas.map(wlArea).join('')}</ol>` : ''}
        ${isEn() && !mac ? `<p class="wl-note">${esc(t('panel_wl_tr_note'))}</p>` : ''}
        <p class="wl-note">${esc(t(mac ? 'panel_wl_note_mac' : 'panel_wl_note'))}</p>
      </section>`;
  }

  function renderAI(idx) {
    let inner;
    let chip = '';
    if (state.epidemicsStatus !== 'ready') {
      inner = state.epidemicsStatus === 'error'
        ? `<p class="empty">${esc(t('panel_ai_none'))}</p>`
        : `<div class="skeleton" aria-busy="true"><span></span><span></span><span></span><em>${esc(t('panel_ai_loading'))}</em></div>`;
    } else {
      const ov = state.data.epidemics?.overviews?.[iso];
      if (ov && (ov.zh || ov.en)) {
        chip = aiChip(ov);
        // the full text sits invisibly under the typed one, so the paragraph has its final height from the start
        // and the sections below do not move while it types (a jump from the section bar stays put)
        const full = clean(isEn() ? ov.en || ov.zh : ov.zh || ov.en);
        inner = `<p class="ai-text"><span class="tw-ghost" aria-hidden="true">${esc(full)}<span class="caret-ghost"></span></span><span class="tw-live"><span class="tw" data-full=""></span><span class="caret" aria-hidden="true"></span></span></p>
          ${ov.updated ? `<p class="ai-meta">${esc(t('panel_ai_meta', { date: fmtDay(ov.updated, 'short'), n: fmtNum(ov.items ?? 0) }))}</p>` : ''}`;
      } else {
        inner = `<p class="empty">${esc(t('panel_ai_none'))}</p>`;
      }
    }
    return `
      <section class="psec psec-ai" aria-labelledby="psec-${idx.toLowerCase()}">
        ${secHead(idx, 'panel_sec_ai', chip)}
        ${inner}
      </section>`;
  }

  /** All digests of the country (two years, newest first). */
  function allItems() {
    return state.byCountry.get(iso) || [];
  }
  /** The digests inside the chosen range. */
  function timelineItems() {
    const all = allItems();
    if (months >= 24) return all;
    const from = todayTaipei();
    from.setUTCMonth(from.getUTCMonth() - months);
    const cut = from.toISOString().slice(0, 10);
    return all.filter((it) => String(it.date || '') >= cut);
  }

  function renderTimelineList(from, to) {
    return timelineItems().slice(from, to).map((it) => {
      const head = pick(it, 'headline');
      const sum = pick(it, 'summary');
      const dis = isEn() ? clean(it.disease_en || it.disease_zh) : clean(it.disease_zh).replace(/,\s*/g, '、');
      const href = safeUrl(it.url); // only https *.cdc.gov.tw; anything else renders no link
      const zhOnly = isEn() && (head.fallback || sum.fallback);
      // #53: English UI says whether a digest is an AI translation or (not translated yet, or held back by the
      // fact check) CDC's Chinese original, and links the original
      const trTag = !isEn() ? '' : !it.ai || zhOnly
        ? `<span class="tag tag-muted" data-testid="tr-pending">${esc(t('tr_pending_tag'))}</span>`
        : `<span class="tag tag-muted" data-testid="tr-ai">${esc(t('tr_ai_tag'))}</span>`;
      return `
        <li class="tl-item">
          <time class="tl-date mono" datetime="${esc(it.date)}">${esc(fmtDay(it.date, 'short'))}</time>
          <div class="tl-body">
            <div class="tl-tags">${dis ? `<span class="tag">${esc(dis)}</span>` : ''}${trTag}</div>
            <h4${isEn() && head.fallback ? ' lang="zh-Hant"' : ''}>${esc(head.text)}</h4>
            ${sum.text ? `<p class="tl-sum"${isEn() && sum.fallback ? ' lang="zh-Hant"' : ''}>${esc(sum.text)}</p>` : ''}
            ${it.has_full ? `<div class="tl-full" data-id="${esc(it.id)}">${fullHtml(it)}</div>` : ''}
            ${href ? `<a class="tl-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(t(isEn() ? 'tr_source_orig' : 'panel_source'))} ↗</a>` : ''}
          </div>
        </li>`;
    }).join('');
  }

  function renderTimeline(idx) {
    let inner;
    if (state.epidemicsStatus !== 'ready') {
      inner = state.epidemicsStatus === 'error'
        ? `<p class="empty">${esc(t('panel_timeline_none'))}</p>`
        : '<div class="skeleton" aria-busy="true"><span></span><span></span><span></span><span></span></div>';
    } else {
      const items = timelineItems();
      const total = allItems().length;
      inner = items.length
        ? `<ol class="timeline">${renderTimelineList(0, shown)}</ol>${items.length > shown ? `<button type="button" class="btn more-btn">${esc(t('panel_more', { n: items.length - shown }))}</button>` : ''}`
        : total
          ? `<p class="empty">${esc(t('panel_timeline_none_range', { range: t('panel_range_short', { m: months }) }))}</p><button type="button" class="btn tl-widen" data-months="24">${esc(t('panel_timeline_widen', { n: total }))}</button>`
          : `<p class="empty">${esc(t('panel_timeline_none'))}</p>`;
    }
    const n = state.epidemicsStatus === 'ready' ? timelineItems().length : null;
    const range = RANGES.map((m) => `<button type="button" class="tl-range-btn mono" data-months="${m}" aria-pressed="${m === months}">${esc(t('panel_range_opt', { m }))}</button>`).join('');
    return `
      <section class="psec psec-tl" aria-labelledby="psec-${idx.toLowerCase()}" data-idx="${idx}">
        <h3 id="psec-${idx.toLowerCase()}"><span class="psec-idx mono">${idx}</span>${esc(t('panel_sec_timeline_range', { m: months }))}${n != null ? `<span class="count mono">${esc(t('panel_timeline_count', { n }))}</span>` : ''}</h3>
        <div class="tl-range" role="group" aria-label="${esc(t('panel_range_label'))}" data-testid="timeline-range">${range}</div>
        ${inner}
      </section>`;
  }

  /** Range buttons, "show more" and "show two years" inside the (re-)rendered timeline section. */
  function bindTimeline() {
    const more = $('.more-btn', body);
    if (more) more.addEventListener('click', onMore);
    body.querySelectorAll('.psec-tl [data-months]').forEach((b) => b.addEventListener('click', () => setRange(+b.dataset.months)));
  }

  function setRange(m) {
    if (!RANGES.includes(m) || m === months) return;
    months = m;
    storageSet(RANGE_KEY, String(m));
    shown = PAGE;
    renderHead(); // the digest count follows the range
    const sec = $('.psec-tl', body);
    if (!sec) return;
    sec.outerHTML = renderTimeline(sec.dataset.idx || 'C');
    bindTimeline();
    $('.psec-tl [aria-pressed="true"]', body)?.focus({ preventScroll: true });
  }

  function startTypewriter() {
    if (typer) { clearInterval(typer); typer = null; }
    const tw = $('.tw', body);
    if (!tw) return;
    const ov = state.data.epidemics?.overviews?.[iso];
    const full = clean(isEn() ? ov?.en || ov?.zh : ov?.zh || ov?.en);
    const caret = $('.caret', body);
    if (reducedMotion()) {
      tw.textContent = full;
      caret?.classList.add('done');
      return;
    }
    const chars = Array.from(full);
    let i = 0;
    const perTick = Math.max(1, Math.ceil(chars.length / 160));
    typer = setInterval(() => {
      i = Math.min(chars.length, i + perTick);
      tw.textContent = chars.slice(0, i).join('');
      if (i >= chars.length) {
        clearInterval(typer);
        typer = null;
        caret?.classList.add('done');
      }
    }, 22);
  }

  // optional "local weather" section (weather overlay on, js/weather.js): { has(iso), html(iso) }
  let weather = null;
  function renderWeather(idx) {
    return `
      <section class="psec psec-wx" aria-labelledby="psec-${idx.toLowerCase()}" data-testid="panel-weather">
        ${secHead(idx, 'panel_sec_weather')}
        ${weather.html(iso)}
      </section>`;
  }

  function render() {
    if (!iso) return;
    if (state.epidemicsStatus === 'ready') {
      abortOtherDetails(iso);
      loadDetails(iso); // memoised per country; fills the "full text" toggles when it arrives
    }
    // the active map layer's section comes first; letters follow the order
    const secs = [['adv', renderAdvisories], ['ai', renderAI], ['tl', renderTimeline]];
    if (state.data.warnings) secs.splice(mofaMode() ? 0 : 1, 0, ['wl', renderWarning]);
    const before = (k) => secs.findIndex(([key]) => key === k);
    if (weather?.has(iso)) secs.splice(before('tl'), 0, ['wx', renderWeather]); // before the long timeline
    if (routesTo(iso).length) secs.splice(before('tl'), 0, ['fl', renderFlights]);
    sections = secs.map(([key], i) => ({ key, idx: 'ABCDEFG'[i] }));
    body.innerHTML = renderBrief() + secs.map(([, fn], i) => fn('ABCDEFG'[i])).join('');
    fillQr();
    typeBrief();
    renderHead(); // after the body: the section bar reads the sections' positions
    if (wtext.status !== 'idle') fillWarnText();
    startTypewriter();
    bindTimeline();
  }

  function onMore(ev) {
    const items = timelineItems();
    const ol = $('.timeline', body);
    ol.insertAdjacentHTML('beforeend', renderTimelineList(shown, shown + PAGE));
    shown += PAGE;
    if (shown >= items.length) ev.currentTarget.remove();
    else ev.currentTarget.textContent = t('panel_more', { n: items.length - shown });
  }

  // A country opened by hand from "no country" adds one history entry, so the browser's / phone's Back button closes
  // the panel instead of leaving the site; closing it by hand goes back over that entry (no pile-up).
  let pushed = ''; // id of the entry this panel added (backstack.js: in step with the menu / board entries, #73)
  function open(code, { fly = true, focus = true, push = false } = {}) {
    const up = String(code || '').toUpperCase();
    if (!up) return false;
    const wasClosed = !iso;
    const known = state.data.alerts?.countries?.[up] || state.data.countries?.[up] || map.has(up);
    if (!known) return false;
    const changed = up !== iso;
    iso = up;
    state.selected = up;
    if (changed) {
      shown = PAGE;
      showAllGroups = false;
      expandedAreas.clear();
    }
    clearTimeout(hideTimer);
    if (!document.activeElement || !root.contains(document.activeElement)) lastFocus = document.activeElement;
    root.hidden = false;
    requestAnimationFrame(() => root.classList.add('is-open'));
    document.body.classList.add('panel-open');
    render();
    body.scrollTop = 0;
    map.setSelected(up);
    if (fly) {
      const narrow = window.innerWidth < 760;
      map.flyTo(up, {
        pad: narrow ? { top: 140, bottom: window.innerHeight * 0.62 }
          : root.classList.contains('is-floating') ? { right: 40, top: 150, left: 40, bottom: 60 } // dragged off its dock: no side to keep clear
            : { right: Math.min(460 * textScale(), window.innerWidth * 0.46) + 24, top: 150, left: 40, bottom: 60 }, // = --panel-w, no layout read
        maxScale: 4.5,
      });
    }
    const want = `#/country/${up}`;
    if (location.hash !== want) {
      if (push && wasClosed && !location.hash) {
        pushed = panelEntryId();
        history.pushState({ stDepth: Number(history.state?.stDepth) || 0, stPanel: pushed }, '', want); // the open menu / board stay open on it
      } else history.replaceState(history.state, '', want);
    }
    if (focus) $('#panel-title', root)?.focus({ preventScroll: true });
    emit('panel:open', up);
    return true;
  }

  function close() {
    if (!iso) return;
    iso = null;
    state.selected = null;
    if (briefType.timer) { clearInterval(briefType.timer); briefType.timer = null; }
    briefType.key = ''; // the next opening types again
    if (typer) { clearInterval(typer); typer = null; }
    root.classList.remove('is-open');
    document.body.classList.remove('panel-open');
    hideTimer = setTimeout(() => { root.hidden = true; }, reducedMotion() ? 0 : 320);
    map.setSelected(null);
    if (location.hash.startsWith('#/country/')) {
      if (pushed && history.state?.stPanel === pushed) consumeBack(); // over the entry this panel added (hashchange finds it already closed)
      else {
        markDeadPanel(pushed); // its entry is under the board's: Back skips it later instead of reopening (app.js)
        history.replaceState(history.state, '', location.pathname + location.search);
      }
    }
    pushed = '';
    if (lastFocus && document.contains(lastFocus) && lastFocus !== document.body) lastFocus.focus({ preventScroll: true });
    emit('panel:close');
  }

  return {
    open,
    close,
    isOpen: () => !!iso,
    current: () => iso,
    scroller: () => body,
    refresh: () => { if (iso) render(); },
    setWeather: (provider) => { weather = provider; },
    setBoard: (fn) => { showOnBoard = fn; },
  };
}
