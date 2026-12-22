// Host configs for the mini reconciler (like react-dom / react-test-renderer).
//   createMemoryHost()     → plain JS objects, for node:test
//   createDomHost(doc)     → real DOM nodes (browser preview)
// plus a React-like event system: delegation at the root container, SyntheticEvent, priorities,
// controlled-input restore.
import { DiscreteEventPriority, ContinuousEventPriority, HostComponent } from './constants.js';

const PROPS_KEY = '__rxProps';
const FIBER_KEY = '__rxFiber';
let hostIds = 0;
const nid = () => ++hostIds;

/* ======================================================================= shared helpers */
const isEvent = (k) => /^on[A-Z]/.test(k);
const SKIP = new Set(['children', 'key', 'ref', 'dangerouslySetInnerHTML', 'suppressContentEditableWarning', 'defaultValue', 'defaultChecked']);
const UNITLESS = new Set(['opacity', 'zIndex', 'fontWeight', 'lineHeight', 'flex', 'flexGrow', 'flexShrink', 'order', 'zoom']);
function styleValue(name, v) {
  if (v == null || v === false || v === '') return '';
  if (typeof v === 'number' && v !== 0 && !UNITLESS.has(name)) return `${v}px`;
  return String(v);
}
function cssName(name) {
  return name.startsWith('--') ? name : name.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
}

/* ======================================================================= memory host */
export function createMemoryHost() {
  const ops = [];
  function mkNode(type, props) {
    return { id: nid(), type, props: {}, children: [], parent: null, text: null, hidden: false, [PROPS_KEY]: props, [FIBER_KEY]: null, value: undefined };
  }
  function applyProps(node, props, prev = {}) {
    for (const k of Object.keys(prev)) if (!(k in props) && !SKIP.has(k) && !isEvent(k)) delete node.props[k];
    for (const [k, v] of Object.entries(props)) {
      if (SKIP.has(k) || isEvent(k)) continue;
      if (k === 'style' && v && typeof v === 'object') node.props.style = { ...v };
      else if (k === 'value') node.value = v == null ? '' : String(v);
      else node.props[k] = v;
    }
    if (typeof props.children === 'string' || typeof props.children === 'number') node.text = String(props.children);
    if (props.defaultValue != null && node.value === undefined) node.value = String(props.defaultValue);
  }
  function detach(child) {
    if (child.parent) {
      const i = child.parent.children.indexOf(child);
      if (i >= 0) child.parent.children.splice(i, 1);
    }
    child.parent = null;
  }
  const host = {
    kind: 'memory',
    ops,
    createContainer() {
      return { id: nid(), type: '#root', children: [], parent: null, props: {}, isContainer: true };
    },
    createInstance(type, props, fiber) {
      const n = mkNode(type, props);
      n[FIBER_KEY] = fiber;
      applyProps(n, props);
      return n;
    },
    createTextInstance(text, fiber) {
      const n = { id: nid(), type: '#text', text: String(text), parent: null, children: [], hidden: false, [FIBER_KEY]: fiber };
      return n;
    },
    appendInitialChild(parent, child) {
      detach(child);
      parent.children.push(child);
      child.parent = parent;
    },
    finalizeInitialChildren(instance, type, props) {
      return !!props.autoFocus;
    },
    commitUpdate(instance, payload, type, oldProps, newProps) {
      instance[PROPS_KEY] = newProps;
      for (let i = 0; i < payload.length; i += 2) {
        const k = payload[i];
        const v = payload[i + 1];
        if (k === 'children') instance.text = String(v);
        else if (k === 'style') instance.props.style = { ...(instance.props.style || {}), ...v };
        else if (k === 'value') instance.value = v == null ? '' : String(v);
        else if (v == null) delete instance.props[k];
        else instance.props[k] = v;
      }
      ops.push(['update', instance.type, payload.filter((_, i) => i % 2 === 0).join(',')]);
    },
    commitTextUpdate(textInstance, oldText, newText) {
      textInstance.text = String(newText);
      ops.push(['text', newText]);
    },
    resetTextContent(instance) {
      instance.text = null;
    },
    appendChild(parent, child) {
      detach(child);
      parent.children.push(child);
      child.parent = parent;
      ops.push(['append', child.type, child.text ?? child.props?.id ?? '']);
    },
    appendChildToContainer(container, child) {
      host.appendChild(container, child);
    },
    insertBefore(parent, child, before) {
      detach(child);
      const i = parent.children.indexOf(before);
      parent.children.splice(i < 0 ? parent.children.length : i, 0, child);
      child.parent = parent;
      ops.push(['insertBefore', child.type, child.text ?? '']);
    },
    insertInContainerBefore(container, child, before) {
      host.insertBefore(container, child, before);
    },
    removeChild(parent, child) {
      detach(child);
      ops.push(['remove', child.type]);
    },
    removeChildFromContainer(container, child) {
      host.removeChild(container, child);
    },
    hideInstance(i) {
      i.hidden = true;
    },
    unhideInstance(i) {
      i.hidden = false;
    },
    hideTextInstance(i) {
      i.hidden = true;
    },
    unhideTextInstance(i) {
      i.hidden = false;
    },
    getPublicInstance(i) {
      return i;
    },
    describe(n) {
      if (!n) return '?';
      if (n.type === '#text') return `#text "${String(n.text).slice(0, 16)}"`;
      return `<${n.type}${n.props?.id ? '#' + n.props.id : ''}>`;
    },
    serialize(container) {
      const walk = (n) =>
        n.type === '#text'
          ? { id: n.id, text: n.text, hidden: n.hidden || undefined }
          : { id: n.id, tag: n.type, attrs: { ...n.props, style: n.props.style ? Object.entries(n.props.style).map(([k, v]) => `${cssName(k)}: ${styleValue(k, v)}`).join('; ') : undefined }, value: n.value, text: n.text ?? undefined, hidden: n.hidden || undefined, children: n.children.map(walk) };
      return { id: container.id, tag: '#root', children: container.children.map(walk) };
    },
    /** text content of a subtree (handy for tests) */
    textContent(n) {
      if (n.type === '#text') return n.hidden ? '' : n.text;
      if (n.hidden) return '';
      return (n.text ?? '') + n.children.map((c) => host.textContent(c)).join('');
    },
    find(container, pred) {
      const stack = [...container.children];
      while (stack.length) {
        const n = stack.shift();
        if (pred(n)) return n;
        stack.unshift(...(n.children || []));
      }
      return null;
    },
    propsOf: (n) => n[PROPS_KEY],
    fiberOf: (n) => n[FIBER_KEY],
    parentOf: (n) => n.parent,
    isContainer: (n) => !!n?.isContainer,
  };
  return host;
}

/* ======================================================================= DOM host */
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'rect', 'line', 'g', 'polyline', 'polygon', 'ellipse', 'text', 'tspan', 'defs', 'linearGradient', 'stop', 'use']);
const PROP_ALIASES = { className: 'class', htmlFor: 'for', tabIndex: 'tabindex', readOnly: 'readonly', autoFocus: 'autofocus', maxLength: 'maxlength', colSpan: 'colspan', rowSpan: 'rowspan', strokeWidth: 'stroke-width', viewBox: 'viewBox' };
const BOOL_PROPS = new Set(['checked', 'disabled', 'selected', 'multiple', 'hidden', 'readOnly', 'required', 'autoFocus']);
const SAFE_URL = /^(?!\s*javascript:)/i;

export function createDomHost(doc = document) {
  const ids = new WeakMap();
  const idOf = (n) => {
    if (!ids.has(n)) ids.set(n, nid());
    return ids.get(n);
  };
  function setProp(el, k, v, prev) {
    if (SKIP.has(k) || isEvent(k)) return;
    if (k === 'style') {
      const next = v || {};
      if (prev && typeof prev === 'object') for (const s of Object.keys(prev)) if (!(s in next)) el.style.removeProperty(cssName(s));
      if (typeof next === 'string') el.style.cssText = next;
      else for (const [s, sv] of Object.entries(next)) el.style.setProperty(cssName(s), styleValue(s, sv));
      return;
    }
    if (k === 'value') {
      const str = v == null ? '' : String(v);
      if (el.value !== str) el.value = str;
      return;
    }
    if (BOOL_PROPS.has(k)) {
      if (k === 'checked' || k === 'selected') el[k] = !!v;
      const attr = PROP_ALIASES[k] || k.toLowerCase();
      if (v) el.setAttribute(attr, '');
      else el.removeAttribute(attr);
      return;
    }
    const attr = PROP_ALIASES[k] || k;
    if (v == null || v === false) el.removeAttribute(attr);
    else if ((attr === 'href' || attr === 'src' || attr === 'action') && !SAFE_URL.test(String(v))) el.removeAttribute(attr);
    else el.setAttribute(attr, v === true ? '' : String(v));
  }
  const host = {
    kind: 'dom',
    createInstance(type, props, fiber) {
      const el = SVG_TAGS.has(type) ? doc.createElementNS(SVG_NS, type) : doc.createElement(type);
      el[PROPS_KEY] = props;
      el[FIBER_KEY] = fiber;
      for (const [k, v] of Object.entries(props)) setProp(el, k, v);
      if (typeof props.children === 'string' || typeof props.children === 'number') el.textContent = String(props.children);
      if (props.defaultValue != null) el.value = String(props.defaultValue);
      if (props.defaultChecked != null) el.checked = !!props.defaultChecked;
      if (props.dangerouslySetInnerHTML && typeof props.dangerouslySetInnerHTML.__html === 'string') el.innerHTML = props.dangerouslySetInnerHTML.__html;
      return el;
    },
    createTextInstance(text, fiber) {
      const t = doc.createTextNode(String(text));
      t[FIBER_KEY] = fiber;
      return t;
    },
    appendInitialChild(parent, child) {
      parent.appendChild(child);
    },
    finalizeInitialChildren(el, type, props) {
      return !!props.autoFocus;
    },
    commitMount(el) {
      try {
        el.focus?.({ preventScroll: true });
      } catch {}
    },
    commitUpdate(el, payload, type, oldProps, newProps) {
      el[PROPS_KEY] = newProps;
      for (let i = 0; i < payload.length; i += 2) {
        const k = payload[i];
        const v = payload[i + 1];
        if (k === 'children') el.textContent = String(v);
        else if (k === 'style') for (const [s, sv] of Object.entries(v || {})) el.style.setProperty(cssName(s), styleValue(s, sv));
        else setProp(el, k, v, oldProps[k]);
      }
    },
    commitTextUpdate(t, oldText, newText) {
      t.nodeValue = String(newText);
    },
    resetTextContent(el) {
      el.textContent = '';
    },
    appendChild: (p, c) => p.appendChild(c),
    appendChildToContainer: (p, c) => p.appendChild(c),
    insertBefore: (p, c, b) => p.insertBefore(c, b),
    insertInContainerBefore: (p, c, b) => p.insertBefore(c, b),
    removeChild: (p, c) => p.removeChild(c),
    removeChildFromContainer: (p, c) => p.removeChild(c),
    hideInstance(el) {
      el.style.setProperty('display', 'none', 'important');
    },
    unhideInstance(el, props) {
      el.style.removeProperty('display');
      if (props?.style?.display) el.style.display = props.style.display;
    },
    hideTextInstance(t) {
      t._rxText = t.nodeValue;
      t.nodeValue = '';
    },
    unhideTextInstance(t, text) {
      t.nodeValue = String(text);
    },
    getPublicInstance: (el) => el,
    describe(n) {
      if (!n) return '?';
      if (n.nodeType === 3) return `#text "${String(n.nodeValue).slice(0, 16)}"`;
      const id = n.getAttribute?.('id');
      return `<${n.localName}${id ? '#' + id : ''}>`;
    },
    nodeId: idOf,
    serialize(container) {
      const walk = (n) => {
        if (n.nodeType === 3) return { id: idOf(n), text: n.nodeValue };
        if (n.nodeType !== 1) return null;
        const attrs = {};
        for (const a of n.attributes) attrs[a.name] = a.value;
        const out = { id: idOf(n), tag: n.localName, attrs, children: [] };
        if (n.localName === 'input' || n.localName === 'textarea' || n.localName === 'select') {
          out.value = n.value;
          if (n.type === 'checkbox' || n.type === 'radio') out.checked = n.checked;
        }
        if (n.style?.display === 'none') out.hidden = true;
        for (const c of n.childNodes) {
          const w = walk(c);
          if (w) out.children.push(w);
        }
        return out;
      };
      return { id: idOf(container), tag: '#root', children: [...container.childNodes].map(walk).filter(Boolean) };
    },
    propsOf: (n) => n[PROPS_KEY],
    fiberOf: (n) => n[FIBER_KEY],
    parentOf: (n) => n.parentNode,
  };
  return host;
}

/* ======================================================================= event system (react-dom/events) */
const DISCRETE = new Set(['click', 'dblclick', 'input', 'change', 'keydown', 'keyup', 'keypress', 'submit', 'focusin', 'focusout', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'reset']);
const CONTINUOUS = new Set(['mousemove', 'mouseover', 'mouseout', 'pointermove', 'pointerover', 'pointerout', 'scroll', 'wheel', 'drag', 'touchmove']);
const REACT_NAMES = {
  click: ['onClick'],
  dblclick: ['onDoubleClick'],
  input: ['onInput', 'onChange'],
  change: ['onChange'],
  keydown: ['onKeyDown'],
  keyup: ['onKeyUp'],
  keypress: ['onKeyPress'],
  submit: ['onSubmit'],
  focusin: ['onFocus'],
  focusout: ['onBlur'],
  mousedown: ['onMouseDown'],
  mouseup: ['onMouseUp'],
  mousemove: ['onMouseMove'],
  mouseover: ['onMouseOver', 'onMouseEnter'],
  mouseout: ['onMouseOut', 'onMouseLeave'],
  pointerdown: ['onPointerDown'],
  pointermove: ['onPointerMove'],
  scroll: ['onScroll'],
  wheel: ['onWheel'],
};
export const DELEGATED_EVENTS = Object.keys(REACT_NAMES);
export function eventPriorityOf(type) {
  if (DISCRETE.has(type)) return DiscreteEventPriority;
  if (CONTINUOUS.has(type)) return ContinuousEventPriority;
  return 0;
}

/**
 * React-style dispatch: collect listeners by walking the FIBER tree from the target up (like
 * accumulateSinglePhaseListeners), run capture then bubble with one SyntheticEvent, inside
 * batchedUpdates at the event's priority. Returns {handled, controlled}.
 */
export function createEventSystem({ host, reconciler, onHandlerError }) {
  function closestFiberNode(node) {
    let n = node;
    while (n && !host.fiberOf(n)) {
      n = host.parentOf(n);
      if (n && host.isContainer?.(n)) return null;
    }
    return n;
  }
  function collect(targetNode, type) {
    const names = REACT_NAMES[type] || [];
    const bubble = [];
    const capture = [];
    let node = closestFiberNode(targetNode);
    let fiber = node ? host.fiberOf(node) : null;
    // walk fiber.return; for HostComponents read the CURRENT props stored on the DOM node
    while (fiber) {
      if (fiber.tag === HostComponent && fiber.stateNode) {
        const props = host.propsOf(fiber.stateNode) || {};
        for (const name of names) {
          if (name === 'onChange' && type === 'input' && !isTextLike(fiber.stateNode, fiber.type)) continue;
          if (name === 'onChange' && type === 'change' && isTextLike(fiber.stateNode, fiber.type)) continue;
          if ((name === 'onMouseEnter' || name === 'onMouseLeave') && fiber.stateNode !== node) continue;
          if (typeof props[name] === 'function') bubble.push({ fiber, node: fiber.stateNode, fn: props[name], name });
          if (typeof props[name + 'Capture'] === 'function') capture.unshift({ fiber, node: fiber.stateNode, fn: props[name + 'Capture'], name: name + 'Capture' });
        }
      }
      fiber = fiber.return;
    }
    return [...capture, ...bubble];
  }
  function isTextLike(node, type) {
    if (type === 'textarea') return true;
    if (type !== 'input') return false;
    const t = String(node.props?.type || node.type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'file', 'submit', 'button', 'color', 'reset', 'image'].includes(t);
  }
  function makeSynthetic(type, nativeEvent, target) {
    let stopped = false;
    let prevented = false;
    const e = {
      type: type === 'input' ? 'change' : type,
      nativeEvent,
      target,
      currentTarget: null,
      bubbles: true,
      timeStamp: nativeEvent?.timeStamp ?? 0,
      key: nativeEvent?.key,
      code: nativeEvent?.code,
      clientX: nativeEvent?.clientX,
      clientY: nativeEvent?.clientY,
      shiftKey: nativeEvent?.shiftKey,
      ctrlKey: nativeEvent?.ctrlKey,
      metaKey: nativeEvent?.metaKey,
      altKey: nativeEvent?.altKey,
      stopPropagation() {
        stopped = true;
        nativeEvent?.stopPropagation?.();
      },
      preventDefault() {
        prevented = true;
        nativeEvent?.preventDefault?.();
      },
      isPropagationStopped: () => stopped,
      isDefaultPrevented: () => prevented,
      persist() {},
    };
    return e;
  }
  /** returns the list of handlers that ran */
  function dispatch(type, targetNode, nativeEvent) {
    const listeners = collect(targetNode, type);
    const synthetic = makeSynthetic(type, nativeEvent, targetNode);
    const ran = [];
    const priority = eventPriorityOf(type) || 16;
    const prev = reconciler.getCurrentUpdatePriority();
    reconciler.setCurrentUpdatePriority(priority);
    try {
      reconciler.batchedUpdates(() => {
        for (const l of listeners) {
          if (synthetic.isPropagationStopped()) break;
          synthetic.currentTarget = l.node;
          ran.push(l);
          try {
            l.fn(synthetic);
          } catch (err) {
            onHandlerError?.(err, l);
          }
        }
      });
    } finally {
      reconciler.setCurrentUpdatePriority(prev);
    }
    // finishEventHandler: controlled components need a synchronous flush + state restore
    const fiberNode = closestFiberNode(targetNode);
    const props = fiberNode ? host.propsOf(fiberNode) : null;
    const controlled = props && ('value' in props || 'checked' in props) && (type === 'input' || type === 'change' || type === 'click');
    if (controlled) {
      reconciler.flushSyncCallbacks();
      const latest = host.propsOf(fiberNode) || {};
      if ('value' in latest && latest.value != null && fiberNode.value !== String(latest.value)) fiberNode.value = String(latest.value);
      if ('checked' in latest && typeof fiberNode.checked === 'boolean' && fiberNode.checked !== !!latest.checked) fiberNode.checked = !!latest.checked;
    }
    return { ran, synthetic, controlled };
  }
  return { dispatch, collect };
}
