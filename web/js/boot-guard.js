// Every page (classic script, no CSP hash needed). Two guards.
//
// 1. Framed by another website (clickjacking). GitHub Pages cannot send X-Frame-Options or frame-ancestors, and a
//    <meta> CSP cannot carry frame-ancestors (the intranet mirror's nginx sends both). So when this page sits in a frame
//    whose top page is another origin, it leaves for framed.html — a static notice with a link that opens the site
//    itself — before any page code draws. Frames on the same origin are allowed, like frame-ancestors 'self'.
//    "localhost" is exempt so a development preview pane can show the pages.
(function () {
  if (window.top === window.self || location.hostname === 'localhost') return;
  try { if (window.top.location.origin === location.origin) return; } catch (e) { /* another origin: reading it throws */ }
  window.safetravelFramed = true;
  document.documentElement.style.display = 'none';
  location.replace('framed.html');
})();

// 2. Recover from a half-updated browser cache.
// GitHub Pages lets browsers keep each file for 10 minutes. Right after a deploy a browser can hold an old copy of one
// module next to the new copy of another; the new one may import something the old one lacks, and then the page's
// whole module graph refuses to start (blank page, as on 2026-11-05). Each page's entry module marks <html data-booted>
// as its first act. If the page has loaded and that mark is missing, re-download every script / stylesheet the page
// used straight from the server (cache: 'reload' also refreshes the browser cache) and reload — at most twice per tab
// session, so a real bug can never cause a reload loop. The re-download has an overall deadline (one hung request
// must not leave a blank page forever); when it runs out, or the page still does not start after two tries, a plain
// notice with links to the Taiwan CDC website and the quick-check page takes the page's place instead.
// A request that hangs during the first load holds back the load event itself (#60): BOOT_DEADLINE_MS after this
// script runs, a page that has neither started nor finished loading shows the same notice — without reloading (a
// reload would wait on the same request) — and the notice removes itself if the page starts after all.
// The notice is a labelled alert dialog: focus moves to its heading, the page behind it is hidden from screen readers,
// and every link and the Reload button work by keyboard.
(function () {
  var KEY = 'safetravel.recover';
  var DEADLINE_MS = 8000;
  var BOOT_DEADLINE_MS = 20000;
  function sameSite(u) {
    try { return !!u && new URL(u).origin === location.origin && u.indexOf('/data/') < 0; } catch (e) { return false; }
  }
  function urls() {
    var out = [];
    try {
      performance.getEntriesByType('resource').forEach(function (e) {
        if (/\.(m?js|css)(\?|#|$)/.test(e.name) && sameSite(e.name)) out.push(e.name);
      });
    } catch (e) { /* no resource timing */ }
    var tags = document.querySelectorAll('script[src], link[rel="stylesheet"]');
    for (var i = 0; i < tags.length; i++) {
      var u = tags[i].src || tags[i].href;
      if (sameSite(u) && out.indexOf(u) < 0) out.push(u);
    }
    return out;
  }
  /** Re-download the page's code; resolves true when done, false when the deadline ran out first. */
  function refetch() {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var jobs = urls().map(function (u) {
      return fetch(u, ctl ? { cache: 'reload', signal: ctl.signal } : { cache: 'reload' }).catch(function () {});
    });
    var timer;
    var deadline = new Promise(function (resolve) { timer = setTimeout(function () { resolve(false); }, DEADLINE_MS); });
    return Promise.race([Promise.all(jobs).then(function () { return true; }), deadline]).then(function (done) {
      clearTimeout(timer);
      if (!done && ctl) ctl.abort();
      return done;
    });
  }
  // Static notice (no page code needed): both languages, official links. Built with DOM calls, styled through the
  // CSSOM (the pages' CSP allows no inline style attributes), using the page theme's colours when they exist.
  function el(tag, text, props) {
    var e = document.createElement(tag);
    if (text) e.textContent = text;
    for (var k in props || {}) e[k] = props[k];
    return e;
  }
  var hidden = [];
  function removeFallback() {
    var box = document.getElementById('boot-fallback');
    if (!box) return;
    box.remove();
    hidden.forEach(function (n) { n.removeAttribute('aria-hidden'); });
    hidden = [];
    document.documentElement.style.overflow = '';
  }
  function showFallback(reason) {
    if (document.getElementById('boot-fallback') || !document.body) return;
    var box = el('div', '', { id: 'boot-fallback' });
    box.setAttribute('role', 'alert');
    box.setAttribute('aria-labelledby', 'boot-fallback-title');
    box.setAttribute('data-testid', 'boot-fallback');
    box.setAttribute('data-reason', reason || 'failed');
    Object.assign(box.style, {
      position: 'fixed', visibility: 'visible', top: '0', right: '0', bottom: '0', left: '0', zIndex: '2147483647', overflow: 'auto', padding: '32px 20px',
      background: 'var(--bg, #050a07)', color: 'var(--fg, #dcffe9)', font: '17px/1.6 system-ui, sans-serif',
    });
    var inner = el('div');
    Object.assign(inner.style, { maxWidth: '560px', margin: '0 auto' });
    var title = el('h1', '頁面暫時無法載入', { lang: 'zh-Hant', id: 'boot-fallback-title', tabIndex: -1 });
    inner.append(
      title,
      el('p', 'This page could not load right now.', { lang: 'en' }),
      el('p', '請改用以下官方或精簡頁面，或稍後再重新整理。', { lang: 'zh-Hant' }),
      el('p', 'Please use the links below, or reload later.', { lang: 'en' }));
    var list = el('ul');
    [['https://www.cdc.gov.tw/', '衛生福利部疾病管制署 Taiwan CDC（www.cdc.gov.tw）'],
      ['m.html', '快速查詢（精簡版） Quick check (light page)']].forEach(function (x) {
      var li = el('li');
      var a = el('a', x[1], { href: x[0] });
      a.style.color = 'var(--accent, #19ff8a)';
      li.append(a);
      list.append(li);
    });
    var again = el('button', '重新整理 Reload', { type: 'button' });
    Object.assign(again.style, { font: 'inherit', padding: '6px 14px', marginTop: '8px', cursor: 'pointer' });
    again.addEventListener('click', function () { location.reload(); }); // only when someone asks: never a loop
    inner.append(list, again);
    box.append(inner);
    // the body may still be hidden while the English strings load (.i18n-pending): the notice shows regardless
    // the page behind the notice is out of reach for screen readers until the notice goes away
    for (var i = 0; i < document.body.children.length; i++) {
      var c = document.body.children[i];
      if (!c.hasAttribute('aria-hidden') && c.tagName !== 'SCRIPT') { c.setAttribute('aria-hidden', 'true'); hidden.push(c); }
    }
    document.body.append(box);
    document.documentElement.style.overflow = 'hidden';
    var focusTitle = function () {
      if (document.activeElement === title || !title.isConnected) return;
      try { title.focus({ preventScroll: true }); } catch (e) { /* old browser */ }
    };
    focusTitle();
    setTimeout(focusTitle, 50); // the page may still be parsing (a hung first load): try once more
  }
  /** Re-download, then reload; with `fallback`, a missed deadline shows the notice instead of reloading. */
  function freshReload(fallback) {
    return refetch().then(function (done) {
      if (!done && fallback === true) showFallback('deadline');
      else location.reload();
    });
  }
  window.safetravelFreshReload = function () { return freshReload(false); }; // js/autoreload.js: new site code
  // a request that never ends keeps the load event from firing: an overall deadline for the first load
  var bootTimer = setTimeout(function () {
    if (window.safetravelFramed || document.documentElement.hasAttribute('data-booted') || document.readyState === 'complete') return;
    var show = function () { showFallback('timeout'); };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
  }, BOOT_DEADLINE_MS);
  // the page started after all (a slow network): the notice goes away by itself
  if (typeof MutationObserver === 'function') {
    var mo = new MutationObserver(function () {
      if (!document.documentElement.hasAttribute('data-booted')) return;
      clearTimeout(bootTimer);
      if (document.getElementById('boot-fallback') && document.getElementById('boot-fallback').getAttribute('data-reason') === 'timeout') removeFallback();
      mo.disconnect();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-booted'] });
  }
  window.addEventListener('load', function () {
    if (window.safetravelFramed) return; // on its way to framed.html
    setTimeout(function () {
      var n = 0;
      try { n = Number(sessionStorage.getItem(KEY)) || 0; } catch (e) { /* storage blocked */ }
      if (document.documentElement.hasAttribute('data-booted')) {
        if (n) { try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ } }
        return;
      }
      if (n >= 2) { showFallback('tries'); return; } // tried twice already: no more reloads, show the way out
      try { sessionStorage.setItem(KEY, String(n + 1)); } catch (e) { showFallback('storage'); return; } // no storage: no safe loop guard
      freshReload(true);
    }, 1500);
  });
})();
