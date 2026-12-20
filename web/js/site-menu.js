// The "Menu" button of every page other than the map (index.html has its own menu with the map's switches, app.js):
// the site's other pages, and this page's display settings (language, text size, light / dark), labelled and with
// their state. The settings press the page's own header buttons ([data-testid="lang-toggle" | "textsize-toggle" |
// "theme-toggle"]), so each page keeps its own storage keys and handlers; on phones those header buttons may be
// hidden (the page's stylesheet) because they live here.
// A page with two views for two kinds of visitor (the quick check: <html data-role="public|officer">, js/m.js) also gets
// a "Role" section: choosing one sends the page a `safetravel:role` event; the page changes its own state and
// attribute, which this menu follows. Any button marked data-site-menu-open="role" opens the menu on that section.
//
// Markup: <button data-site-menu data-page="m|trip|malaria|arrivals|help" data-testid="menu-toggle"> with an icon and
// <span class="sm-label">. Everything else is built here with DOM calls (no HTML strings).
import './util.js'; // links to other pages carry this visit's ?lang= (util.js langHref, installed on import)

const SIZES = ['s', 'm', 'l', 'xl'];
const ICONS = {
  map: ['M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z', 'M9 4v13.5M15 6.5V20'],
  m: ['M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M11 17.5h2'],
  trip: ['M7 7.5h10a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9.5a2 2 0 0 1 2-2z', 'M9 7.5V5.5h6v2M9 12h6M9 15h4'],
  arrivals: ['M3 20.5h18', 'M4.2 8.6l1.7-.4 2.6 2.7 3.9-1-3-5.6 2.1-.5 5 5 3.4-.9a1.5 1.5 0 0 1 .8 2.9L7.9 14.5a1.9 1.9 0 0 1-2-.8z'],
  slides: ['M5 3.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 14V5A1.5 1.5 0 0 1 5 3.5z', 'M12 15.5v4M8.5 20.5h7M7.5 8h9M7.5 11h5.5'],
  help: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.6M12 16.8v.2'],
  close: ['M6 6l12 12M18 6L6 18'],
};
// [page id, href, zh title, zh note, en title, en note]
const PAGES = [
  ['map', './', '全球旅遊疫情情報板', '世界地圖依疫情建議等級上色，含國家面板、航線與入境航班看板', 'Travel health map', 'World map coloured by advisory level, with country panels, routes and the arrivals board'],
  ['m', 'm.html', '旅遊疫情快查', '手機推薦：搜尋優先、字大、不載入地圖，可選檢疫同仁或一般民眾', 'Quick check', 'Best on phones: search first, large text, no map; for quarantine staff or travellers'],
  ['trip', 'trip.html', '出國前查詢', '外交部旅遊警示與疾管署疫情建議並列，含目的地天氣', 'Trip check', 'MOFA travel warnings and Taiwan CDC advisories side by side, with destination weather'],
  ['arrivals', 'arrivals.html', '入境航班看板（全螢幕）', '可選機場、檢疫站與時段，只看第二級以上地區的班機', 'Arrivals board (full screen)', 'Pick the airport, checkpoint and time window; show only flights from level 2+ areas'],
  ['slides', 'slide.html', '衛教海報輪播', '機場檢疫站螢幕用的疾管署衛教海報', 'Health posters', 'Taiwan CDC health posters for airport quarantine screens'],
  ['help', 'help.html', '使用說明', '每個頁面與功能怎麼用、等級說明、資料來源、常見問題', 'Help', 'How every page and feature works, the levels, data sources and FAQ'],
];
const TEXT = {
  zh: { label: '選單', title: '功能與頁面', close: '關閉選單', pages: '其他頁面', here: '顯示設定', lang: '語言', langTo: 'English', size: '文字大小',
    theme: '外觀', light: '淺色', dark: '深色', s: '小', m: '標準', l: '大', xl: '特大',
    role: '身分', public: '一般民眾', officer: '檢疫同仁',
    publicNote: '一般民眾：出國前查目的地的疫情建議、旅遊警示與近期疫情。', officerNote: '檢疫同仁：入境航班、出發地疫情等級與重點疾病。' },
  en: { label: 'Menu', title: 'Pages and settings', close: 'Close menu', pages: 'Other pages', here: 'Display', lang: 'Language', langTo: '中文', size: 'Text size',
    theme: 'Appearance', light: 'Light', dark: 'Dark', s: 'Small', m: 'Standard', l: 'Large', xl: 'Extra large',
    role: 'Role', public: 'Traveller', officer: 'Quarantine staff',
    publicNote: 'Traveller: health notices, travel warnings and recent outbreaks for your destination.',
    officerNote: 'Quarantine staff: inbound flights, origin notice levels and key diseases.' },
};

// The country this page shows, read from its address (m.html#/c/JP, trip.html#JP): the links to the other pages with a
// country view open the same one. From the quick check the trip page also learns where the visitor came from
// (?from=m), so its header link leads back there (js/trip.js).
function hereIso(page) {
  const m = page === 'm' ? /^#\/c\/([A-Z]{2})$/.exec(location.hash) : page === 'trip' ? /^#([A-Z]{2})$/.exec(location.hash) : null;
  return m ? m[1] : '';
}
function pageHref(id, href, page) {
  const iso = hereIso(page);
  if (id === 'trip') return `trip.html${page === 'm' ? '?from=m' : ''}${iso ? `#${iso}` : ''}`;
  if (!iso) return href;
  return id === 'm' ? `m.html#/c/${iso}` : id === 'map' ? `./#/country/${iso}` : href;
}

const root = document.documentElement;
const isEn = () => (root.lang || '').toLowerCase().startsWith('en');
const tx = (k) => TEXT[isEn() ? 'en' : 'zh'][k];
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
// the page's own header buttons (the first match: m.html marks its text-size button with the same test id)
const own = (id) => document.querySelector(`[data-testid="${id}"]`);
const curSize = () => (SIZES.includes(root.dataset.ts) ? root.dataset.ts : 'xl'); // js/textsize.js `current`
const curTheme = () => (root.dataset.theme === 'light' ? 'light' : 'dark');
const curRole = () => (root.dataset.role === 'officer' || root.dataset.role === 'public' ? root.dataset.role : '');

function init(btn) {
  const page = btn.dataset.page || '';
  const dlg = el('div', 'sm');
  dlg.id = 'site-menu';
  dlg.hidden = true;
  dlg.dataset.testid = 'site-menu';
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
  dlg.setAttribute('aria-labelledby', 'sm-title');
  const sheet = el('div', 'sm-sheet');
  dlg.append(sheet);
  document.body.append(dlg);
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-controls', 'site-menu');
  btn.setAttribute('aria-expanded', 'false');

  function seg(labelKey, id, options, current, pick) {
    const row = el('div', 'sm-row');
    const lab = el('span', 'sm-row-name', tx(labelKey));
    lab.id = `sm-${id}`;
    const group = el('div', 'sm-seg');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', lab.id);
    group.dataset.testid = `sm-${id}`;
    for (const o of options) {
      const b = el('button', '', tx(o));
      b.type = 'button';
      b.dataset.value = o;
      b.setAttribute('aria-pressed', String(o === current));
      b.addEventListener('click', () => pick(o)); // the observer below re-renders and keeps the focus
      group.append(b);
    }
    row.append(lab, group);
    return row;
  }

  function render() {
    const label = btn.querySelector('.sm-label');
    if (label) label.textContent = tx('label');
    btn.title = tx('title');
    btn.setAttribute('aria-label', tx('label'));
    const head = el('div', 'sm-head');
    const h = el('h2', '', tx('title'));
    h.id = 'sm-title';
    const x = el('button', 'sm-close');
    x.type = 'button';
    x.title = tx('close');
    x.setAttribute('aria-label', tx('close'));
    x.append(icon('close'));
    x.addEventListener('click', () => open(false));
    head.append(h, x);

    const list = el('ul', 'sm-list');
    list.dataset.testid = 'sm-pages';
    for (const [id, href, zh, zhNote, en, enNote] of PAGES) {
      if (id === page) continue;
      const a = el('a', `sm-item${id === 'm' ? ' sm-hot' : ''}`);
      a.setAttribute('href', pageHref(id, href, page));
      a.dataset.page = id;
      const text = el('span', 'sm-text');
      text.append(el('b', '', isEn() ? en : zh), el('small', '', isEn() ? enNote : zhNote));
      const go = el('span', 'sm-go', '›');
      go.setAttribute('aria-hidden', 'true');
      a.append(icon(id), text, go);
      const li = el('li');
      li.append(a);
      list.append(li);
    }

    const rows = [];
    const lang = own('lang-toggle');
    if (lang) {
      const row = el('div', 'sm-row');
      const b = el('button', 'sm-lang', tx('langTo'));
      b.type = 'button';
      b.lang = isEn() ? 'zh-Hant' : 'en';
      b.dataset.testid = 'sm-lang';
      b.addEventListener('click', () => lang.click()); // the page's handler changes <html lang>: the observer re-renders
      row.append(el('span', 'sm-row-name', tx('lang')), b);
      rows.push(row);
    }
    const size = own('textsize-toggle');
    if (size) {
      rows.push(seg('size', 'size', SIZES, curSize(), (v) => {
        for (let i = 0; i < SIZES.length && curSize() !== v; i++) size.click(); // the button cycles s → m → l → xl
      }));
    }
    const theme = own('theme-toggle');
    if (theme) rows.push(seg('theme', 'theme', ['light', 'dark'], curTheme(), (v) => { if (curTheme() !== v) theme.click(); }));

    sheet.replaceChildren(head, el('h3', 'sm-sec', tx('pages')), list);
    const role = curRole();
    if (role) {
      const name = el('h3', 'sm-sec', tx('role'));
      name.id = 'sm-role';
      const group = el('div', 'sm-seg sm-seg-wide');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-labelledby', name.id);
      group.dataset.testid = 'sm-role';
      for (const o of ['public', 'officer']) {
        const b = el('button', '', tx(o));
        b.type = 'button';
        b.dataset.value = o;
        b.setAttribute('aria-pressed', String(o === role));
        // the page changes <html data-role>: the observer below re-renders and keeps the focus
        b.addEventListener('click', () => { if (curRole() !== o) window.dispatchEvent(new CustomEvent('safetravel:role', { detail: o })); });
        group.append(b);
      }
      const note = el('p', 'sm-note', tx(`${role}Note`));
      note.dataset.testid = 'sm-role-note';
      sheet.append(name, group, note);
    }
    if (rows.length) sheet.append(el('h3', 'sm-sec', tx('here')), ...rows);
  }

  let opener = btn; // what opened the menu: the focus returns there
  function open(v, { from = btn, focus = '' } = {}) {
    if (v === !dlg.hidden) return;
    if (v) {
      opener = from;
      render();
      // wide screens: the panel hangs under the button (site-menu.css reads --sm-top)
      dlg.style.setProperty('--sm-top', `${Math.max(8, Math.round(btn.getBoundingClientRect().bottom) + 6)}px`);
    }
    dlg.hidden = !v;
    btn.setAttribute('aria-expanded', String(v));
    root.classList.toggle('sm-open', v);
    if (v) {
      const first = (focus && sheet.querySelector(focus)) || sheet.querySelector('.sm-item');
      first?.focus();
      if (focus) first?.scrollIntoView({ block: 'nearest' });
    } else (opener?.isConnected && !opener.hidden ? opener : btn).focus();
  }

  btn.addEventListener('click', () => open(dlg.hidden));
  // <button data-site-menu-open="role">: the menu opens on that section, on its current choice
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-site-menu-open]');
    if (b) open(true, { from: b, focus: `[data-testid="sm-${b.dataset.siteMenuOpen}"] [aria-pressed="true"]` });
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) open(false); }); // a tap outside the sheet
  // aria-modal: Tab stays inside the open menu
  dlg.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = [...dlg.querySelectorAll('a[href], button:not([disabled])')].filter((n) => n.getClientRects().length);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dlg.hidden) { e.stopPropagation(); open(false); } }, true);
  // following a link leaves the page; coming back from the back-forward cache must not show the menu still open
  window.addEventListener('pageshow', (e) => { if (e.persisted) open(false); });
  // the page changed its language, theme, text size or role (its own buttons, or this menu asking)
  new MutationObserver(() => {
    if (dlg.hidden) {
      const label = btn.querySelector('.sm-label');
      if (label) label.textContent = tx('label');
      btn.title = tx('title');
      btn.setAttribute('aria-label', tx('label'));
      return;
    }
    const at = document.activeElement?.closest?.('[data-testid], [data-value], [data-page]');
    const key = at && dlg.contains(at) ? (at.dataset.value ? `[data-testid="${at.parentElement.dataset.testid}"] [data-value="${at.dataset.value}"]`
      : at.dataset.page ? `.sm-item[data-page="${at.dataset.page}"]` : `[data-testid="${at.dataset.testid}"]`) : '';
    render();
    if (key) sheet.querySelector(key)?.focus();
  }).observe(root, { attributes: true, attributeFilter: ['lang', 'data-theme', 'data-ts', 'data-role'] });
  render();
}

const button = document.querySelector('[data-site-menu]');
if (button) init(button);
