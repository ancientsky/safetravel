// Floating tooltip that follows the pointer inside the map.
const PAD = 14;
let el;
let raf = 0;
let pos = [0, 0];

export function initTooltip(node) { el = node; }

// Where the pointer last really moved to. The browser also reports "enter" when the map glides under a pointer that
// lies still (tour, kiosk after a touch), and the header lets the pointer through to the map beneath it.
let last = [0, 0];
if (typeof window !== 'undefined') {
  const keep = (ev) => { last = [ev.clientX, ev.clientY]; };
  // bubble phase: the map's own handlers compare with the place before this event
  window.addEventListener('pointermove', keep, { passive: true });
  window.addEventListener('pointerdown', keep, { passive: true });
}

/** The pointer has not moved: the map went under it. */
export const liesStill = (ev) => ev.clientX === last[0] && ev.clientY === last[1];
/** On the header bar, whose empty parts let the pointer through. */
export const onHeader = (ev) => ev.clientY <= (document.querySelector('.hud-top')?.getBoundingClientRect().bottom || 0);

export function showTip(html, x, y) {
  if (!el) return;
  el.innerHTML = html;
  el.hidden = false;
  moveTip(x, y);
}

export function moveTip(x, y) {
  if (!el || el.hidden) return;
  pos = [x, y];
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = pos[0] + PAD;
    let top = pos[1] + PAD;
    if (left + w > window.innerWidth - 8) left = pos[0] - w - PAD;
    if (top + h > window.innerHeight - 8) top = pos[1] - h - PAD;
    el.style.transform = `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`;
  });
}

export function hideTip() {
  if (el) el.hidden = true;
}
