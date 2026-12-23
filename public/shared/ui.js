// Runtime Lab — shared UI kit (zero dependencies).
// Every module imports from here so the whole app looks & behaves the same.
import { escapeHtml, highlight } from './highlight.js';
import { L, T, bi, getLang, setLang, onLangChange } from './i18n.js';

export { escapeHtml, highlight };
// Language helpers re-exported for convenience (see shared/i18n.js for the rules).
export { L, T, bi, getLang, setLang, onLangChange };

/* ------------------------------------------------------------------ DOM helpers */

/**
 * Hyperscript: h('div', { class: 'x', onClick: fn, style: {color:'red'} }, 'text', child, [more])
 * - `class` / `className`, `style` (object or string), `dataset` (object), `html` (innerHTML, trusted only!)
 * - on<Event> props become listeners; boolean attrs work; null/false/undefined children are skipped.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  applyProps(el, props);
  appendChildren(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Same as h() but creates SVG elements (svg, rect, path, line, text, g, …). */
export function s(tag, props, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  applyProps(el, props, true);
  appendChildren(el, children);
  return el;
}

function applyProps(el, props, isSvg = false) {
  if (!props) return;
  for (const [k, raw] of Object.entries(props)) {
    const v = T(raw); // bilingual { en, hi } attribute values (title, aria-label, data-empty…)
    if (v == null || v === false) continue;
    if (k === 'class' || k === 'className') {
      if (isSvg) el.setAttribute('class', v);
      else el.className = v;
    } else if (k === 'style') {
      if (typeof v === 'string') el.style.cssText = v;
      else for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith('--')) el.style.setProperty(sk, sv);
        else el.style[sk] = sv;
      }
    } else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' && 'value' in el && !isSvg) el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
}

function appendChildren(el, children) {
  for (const raw of children.flat(Infinity)) {
    const c = T(raw); // bilingual { en, hi } children render in the current language
    if (c == null || c === false || c === true) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Replace all children of `el`. */
export function mount(el, ...children) {
  el.replaceChildren();
  appendChildren(el, children);
  return el;
}

/** Turn a string (or bilingual { en, hi }) with `code` and **bold** markers into a safe DOM fragment. */
export function rich(text) {
  text = T(text);
  if (text instanceof Node) return text;
  const html = escapeHtml(String(text ?? ''))
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, '<br>');
  const span = document.createElement('span');
  span.innerHTML = html;
  return span;
}

/**
 * Keyed list rendering with enter animations — perfect for queues/stacks that change step by step.
 * Existing keys keep their DOM node (no animation); new keys get the `.enter` class.
 * @param {HTMLElement} container
 * @param {any[]} items
 * @param {(item:any, i:number)=>string} keyOf
 * @param {(item:any, i:number)=>HTMLElement} render  — called for every item (fresh node each time)
 */
export function renderKeyed(container, items, keyOf, render) {
  const old = new Map();
  for (const child of container.children) if (child.dataset.key != null) old.set(child.dataset.key, child);
  const nodes = items.map((item, i) => {
    const key = String(keyOf(item, i));
    const node = render(item, i);
    node.dataset.key = key;
    if (!old.has(key)) node.classList.add('enter');
    return node;
  });
  container.replaceChildren(...nodes);
}

/** Colored chip used for queue/stack entries. kind = stack|webapi|macro|micro|render|tick|io|check|close|pending|thread|heap|react|commit|effect|ok|warn|err */
export function chip(label, kind = 'stack', { sub, title, active, dim, onClick } = {}) {
  return h(
    'div',
    {
      class: `chip k-${kind}${active ? ' is-active' : ''}${dim ? ' is-dim' : ''}`,
      title: title || null,
      onClick: onClick || null,
      style: onClick ? 'cursor:pointer' : null,
    },
    h('div', null, label),
    sub ? h('div', { class: 'chip__sub' }, sub) : null
  );
}

export function badge(text, kind) {
  return h('span', { class: `badge${kind ? ` k-${kind}` : ''}` }, text);
}

/** Lane = dashed container for chips. `empty` text shows when no children. */
export function lane({ empty = 'empty', direction = 'row', className = '' } = {}) {
  const cls = direction === 'col' ? 'lane lane--col' : direction === 'stack' ? 'lane lane--stack' : 'lane';
  return h('div', { class: `${cls} ${className}`, 'data-empty': empty });
}

/** Legend row: legend([['Call stack','stack'], ['Microtask','micro']]) */
export function legend(entries) {
  return h('div', { class: 'legend' }, entries.map(([label, kind]) => h('span', { class: `k-${kind}` }, label)));
}

/* ------------------------------------------------------------------ buttons, inputs */

export function button(label, onClick, { variant = '', title, small = false, icon = false, disabled = false } = {}) {
  const cls = ['btn'];
  if (variant) cls.push(`btn--${variant}`);
  if (small) cls.push('btn--sm');
  if (icon) cls.push('btn--icon');
  return h('button', { class: cls.join(' '), type: 'button', title: title || null, onClick, disabled }, label);
}

/** <select> helper. options: [{value,label}] or [value,…] */
export function select(options, value, onChange, { title } = {}) {
  const el = h(
    'select',
    { title: title || null, onChange: (e) => onChange?.(e.target.value) },
    options.map((o) => {
      const opt = typeof o === 'object' ? o : { value: o, label: o };
      return h('option', { value: opt.value, selected: String(opt.value) === String(value) }, opt.label);
    })
  );
  return el;
}

/* ------------------------------------------------------------------ panel / page */

/**
 * Card panel with a colored title dot.
 * @returns {{root:HTMLElement, body:HTMLElement, head:HTMLElement, actions:HTMLElement}}
 */
export function panel({ title, kind, help, actions = [], flush = false, className = '', accent = false } = {}) {
  const actionsEl = h('div', { class: 'panel__actions' }, actions);
  const head = h(
    'div',
    { class: 'panel__head' },
    h('div', { class: 'panel__title' }, title),
    help ? helpTip(help) : null, // help may be bilingual
    actionsEl
  );
  const body = h('div', { class: `panel__body${flush ? ' flush' : ''}` });
  const root = h('section', { class: `panel${accent ? ' panel--accent' : ''}${kind ? ` k-${kind}` : ''} ${className}` }, title ? head : null, body);
  return { root, body, head, actions: actionsEl };
}

/**
 * Standard page scaffold for a module.
 * @param {{eyebrow?:string, title:string, tagline?:string, theory?:string|Node, theoryOpen?:boolean, actions?:Node[]}} o
 *   Every text field may also be a bilingual { en, hi } value.
 *   theory: trusted HTML string (written by us) or a Node — shown in a collapsible "📘 Theory" box.
 * @returns {{root:HTMLElement, body:HTMLElement, actions:HTMLElement}}
 */
export function page({ eyebrow, title, tagline, theory, theoryOpen = false, actions = [] }) {
  const actionsEl = h('div', { class: 'page__actions' }, actions);
  const body = h('div', { class: 'page__body col gap-16' });
  let theoryEl = null;
  theory = T(theory);
  if (theory) {
    const tb = h('div', { class: 'theory__body' });
    if (typeof theory === 'string') tb.innerHTML = theory;
    else tb.append(theory);
    theoryEl = h('details', { class: 'theory', open: theoryOpen }, h('summary', null, L('📘 Theory & mental model', '📘 Samjho — theory & mental model')), tb);
  }
  const root = h(
    'div',
    { class: 'page' },
    h(
      'div',
      { class: 'page__head' },
      h(
        'div',
        { class: 'page__titles' },
        eyebrow ? h('div', { class: 'page__eyebrow' }, eyebrow) : null,
        h('h1', { class: 'page__title' }, title),
        tagline ? h('div', { class: 'page__tagline' }, rich(tagline)) : null
      ),
      actionsEl
    ),
    theoryEl,
    body
  );
  return { root, body, actions: actionsEl };
}

/** Explanation box for the current step. `set({title, text, icon, kind})` */
export function explainBox(initial = L('Click Run, then step through to see what happens.', 'Run karo, phir step-by-step dekho kya ho raha hai.')) {
  const icon = h('div', { class: 'explain__icon' }, '💡');
  const title = h('div', { class: 'explain__title' });
  const text = h('div');
  const root = h('div', { class: 'explain' }, icon, h('div', { class: 'explain__body' }, title, text));
  const api = {
    root,
    set({ title: t = '', text: x = '', icon: ic = '💡', kind } = {}) {
      icon.textContent = ic;
      mount(title, t ? rich(t) : ''); // titles support `code` / **bold** too
      title.style.display = t ? '' : 'none';
      mount(text, rich(x));
      root.style.removeProperty('--k');
      if (kind) root.style.setProperty('--k', ['ok', 'warn', 'err'].includes(kind) ? `var(--${kind})` : `var(--c-${kind})`);
    },
  };
  api.set({ text: initial });
  return api;
}

/* ------------------------------------------------------------------ tabs */

/**
 * tabs([{id,label,render:()=>Node}], {initial, onChange})
 * render() is called lazily the first time a tab is opened and the node is cached.
 */
export function tabs(items, { initial, onChange } = {}) {
  const bar = h('div', { class: 'tabs__bar', role: 'tablist' });
  const panelEl = h('div', { class: 'tabs__panel' });
  const cache = new Map();
  let current = null;
  const btns = new Map();
  function open(id) {
    const item = items.find((t) => t.id === id) || items[0];
    current = item.id;
    for (const [bid, b] of btns) b.classList.toggle('active', bid === current);
    if (!cache.has(item.id)) cache.set(item.id, item.render());
    panelEl.replaceChildren(cache.get(item.id));
    onChange?.(item.id);
  }
  for (const t of items) {
    const b = h('button', { class: 'tabs__tab', type: 'button', role: 'tab', onClick: () => open(t.id) }, t.label);
    btns.set(t.id, b);
    bar.append(b);
  }
  const root = h('div', { class: 'tabs' }, bar, panelEl);
  open(initial || items[0]?.id);
  return { root, open, get current() { return current; } };
}

/* ------------------------------------------------------------------ help tip popover */

let openPopover = null;
function closePopover() {
  openPopover?.remove();
  openPopover = null;
}
const HAS_DOM = typeof document !== 'undefined'; // false when imported from node:test
if (HAS_DOM) {
  document.addEventListener('click', (e) => {
    if (openPopover && !openPopover.contains(e.target) && !e.target.closest?.('.tip-btn')) closePopover();
  });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closePopover());
}

/** Small "?" button that opens an explanation popover. content: string / { en, hi } (supports `code`/**bold**) or Node. */
export function helpTip(content) {
  const btn = h('button', { class: 'tip-btn', type: 'button', title: L('Explain', 'Samjhao') }, '?');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openPopover?._owner === btn) return closePopover();
    closePopover();
    const c = T(content);
    const pop = h('div', { class: 'popover' }, typeof c === 'string' ? rich(c) : c);
    pop._owner = btn;
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = Math.min(r.left, window.innerWidth - pr.width - 12);
    let top = r.bottom + 8;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 8);
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = `${top}px`;
    openPopover = pop;
  });
  return btn;
}

/* ------------------------------------------------------------------ toast / modal */

let toastsEl = null;
export function toast(message, kind = 'stack', ms = 2600) {
  if (!toastsEl) document.body.append((toastsEl = h('div', { class: 'toasts' })));
  const t = h('div', { class: `toast k-${kind}` }, rich(message));
  toastsEl.append(t);
  setTimeout(() => t.remove(), ms);
}

/** modal({title, body: Node|string, actions:[{label, variant, onClick(close)}]}) → close() */
export function modal({ title, body, actions = [{ label: 'Close' }] }) {
  const backdrop = h('div', { class: 'modal-backdrop' });
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('mousedown', (e) => e.target === backdrop && close());
  const m = h(
    'div',
    { class: 'modal', role: 'dialog' },
    h('div', { class: 'modal__head' }, title),
    h('div', { class: 'modal__body' }, typeof T(body) === 'string' ? rich(body) : body),
    h(
      'div',
      { class: 'modal__foot' },
      actions.map((a) => button(a.label, () => (a.onClick ? a.onClick(close) : close()), { variant: a.variant || '' }))
    )
  );
  backdrop.append(m);
  document.body.append(backdrop);
  return close;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;left:-9999px' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    return ok;
  }
}

/* ------------------------------------------------------------------ console view */

/**
 * Console output panel.
 *   const c = consoleView(); c.render([{kind:'log', text:'hi', tag:'line 3'}], {newFrom: 0})
 * kind: log | info | warn | error | sys
 */
export function consoleView({ maxHeight } = {}) {
  const root = h('div', { class: 'console', style: maxHeight ? { maxHeight } : null });
  let count = 0;
  function line(l, isNew) {
    return h(
      'div',
      { class: `console__line ${l.kind || 'log'}${isNew ? ' new' : ''}` },
      l.tag != null ? h('span', { class: 'console__tag' }, l.tag) : null,
      h('span', null, l.text)
    );
  }
  return {
    root,
    /** Render the full list; lines at index >= previous length get a "new" highlight. */
    render(lines) {
      const prev = count;
      // Only flash lines that appeared since the last render (and not a big jump like "go to end").
      const flash = lines.length > prev && lines.length - prev <= 5;
      root.replaceChildren(...lines.map((l, i) => line(l, flash && i >= prev)));
      count = lines.length;
      root.scrollTop = root.scrollHeight;
    },
    append(l) {
      root.append(line(l, true));
      count++;
      root.scrollTop = root.scrollHeight;
    },
    clear() {
      root.replaceChildren();
      count = 0;
    },
  };
}

/* ------------------------------------------------------------------ inspector */

/** Collapsible tree view for plain JSON-like data (objects, arrays, primitives). */
export function jsonTree(value, { name, open = 1 } = {}) {
  const root = h('div', { class: 'tree' });
  root.append(treeNode(name, value, 0, open, new WeakSet()));
  return root;
}

function primitive(v) {
  if (v === null) return h('span', { class: 't-kw' }, 'null');
  if (v === undefined) return h('span', { class: 't-kw' }, 'undefined');
  if (typeof v === 'string') return h('span', { class: 't-str' }, JSON.stringify(v));
  if (typeof v === 'number' || typeof v === 'bigint') return h('span', { class: 't-num' }, String(v));
  if (typeof v === 'boolean') return h('span', { class: 't-kw' }, String(v));
  if (typeof v === 'function') return h('span', { class: 't-fn' }, `ƒ ${v.name || 'anonymous'}()`);
  return h('span', null, String(v));
}

function treeNode(key, v, depth, openDepth, seen) {
  const label = key != null ? [h('span', { class: 't-key' }, String(key)), ': '] : [];
  if (v === null || typeof v !== 'object') return h('div', null, label, primitive(v));
  if (seen.has(v)) return h('div', null, label, h('span', { class: 'faint' }, '[circular]'));
  seen.add(v);
  const isArr = Array.isArray(v);
  const entries = isArr ? v.map((x, i) => [i, x]) : Object.entries(v);
  const preview = isArr ? `Array(${v.length})` : `{…} ${entries.length} keys`;
  const det = h('details', { open: depth < openDepth }, h('summary', null, label, h('span', { class: 'faint' }, preview)));
  for (const [k, x] of entries) det.append(treeNode(k, x, depth + 1, openDepth, seen));
  return det;
}

/** Two-column key/value table. rows: [[key, valueNodeOrText, {changed}]] */
export function kvTable(rows) {
  return h(
    'table',
    { class: 'kv' },
    h('tbody', null, rows.map(([k, v, o]) => h('tr', { class: o?.changed ? 'changed' : null }, h('td', null, k), h('td', null, v))))
  );
}

/** Read-only highlighted code block. */
export function codeBlock(code, { jsx = true } = {}) {
  return h('pre', { class: 'codeblock', html: highlight(code, { jsx }) });
}

/* ------------------------------------------------------------------ server API */

const TOKEN = (typeof document !== 'undefined' && document.querySelector('meta[name="lab-token"]')?.content) || '';

/**
 * Call a server route. POST when `body` is given, else GET.
 * Throws Error(message) on non-2xx with the server's `error` text.
 */
export async function api(path, body, { signal } = {}) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-lab-token': TOKEN, 'x-lab-lang': getLang() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = { error: `HTTP ${res.status}` };
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ------------------------------------------------------------------ misc */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Load a module-specific stylesheet once (e.g. loadCss(new URL('./react.css', import.meta.url))).
 * Resolves when loaded. Stylesheets stay loaded across navigation — scope your selectors
 * under a module class (e.g. `.rx-…`, `.bx-…`, `.nx-…`) so they can't leak.
 */
export function loadCss(href) {
  const url = String(href);
  const existing = [...document.querySelectorAll('link[rel="stylesheet"]')].find((l) => l.href === new URL(url, location.href).href);
  if (existing) return Promise.resolve();
  return new Promise((resolve) => {
    const link = h('link', { rel: 'stylesheet', href: url });
    link.addEventListener('load', () => resolve());
    link.addEventListener('error', () => resolve());
    document.head.append(link);
  });
}

/** Stable short pretty-printer for arbitrary JS values (for console lines etc). */
export function preview(v, depth = 0) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return depth ? JSON.stringify(v) : v;
  if (typeof v === 'function') return `ƒ ${v.name || 'anonymous'}()`;
  if (typeof v !== 'object') return String(v);
  if (depth > 2) return Array.isArray(v) ? '[…]' : '{…}';
  if (Array.isArray(v)) return `[${v.slice(0, 20).map((x) => preview(x, depth + 1)).join(', ')}${v.length > 20 ? ', …' : ''}]`;
  const keys = Object.keys(v);
  return `{ ${keys.slice(0, 12).map((k) => `${k}: ${preview(v[k], depth + 1)}`).join(', ')}${keys.length > 12 ? ', …' : ''} }`;
}

/** Persist small per-module preferences (e.g. last code) in localStorage. */
export const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`rtlab:${key}`);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`rtlab:${key}`, JSON.stringify(value));
    } catch {}
  },
  del(key) {
    try {
      localStorage.removeItem(`rtlab:${key}`);
    } catch {}
  },
};
