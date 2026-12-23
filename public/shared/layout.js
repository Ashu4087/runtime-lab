// Runtime Lab — page layout tools shared by every module (no module code needs to change):
//
//  • Draggable divider between the two columns of every `.lab` (code | visualizer).
//    Drag to resize, double-click to reset, ←/→ when focused. The ratio is remembered.
//  • Layout mode: "split" (side-by-side) or "stack" (code on top, visualizer below, both full width).
//  • Focus mode: show any column or panel full screen (top layer via the Popover API, so no
//    stacking-context surprises), with a mini player bar so stepping keeps working. Esc = exit.
//  • A ⛶ button is added to every panel header (visible on hover).
//
// app.js calls initLayoutPrefs() once and enhanceLayout(moduleRoot) after each module mounts.
import { h, rich, store, L } from './ui.js';
import { getActivePlayer } from './player.js';

const MIN_LEFT = 300; // px — code column never gets narrower than this while dragging
const MIN_RIGHT = 360; // px — visualizer column minimum
const RATIO_MIN = 0.18;
const RATIO_MAX = 0.82;

const appEl = () => document.getElementById('app');

/* ------------------------------------------------------------------ preferences */

export function initLayoutPrefs() {
  applyMode(store.get('layout.mode', 'split'));
  applySplit(store.get('layout.split', null));
}

export function getMode() {
  return appEl()?.dataset.layout === 'stack' ? 'stack' : 'split';
}

export function setMode(mode) {
  applyMode(mode);
  store.set('layout.mode', getMode());
  refreshAll();
  notifyResize();
}

function applyMode(mode) {
  const app = appEl();
  if (app) app.dataset.layout = mode === 'stack' ? 'stack' : 'split';
}

function currentRatio() {
  const v = parseFloat(appEl()?.style.getPropertyValue('--lab-left'));
  return Number.isFinite(v) ? v / 100 : null;
}

function applySplit(ratio) {
  const app = appEl();
  if (!app) return;
  if (ratio == null || !Number.isFinite(ratio)) {
    delete app.dataset.split;
    app.style.removeProperty('--lab-left');
  } else {
    const r = Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio));
    app.dataset.split = '';
    app.style.setProperty('--lab-left', `${(r * 100).toFixed(2)}%`);
  }
}

export function resetSplit() {
  applySplit(null);
  store.del('layout.split');
  refreshAll();
  notifyResize();
}

/* ------------------------------------------------------------------ resize notification */

// Many visualizations (SVG arrows, charts, trees) re-measure on window "resize".
let resizeRaf = 0;
function notifyResize() {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    window.dispatchEvent(new Event('resize'));
  });
}

/* ------------------------------------------------------------------ splitter */

/** @type {Map<HTMLElement, {handle: HTMLElement, ro: ResizeObserver}>} */
const labs = new Map();

function columnsOf(lab) {
  return [...lab.children].filter((c) => !c.classList.contains('lab-splitter'));
}

function refreshAll() {
  for (const lab of [...labs.keys()]) {
    if (!lab.isConnected) detach(lab);
    else positionHandle(lab);
  }
}

function positionHandle(lab) {
  const st = labs.get(lab);
  if (!st) return;
  const cols = columnsOf(lab);
  const [a, b] = cols;
  let show = cols.length === 2 && getMode() === 'split';
  if (show) {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    show = rb.left > ra.left + 20 && ra.width > 0 && rb.width > 0; // false when the grid wrapped to one column
    if (show) st.handle.style.left = `${(ra.right + rb.left) / 2 - lab.getBoundingClientRect().left}px`;
  }
  st.handle.hidden = !show;
}

function attach(lab) {
  const old = labs.get(lab);
  if (old) {
    if (old.handle.isConnected) return;
    detach(lab);
  }
  const grip = h('div', { class: 'lab-splitter__grip' }, '⋮');
  const handle = h(
    'div',
    {
      class: 'lab-splitter',
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': 'Resize code and visualizer',
      tabindex: '0',
      title: L('Drag to resize code / visualizer · double-click = reset · focus and use ← →', 'Drag karke code / visualizer ka size badlo · double-click = reset · focus karke ← →'),
    },
    grip
  );
  lab.append(handle);
  const ro = new ResizeObserver(() => positionHandle(lab));
  ro.observe(lab);
  for (const c of columnsOf(lab)) ro.observe(c);
  labs.set(lab, { handle, ro });

  handle.addEventListener('dblclick', resetSplit);
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation(); // don't also step the player
    if (e.key === 'Enter') return resetSplit();
    const base = currentRatio() ?? columnsOf(lab)[0].getBoundingClientRect().width / lab.getBoundingClientRect().width;
    applySplit(base + (e.key === 'ArrowLeft' ? -0.03 : 0.03));
    store.set('layout.split', currentRatio());
    refreshAll();
    notifyResize();
  });
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {} // listeners are on window anyway, so a lost capture can't break the drag
    handle.classList.add('dragging');
    document.body.classList.add('is-col-resizing');
    const onMove = (ev) => {
      const rl = lab.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(lab).columnGap) || 0;
      const maxLeft = rl.width - gap - MIN_RIGHT;
      const leftPx = Math.max(Math.min(MIN_LEFT, maxLeft), Math.min(ev.clientX - rl.left - gap / 2, maxLeft));
      applySplit(leftPx / rl.width);
      refreshAll();
      notifyResize();
    };
    const onUp = () => {
      handle.classList.remove('dragging');
      document.body.classList.remove('is-col-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      store.set('layout.split', currentRatio());
      notifyResize();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  positionHandle(lab);
}

function detach(lab) {
  const st = labs.get(lab);
  if (!st) return;
  st.ro.disconnect();
  st.handle.remove();
  labs.delete(lab);
}

/* ------------------------------------------------------------------ panel ⛶ buttons */

function addMaxButton(head) {
  const panelEl = head.parentElement;
  const title = head.querySelector('.panel__title')?.textContent?.trim() || 'Panel';
  const btn = h(
    'button',
    { class: 'btn btn--ghost btn--sm btn--icon panel-max', type: 'button', title: L('Open this panel full screen (Esc = back)', 'Is panel ko full screen kholo (Esc = wapas)') },
    '⛶'
  );
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    enterFocus(panelEl, title);
  });
  const actions = head.querySelector(':scope > .panel__actions');
  (actions || head).append(btn);
}

/* ------------------------------------------------------------------ enhance a module */

/**
 * Add splitters + panel ⛶ buttons to everything inside `root`, now and as the module renders
 * more (tabs render lazily). Returns a cleanup function.
 */
export function enhanceLayout(root) {
  const mine = new Set();
  const scan = () => {
    for (const lab of root.querySelectorAll('.lab')) {
      attach(lab);
      mine.add(lab);
    }
    for (const head of root.querySelectorAll('.panel > .panel__head')) {
      if (!head.querySelector('.panel-max')) addMaxButton(head);
    }
    refreshAll();
  };
  let raf = 0;
  const mo = new MutationObserver(() => {
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      scan();
    });
  });
  mo.observe(root, { childList: true, subtree: true });
  scan();
  return () => {
    mo.disconnect();
    cancelAnimationFrame(raf);
    exitFocus();
    for (const lab of mine) detach(lab);
  };
}

/** The `.lab` the user is looking at (most visible area in the viewport). */
export function currentLab(root = document.getElementById('main')) {
  let best = null;
  let bestArea = 0;
  for (const lab of root?.querySelectorAll('.lab') || []) {
    const r = lab.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)) * Math.max(0, r.width);
    if (visible > bestArea) {
      best = lab;
      bestArea = visible;
    }
  }
  return best;
}

/** Focus the code (index 0) or visualizer (index 1) column of the current lab. */
export function focusColumn(which) {
  const lab = currentLab();
  if (!lab) return false;
  const cols = columnsOf(lab);
  const el = which === 'code' ? cols[0] : cols[cols.length - 1];
  if (!el) return false;
  enterFocus(el, which === 'code' ? 'Code' : 'Visualizer');
  return true;
}

/* ------------------------------------------------------------------ focus mode */

let focus = null; // { el, bar, popover, scrollTop }

export function isFocused() {
  return !!focus;
}

export function enterFocus(el, title = '') {
  if (!el) return;
  if (focus?.el === el) return exitFocus();
  exitFocus();
  const scroller = document.getElementById('main');
  const scrollTop = scroller?.scrollTop ?? 0;
  el.classList.add('is-focused');
  let popover = false;
  if (typeof el.showPopover === 'function') {
    try {
      el.setAttribute('popover', 'manual');
      el.showPopover();
      popover = true;
    } catch {
      el.removeAttribute('popover');
    }
  }
  if (!popover) document.body.classList.add('focus-fallback'); // old browsers: plain fixed overlay
  const bar = focusBar(title);
  document.body.append(bar.root);
  if (popover) {
    try {
      bar.root.setAttribute('popover', 'manual');
      bar.root.showPopover(); // shown after `el`, so it sits above it in the top layer
    } catch {
      bar.root.removeAttribute('popover');
    }
  }
  focus = { el, bar, popover, scrollTop };
  notifyResize();
}

export function exitFocus() {
  if (!focus) return;
  const { el, bar, popover, scrollTop } = focus;
  focus = null;
  bar.destroy();
  if (popover) {
    try {
      el.hidePopover();
    } catch {}
    el.removeAttribute('popover');
  }
  el.classList.remove('is-focused');
  document.body.classList.remove('focus-fallback');
  const scroller = document.getElementById('main');
  if (scroller) scroller.scrollTop = scrollTop;
  notifyResize();
}

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && focus && !document.querySelector('.modal-backdrop')) {
      e.preventDefault();
      exitFocus();
    }
  });
}

function focusBar(title) {
  const p = getActivePlayer();
  const btn = (txt, tip, fn, cls = '') => h('button', { class: `btn btn--sm btn--icon ${cls}`, type: 'button', title: tip, onClick: fn }, txt);
  const exit = h('button', { class: 'btn btn--sm', type: 'button', title: L('Exit full screen (Esc)', 'Full screen se bahar (Esc)'), onClick: () => exitFocus() }, '✕ Exit ', h('kbd', null, 'Esc'));
  let unsub = null;
  let controls = [h('span', { class: 'faint small' }, L('This page has no step player', 'Is page pe step player nahi hai'))];
  if (p) {
    const prev = btn('◀', L('One step back (←)', 'Ek step peeche (←)'), () => p.prev());
    const play = btn('▶', 'Play / Pause (Space)', () => p.toggle(), 'btn--primary');
    const next = btn('▶|', L('One step forward (→)', 'Ek step aage (→)'), () => p.next());
    const count = h('span', { class: 'focusbar__count' });
    const label = h('span', { class: 'focusbar__label' });
    const update = () => {
      const n = p.length;
      count.textContent = n ? `${p.index + 1} / ${n}` : '— / —';
      play.textContent = p.timer ? '❚❚' : '▶';
      prev.disabled = !n || p.index <= 0;
      next.disabled = !n || p.index >= n - 1;
      play.disabled = !n;
      const step = p.step;
      const text = step ? (p.labelFn ? p.labelFn(step, p.index) : step.title) : '';
      label.replaceChildren(rich(text || ''));
      label.title = label.textContent;
    };
    unsub = p.subscribe(update);
    update();
    controls = [prev, play, next, count, label];
  }
  const root = h('div', { class: 'focusbar' }, h('span', { class: 'focusbar__title' }, `⛶ ${title}`), controls, exit);
  return {
    root,
    destroy() {
      unsub?.();
      try {
        if (root.matches(':popover-open')) root.hidePopover();
      } catch {}
      root.remove();
    },
  };
}
