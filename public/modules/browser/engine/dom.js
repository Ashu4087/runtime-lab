// Runtime Lab — Browser engine: tiny simulated DOM + rendering model (simplified).
// Tracks what is dirty (style / layout / paint / composite-only) so the event loop's rendering
// steps and forced synchronous layouts can be visualized. DOM-free (no real document needed).

let uid = 1;
export class DomNode {
  constructor(type, tag = '') {
    this.uid = uid++;
    this.type = type; // 'element' | 'text' | 'document'
    this.tag = tag.toLowerCase();
    this.attrs = {};
    this.style = {};
    this.children = [];
    this.parent = null;
    this.text = '';
    this.listeners = [];
    this.box = null;
    this.wrapper = null;
  }
  get isElement() {
    return this.type === 'element';
  }
  textContent() {
    if (this.type === 'text') return this.text;
    return this.children.map((c) => c.textContent()).join('');
  }
  elementChildren() {
    return this.children.filter((c) => c.type === 'element');
  }
  *walk() {
    yield this;
    for (const c of this.children) yield* c.walk();
  }
  classes() {
    return (this.attrs.class || '').split(/\s+/).filter(Boolean);
  }
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);
const INLINE = new Set(['span', 'b', 'i', 'strong', 'em', 'a', 'small', 'code', 'button', 'label']);

/** very small HTML parser for lab presets (tags, attributes, text). Unknown entities kept as-is. */
export function parseHTML(html, parent) {
  const re = /<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
  const stack = [parent];
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[3] !== undefined) {
      const t = m[3].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&nbsp;/g, '\u00a0');
      if (t.trim() === '' && /\n/.test(t)) continue;
      const tn = new DomNode('text');
      tn.text = t;
      tn.parent = top;
      top.children.push(tn);
      continue;
    }
    const tag = m[1].toLowerCase();
    if (m[0][1] === '/') {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const el = new DomNode('element', tag);
    const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let a;
    while ((a = attrRe.exec(m[2]))) {
      const name = a[1].toLowerCase();
      const val = a[2] ?? a[3] ?? a[4] ?? '';
      if (name === 'style') el.style = parseStyle(val);
      else el.attrs[name] = val;
    }
    el.parent = top;
    top.children.push(el);
    if (!VOID.has(tag) && !m[2].trim().endsWith('/')) stack.push(el);
  }
}

export function parseStyle(s) {
  const out = {};
  for (const part of s.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const v = part.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

const COMPOSITE_ONLY = new Set(['transform', 'opacity', 'willChange']);
const PAINT_ONLY = new Set(['color', 'background', 'backgroundColor', 'borderColor', 'boxShadow', 'outline', 'visibility', 'borderRadius']);

const px = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

export class Dom {
  constructor(html) {
    this.document = new DomNode('document');
    this.htmlEl = new DomNode('element', 'html');
    this.body = new DomNode('element', 'body');
    this.htmlEl.parent = this.document;
    this.document.children.push(this.htmlEl);
    this.body.parent = this.htmlEl;
    this.htmlEl.children.push(this.body);
    if (html) parseHTML(html, this.body);
    this.ver = 1;
    this.dirty = { style: true, layout: true, paint: true, composite: true };
    this.viewportWidth = 360;
    this.layoutCount = 0;
    this.lastLayout = null;
    this.paintedVer = 0;
  }

  /** mark the DOM changed. what: 'structure' | 'text' | 'style:<prop>' | 'class' | 'attr' */
  invalidate(what) {
    this.ver++;
    const d = this.dirty;
    if (what.startsWith('style:')) {
      const p = what.slice(6);
      if (COMPOSITE_ONLY.has(p)) {
        d.style = true;
        d.composite = true;
      } else if (PAINT_ONLY.has(p)) {
        d.style = true;
        d.paint = true;
        d.composite = true;
      } else {
        d.style = d.layout = d.paint = d.composite = true;
      }
    } else {
      d.style = d.layout = d.paint = d.composite = true;
    }
  }

  get needsRender() {
    const d = this.dirty;
    return d.style || d.layout || d.paint || d.composite;
  }

  get layoutDirty() {
    return this.dirty.style || this.dirty.layout;
  }

  elementCount() {
    let n = 0;
    for (const x of this.document.walk()) if (x.isElement) n++;
    return n;
  }

  /** cost model (virtual ms) — simplified */
  cost(kind) {
    const n = this.elementCount();
    switch (kind) {
      case 'style': return 0.08 + 0.01 * n;
      case 'layout': return 0.2 + 0.025 * n;
      case 'paint': return 0.25 + 0.02 * n;
      case 'composite': return 0.1;
    }
    return 0;
  }

  /** recompute boxes (simplified block layout). Returns number of boxes laid out. */
  layout() {
    let count = 0;
    const visit = (node, x, y, availW) => {
      if (node.type === 'text') {
        const chars = node.text.length;
        const perLine = Math.max(1, Math.floor(availW / 8));
        const lines = chars ? Math.ceil(chars / perLine) : 0;
        node.box = { x, y, w: Math.min(availW, chars * 8), h: lines * 20 };
        return node.box.h;
      }
      const s = node.style;
      if (s.display === 'none') {
        node.box = { x, y, w: 0, h: 0 };
        for (const c of node.children) c.box = null;
        return 0;
      }
      count++;
      const pad = px(s.padding) ?? (node.tag === 'button' ? 6 : 0);
      const margin = px(s.margin) ?? (/^h\d$|^p$/.test(node.tag) ? 8 : 0);
      let w = px(s.width);
      if (w == null) w = INLINE.has(node.tag) ? Math.min(availW, node.textContent().length * 8 + 2 * pad) : availW - 2 * margin;
      const innerW = Math.max(0, w - 2 * pad);
      let cy = y + margin + pad;
      for (const c of node.children) cy += visit(c, x + margin + pad, cy, innerW);
      let h = px(s.height);
      if (h == null) h = cy - (y + margin) + pad;
      node.box = { x: x + margin, y: y + margin, w, h };
      return h + 2 * margin;
    };
    visit(this.body, 0, 0, this.viewportWidth);
    this.layoutCount++;
    this.dirty.style = false;
    this.dirty.layout = false;
    return count;
  }

  /** immutable serialized tree (for the "DOM" and "screen" views) */
  serialize() {
    if (this._ser && this._serVer === this.ver) return this._ser;
    const ser = (n) => {
      if (n.type === 'text') return Object.freeze({ t: 'text', text: n.text });
      return Object.freeze({
        t: 'el',
        uid: n.uid,
        tag: n.tag,
        id: n.attrs.id || '',
        cls: n.attrs.class || '',
        attrs: Object.freeze({ ...n.attrs }),
        style: Object.freeze({ ...n.style }),
        box: n.box ? Object.freeze({ ...n.box }) : null,
        listeners: n.listeners.length,
        children: Object.freeze(n.children.map(ser)),
      });
    };
    this._ser = ser(this.body);
    this._serVer = this.ver;
    return this._ser;
  }

  getElementById(id) {
    for (const n of this.document.walk()) if (n.isElement && n.attrs.id === id) return n;
    return null;
  }

  /** selectors: #id, .class, tag, tag.class, tag#id, comma lists, descendant (space) — simplified */
  querySelectorAll(sel, root = this.document) {
    const groups = sel.split(',').map((s) => s.trim()).filter(Boolean);
    const out = [];
    for (const n of root.walk()) {
      if (!n.isElement || n === root) continue;
      if (groups.some((g) => matchesChain(n, g.split(/\s+/)))) out.push(n);
    }
    return out;
  }
}

function matchesSimple(n, s) {
  const m = /^([a-zA-Z][\w-]*)?((?:[#.][\w-]+)*)$/.exec(s);
  if (!m) return false;
  if (m[1] && m[1].toLowerCase() !== n.tag && m[1] !== '*') return false;
  const parts = m[2].match(/[#.][\w-]+/g) || [];
  for (const p of parts) {
    if (p[0] === '#' && n.attrs.id !== p.slice(1)) return false;
    if (p[0] === '.' && !n.classes().includes(p.slice(1))) return false;
  }
  return true;
}

function matchesChain(n, parts) {
  if (!matchesSimple(n, parts[parts.length - 1])) return false;
  let i = parts.length - 2;
  let p = n.parent;
  while (i >= 0 && p) {
    if (p.isElement && matchesSimple(p, parts[i])) i--;
    p = p.parent;
  }
  return i < 0;
}

export function matches(n, sel) {
  return sel.split(',').some((g) => matchesChain(n, g.trim().split(/\s+/)));
}
