// SVG world map: advisory-level (or MOFA travel-warning) choropleth, hover/selection effects, zoom & fly-to.
import {
  state, emit, levelOf, alertsOf, routesTo, groupAlerts, warningOf, warnLevel, warnPartial, warnMac, warnGone, mofaMode, activeHubs, hubData, levelsKnown, levelsState,
  levelsFilterable,
} from './state.js';
import {
  t, countryName, countryAltName, levelShort, badge, fmtNum, wLevelShort, wbadge,
} from './i18n.js';
import { showTip, moveTip, hideTip, liesStill, onHeader } from './tooltip.js';
import { esc, clamp, reducedMotion } from './util.js';

/** Short CDC level text for level 0: "none" only when the levels are trusted (state.js levelsState 'ok', #41 r5). */
// … and "level unknown" when no successful download is on record (#41 r6): a missing row is not a dated zero
const zeroShort = () => t(levelsState() === 'ok' ? 'level_short_0' : levelsFilterable() ? 'm_no_level_unsure' : 'm_level_unknown');

const d3 = window.d3;
const topojson = window.topojson;

// Pacific-centred so every TPE route draws without crossing the map edge.
const ROTATE = [-155, 0];

// Start-up work is cut into slices of about this many ms so no single task blocks input for long
// (Lighthouse's mobile profile multiplies task times by 4: 4 × 10 ms stays under the 50 ms long-task line).
const SLICE_MS = 10;
const yieldTask = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Run fn over items, yielding to the event loop whenever a slice exceeds SLICE_MS. */
async function sliced(items, fn) {
  let t0 = performance.now();
  for (const it of items) {
    fn(it);
    if (performance.now() - t0 > SLICE_MS) {
      await yieldTask();
      t0 = performance.now();
    }
  }
}

export function createMap({ svgEl, onOpen, getInsets }) {
  const svg = d3.select(svgEl);
  const projection = d3.geoNaturalEarth1().rotate(ROTATE).precision(0.3);
  const path = d3.geoPath(projection);
  // Same projection at d3's fit reference (scale 150, translate 0): each feature's bounds there are measured once,
  // so fitting the map to the window (start-up, every resize) no longer re-projects the whole world.
  const fitPath = d3.geoPath(d3.geoNaturalEarth1().rotate(ROTATE).precision(0.3).scale(150).translate([0, 0]));
  let width = 0;
  let height = 0;
  let transform = d3.zoomIdentity;
  const zoomListeners = new Set();
  const resizeListeners = new Set();

  svg.attr('aria-label', t('map_label'));
  svg.append('defs').html(`
    <radialGradient id="ocean-grad" cx="50%" cy="42%" r="70%">
      <stop offset="0%"/>
      <stop offset="100%"/>
    </radialGradient>
    <pattern id="pat-2" class="pat" patternUnits="userSpaceOnUse" width="7" height="7"><circle cx="1.75" cy="1.75" r="1.05"/><circle cx="5.25" cy="5.25" r="1.05"/></pattern>
    <pattern id="pat-3" class="pat" patternUnits="userSpaceOnUse" width="6" height="6"><path d="M-1.5 1.5l3-3M0 6l6-6M4.5 7.5l3-3"/></pattern>`);

  const gZoom = svg.append('g').attr('class', 'zoom-layer');
  const sphere = gZoom.append('path').attr('class', 'sphere').datum({ type: 'Sphere' });
  const graticule = gZoom.append('path').attr('class', 'graticule').datum(d3.geoGraticule10());
  const gCountries = gZoom.append('g').attr('class', 'countries');
  // Not colour alone: the two highest levels of the active layer also carry a pattern (dots, then hatching).
  const gPat = gZoom.append('g').attr('class', 'patterns').attr('aria-hidden', 'true');
  const gFx = gZoom.append('g').attr('class', 'fx').attr('aria-hidden', 'true');
  const hoverOutline = gFx.append('path').attr('class', 'outline hover-outline');
  const gDots = gZoom.append('g').attr('class', 'flight-dots');

  // Animated effects live in separate overlay elements so the compositor can animate their
  // opacity/transform without repainting the (large) map SVG: one full-size <svg> per effect that
  // mirrors the zoom transform, plus HTML "pins" positioned in screen pixels.
  const fxLayer = document.createElement('div');
  fxLayer.className = 'fx-layer';
  fxLayer.setAttribute('aria-hidden', 'true');
  fxLayer.innerHTML = `
    <svg class="fx-svg fx-danger"><g class="zt"></g></svg>
    <svg class="fx-svg fx-homeglow"><g class="zt"><path class="home-glow"/></g></svg>
    <svg class="fx-svg fx-sel" hidden><g class="zt"><path class="sel-outline"/></g></svg>
    <svg class="fx-svg fx-spot" hidden><g class="zt"><path class="spot-case"/><path class="spot-outline"/></g></svg>
    <div class="fx-pin fx-homemark"><span class="home-ring"></span><span class="home-dot"></span><span class="home-label"></span></div>
    <div class="fx-pin fx-reticle" hidden>
      <svg class="ret-static" viewBox="-50 -50 100 100">
        <g class="ret-case"><circle r="34"/><path d="M-44 0H-28M28 0H44M0 -44V-28M0 28V44"/><path d="M-30 -30h10M-30 -30v10M30 -30h-10M30 -30v10M-30 30h10M-30 30v-10M30 30h-10M30 30v-10"/></g>
        <circle r="34" class="ret-c2"/>
        <path d="M-44 0H-28M28 0H44M0 -44V-28M0 28V44" class="ret-x"/>
        <path d="M-30 -30h10M-30 -30v10M30 -30h-10M30 -30v10M-30 30h10M-30 30v-10M30 30h-10M30 30v-10" class="ret-corner"/></svg>
      <svg class="ret-spin" viewBox="-50 -50 100 100"><g class="ret-case"><circle r="22"/></g><circle r="22" class="ret-c1"/></svg>
    </div>`;
  svgEl.after(fxLayer);
  const fxSvgs = Array.from(fxLayer.querySelectorAll('.fx-svg'));
  const fxGroups = fxSvgs.map((s) => s.querySelector('.zt'));
  const dangerG = d3.select(fxLayer.querySelector('.fx-danger .zt'));
  const homeGlow = fxLayer.querySelector('.home-glow');
  const selSvg = fxLayer.querySelector('.fx-sel');
  const selOutline = selSvg.querySelector('path');
  const spotSvg = fxLayer.querySelector('.fx-spot');
  const spotOutline = spotSvg.querySelector('.spot-outline');
  const spotCase = spotSvg.querySelector('.spot-case');
  const homePin = fxLayer.querySelector('.fx-homemark');
  const homeLabel = homePin.querySelector('.home-label');
  // 「基地 · TPE」: the airports whose routes are on the map (menu → airport routes), Taoyuan by default
  const homeCodes = () => (activeHubs().length ? activeHubs() : ['TPE']);
  const setHomeLabel = () => { homeLabel.textContent = t('home_label_hubs', { codes: homeCodes().join(' · ') }); };
  setHomeLabel();
  const reticle = fxLayer.querySelector('.fx-reticle');
  let reticleSize = 0;
  let homeXY = null;

  let features = [];
  const byIso = new Map();
  const centroidCache = new Map();
  const boundsCache = new Map();
  let countrySel = null;
  let dotSel = null;
  let spotIso = null;
  let selIso = null;

  async function buildFeatures(world) {
    const geoms = world.objects.countries.geometries;
    const groups = d3.group(geoms, (g) => String(g.id));
    const out = [];
    await sliced(groups, ([id, list]) => {
      let feature;
      if (list.length === 1) {
        feature = topojson.feature(world, list[0]);
      } else {
        feature = { type: 'Feature', id, properties: list[0].properties, geometry: topojson.merge(world, list) };
      }
      feature.id = id;
      state.data.worldNames.set(id, feature.properties?.name || id);
      out.push(feature);
    });
    out.push(...markerFeatures(new Set(groups.keys())));
    return out;
  }

  /** Advisory / travel-warning countries without a polygon (small overseas territories) get a marker disc. */
  function markerFeatures(skip) {
    const isos = new Set([...Object.keys(state.data.alerts?.countries || {}), ...Object.keys(state.data.warnings?.countries || {})]);
    const out = [];
    for (const iso of isos) {
      if (skip.has(iso)) continue;
      const c = state.data.countries?.[iso];
      if (!c || c.lat == null) continue;
      out.push({
        type: 'Feature', id: iso, marker: true, properties: { name: c.en },
        geometry: d3.geoCircle().center([c.lon, c.lat]).radius(0.9)(),
      });
    }
    return out; // appended after the polygons so markers sit on top of neighbouring land
  }

  /** Bounds of the land at the fit reference projection; per-feature bounds are cached on the feature. */
  function landBounds() {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const f of features) {
      if (f.id === 'AQ') continue;
      const b = f._b150 || (f._b150 = fitPath.bounds(f));
      if (b[0][0] < x0) x0 = b[0][0];
      if (b[0][1] < y0) y0 = b[0][1];
      if (b[1][0] > x1) x1 = b[1][0];
      if (b[1][1] > y1) y1 = b[1][1];
    }
    return [[x0, y0], [x1, y1]];
  }

  /** = projection.fitExtent(extent, land), from the cached reference bounds (d3-geo fit.js arithmetic). */
  function fitExtent([[ex0, ey0], [ex1, ey1]]) {
    const b = landBounds();
    const w = ex1 - ex0;
    const h = ey1 - ey0;
    const k = Math.min(w / (b[1][0] - b[0][0]), h / (b[1][1] - b[0][1]));
    projection.scale(150 * k).translate([ex0 + (w - k * (b[1][0] + b[0][0])) / 2, ey0 + (h - k * (b[1][1] + b[0][1])) / 2]);
  }

  /** Travel-warning label: "外交部 橙色避免前往" (+ "部分地區 紅色儘速離境"). */
  function warnText(iso) {
    const w = warningOf(iso);
    // a place without an entry says nothing, unless its rating cannot be determined (state.js warnGone, #41 r8)
    if (!w) return warnGone(iso)?.absence === 'unknown' ? `${t(warnMac(iso) ? 'tip_mac' : 'tip_mofa')} ${t('wl_short_unknown')}` : '';
    const mac = w.source === 'mac';
    const part = warnPartial(iso);
    return `${t(mac ? 'tip_mac' : 'tip_mofa')} ${wLevelShort(warnLevel(iso), mac)}${part ? ` · ${t('tip_wl_partial', { l: wLevelShort(part) })}` : ''}`;
  }

  function labelFor(d) {
    const lvl = levelOf(d.id);
    const rows = alertsOf(d.id).length;
    const n = rows ? groupAlerts(d.id).length : 0;
    // levels unknown (alerts.json missing or incomplete): "level unknown", never "none" (#41)
    // … and a level 0 from data that is not trusted is "no notice (to be confirmed)" (#41 r5)
    const cdc = levelsKnown() ? `${lvl ? levelShort(lvl) : zeroShort()}${n ? ` — ${t('tooltip_advisories', { n, rows })}` : ''}` : t('m_level_unknown');
    const w = warnText(d.id);
    return `${countryName(d.id)} — ${mofaMode() && w ? `${w} — ${t('tip_cdc')} ${cdc}` : `${cdc}${w ? ` — ${w}` : ''}`}`;
  }

  /** Level of the active layer: CDC 0..3, or MOFA whole-country 0..4. */
  const layerLevel = (iso) => (mofaMode() ? warnLevel(iso) : levelOf(iso));

  function classFor(d) {
    const mofa = mofaMode();
    const lvl = layerLevel(d.id);
    const filter = mofa ? state.wfilter : state.filter;
    let c = mofa ? `country wl-${lvl}` : `country lvl-${lvl}`;
    const part = mofa ? warnPartial(d.id) : 0;
    if (part) c += ` wl-part wl-part-${part}`;
    if (d.id === 'TW') c += ' home';
    if (d.marker) c += ' marker';
    if (filter.size && !filter.has(lvl)) c += ' dim';
    if (filter.size && filter.has(lvl)) c += ' lit';
    if (d.id === selIso || d.id === spotIso) c += ' focus';
    return c;
  }

  // countries shown in the panel or picked by the spotlight render in their full level colour
  function refreshFocus() {
    if (countrySel) countrySel.classed('focus', (d) => d.id === selIso || d.id === spotIso);
  }

  function fit() {
    // The map is fixed to the full viewport: use the window size (no forced layout read).
    width = Math.max(320, window.innerWidth);
    height = Math.max(240, window.innerHeight);
    svg.attr('viewBox', `0 0 ${width} ${height}`);
    fxSvgs.forEach((s) => s.setAttribute('viewBox', `0 0 ${width} ${height}`));
    const narrow = width < 760;
    const ins = getInsets?.() || null;
    if (narrow && ins) {
      // Portrait phones: fill the free band between overlays; the map is wider than the screen and pans.
      const top = Math.min(ins.top, height * 0.45);
      const bottom = Math.min(ins.bottom, height * 0.4);
      fitExtent([[-width * 0.7, top], [width * 1.7, Math.max(top + 160, height - bottom)]]);
      const home = projection([121, 23.7]);
      const [tx, ty] = projection.translate();
      projection.translate([tx + (width * 0.5 - home[0]), ty]); // centre on Taiwan
    } else {
      // wide screens: an optional docked overlay (arrivals board) reserves the left or top band
      const top = Math.max(Math.min(150, height * 0.17), Math.min(ins?.top || 0, height * 0.6));
      const left = 18 + Math.min(ins?.left || 0, width * 0.45);
      fitExtent([[left, top], [width - 18, height - 46]]);
    }
    centroidCache.clear();
    boundsCache.clear();
  }

  function redraw({ pathsReady = false } = {}) {
    sphere.attr('d', path);
    graticule.attr('d', path);
    if (countrySel) countrySel.attr('d', (d) => (pathsReady && d._d != null ? d._d : (d._d = path(d))));
    homeXY = centroid('TW');
    homePin.hidden = !homeXY;
    const tw = byIso.get('TW');
    homeGlow.setAttribute('d', tw ? tw._d || path(tw) : '');
    renderDanger();
    renderPatterns();
    renderDots();
    if (state.selected) setSelected(state.selected);
    if (spotIso) setSpotlight(spotIso);
    updateScaled();
  }

  /** Create the country paths (only new features get elements and handlers; attributes are set for all). */
  function bindCountries() {
    countrySel = gCountries.selectAll('path.country')
      .data(features, (d) => d.id)
      .join((enter) => enter.append('path').call(setupCountry))
      .attr('class', classFor)
      .attr('tabindex', tabFor)
      .attr('aria-label', labelFor);
  }

  function setupCountry(sel) {
    sel
      .attr('id', (d) => `c-${d.id}`)
      .attr('data-iso', (d) => d.id)
      .attr('d', (d) => d._d)
      .attr('role', 'button')
      .on('pointerenter pointermove', (ev, d) => {
        if (liesStill(ev)) return;
        if (onHeader(ev)) unhover();
        else if (hovered === d.id) moveTip(ev.clientX, ev.clientY); else hover(d, ev);
      })
      .on('pointerleave', () => unhover())
      .on('focus', (ev, d) => {
        const b = ev.target.getBoundingClientRect();
        hover(d, { clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 });
      })
      .on('blur', () => unhover())
      .on('click', (ev, d) => onOpen(d.id))
      .on('keydown', (ev, d) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          onOpen(d.id);
        } else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); moveFocus(d.id, 1); }
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(d.id, -1); }
        else if (ev.key === 'Home') { ev.preventDefault(); moveFocus(d.id, 'home'); }
        else if (ev.key === 'End') { ev.preventDefault(); moveFocus(d.id, 'end'); }
      });
  }

  /** First render, cut into short tasks: features, reference bounds, fit, paths, then one DOM pass. */
  async function render() {
    features = await buildFeatures(state.data.world);
    features.forEach((f) => byIso.set(f.id, f));
    await sliced(features, (f) => { if (f.id !== 'AQ') f._b150 = fitPath.bounds(f); });
    fit();
    await sliced(features, (f) => { f._d = path(f); });
    bindCountries();
    redraw({ pathsReady: true });
  }

  /** Marker discs for countries that appear only in data loaded after the first render (travel warnings). */
  function syncMarkers() {
    const extra = markerFeatures(new Set(byIso.keys()));
    if (!extra.length) return;
    for (const f of extra) {
      f._d = path(f);
      features.push(f);
      byIso.set(f.id, f);
    }
    bindCountries();
  }

  // Keyboard: the map is ONE tab stop (it used to be 249, in front of the header controls). Tab lands on one country;
  // the arrow keys walk the countries that have a rating (highest level first, then by name), Home / End jump to the
  // ends, Enter / Space opens the panel.
  const reachable = (d) => layerLevel(d.id) > 0 || warnPartial(d.id) || d.id === 'TW';
  let rovingIso = null;
  function keyOrder() {
    return features.filter(reachable).sort((a, b) => layerLevel(b.id) - layerLevel(a.id)
      || countryName(a.id).localeCompare(countryName(b.id)));
  }
  function tabFor(d) {
    if (!reachable(d)) return -1;
    if (!rovingIso || !byIso.has(rovingIso) || !reachable(byIso.get(rovingIso))) rovingIso = keyOrder()[0]?.id || null;
    return d.id === rovingIso ? 0 : -1;
  }
  function moveFocus(from, step) {
    const list = keyOrder();
    if (!list.length) return;
    const i = list.findIndex((f) => f.id === from);
    const next = step === 'home' ? list[0] : step === 'end' ? list[list.length - 1] : list[(Math.max(0, i) + step + list.length) % list.length];
    rovingIso = next.id;
    countrySel.attr('tabindex', tabFor);
    document.getElementById(`c-${next.id}`)?.focus({ preventScroll: true });
  }

  /** Tooltip rows with both official ratings side by side (active layer first). */
  function ratingRows(iso, n, rows) {
    const lvl = levelOf(iso);
    const cdc = levelsKnown()
      ? `<div class="tip-rate"><span class="tip-src">${esc(t('tip_cdc'))}</span>${badge(lvl, lvl ? levelShort(lvl) : zeroShort(), 'badge-sm')}<span class="tip-rate-x">${esc(t('tooltip_advisories', { n, rows }))}</span></div>`
      : `<div class="tip-rate"><span class="tip-src">${esc(t('tip_cdc'))}</span><span class="badge lvl-unknown badge-sm">${esc(t('m_level_unknown'))}</span></div>`;
    const w = warningOf(iso);
    let mofa = '';
    if (w) {
      const mac = w.source === 'mac';
      const part = warnPartial(iso);
      mofa = `<div class="tip-rate"><span class="tip-src">${esc(t(mac ? 'tip_mac' : 'tip_mofa'))}</span>${wbadge(warnLevel(iso), wLevelShort(warnLevel(iso), mac), 'badge-sm')}${part ? `<span class="tip-rate-x">${esc(t('tip_wl_partial', { l: '' }))}${wbadge(part, wLevelShort(part), 'badge-xs')}</span>` : ''}</div>`;
    } else if (warnGone(iso)?.absence === 'unknown') {
      mofa = `<div class="tip-rate"><span class="tip-src">${esc(t(warnMac(iso) ? 'tip_mac' : 'tip_mofa'))}</span><span class="badge lvl-unknown badge-sm">${esc(t('wl_short_unknown'))}</span></div>`;
    }
    return mofaMode() ? mofa + cdc : cdc + mofa;
  }

  let hovered = null;
  function hover(d, ev) {
    hovered = d.id;
    const lvl = levelOf(d.id);
    const hl = mofaMode() ? `wl-${warnLevel(d.id)}` : `lvl-${lvl}`;
    hoverOutline.attr('d', d._d).attr('class', `outline hover-outline ${hl}${d.id === 'TW' ? ' home' : ''}`).classed('on', true);
    const rows = alertsOf(d.id).length;
    const n = rows ? groupAlerts(d.id).length : 0;
    const flights = routesTo(d.id);
    const dep = d3.sum(flights, (r) => r.departures);
    const arr = d3.sum(flights, (r) => r.arrivals);
    const home = d.id === 'TW';
    const head = mofaMode() && warningOf(d.id)
      ? wbadge(warnLevel(d.id), wLevelShort(warnLevel(d.id), warningOf(d.id).source === 'mac'))
      : badge(lvl);
    showTip(`
      <div class="tip-head">${head}<span class="tip-iso">${esc(d.id.length === 2 ? d.id : '')}</span></div>
      <div class="tip-name">${esc(countryName(d.id))}</div>
      <div class="tip-alt">${esc(countryAltName(d.id))}</div>
      ${home ? `<div class="tip-row">${esc(t('tooltip_home_hubs', { names: homeCodes().map((c) => `${t(`hub_${c}`)} ${c}`).join(t('list_sep')) }))}</div>` : ratingRows(d.id, n, rows)}
      ${flights.length ? `<div class="tip-row tip-flights">✈ ${esc(t('tooltip_flights', { d: dep, a: arr }))}</div>` : ''}
      ${!home ? `<div class="tip-hint">${esc(t('tooltip_click'))}</div>` : ''}`, ev.clientX, ev.clientY);
    emit('map:hover', d.id);
  }
  function unhover() {
    hovered = null;
    hoverOutline.classed('on', false);
    hideTip();
    emit('map:hover', null);
  }

  /** Pattern of a country on the active layer: 3 hatching (CDC level 3 / MOFA red), 2 dots (CDC level 2 / MOFA orange), 0 none. */
  function patOf(iso) {
    const lvl = layerLevel(iso);
    if (mofaMode()) return lvl >= 3 ? lvl - 1 : 0;
    return lvl >= 2 ? lvl : 0;
  }
  const patEls = [...svgEl.querySelectorAll('pattern.pat')];
  function renderPatterns() {
    const filter = mofaMode() ? state.wfilter : state.filter;
    const rows = state.patterns
      ? features.filter((f) => patOf(f.id) && f.id !== 'TW' && (!filter.size || filter.has(layerLevel(f.id))))
      : [];
    gPat.selectAll('path').data(rows, (f) => f.id).join('path')
      .attr('class', (f) => `pat-${patOf(f.id)}`)
      .attr('d', (f) => f._d || path(f));
    svgEl.classList.toggle('has-patterns', rows.length > 0);
  }

  // Breathing outline on the top level of the active layer (CDC L3 / MOFA red).
  function renderDanger() {
    const mofa = mofaMode();
    fxLayer.classList.toggle('is-mofa', mofa);
    const l3 = features.filter((f) => (mofa ? warnLevel(f.id) === 4 : levelOf(f.id) === 3));
    const rows = l3.flatMap((f) => [{ f, halo: true }, { f, halo: false }]);
    dangerG.selectAll('path').data(rows).join('path')
      .attr('class', (r) => (r.halo ? 'halo' : null))
      .attr('d', (r) => r.f._d || path(r.f));
  }

  /** Destinations of every switched-on airport, one dot each: { iata, city_*, country, lat, lon, by: [{ code, route }] }. */
  function dotData() {
    const by = new Map();
    for (const code of activeHubs()) {
      for (const r of hubData(code).routes) {
        if (!by.has(r.iata)) by.set(r.iata, { ...r, by: [] });
        const d = by.get(r.iata);
        d.by.push({ code, r });
        d.tot = (d.tot || 0) + (r.departures || 0) + (r.arrivals || 0);
      }
    }
    return [...by.values()];
  }

  function renderDots() {
    const routes = dotData();
    dotSel = gDots.selectAll('g.dest')
      .data(routes, (r) => r.iata)
      .join((enter) => {
        const g = enter.append('g').attr('class', 'dest');
        g.append('circle').attr('class', 'dest-halo');
        g.append('circle').attr('class', 'dest-dot');
        return g;
      })
      .attr('data-iata', (r) => r.iata)
      .attr('data-hubs', (r) => r.by.map((b) => b.code).join(' '))
      .attr('data-x', (r) => projection([r.lon, r.lat])[0])
      .attr('data-y', (r) => projection([r.lon, r.lat])[1])
      .on('pointerenter', (ev, r) => {
        const city = state.lang === 'en' ? r.city_en : r.city_zh;
        const alt = state.lang === 'en' ? r.city_zh : r.city_en;
        const multi = r.by.length > 1 || r.by[0].code !== 'TPE';
        const rows = r.by.map(({ code, r: x }) => {
          const al = (x.airlines || []).join(' · ');
          return `${multi ? `<div class="tip-hub"><i class="hub-dot hub-${code.toLowerCase()}" aria-hidden="true"></i>${esc(t(`hub_${code}`))} ${esc(code)}</div>` : ''}
          <div class="tip-grid">
            <span>${esc(t('flights_dep'))}</span><b class="out">${fmtNum(x.departures)}</b>
            <span>${esc(t('flights_arr'))}</span><b class="in">${fmtNum(x.arrivals)}</b>
          </div>
          ${al ? `<div class="tip-row">${esc(t('tooltip_airlines'))}: <span class="mono">${esc(al)}</span></div>` : ''}`;
        }).join('');
        showTip(`
          <div class="tip-head"><span class="tip-iata">${esc(r.iata)}</span><span class="tip-iso">${esc(r.country || '')}</span></div>
          <div class="tip-name">${esc(city)}</div><div class="tip-alt">${esc(alt)}</div>
          ${rows}`,
        ev.clientX, ev.clientY);
      })
      .on('pointermove', (ev) => moveTip(ev.clientX, ev.clientY))
      .on('pointerleave', hideTip);
    updateScaled();
  }

  // Keep dots constant on screen regardless of zoom; mirror the zoom onto the fx overlays.
  function updateScaled() {
    const k = transform.k;
    const tr = transform.toString();
    fxGroups.forEach((g) => g.setAttribute('transform', tr));
    // patterns keep their size on screen at any zoom
    patEls.forEach((el) => el.setAttribute('patternTransform', `scale(${1 / k})`));
    if (homeXY) {
      const [x, y] = transform.apply(homeXY);
      homePin.style.transform = `translate(${x}px, ${y}px)`;
    }
    if (spotIso) {
      const c = centroid(spotIso);
      if (c) {
        const [x, y] = transform.apply(c);
        reticle.style.transform = `translate(${x}px, ${y}px)`;
        // size the reticle to the country on screen so it stays legible on large countries
        const b = largestBounds(spotIso);
        if (b) {
          const side = Math.min(b[1][0] - b[0][0], b[1][1] - b[0][1]) * k;
          const size = Math.round(Math.max(90, Math.min(240, side * 0.6)));
          if (size !== reticleSize) { reticleSize = size; reticle.style.setProperty('--ret-size', `${size}px`); }
        }
      }
    }
    if (dotSel) {
      dotSel.attr('transform', function () {
        return `translate(${this.getAttribute('data-x')},${this.getAttribute('data-y')}) scale(${1 / k})`;
      });
      dotSel.select('.dest-dot').attr('r', (r) => 1.8 + Math.sqrt(r.tot) * 0.45);
      dotSel.select('.dest-halo').attr('r', (r) => 5 + Math.sqrt(r.tot) * 0.9);
    }
  }

  // ---- zoom ----
  // Phones: at the world view one finger only taps (a stray drag no longer moves the map or opens a neighbour);
  // two fingers pan and pinch, and once zoomed in one finger pans as usual.
  const phone = typeof matchMedia === 'function' ? matchMedia('(max-width: 760px)') : null;
  const zoom = d3.zoom()
    .scaleExtent([1, 14])
    .filter((ev) => {
      if (ev.type.startsWith('touch') && phone?.matches) return (ev.touches?.length || 0) > 1 || transform.k > 1.01;
      return (!ev.ctrlKey || ev.type === 'wheel') && !ev.button;
    })
    .on('start', (ev) => { if (!ev.sourceEvent) unhover(); }) // map moves under a still pointer
    .on('zoom', (ev) => {
      transform = ev.transform;
      gZoom.attr('transform', transform);
      svgEl.style.setProperty('--k', transform.k);
      updateScaled();
      zoomListeners.forEach((fn) => fn(transform, ev.sourceEvent));
      if (ev.sourceEvent) emit('map:user', ev.sourceEvent.type);
    });
  svg.call(zoom).on('dblclick.zoom', null).on('dblclick', () => reset());

  function setExtent() {
    const [[sx0, sy0], [sx1, sy1]] = path.bounds({ type: 'Sphere' });
    zoom.extent([[0, 0], [width, height]])
      .translateExtent([
        [Math.min(0, sx0) - width * 0.3, Math.min(0, sy0) - height * 0.3],
        [Math.max(width, sx1) + width * 0.3, Math.max(height, sy1) + height * 0.3],
      ]);
  }

  function dur(ms) { return reducedMotion() ? 0 : ms; }

  function reset(ms = 900) {
    svg.transition().duration(dur(ms)).call(zoom.transform, d3.zoomIdentity);
  }
  function zoomBy(factor) {
    svg.transition().duration(dur(350)).call(zoom.scaleBy, factor);
  }

  function centroid(iso) {
    if (centroidCache.has(iso)) return centroidCache.get(iso);
    const f = byIso.get(iso);
    let c = null;
    if (f) {
      const b = largestBounds(iso);
      const cand = path.centroid(largestPart(f));
      c = Number.isFinite(cand[0]) ? cand : [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2];
    }
    centroidCache.set(iso, c);
    return c;
  }

  function largestPart(f) {
    const g = f.geometry;
    if (!g || g.type !== 'MultiPolygon') return f;
    let best = null;
    let bestA = -1;
    for (const coords of g.coordinates) {
      const p = { type: 'Polygon', coordinates: coords };
      const a = d3.geoArea(p);
      if (a > bestA) { bestA = a; best = p; }
    }
    return best;
  }

  function largestBounds(iso) {
    if (boundsCache.has(iso)) return boundsCache.get(iso);
    const f = byIso.get(iso);
    const b = f ? path.bounds(largestPart(f)) : null;
    boundsCache.set(iso, b);
    return b;
  }

  /** Smoothly zoom so `iso` fills the free area (pad = space taken by overlays). */
  function flyTo(iso, { pad = {}, maxScale = 5, ms = 1600 } = {}) {
    const b = largestBounds(iso);
    if (!b) return false;
    const [[x0, y0], [x1, y1]] = b;
    // wide screens: also keep clear of a docked overlay (arrivals board on the left / top)
    const ins = width >= 760 ? getInsets?.() : null;
    const left = Math.max(pad.left ?? 0, ins?.left ?? 0);
    const right = pad.right ?? 0;
    const top = Math.max(pad.top ?? 0, ins?.top ?? 0);
    const bottom = pad.bottom ?? 0;
    const aw = Math.max(120, width - left - right);
    const ah = Math.max(120, height - top - bottom);
    const k = clamp(0.42 / Math.max((x1 - x0) / aw, (y1 - y0) / ah), 1.3, maxScale);
    const [cx, cy] = centroid(iso) || [(x0 + x1) / 2, (y0 + y1) / 2];
    const tx = left + aw / 2 - k * cx;
    const ty = top + ah / 2 - k * cy;
    svg.interrupt().transition().duration(dur(ms)).ease(d3.easeCubicInOut)
      .call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
    return true;
  }

  /** Smoothly zoom so a set of [lon, lat] points fills the free area (same padding rules as flyTo). */
  function fitPoints(lonlats, { pad = {}, maxScale = 6, ms = 1600 } = {}) {
    const pts = lonlats.map((p) => projection(p)).filter((p) => p && Number.isFinite(p[0]));
    if (!pts.length) return false;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const ins = width >= 760 ? getInsets?.() : null;
    const left = Math.max(pad.left ?? 0, ins?.left ?? 0);
    const top = Math.max(pad.top ?? 0, ins?.top ?? 0);
    const aw = Math.max(120, width - left - (pad.right ?? 0));
    const ah = Math.max(120, height - top - (pad.bottom ?? 0));
    const k = clamp(0.88 / Math.max((x1 - x0) / aw, (y1 - y0) / ah, 1e-6), 1, maxScale);
    const tx = left + aw / 2 - k * (x0 + x1) / 2;
    const ty = top + ah / 2 - k * (y0 + y1) / 2;
    svg.interrupt().transition().duration(dur(ms)).ease(d3.easeCubicInOut)
      .call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
    return true;
  }

  function setSelected(iso) {
    const f = iso && byIso.get(iso);
    selIso = f ? iso : null;
    refreshFocus();
    selOutline.setAttribute('d', f ? f._d || path(f) : '');
    selSvg.toggleAttribute('hidden', !f); // SVG elements have no .hidden property: toggle the attribute
  }

  // Compositor-only pulse (opacity on an overlay element), restarted without a forced reflow.
  function pulse(el, keyframes, opts) {
    if (reducedMotion() || !el.animate) return;
    el.getAnimations?.().forEach((a) => a.cancel());
    el.animate(keyframes, opts);
  }

  function setSpotlight(iso) {
    spotIso = iso && byIso.has(iso) ? iso : null;
    const f = spotIso && byIso.get(spotIso);
    const spotD = f ? f._d || path(f) : '';
    spotOutline.setAttribute('d', spotD);
    spotCase.setAttribute('d', spotD);
    spotSvg.toggleAttribute('hidden', !f);
    refreshFocus();
    reticle.hidden = !f;
    if (f) {
      pulse(spotSvg, [{ opacity: 0 }, { opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }, { opacity: 0.9 }],
        { duration: 3600, easing: 'ease-out' });
      // the pin itself carries the position transform, so the zoom-in runs on its inner svg
      pulse(reticle.querySelector('.ret-static'), [{ opacity: 0, transform: 'scale(1.6)' }, { opacity: 1, transform: 'scale(1)' }],
        { duration: 700, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    updateScaled();
  }

  function applyFilter() {
    if (countrySel) countrySel.attr('class', classFor);
    renderPatterns();
  }

  /** Re-colour after a layer switch or when the travel warnings arrive. */
  function applyLayer() {
    if (!countrySel) return;
    syncMarkers(); // warnings.json arriving after the first render may add marker discs for small territories
    countrySel.attr('class', classFor).attr('tabindex', tabFor).attr('aria-label', labelFor);
    svg.attr('aria-label', t(mofaMode() ? 'map_label_mofa' : 'map_label'));
    renderDanger();
    renderPatterns();
  }

  function relabel() {
    svg.attr('aria-label', t(mofaMode() ? 'map_label_mofa' : 'map_label'));
    setHomeLabel();
    if (countrySel) countrySel.attr('aria-label', labelFor);
  }

  function resize() {
    if (!features.length) return;
    fit();
    setExtent();
    redraw();
    svg.call(zoom.transform, d3.zoomIdentity);
    resizeListeners.forEach((fn) => fn());
  }

  async function init() {
    await render();
    setExtent();
  }

  return {
    init,
    resize,
    reset,
    zoomBy,
    flyTo,
    fitPoints,
    setSelected,
    setSpotlight,
    applyFilter,
    applyLayer,
    applyPatterns: renderPatterns,
    relabel,
    renderDots,
    setHomeLabel,
    centroid,
    has: (iso) => byIso.has(iso),
    projection,
    size: () => [width, height],
    transform: () => transform,
    onZoom: (fn) => zoomListeners.add(fn),
    onResize: (fn) => resizeListeners.add(fn),
    setDotsVisible: (v) => gDots.style('display', v ? null : 'none'),
  };
}
