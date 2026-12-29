// Spotlight carousel: periodically flies the map to a (weighted) random advisory country.
import {
  state, on, emit, levelOf, alertsOf, groupAlerts, isBackgroundRow,
} from './state.js';
import {
  t, countryName, countryAltName, diseaseName, badge, fmtDay, pick, isEn,
} from './i18n.js';
import {
  esc, clean, truncate, weightedPick, reducedMotion, lowFx, fxFrame, glideStep, chasePace, GLIDE_GAP_MS, storageGet, storageSet, clamp, levelNum, $, AUTO_SCROLL_PX_S,
} from './util.js';

const INTERVAL = 15000;
const SCROLL_DELAY = 2500; // let the header/advisories be read first
const SCROLL_LEAD = 1000; // reach the bottom this long before the next country
// Auto-scroll glides at the arrivals board's constant reading pace (util.js AUTO_SCROLL_PX_S); the cycle stretches
// to fit (see cycleLength), bounded by MAX_GLIDE so one country never monopolises the tour: a panel longer than
// that is read as far as the pace allows, never sped up.
const MAX_GLIDE = 75000; // ms
const TICK = 100;
const TICK_MAX = 500; // a tick that comes late still counts in full, up to this
const USER_COOLDOWN = 15000;
// With "auto-open on tour" on, a country the visitor opened themselves (search, map, board row) stays until the
// panel is closed or nobody has touched the screen for this long — the tour must not swap it away mid-read.
const MANUAL_HOLD = 75000;
const WEIGHT = { 1: 1, 2: 4, 3: 10 };
const AUTO_KEY = 'safetravel.spotlightAutoOpen';
const SCROLL_KEY = 'safetravel.spotlightAutoScroll';

export function createSpotlight({ root, map, panel }) {
  const card = $('.spot-card', root);
  const bar = $('.spot-progress i', root);
  const playBtn = $('.spot-play', root);
  const nextBtn = $('.spot-next', root);
  const autoBtn = $('[data-testid="spotlight-autoopen"]', root);
  const autobar = document.querySelector('.panel-autobar');
  const autobarLabel = autobar?.querySelector('.pa-label [data-i18n]');
  const autobarFill = autobar?.querySelector('.pa-progress b');
  const autobarBtn = autobar?.querySelector('.pa-toggle');
  const scrollBtn = $('[data-testid="spotlight-autoscroll"]', root);
  // the same two settings inside the open panel's auto-tour bar (the corner card is covered by the panel there)
  const paScrollBtn = autobar?.querySelector('[data-testid="panel-autoscroll"]');
  const paCompactBtn = autobar?.querySelector('[data-testid="panel-compact"]');
  const scrollWrap = scrollBtn.closest('.spot-auto');
  // ?full=1 / ?full=0 pins "show full details" for a kiosk link without changing what this screen remembers
  const qFull = new URLSearchParams(location.search).get('full');
  state.spotlight.autoOpen = qFull === '1' || qFull === '0' ? qFull === '1' : storageGet(AUTO_KEY) === 'on';
  state.spotlight.autoScroll = storageGet(SCROLL_KEY) !== 'off';
  let autoIso = null; // country whose panel the carousel itself opened
  let scrollCancelled = false;
  let lastTickAt = 0;
  let scrollRaf = 0;
  let iso = null;
  let elapsed = 0;
  let hovering = false;
  let userUntil = 0;
  let manualIso = null;   // country opened by hand while auto-open is on
  let manualUntil = 0;
  let selfOpening = false; // true while the tour itself opens the panel
  let history = [];
  let timer = 0;

  // only countries with a targeted advisory (not just a notice listed for nearly every place) are worth a spotlight
  const candidates = () => Object.entries(state.data.alerts?.countries || {})
    .filter(([c, v]) => map.has(c) && levelOf(c) > 0 && (v.alerts || []).some((a) => !isBackgroundRow(a)))
    .map(([c]) => c);

  function choose() {
    const list = candidates().filter((c) => !history.includes(c));
    const pool = list.length ? list : candidates();
    if (!pool.length) return null;
    return weightedPick(pool, (c) => WEIGHT[levelOf(c)] || 1);
  }

  // Card size cached from a ResizeObserver: reading offsetWidth right after re-rendering the card
  // would force a synchronous layout on every cycle.
  let box = { w: 372, h: 384 };
  if ('ResizeObserver' in window) {
    new ResizeObserver(([e]) => {
      const b = e.borderBoxSize?.[0];
      box = b ? { w: b.inlineSize, h: b.blockSize } : { w: e.contentRect.width, h: e.contentRect.height };
    }).observe(root);
  }

  function pad() {
    const narrow = window.innerWidth < 760;
    if (narrow) return { top: 150, bottom: box.h + 90 };
    return { top: 150, left: 300, right: box.w + 40, bottom: 60 };
  }

  function show(code, { fly = true } = {}) {
    if (!code) return;
    iso = code;
    state.spotlight.iso = code;
    history = [code, ...history].slice(0, 6);
    elapsed = 0;
    render();
    map.setSpotlight(code);
    // a pinned map (outbreak route watch shown) keeps its view; the tour still cycles the card and outline
    if (fly && !panel.isOpen() && !state.mapPinned) map.flyTo(code, { pad: pad(), maxScale: 4, ms: 2000 });
  }

  /** Auto-open: the panel does the fly-to (padded for the panel) and keeps focus where it is. `push`: a person asked
   *  for it (the switch), so Back closes it again. */
  function openTourPanel(code, { push = false } = {}) {
    autoIso = code;
    scrollCancelled = false;
    hovering = false; // the card leaves the screen, without a pointerleave / focusout of its own
    selfOpening = true;
    try { panel.open(code, { focus: false, push, fly: !reducedMotion() && !state.mapPinned }); } finally { selfOpening = false; }
    ensureScroll();
  }

  function next(forced) {
    const code = forced || choose();
    if (!code) return;
    emit('spotlight:move', code); // e.g. the sonar ping
    if (state.spotlight.autoOpen) {
      show(code, { fly: false });
      openTourPanel(code);
    } else {
      // Under reduced motion the carousel only swaps the card + outline, never moves the map.
      show(code, { fly: !reducedMotion() });
    }
  }

  // ---- auto-scroll of an auto-opened panel across the cycle ----
  function scrollActive() {
    return state.spotlight.autoOpen && state.spotlight.autoScroll && !scrollCancelled
      && autoIso && panel.isOpen() && panel.current() === autoIso;
  }

  /** Length of the current cycle: 15 s, or longer while an auto-scroll glide is running. */
  function glideMs(max) {
    return Math.min(MAX_GLIDE, (max / AUTO_SCROLL_PX_S) * 1000);
  }

  /** How far the glide goes: constant pace, so it stops where the time runs out. */
  const reachOf = (max) => Math.min(max, (AUTO_SCROLL_PX_S * MAX_GLIDE) / 1000);

  function cycleLength() {
    if (!scrollActive()) return INTERVAL;
    const el = panel.scroller();
    const max = el ? el.scrollHeight - el.clientHeight : 0;
    if (max <= 2) return INTERVAL;
    return Math.max(INTERVAL, SCROLL_DELAY + glideMs(max) + SCROLL_LEAD);
  }

  function ensureScroll() {
    if (!scrollRaf && scrollActive()) scrollRaf = fxFrame(stepScroll);
  }

  let glideAt = 0; // time of the last step
  let glidePos = 0; // position with its fraction (scrollTop is rounded)
  function stepScroll(ts) {
    scrollRaf = 0;
    if (!scrollActive()) return;
    const dt = clamp(ts - glideAt, 0, GLIDE_GAP_MS);
    glideAt = ts;
    let every = 2;
    const el = panel.scroller(); // the panel's own scroll container (desktop and bottom sheet)
    const max = el.scrollHeight - el.clientHeight;
    if (max > 2) { // content that fits needs no scrolling
      // interpolate between 100 ms ticks for a smooth, linear glide
      const hold = paused();
      const e = elapsed + (hold ? 0 : Math.min(TICK_MAX, performance.now() - lastTickAt));
      const reach = reachOf(max);
      let p = clamp((e - SCROLL_DELAY) / glideMs(max), 0, 1);
      const still = reducedMotion();
      if (still) p = Math.floor(p * 3 + 1e-6) / 3; // three discrete jumps, no glide
      const target = p * reach;
      if (Math.abs(el.scrollTop - glidePos) > 1.5) glidePos = el.scrollTop; // new content, or moved by hand
      const ahead = target - glidePos;
      if (still || ahead > 40 || ahead < -40) glidePos = target; // jumps, and back in step after a long gap
      // equal steps from frame to frame; `target` comes from a 100 ms timer and only keeps the pace, by a slightly
      // longer or shorter step (whole pixels cannot shrink: those wait when 8 px too far)
      else if (p > 0 && !hold && !(lowFx() && ahead < -8)) glidePos = Math.min(reach, glidePos + glideStep(dt, AUTO_SCROLL_PX_S * chasePace(ahead)));
      // the browser rounds to its own pixels, which are finer than one CSS pixel on a scaled screen
      if (Math.abs(el.scrollTop - glidePos) >= 0.5 / Math.max(1, window.devicePixelRatio || 1)) el.scrollTop = glidePos;
      if (p > 0 && p < 1) every = 1;
    }
    scrollRaf = fxFrame(stepScroll, every);
  }

  /** User touched the map / panel: hold the carousel for a while, then resume. */
  function cooldown() {
    userUntil = Date.now() + USER_COOLDOWN;
  }

  function render() {
    if (!iso) {
      card.innerHTML = `<span class="spot-scan">${esc(t('spot_scanning'))}</span>`;
      return;
    }
    const lvl = levelOf(iso);
    const groups = groupAlerts(iso); // sub-national rows of one disease/level collapse into one chip
    const top = groups.slice(0, 3);
    let recent = '';
    let ai = '';
    if (state.epidemicsStatus === 'ready') {
      const it = state.byCountry.get(iso)?.[0];
      if (it) {
        const s = pick(it, 'summary').text || pick(it, 'headline').text;
        recent = `<span class="spot-recent"><span class="spot-label">${esc(t('spot_recent'))} · <time class="mono">${esc(fmtDay(it.date, 'short'))}</time></span><span class="spot-text">${esc(truncate(s, 96))}</span></span>`;
      }
      const ov = state.data.epidemics?.overviews?.[iso];
      if (ov) {
        const txt = clean(isEn() ? ov.en || ov.zh : ov.zh || ov.en);
        const isAi = ov.ai === true || (ov.ai !== false && (state.data.meta?.counts?.ai_translated ?? 0) > 0);
        // #55: a withheld overview says it is being updated (the latest CDC notice follows)
        const chip = ov.pending === true && ov.held === true ? `<span class="chip chip-ai-mini chip-pending" data-testid="spot-ov-held">${esc(t('spot_ov_held'))}</span>` // #53
          : ov.pending === true ? `<span class="chip chip-ai-mini chip-pending" data-testid="spot-ov-pending">${esc(t('spot_ov_pending'))}</span>`
          : isAi ? '<span class="chip chip-ai-mini">AI</span>' : '';
        ai = `<span class="spot-ai${isAi && ov.pending !== true ? '' : ' is-auto'}">${chip}<span class="spot-text">${esc(truncate(txt, 110))}</span></span>`;
      }
    } else if (state.epidemicsStatus === 'loading') {
      recent = `<span class="skeleton skeleton-sm spot-skeleton" aria-busy="true"><span></span><span></span><span></span><em>${esc(t('loading_digests'))}</em></span>`;
    }
    // Only phrasing content (spans) inside the <button>: no headings, lists or divs.
    card.innerHTML = `
      <span class="spot-title">
        ${badge(lvl)}
        <span class="spot-names"><span class="spot-name">${esc(countryName(iso))}</span><span class="spot-alt">${esc(countryAltName(iso))} · <span class="mono">${esc(iso)}</span></span></span>
      </span>
      <span class="spot-advs">${top.map((g) => `<span class="spot-adv"><span class="dot lvl-${levelNum(g.level)}" aria-hidden="true"></span><span class="spot-lv mono">L${levelNum(g.level)}</span>${esc(diseaseName(g.disease))}${g.areas.length > 1 ? `<span class="spot-n mono">×${g.areas.length}</span>` : ''}</span>`).join('')}${groups.length > top.length ? `<span class="spot-adv more mono">+${groups.length - top.length}</span>` : ''}</span>
      ${ai}${recent}
      <span class="spot-open">${esc(t('spot_open'))} →</span>`;
    // too much for the box (two rows of disease chips): the overview gives up its last line, on phones the second name
    // goes, never the link below (.is-tight)
    // still too much (two rows of chips and a long latest notice): both texts give up a further line (.is-tighter)
    card.classList.remove('is-tight', 'is-tighter');
    const over = () => card.scrollHeight > card.clientHeight + 1;
    card.classList.toggle('is-tight', over());
    card.classList.toggle('is-tighter', over());
  }

  /** Seconds left of the hold on a hand-opened country (0 = no hold). */
  function manualHoldLeft() {
    if (!manualIso || !state.spotlight.autoOpen || !panel.isOpen() || panel.current() !== manualIso) return 0;
    return Math.max(0, Math.ceil((manualUntil - Date.now()) / 1000));
  }

  function paused() {
    const auto = state.spotlight.autoOpen;
    const open = panel.isOpen();
    if (manualHoldLeft() > 0) return true;
    // With auto-open the panel being open is the normal state, so it must not pause the tour.
    return !state.spotlight.playing
      || (hovering && !open)
      || (open && !auto)
      || Date.now() < userUntil
      || document.hidden;
  }

  function syncButtons() {
    const playing = state.spotlight.playing;
    playBtn.setAttribute('aria-pressed', String(!playing));
    playBtn.setAttribute('aria-label', playing ? t('spot_pause') : t('spot_play'));
    playBtn.title = playBtn.getAttribute('aria-label');
    playBtn.dataset.state = playing ? 'playing' : 'paused';
    autoBtn.setAttribute('aria-checked', String(state.spotlight.autoOpen));
    autoBtn.title = t('spot_autoopen');
    scrollBtn.setAttribute('aria-checked', String(state.spotlight.autoScroll));
    scrollBtn.title = t('spot_autoscroll');
    scrollWrap.hidden = !state.spotlight.autoOpen; // only meaningful with full details on
    scrollBtn.disabled = !state.spotlight.autoOpen;
    paScrollBtn?.setAttribute('aria-checked', String(state.spotlight.autoScroll));
    if (autobarBtn) {
      autobarBtn.dataset.state = playing ? 'playing' : 'paused';
      autobarBtn.setAttribute('aria-label', playing ? t('panel_auto_pause') : t('panel_auto_play'));
      autobarBtn.title = autobarBtn.getAttribute('aria-label');
    }
    nextBtn.setAttribute('aria-label', t('spot_next'));
    nextBtn.title = t('spot_next');
    root.setAttribute('aria-label', t('spot_label'));
  }

  function tick() {
    const now = performance.now();
    const dt = clamp(now - lastTickAt, 0, TICK_MAX); // real time: a busy computer drops ticks, and the glide would wait for them
    lastTickAt = now;
    const p = paused();
    let len = cycleLength(); // layout reads first, DOM writes after
    if (!p) {
      elapsed += dt;
      if (elapsed >= len) {
        emit('spotlight:cycle'); // quiet moment: the auto-refresh may reload here
        next();
        len = INTERVAL; // new country starts at the top; its glide length is re-measured next tick
      }
    }
    renderTour(p, len);
  }

  /** Paused look, progress and label of the card and the panel's tour bar. */
  function renderTour(p = paused(), len = cycleLength()) {
    root.classList.toggle('is-paused', p);
    const progress = `scaleX(${Math.min(1, (lowFx() ? Math.floor(elapsed / 1000) * 1000 : elapsed) / len)})`;
    bar.style.transform = progress;
    if (autobar) {
      const showBar = state.spotlight.autoOpen && panel.isOpen();
      if (autobar.hidden === showBar) autobar.hidden = !showBar;
      autobar.classList.toggle('is-paused', p);
      if (showBar) autobarFill.style.transform = progress;
      // the label says why the tour stands still and when it goes on
      const left = showBar ? manualHoldLeft() : 0;
      const label = left > 0 ? t('panel_auto_hold', { s: left }) : t(p ? 'panel_auto_paused' : 'panel_auto_running');
      if (autobarLabel && autobarLabel.textContent !== label) autobarLabel.textContent = label;
    }
    ensureScroll();
  }

  card.addEventListener('click', () => {
    if (!iso) return;
    if (state.spotlight.autoOpen) cooldown();
    panel.open(iso);
  });
  /** The switch shows its effect at once: on opens the country of the card, off closes the panel the tour opened
   *  (`closeAny`: also one opened by hand) and the corner card goes on. */
  function setAutoOpen(v, { closeAny = false } = {}) {
    state.spotlight.autoOpen = v;
    storageSet(AUTO_KEY, v ? 'on' : 'off');
    syncButtons();
    if (v) {
      if (iso && !panel.isOpen()) {
        userUntil = 0;
        elapsed = 0;
        openTourPanel(iso, { push: true });
      }
    } else {
      const own = autoIso && !manualIso && panel.current() === autoIso;
      autoIso = null;
      if (panel.isOpen() && (own || closeAny)) {
        panel.close();
        userUntil = 0; // no hand-close hold: the compact tour simply continues
      }
    }
    renderTour();
  }
  autoBtn.addEventListener('click', () => setAutoOpen(!state.spotlight.autoOpen));
  function toggleScroll() {
    state.spotlight.autoScroll = !state.spotlight.autoScroll;
    storageSet(SCROLL_KEY, state.spotlight.autoScroll ? 'on' : 'off');
    syncButtons();
    // pressing a control in the panel counts as "user touched the panel" (pointerdown): undo that here
    scrollCancelled = false;
    userUntil = 0;
    const el = scrollActive() ? panel.scroller() : null;
    const max = el ? el.scrollHeight - el.clientHeight : 0;
    // on: go on from the line now on screen; off: a full cycle to read this country (the time already spent gliding
    // is usually longer than a cycle without scrolling, and the tour would leave at once)
    elapsed = max > 2 ? SCROLL_DELAY + Math.min(1, el.scrollTop / reachOf(max)) * glideMs(max) : 0;
    renderTour();
  }
  scrollBtn.addEventListener('click', toggleScroll);
  paScrollBtn?.addEventListener('click', toggleScroll);
  // "Compact": back to the default view — full details off, panel closed, the corner card keeps touring
  paCompactBtn?.addEventListener('click', () => setAutoOpen(false, { closeAny: true }));
  autobarBtn?.addEventListener('click', () => {
    if (manualHoldLeft() > 0 && state.spotlight.playing) { manualIso = null; userUntil = 0; return; } // "go on now"
    state.spotlight.playing = !state.spotlight.playing;
    userUntil = 0;
    syncButtons();
    renderTour();
  });
  playBtn.addEventListener('click', () => {
    state.spotlight.playing = !state.spotlight.playing;
    userUntil = 0;
    syncButtons();
  });
  nextBtn.addEventListener('click', () => { userUntil = 0; manualIso = null; next(); });
  root.addEventListener('pointerenter', () => { hovering = true; });
  root.addEventListener('pointerleave', () => { hovering = false; });
  root.addEventListener('focusin', () => { hovering = true; });
  root.addEventListener('focusout', () => { hovering = false; });
  on('map:user', cooldown);
  // Panel wheel/touch/click/keys, manual country open (search, map click, deep link):
  // pause the tour and stop auto-scrolling this country.
  on('user:interact', () => {
    cooldown();
    scrollCancelled = true;
    if (manualIso) manualUntil = Date.now() + MANUAL_HOLD; // still reading: the hold starts over
  });
  // a country opened by hand (not by the tour): keep it until closed or MANUAL_HOLD without input
  on('panel:open', (code) => {
    if (selfOpening) { manualIso = null; return; }
    manualIso = code;
    manualUntil = Date.now() + MANUAL_HOLD;
  });
  on('panel:close', () => {
    manualIso = null;
    cooldown(); // closing the panel by hand holds the tour ~15 s, then it resumes
    if (iso) map.setSpotlight(iso);
  });

  function start() {
    syncButtons();
    // First pick only highlights (keeps the world overview on load); flying starts next cycle.
    show(choose(), { fly: false });
    clearInterval(timer);
    lastTickAt = performance.now();
    timer = setInterval(tick, TICK);
  }

  // No timers while the tab is hidden; resume where the cycle left off.
  document.addEventListener('visibilitychange', () => {
    clearInterval(timer);
    lastTickAt = performance.now();
    timer = document.hidden ? 0 : setInterval(tick, TICK);
  });

  return {
    start,
    next,
    show,
    refresh: () => { render(); syncButtons(); },
    current: () => iso,
  };
}
