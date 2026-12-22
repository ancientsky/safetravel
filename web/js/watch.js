// Outbreak route watch: the direct-flight network of an outbreak city (e.g. Kinshasa, Ebola) drawn on the map on
// demand. Data: data/watch.json (pipeline/watch.py). Header button → menu card with one switch per set.
// Each set names two sources: the route list (source_*, as_of) and the outbreak itself (outbreak_*); after its
// review_by day (Asia/Taipei) the set "needs review": its network is not drawn (switch disabled, also for ?watch=
// deep links), the menu keeps the entry with the review notice and both source links (#51).
// Only a CURRENT set is ever drawn: status "confirmed" (the outbreak itself is confirmed by its source), reviewed by a
// named person (reviewed_by) on a day (reviewed_on, not in the future), and review_by not passed. Unconfirmed,
// or unreviewed sets stay in the menu, under their own heading, with the reason and sources: never on the map, in
// the legend or behind a ?watch= link. A "historical" set is the archive of an event that is over: it is never on
// by default and never remembered, but anyone may open it (menu switch or ?watch= link) to look back; the map, the
// legend and the menu then say that it is a past event, not the current situation. The standing is re-checked every minute and at Taipei midnight, so
// an open screen drops a set the day its review lapses (#51).
import { state, emit } from './state.js';
import { t, isEn, countryName, fmtNum } from './i18n.js';
import { showTip, moveTip, hideTip } from './tooltip.js';
import { esc, storageGet, storageSet, parseDay, todayTaipei, reducedMotion, lowFx, sameFxSlot } from './util.js';

const d3 = window.d3;
const KEY = 'safetravel.watch';
// route-list sources that may be linked from the menu (https only)
const SOURCE_HOSTS = ['flightconnections.com'];
// outbreak sources (the outbreak report itself) that may be linked (https only)
const OUTBREAK_HOSTS = ['who.int', 'cdc.gov.tw'];
function linkUrl(u, hosts) {
  try {
    const x = new URL(String(u || ''));
    const host = x.hostname.toLowerCase();
    return x.protocol === 'https:' && hosts.some((h) => host === h || host.endsWith(`.${h}`)) ? x.href : '';
  } catch { return ''; }
}
const sourceUrl = (u) => linkUrl(u, SOURCE_HOSTS);
/** True once the set's review_by day has passed in Asia/Taipei (or when it has none). */
export function needsReview(s, now = new Date()) {
  const due = parseDay(s?.review_by);
  return !due || todayTaipei(now) > due;
}
/**
 * Where a set stands today (#51): 'current' (drawn) or why it is not: 'unconfirmed' | 'historical' (its status; a
 * missing or unknown status counts as unconfirmed), 'unreviewed' (no named reviewer / review day, or a review day in
 * the future), 'expired' (past review_by, or none).
 */
export function standing(s, now = new Date()) {
  const st = s?.status === 'confirmed' || s?.status === 'historical' ? s.status : 'unconfirmed';
  if (st !== 'confirmed') return st;
  const rev = parseDay(s?.reviewed_on);
  if (!String(s?.reviewed_by || '').trim() || !rev || rev > todayTaipei(now)) return 'unreviewed';
  return needsReview(s, now) ? 'expired' : 'current';
}
const isCurrent = (s) => standing(s) === 'current';
/** The archive of an event that is over (status "historical"): opened on request only, labelled as a past event. */
const isArchive = (s) => standing(s) === 'historical';
const canDraw = (s) => isCurrent(s) || isArchive(s);
const ARC_POINTS = 40;
const LABEL_TOP = 6; // always label the busiest destinations (plus every one with a direct TPE link)
// monthly is a number, or null when the route source lists the destination without a frequency. null is "not
// stated": never shown as 0 flights, never counted in a total, drawn with a fixed width and a hollow dot.
const known = (r) => typeof r?.monthly === 'number';

function readOn() {
  const q = new URLSearchParams(location.search).get('watch');
  if (q != null) return new Set(q.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  try { return new Set(JSON.parse(storageGet(KEY) || '[]')); } catch { return new Set(); }
}

/**
 * The light that runs along the outbreak routes, from the outbreak city outwards: a white head with a fading tail, a few
 * at a time, each route in turn. It shows the direction only (every route gets the same share, whatever its number of
 * flights). Drawn on its own canvas at 30 fps at most; nothing runs while no route is shown, in a hidden tab, or for
 * people who asked for reduced motion.
 */
function createComets(canvas, map) {
  const ctx = canvas.getContext('2d');
  const TAIL = 14; // points of the tail
  const TAIL_U = 0.3; // its length, as a share of the route
  let routes = [];
  let live = []; // { ro, t, dur } ; t runs to 1 + a short flash on arrival
  let next = 0;
  let wait = 0;
  let raf = 0;
  let last = 0;
  let dpr = 1;
  let colors = null;

  function readColors() {
    const theme = document.documentElement.dataset.theme || '';
    if (colors?.theme === theme) return;
    const cs = getComputedStyle(document.documentElement);
    const v = (n, fb) => cs.getPropertyValue(n).trim() || fb;
    colors = { theme, light: theme === 'light', main: v('--watch', '#ffc93c'), tpe: v('--cyan', '#29e7ff'), noted: v('--lvl3', '#ff3b5c') };
  }
  function size() {
    dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }
  function at(pts, u) {
    const f = Math.max(0, Math.min(1, u)) * (pts.length - 1);
    const i = Math.min(pts.length - 2, Math.floor(f));
    const [a, b] = [pts[i], pts[i + 1]];
    return Math.abs(b[0] - a[0]) > canvas.clientWidth * 0.4 ? a : [a[0] + (b[0] - a[0]) * (f - i), a[1] + (b[1] - a[1]) * (f - i)];
  }
  function draw(c) {
    const tr = map.transform();
    const at2 = (u) => { const p = at(c.ro.pts, u); return [p[0] * tr.k + tr.x, p[1] * tr.k + tr.y]; };
    const color = c.ro.noted ? colors.noted : colors.main;
    if (c.t > 1) { // arrival: a ring that opens at the stop
      const q = (c.t - 1) / 0.25;
      const [x, y] = at2(1);
      ctx.globalAlpha = (1 - q) * 0.9;
      ctx.strokeStyle = c.ro.tpe && !c.ro.noted ? colors.tpe : color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, 4 + q * 13, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    const u = c.t * c.t * (3 - 2 * c.t); // ease in and out
    let p = at2(u - TAIL_U);
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    for (let i = 1; i <= TAIL; i++) {
      const n = at2(u - TAIL_U * (1 - i / TAIL));
      if (Math.abs(n[0] - p[0]) < canvas.clientWidth * 0.4) {
        ctx.globalAlpha = (i / TAIL) ** 1.6;
        ctx.lineWidth = 1.5 + (i / TAIL) * 3;
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(n[0], n[1]);
        ctx.stroke();
      }
      p = n;
    }
    const halo = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], 15);
    halo.addColorStop(0, color);
    halo.addColorStop(1, 'transparent');
    ctx.globalAlpha = colors.light ? 0.35 : 0.6;
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  function frame(ts) {
    raf = 0;
    if (!routes.length || reducedMotion()) { stop(); return; }
    raf = requestAnimationFrame(frame);
    if (lowFx() ? sameFxSlot(ts, last) : ts - last < 32) return;
    const dt = Math.min(0.1, (ts - last) / 1000);
    last = ts;
    readColors();
    size();
    wait -= dt;
    const max = Math.min(5, Math.ceil(routes.length / 4));
    if (wait <= 0 && live.length < max) {
      const ro = routes[next % routes.length];
      next += 1;
      const span = Math.hypot(ro.pts[0][0] - ro.pts.at(-1)[0], ro.pts[0][1] - ro.pts.at(-1)[1]);
      live.push({ ro, t: 0, dur: Math.max(1.8, Math.min(4.5, 1.6 + span / 160)) });
      wait = 0.6;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const c of live) { c.t += dt / c.dur; if (c.t < 1.25) draw(c); }
    live = live.filter((c) => c.t < 1.25);
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    live = [];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  /** Routes the light may run on: [{ pts, tpe, noted }], in an order that jumps around the network. */
  function set(list) {
    const step = [7, 11, 13, 17].find((n) => list.length % n) || 1;
    routes = list.map((_, i) => list[(i * step) % list.length]);
    live = [];
    wait = 0;
    if (!routes.length || reducedMotion()) stop();
    else if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }
  return { set, live: () => live.length, running: () => raf !== 0 };
}

export function createWatch({ button, menu, map }) {
  let sets = [];
  let status = 'idle'; // idle | loading | ready | error
  const on = readOn();
  const fromUrl = new URLSearchParams(location.search).has('watch');
  let lastDrawn = ''; // ids on the map at the last apply(), for the date clock

  // ---------------------------------------------------------------- data
  async function load() {
    if (status === 'ready' || status === 'loading') return;
    status = 'loading';
    try {
      const res = await fetch('data/watch.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      sets = Array.isArray(d?.sets) ? d.sets : [];
      // an archived event is opened on request only: an id this browser remembered from when the event was current
      // is dropped, so no screen keeps a past event on; a ?watch= link is a request
      if (!fromUrl) for (const s of sets) if (isArchive(s)) on.delete(s.id);
      status = 'ready';
    } catch {
      status = 'error';
    }
    renderMenu();
    layer.update();
  }
  const active = () => sets.filter((s) => on.has(s.id));
  // switched on AND either current (confirmed, reviewed, within review_by) or an archived past event opened by hand:
  // only these are drawn / fitted / in the legend (#51)
  const drawn = () => active().filter(canDraw);
  // remembered across visits: current sets only. An archived event opened to look back is gone after a reload, so a
  // kiosk never keeps showing a past event because someone opened it once.
  const persist = () => storageSet(KEY, JSON.stringify([...on].filter((id) => !sets.some((s) => s.id === id && isArchive(s)))));
  const tpeLinked = () => new Set((state.data.flights?.routes || []).map((r) => r.iata));
  const city = (r) => (isEn() ? r.city_en : r.city_zh) || r.iata;
  const hubName = (s) => (isEn() ? s.hub_en : s.hub_zh) || s.hub.iata;
  const note = (r) => (isEn() ? r.note_en || r.note_zh : r.note_zh || r.note_en) || '';
  const reason = (s) => (isEn() ? s.reason_en : s.reason_zh) || '';
  // map label / legend: the first clause of the reason (sets past review_by are not drawn at all); an archived
  // event says first that it is one
  const shortReason = (s) => `${isArchive(s) ? `${t('watch_archive_map')} · ` : ''}${reason(s).split(/[；;]/)[0].trim()}`;
  function outbreakLine(s) {
    const name = (isEn() ? s.outbreak_source_en || s.outbreak_source_zh : s.outbreak_source_zh || s.outbreak_source_en) || '';
    const url = linkUrl(s.outbreak_url, OUTBREAK_HOSTS);
    const src = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name || url)}</a>` : esc(name);
    const parts = [src ? `${esc(t('watch_outbreak_source'))}${src}` : esc(t('watch_outbreak_none'))];
    if (s.outbreak_as_of) parts.push(esc(s.outbreak_as_of));
    if (s.review_by) parts.push(esc(t('watch_review_by', { d: s.review_by })));
    return `<span class="wt-src wt-osrc">${parts.join(' · ')}</span>`;
  }
  /** Confirmation level, owner and review (who, when) as data, on every set (#51). */
  function metaLine(s) {
    const st = s.status === 'confirmed' || s.status === 'historical' ? s.status : 'unconfirmed';
    const owner = (isEn() ? s.owner_en || s.owner_zh : s.owner_zh || s.owner_en) || '';
    const rev = String(s.reviewed_by || '').trim();
    return `<span class="wt-src wt-meta" data-status="${esc(st)}">${esc(t('watch_status_label'))}<b>${esc(t(`watch_status_${st}`))}</b>`
      + ` · ${esc(t('watch_owner'))}${esc(owner || t('watch_owner_none'))}`
      + ` · ${esc(t('watch_reviewed'))}${esc(rev && s.reviewed_on ? t('watch_reviewed_by', { who: rev, d: s.reviewed_on }) : t('watch_reviewed_none'))}</span>`;
  }

  // ---------------------------------------------------------------- menu card
  function routeSourceLine(s) {
    const url = sourceUrl(s.source_url);
    const name = isEn() ? s.source_en : s.source_zh;
    return `<span class="wt-src">${esc(t('watch_source'))}${url
      ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>`
      : esc(name)} · ${esc(s.as_of)}</span>`;
  }
  /** Not current and not an archive (unconfirmed, unreviewed, past review_by): why, then the sources; no switch-on
   *  and no route details (#51). */
  function reviewNotice(s, why) {
    const note = why === 'expired' ? (s.review_by ? t('watch_review_note', { d: s.review_by }) : t('watch_review_note_none'))
      : t(`watch_note_${why}`);
    return `<p class="wt-review-note" id="wt-rv-${esc(s.id)}" role="note">${esc(note)}</p>
      <div class="wt-foot">${metaLine(s)}${outbreakLine(s)}${routeSourceLine(s)}</div>`;
  }

  function setDetails(s) {
    const linked = tpeLinked();
    const viaTpe = s.routes.filter((r) => linked.has(r.iata));
    // per country: the sum of the stated figures; a country whose routes all lack one shows "—", not 0
    const byCountry = new Map();
    for (const r of s.routes) {
      const c = byCountry.get(r.country) || { n: 0, any: false };
      if (known(r)) { c.n += r.monthly; c.any = true; }
      byCountry.set(r.country, c);
    }
    const countries = [...byCountry.entries()].sort((a, b) => (b[1].any - a[1].any) || (b[1].n - a[1].n));
    const top = s.routes.filter((r) => known(r) && r.monthly > 0).slice(0, 5);
    const noted = s.routes.filter((r) => r.note_zh || r.note_en);
    const idle = s.routes.filter((r) => r.monthly === 0);
    const unknown = s.routes.filter((r) => !known(r));
    return `<div class="wt-detail">
      <dl class="wt-stats">
        <div><dt>${esc(t('watch_dest'))}</dt><dd class="mono">${fmtNum(s.totals.destinations)}</dd></div>
        <div><dt>${esc(t('watch_monthly'))}</dt><dd class="mono">${fmtNum(s.totals.monthly)}</dd></div>
        <div><dt>${esc(t('watch_countries'))}</dt><dd class="mono">${fmtNum(s.totals.countries)}</dd></div>
      </dl>
      ${unknown.length ? `<p class="wt-unknown-note" role="note" data-testid="watch-unknown-note">${esc(t('watch_unknown_note', { n: fmtNum(unknown.length) }))}</p>` : ''}
      ${noted.length ? `<p class="wt-label wt-alert">${esc(t('watch_noted'))}</p>
      <ul class="wt-notes">${noted.map((r) => `<li><b>${esc(city(r))} <span class="mono">${esc(r.iata)}</span></b><span>${esc(note(r))}</span></li>`).join('')}</ul>` : ''}
      <p class="wt-label">${esc(t('watch_by_country'))}</p>
      <ul class="wt-chips">${countries.map(([c, v]) => `<li><span>${esc(c ? countryName(c) : '—')}</span><b class="mono">${v.any ? fmtNum(v.n) : '—'}</b></li>`).join('')}</ul>
      ${viaTpe.length ? `<p class="wt-label wt-tpe">${esc(t('watch_tpe_link'))}</p>
      <ul class="wt-chips wt-chips-tpe">${viaTpe.map((r) => `<li><span>${esc(city(r))}</span><b class="mono">${esc(r.iata)}</b></li>`).join('')}</ul>` : ''}
      <p class="wt-label">${esc(t('watch_top'))}</p>
      <ol class="wt-top">${top.map((r) => `<li><span>${esc(city(r))} <i class="mono">${esc(r.iata)}</i></span><b class="mono">${esc(t('watch_per_month', { n: fmtNum(r.monthly) }))}</b></li>`).join('')}</ol>
      ${idle.length ? `<p class="wt-label">${esc(t('watch_idle'))}</p>
      <ul class="wt-chips wt-chips-idle">${idle.map((r) => `<li><span>${esc(city(r))}</span><b class="mono">${esc(r.iata)}</b></li>`).join('')}</ul>` : ''}
      ${unknown.length ? `<p class="wt-label">${esc(t('watch_unknown'))}</p>
      <ul class="wt-chips wt-chips-unknown" data-testid="watch-unknown">${unknown.map((r) => `<li${linked.has(r.iata) ? ' class="is-tpe"' : ''}><span>${esc(city(r))}</span><b class="mono">${esc(r.iata)}</b></li>`).join('')}</ul>` : ''}
      <p class="wt-disc" role="note">${esc(t('watch_disclaimer'))}</p>
      <div class="wt-foot">
        ${metaLine(s)}
        ${outbreakLine(s)}
        <button type="button" class="wt-fit" data-fit="${esc(s.id)}">${esc(t('watch_fit'))}</button>
        ${routeSourceLine(s)}
      </div>
    </div>`;
  }

  function renderMenu() {
    if (menu.hidden) return;
    const body = menu.querySelector('.wt-body');
    if (status !== 'ready') {
      body.innerHTML = `<p class="wt-empty">${esc(status === 'error' ? t('watch_error') : t('watch_loading'))}</p>`;
      return;
    }
    if (!sets.length) { body.innerHTML = `<p class="wt-empty">${esc(t('watch_none'))}</p>`; return; }
    const why = new Map(sets.map((s) => [s.id, standing(s)]));
    const card = (s) => {
      const w = why.get(s.id);
      const arch = w === 'historical';
      const stale = w !== 'current' && !arch;
      const isOn = on.has(s.id) && !stale;
      const id = esc(s.id);
      return `<section class="wt-set${isOn ? ' is-on' : ''}${stale ? ' is-review' : ''}${arch ? ' is-archive' : ''}" data-standing="${esc(w)}">
        <div class="wt-row">
          <button type="button" class="switch wt-switch" role="switch" aria-checked="${isOn}" data-set="${id}" aria-labelledby="wt-name-${id}"${stale ? ` disabled aria-describedby="wt-rv-${id}"` : ''}><i aria-hidden="true"></i></button>
          <label id="wt-name-${id}" class="wt-name"${stale ? '' : ` data-set="${id}"`}>
            <b>${esc(hubName(s))} <span class="mono">${esc(s.hub.iata)}</span></b>
            <span class="wt-reason${stale ? ' is-stale' : ''}">${stale || arch ? `<em class="wt-review">${esc(t(w === 'expired' ? 'watch_review_tag' : `watch_tag_${w}`))}</em> ` : ''}${esc(reason(s))}</span>
          </label>
        </div>
        ${arch ? `<p class="wt-review-note wt-archive-note" role="note" data-testid="watch-archive-note">${esc(t('watch_archive_note', { d: s.as_of }))}</p>` : ''}
        ${stale ? reviewNotice(s, w) : isOn ? setDetails(s) : `<p class="wt-hint">${esc(s.totals.monthly_unknown
          ? t('watch_hint_part', { n: s.totals.destinations, k: s.totals.destinations - s.totals.monthly_unknown, m: fmtNum(s.totals.monthly) })
          : t('watch_hint', { n: s.totals.destinations, m: fmtNum(s.totals.monthly) }))}</p>`}
      </section>`;
    };
    // current outbreaks first; then the archive of past events (opened on request); then what may not be shown at
    // all. Nothing below the first group is presented as the current situation (#51).
    const cur = sets.filter((s) => why.get(s.id) === 'current');
    const archive = sets.filter((s) => why.get(s.id) === 'historical');
    const past = sets.filter((s) => !['current', 'historical'].includes(why.get(s.id)));
    body.innerHTML = (cur.length ? cur.map(card).join('') : `<p class="wt-empty" data-testid="watch-no-current">${esc(t('watch_no_current'))}</p>`)
      + (archive.length ? `<p class="wt-label wt-past-h wt-archive-h" data-testid="watch-archive-heading">${esc(t('watch_archive_heading'))}</p>${archive.map(card).join('')}` : '')
      + (past.length ? `<p class="wt-label wt-past-h" data-testid="watch-past-heading">${esc(t('watch_past_heading'))}</p>${past.map(card).join('')}` : '');
  }

  function placeMenu() {
    // phones hide the header button (it lives in the menu): open under the menu button instead
    const anchor = button.getClientRects().length ? button : document.querySelector('[data-testid="menu-toggle"]') || button;
    const b = anchor.getBoundingClientRect();
    const w = Math.min(380, window.innerWidth - 16);
    menu.style.width = `${w}px`;
    menu.style.top = `${Math.round(b.bottom + 8)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - w - 8, b.right - w)))}px`;
  }
  function openMenu(v) {
    menu.hidden = !v;
    button.setAttribute('aria-expanded', String(v));
    if (v) { placeMenu(); load(); renderMenu(); }
  }

  // ---------------------------------------------------------------- toggling
  function apply({ fit = null } = {}) {
    persist();
    const any = drawn().length > 0;
    button.classList.toggle('is-active', status === 'ready' ? any : on.size > 0);
    document.body.classList.toggle('watch-on', any);
    state.mapPinned = any; // the spotlight tour stops moving the map while a watch layer is shown
    layer.update();
    renderMenu();
    if (fit && any) fitTo(fit === true ? drawn() : drawn().filter((s) => s.id === fit));
    lastDrawn = drawn().map((s) => s.id).join(',');
    emit('watch:change', status === 'ready' ? drawn().map((s) => s.id) : [...on]);
  }
  function toggle(id) {
    const s = sets.find((x) => x.id === id);
    if (s && !canDraw(s)) return; // unconfirmed / unreviewed / past review_by: never drawn (#51)
    if (on.has(id)) on.delete(id); else on.add(id);
    apply({ fit: on.has(id) ? id : null }); // zoom to the city just switched on
  }
  function fitTo(list) {
    const pts = list.flatMap((s) => [[s.hub.lon, s.hub.lat], ...s.routes.map((r) => [r.lon, r.lat])]);
    const narrow = window.innerWidth < 760;
    // desktop: keep the network clear of what covers the right of the map: the open menu, and the corner card
    // (a hub in the east, e.g. Urumqi with its mainland destinations, would otherwise sit under it)
    const spot = document.querySelector('#spotlight');
    const sr = !narrow && spot?.getClientRects().length ? spot.getBoundingClientRect() : null;
    const spotW = sr && sr.left > window.innerWidth / 2 ? window.innerWidth - sr.left + 24 : 0;
    const right = narrow ? 40 : Math.max(40, menu.hidden ? 0 : menu.getBoundingClientRect().width + 32, spotW);
    map.fitPoints(pts, { pad: narrow ? { top: 150, bottom: 240, left: 10, right: 10 } : { top: 160, left: 40, right, bottom: 70 } });
  }

  // ---------------------------------------------------------------- map layer
  const layer = (() => {
    const wrap = document.createElement('div');
    wrap.className = 'watch-layer';
    wrap.hidden = true;
    wrap.innerHTML = '<svg class="watch-svg"><defs></defs><g class="zt"><g class="wt-cases"></g><g class="wt-arcs"></g></g></svg><canvas class="wt-comets" aria-hidden="true"></canvas>'
      + '<svg class="watch-svg"><g class="zt"><g class="wt-dots"></g><g class="wt-hubs"></g></g></svg>'; // stops and names above the light
    document.querySelector('#map')?.append(wrap);
    const svgs = [...wrap.querySelectorAll('svg')];
    const zts = [...wrap.querySelectorAll('.zt')];
    const defs = d3.select(wrap.querySelector('defs'));
    const gCases = d3.select(wrap.querySelector('.wt-cases'));
    const gArcs = d3.select(wrap.querySelector('.wt-arcs'));
    const gDots = d3.select(wrap.querySelector('.wt-dots'));
    const gHubs = d3.select(wrap.querySelector('.wt-hubs'));

    const comets = createComets(wrap.querySelector('.wt-comets'), map);

    /** Projected points (unzoomed) of the great circle a → b, and the same as an SVG path (broken at the map's edge). */
    function arcPoints(a, b) {
      const interp = d3.geoInterpolate(a, b);
      return Array.from({ length: ARC_POINTS }, (_, i) => map.projection(interp(i / (ARC_POINTS - 1))));
    }
    function arcPath(pts) {
      const [w] = map.size();
      return pts.map((p, i) => `${!i || Math.abs(p[0] - pts[i - 1][0]) > w * 0.4 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
    }

    function update() {
      const list = drawn();
      wrap.hidden = !list.length || !map.size()[0];
      if (wrap.hidden) { comets.set([]); return; }
      const [w, h] = map.size();
      svgs.forEach((n) => n.setAttribute('viewBox', `0 0 ${w} ${h}`));
      const linked = tpeLinked();
      const rows = list.flatMap((s) => s.routes.map((r) => ({
        s, r, key: `${s.id}|${r.iata}`, tpe: linked.has(r.iata), noted: !!(r.note_zh || r.note_en), idle: r.monthly === 0, unknown: !known(r),
        pts: arcPoints([s.hub.lon, s.hub.lat], [r.lon, r.lat]),
      })));
      // a route without a stated frequency gets one fixed, middling width and dot: its size says nothing
      const width = (r) => (known(r) ? 1.8 + Math.sqrt(r.monthly) / 3 : 2.4);
      const radius = (r) => (known(r) ? 2 + Math.sqrt(r.monthly) * 0.45 : 3.2);
      // a line to a stop that also flies to Taoyuan turns from the outbreak colour to cyan on its way there
      const gradId = (d) => `wt-g-${d.key.replace(/[^\w-]/g, '-')}`;
      const turns = (d) => d.tpe && !d.noted && !isArchive(d.s);
      defs.selectAll('linearGradient').data(rows.filter(turns), (d) => d.key).join((en) => {
        const g = en.append('linearGradient').attr('gradientUnits', 'userSpaceOnUse');
        g.append('stop').attr('class', 'wt-g0').attr('offset', '0.35');
        g.append('stop').attr('class', 'wt-g1').attr('offset', '1');
        return g;
      }).attr('id', gradId)
        .attr('x1', (d) => d.pts[0][0]).attr('y1', (d) => d.pts[0][1])
        .attr('x2', (d) => d.pts[ARC_POINTS - 1][0]).attr('y2', (d) => d.pts[ARC_POINTS - 1][1]);
      gCases.selectAll('path').data(rows.filter((d) => !d.idle && !isArchive(d.s)), (d) => d.key).join('path').attr('class', 'wt-case')
        .attr('d', (d) => arcPath(d.pts))
        .style('stroke-width', (d) => width(d.r) + 2);
      gArcs.selectAll('path').data(rows, (d) => d.key).join('path')
        .attr('class', (d) => `wt-arc${d.tpe ? ' is-tpe' : ''}${d.noted ? ' is-noted' : ''}${d.idle ? ' is-idle' : ''}${d.unknown ? ' is-unknown' : ''}${isArchive(d.s) ? ' is-archive' : ''}`)
        .attr('d', (d) => arcPath(d.pts))
        .style('stroke', (d) => (turns(d) ? `url(#${gradId(d)})` : null))
        .style('stroke-width', (d) => width(d.r));
      // the light only runs on current routes with flights: not on an archived event, nor on an idle route
      comets.set(rows.filter((d) => !d.idle && !isArchive(d.s)).map((d) => ({ pts: d.pts, tpe: d.tpe, noted: d.noted })));
      const labelled = new Set(list.flatMap((s) => s.routes.slice(0, LABEL_TOP).map((r) => `${s.id}|${r.iata}`)));
      gDots.selectAll('g.wt-dest').data(rows, (d) => d.key).join((en) => {
        const g = en.append('g').attr('class', 'wt-dest');
        g.append('circle').attr('class', 'wt-tpe-ring');
        g.append('circle').attr('class', 'wt-note-ring');
        g.append('circle').attr('class', 'wt-dot');
        g.append('text').attr('class', 'wt-label');
        return g;
      })
        .classed('is-tpe', (d) => d.tpe)
        .classed('is-noted', (d) => d.noted)
        .classed('is-idle', (d) => d.idle)
        .classed('is-unknown', (d) => d.unknown)
        .classed('is-archive', (d) => isArchive(d.s))
        .each(function (d) {
          const [x, y] = map.projection([d.r.lon, d.r.lat]);
          this.dataset.x = x;
          this.dataset.y = y;
          const rad = radius(d.r);
          this.querySelector('.wt-dot').setAttribute('r', rad);
          this.querySelector('.wt-tpe-ring').setAttribute('r', rad + 4);
          this.querySelector('.wt-note-ring').setAttribute('r', rad + 7);
          const label = this.querySelector('.wt-label');
          label.textContent = d.noted ? `⚠ ${d.r.iata}` : labelled.has(d.key) || d.tpe ? d.r.iata : '';
          label.setAttribute('x', rad + 3);
          label.setAttribute('y', 3.5);
        })
        .on('pointerenter', (ev, d) => {
          const tpe = (d.tpe ? `<div class="tip-row wt-tip-tpe">${esc(t('watch_tip_tpe'))}</div>` : '')
            + (d.noted ? `<div class="tip-row wt-tip-note">⚠ ${esc(note(d.r))}</div>` : '')
            + (d.idle ? `<div class="tip-row wt-tip-idle">${esc(t('watch_tip_idle'))}</div>` : '');
          showTip(`<div class="tip-head"><span class="tip-iata">${esc(d.r.iata)}</span><span class="tip-iso">${esc(d.r.country)}</span></div>
            <div class="tip-name">${esc(city(d.r))}</div><div class="tip-alt">${esc(isEn() ? d.r.city_zh : d.r.city_en)} · ${esc(countryName(d.r.country))}</div>
            <div class="tip-grid"><span>${esc(t('watch_tip_flights', { hub: d.s.hub.iata }))}</span><b class="wt-tip-n">${esc(d.unknown ? t('watch_tip_unknown') : fmtNum(d.r.monthly))}</b></div>${tpe}`,
          ev.clientX, ev.clientY);
        })
        .on('pointermove', (ev) => moveTip(ev.clientX, ev.clientY))
        .on('pointerleave', hideTip);
      gHubs.selectAll('g.wt-hub').data(list, (s) => s.id).join((en) => {
        const g = en.append('g').attr('class', 'wt-hub');
        g.append('circle').attr('class', 'wt-hub-ring').attr('r', 16);
        g.append('circle').attr('class', 'wt-hub-ring wt-hub-ring2').attr('r', 16);
        g.append('circle').attr('class', 'wt-hub-dot').attr('r', 5);
        g.append('text').attr('class', 'wt-hub-label').attr('x', 12).attr('y', -10);
        g.append('text').attr('class', 'wt-hub-sub').attr('x', 12).attr('y', 5);
        return g;
      }).each(function (s) {
        const [x, y] = map.projection([s.hub.lon, s.hub.lat]);
        this.dataset.x = x;
        this.dataset.y = y;
        this.classList.toggle('is-archive', isArchive(s));
        this.querySelector('.wt-hub-label').textContent = `${hubName(s)} ${s.hub.iata}`;
        // map label: first clause only (the menu shows the full text)
        this.querySelector('.wt-hub-sub').textContent = shortReason(s);
      });
      scale();
    }

    function scale() {
      if (wrap.hidden) return;
      const tr = map.transform();
      zts.forEach((n) => n.setAttribute('transform', tr.toString()));
      const s = `scale(${1 / tr.k})`;
      gDots.selectAll('g.wt-dest').attr('transform', function () { return `translate(${this.dataset.x},${this.dataset.y}) ${s}`; });
      gHubs.selectAll('g.wt-hub').attr('transform', function () { return `translate(${this.dataset.x},${this.dataset.y}) ${s}`; });
    }

    map.onZoom(scale);
    map.onResize(update);
    return { update, comets };
  })();

  // ---------------------------------------------------------------- events
  button.addEventListener('click', () => openMenu(menu.hidden));
  menu.querySelector('.wt-close').addEventListener('click', () => { openMenu(false); button.focus(); });
  menu.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-set]');
    if (sw) { toggle(sw.dataset.set); return; }
    const fit = e.target.closest('[data-fit]');
    if (fit) fitTo(sets.filter((s) => s.id === fit.dataset.fit));
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { openMenu(false); button.focus(); } });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) openMenu(false);
  });
  window.addEventListener('resize', () => { if (!menu.hidden) placeMenu(); });

  async function init() {
    button.setAttribute('aria-expanded', 'false');
    if (!on.size) return;
    await load();
    apply({ fit: true }); // remembers the current sets only (persist)
    // a ?watch= link to a set that may not be drawn: show the notice instead of the network (#51)
    if (fromUrl && active().some((s) => !canDraw(s))) openMenu(true);
  }

  // ---------------------------------------------------------------- date clock (#51)
  // Every minute and at the next Taipei midnight: a set whose review lapses (or that is no longer current) leaves the
  // map, the legend and the menu button's dot while the page stays open; the menu re-renders with the notice.
  let lastDay = '';
  function recheckDates() {
    if (status !== 'ready') return;
    const day = todayTaipei().toISOString().slice(0, 10);
    if (drawn().map((s) => s.id).join(',') !== lastDrawn) apply(); else if (day !== lastDay) renderMenu();
    lastDay = day;
  }
  function msToTaipeiMidnight(now = Date.now()) {
    const dayMs = 86400000;
    return dayMs - ((now + 8 * 3600000) % dayMs); // Asia/Taipei has no DST
  }
  (function scheduleMidnight() { setTimeout(() => { recheckDates(); scheduleMidnight(); }, msToTaipeiMidnight() + 1000); }());
  setInterval(recheckDates, 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recheckDates(); });

  return {
    init,
    refresh: () => { renderMenu(); layer.update(); },
    /** Sets on the map, for the legend: [{ name, reason, archive, unknown (has routes without a stated frequency) }]. */
    legendItems: () => drawn().map((s) => ({ name: hubName(s), reason: shortReason(s), archive: isArchive(s), unknown: s.routes.some((r) => !known(r)) })),
    debug: { sets: () => sets, on: () => [...on], toggle, drawn: () => drawn().map((s) => s.id), comets: layer.comets, recheck: () => recheckDates() },
  };
}
