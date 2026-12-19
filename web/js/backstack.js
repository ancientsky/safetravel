// Browser / phone Back on the map page (#73): the phone menu and the arrivals board, opened by a person, each add
// one history entry at the same address (hash included), so Back closes the topmost of them before it leaves the
// page. Closing one by hand goes back over its entry (no pile-up). The country panel keeps its #/country/XX entries
// (panel.js) and goes back through consumeBack() too, so the entries stay in order.
//
// Every entry written here carries stDepth = how many of these overlays were open on it; Back to an entry closes
// the overlays above its depth, newest first.

const stack = []; // overlays that added an entry: { name, id, close }
const dead = new Set(); // country-panel entries whose panel was closed by hand while another entry sat above them
let ignore = 0; // history.back() calls of our own whose popstate is not a person's Back
let queue = []; // changes asked for while such a step is still on its way (they run once it has landed)
let seq = 0;
// the page writes some switches into its own address (?lang=, ?wx=, ?layer=) with replaceState: the entries under the
// current one still have the old values, so a step back keeps the address the page is really in (noteUrl)
let liveSearch = location.search;

const cur = () => (history.state && typeof history.state === 'object' ? history.state : {});
const run = (fn) => { if (ignore) queue.push(fn); else fn(); };

/** history.back() over an entry this page added, without treating it as a person's Back. */
export function consumeBack() {
  ignore += 1;
  history.back();
}

/** A person opened an overlay: one entry, same address. `close` runs when Back closes it. */
export function pushOverlay(name, close) {
  run(() => {
    if (stack.some((o) => o.name === name)) return;
    const o = { name, id: `${name}-${++seq}`, close };
    stack.push(o);
    history.pushState({ stOverlay: name, stId: o.id, stDepth: stack.length }, '', location.href);
  });
}

/** An overlay was closed by hand (button, Esc, outside tap): drop its entry when it is the current one. */
export function overlayClosed(name) {
  run(() => {
    const i = stack.findIndex((o) => o.name === name);
    if (i < 0) return; // opened on page load (?arr=, restored): it never had an entry
    const [o] = stack.splice(i, 1);
    if (cur().stId === o.id) consumeBack();
    // its entry is under another one (a country panel opened on top): this entry no longer holds it open
    else history.replaceState({ ...cur(), stDepth: Math.min(stack.length, Number(cur().stDepth) || 0) }, '', location.href);
  });
}

/** The page changed its own address (?lang= / ?wx= / ?layer= kept in step with a switch). */
export function noteUrl() { liveSearch = location.search; }

/** Country-panel entries (panel.js): an id for its own pushState, and its hand-closed entries to skip later. */
export const panelEntryId = () => `panel-${++seq}`;
export function markDeadPanel(id) { if (id) dead.add(id); }
export const isDeadPanel = (state) => !!state?.stPanel && dead.has(state.stPanel);

export function initBackstack() {
  liveSearch = location.search;
  // a reload keeps history.state, but nothing is open any more
  if (cur().stDepth || cur().stId) {
    const { stDepth, stId, stOverlay, ...rest } = cur();
    history.replaceState(Object.keys(rest).length ? rest : null, '', location.href);
  }
  window.addEventListener('popstate', (e) => {
    if (location.search !== liveSearch) history.replaceState(history.state, '', location.pathname + liveSearch + location.hash);
    if (ignore) {
      ignore -= 1;
      if (!ignore) { const q = queue; queue = []; q.forEach((fn) => fn()); }
      return;
    }
    const depth = Number(e.state?.stDepth) || 0;
    while (stack.length > depth) stack.pop().close();
  });
}
