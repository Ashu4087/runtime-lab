// Runtime Lab — Browser engine: value formatting (DevTools-like previews). Never runs user code
// (getters are shown as "(...)" like Chrome does).
import { JSObject, JSArray, JSFunction, JSPromise, PrivateName, isAccessor } from './values.js';

function str(v, nested) {
  return nested ? `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'` : v;
}

function keyText(k) {
  if (typeof k === 'symbol') return `[${k.toString()}]`;
  if (k instanceof PrivateName) return k.desc;
  return /^[A-Za-z_$][\w$]*$/.test(k) || /^\d+$/.test(k) ? k : `'${k}'`;
}

export function fnSignature(f) {
  if (f.bound) return `ƒ ${f.name}()`;
  if (f.resolverFor) return `ƒ ${f.resolverKind}() (Promise #${f.resolverFor.id})`;
  if (f.native || !f.node) return `ƒ ${f.displayName || f.name || ''}() { [native code] }`;
  if (f.isClass) return `class ${f.name || ''}`;
  const n = f.node;
  const params = (n.params || []).map((p) => p.type === 'Identifier' ? p.name : p.type === 'RestElement' ? `...${p.argument.name || 'args'}` : p.type === 'AssignmentPattern' && p.left.type === 'Identifier' ? `${p.left.name}=…` : '…').join(', ');
  if (f.isArrow) return `${f.isAsync ? 'async ' : ''}(${params}) => {…}`;
  return `ƒ ${f.isAsync ? 'async ' : ''}${f.isGenerator ? '*' : ''}${f.name || ''}(${params})`;
}

export function className(o) {
  if (o instanceof JSFunction) return 'Function';
  if (o.cls === 'Window') return 'Window';
  if (o.domNode) return o.cls;
  // constructor name via proto chain (like DevTools)
  const p = o.proto;
  if (p) {
    const d = p.getOwn('constructor');
    if (d && !isAccessor(d) && d.value instanceof JSFunction && d.value.name) return d.value.name;
  }
  if (o.proto === null) return '[Object: null prototype]';
  return o.cls || 'Object';
}

function errorText(o) {
  const stack = o.getOwn('stack');
  if (stack && typeof stack.value === 'string') return stack.value;
  const m = findData(o, 'message');
  const n = findData(o, 'name');
  return `${n ?? 'Error'}${m ? `: ${m}` : ''}`;
}

function errorHead(o) {
  const m = findData(o, 'message');
  const n = findData(o, 'name');
  return `${n ?? 'Error'}${m ? `: ${m}` : ''}`;
}

function findData(o, key) {
  for (let p = o; p; p = p.proto) {
    const d = p.getOwn(key);
    if (d) return isAccessor(d) ? undefined : d.value;
  }
  return undefined;
}

function ownEnumerable(o) {
  const out = [];
  for (const k of o.ownKeys()) {
    const d = o.getOwn(k);
    if (d && d.enumerable && typeof k !== 'symbol') out.push([k, d]);
  }
  if (o.privates) for (const [k, slot] of o.privates) if (!slot.method && slot.getter === undefined) out.push([k, { value: slot.value, enumerable: true }]);
  return out;
}

/** Short one-line preview. depth: how many object levels to expand (0 = just a tag) */
export function preview(v, depth = 1, nested = false) {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string': return str(v, nested);
    case 'number': return Object.is(v, -0) ? '-0' : String(v);
    case 'bigint': return `${v}n`;
    case 'boolean': return String(v);
    case 'symbol': return v.toString();
  }
  if (!(v instanceof JSObject)) return String(v);
  if (v instanceof JSFunction) return v.isClass ? `class ${v.name || ''}` : nested ? 'ƒ' + (v.name ? ` ${v.name}` : '') : fnSignature(v);
  if (v.cls === 'Window') return 'Window';
  if (v.domNode) return domPreview(v.domNode);
  if (v instanceof JSPromise) {
    if (depth <= 0) return 'Promise';
    if (v.state === 'pending') return 'Promise {<pending>}';
    return `Promise {<${v.state}>: ${preview(v.result, depth - 1, true)}}`;
  }
  if (v.errorData) return nested ? errorHead(v) : errorText(v);
  if (v.regex) return String(v.regex);
  if (v.dateValue !== undefined) return new Date(v.dateValue).toString();
  if (v instanceof JSArray) {
    const a = v.arr;
    if (depth <= 0) return `Array(${a.length})`;
    const parts = [];
    let holes = 0;
    for (let i = 0; i < a.length && parts.length < 30; i++) {
      if (!(i in a)) {
        holes++;
        continue;
      }
      if (holes) {
        parts.push(`empty × ${holes}`);
        holes = 0;
      }
      parts.push(preview(a[i], depth - 1, true));
    }
    if (holes) parts.push(`empty × ${holes}`);
    if (a.length > 30) parts.push('…');
    const extra = ownEnumerable(v).filter(([k]) => typeof k === 'string' && !/^\d+$/.test(k));
    for (const [k, d] of extra.slice(0, 5)) parts.push(`${keyText(k)}: ${isAccessor(d) ? '(...)' : preview(d.value, depth - 1, true)}`);
    return nested || a.length <= 1 ? `[${parts.join(', ')}]` : `(${a.length}) [${parts.join(', ')}]`;
  }
  if (v.mapData && v.weak) return `${v.cls} {<weak>}`;
  if (v.mapData) {
    const isSet = v.cls === 'Set';
    const n = v.mapData.size;
    if (depth <= 0) return `${v.cls}(${n})`;
    const parts = [];
    for (const [k, val] of v.mapData) {
      if (parts.length >= 12) {
        parts.push('…');
        break;
      }
      parts.push(isSet ? preview(k, depth - 1, true) : `${preview(k, depth - 1, true)} => ${preview(val, depth - 1, true)}`);
    }
    return `${v.cls}(${n}) {${parts.join(', ')}}`;
  }
  if (v.genState) return `${v.cls} {<${v.genState.state}>}`;
  if (v.weakTarget !== undefined) return depth <= 0 ? 'WeakRef' : `WeakRef {${preview(v.weakTarget, 0, true)}}`;
  const cn = className(v);
  if (depth <= 0) return cn === 'Object' ? '{…}' : `${cn}`;
  const entries = ownEnumerable(v);
  const parts = entries.slice(0, 12).map(([k, d]) => `${keyText(k)}: ${isAccessor(d) ? '(...)' : preview(d.value, depth - 1, true)}`);
  if (entries.length > 12) parts.push('…');
  const body = `{${parts.join(', ')}}`;
  return cn === 'Object' ? body : `${cn} ${body}`;
}

export function domPreview(n) {
  if (!n) return 'null';
  if (n.type === 'text') return `"${n.text}"`;
  if (n.type === 'document') return '#document';
  let s = `<${n.tag}`;
  if (n.attrs.id) s += ` id="${n.attrs.id}"`;
  if (n.attrs.class) s += ` class="${n.attrs.class}"`;
  return s + '>';
}

/** console.log formatting: format specifiers + DevTools-like previews */
export function formatConsoleArgs(args) {
  const out = [];
  let i = 0;
  if (typeof args[0] === 'string' && /%[sdifoOc%]/.test(args[0]) && args.length > 1) {
    let k = 1;
    const fmt = args[0].replace(/%([sdifoOc%])/g, (m, c) => {
      if (c === '%') return '%';
      if (k >= args.length) return m;
      const a = args[k++];
      switch (c) {
        case 's': return typeof a === 'string' ? a : preview(a, 1, true);
        case 'd': case 'i': return typeof a === 'number' ? String(Math.trunc(a)) : typeof a === 'string' ? String(parseInt(a, 10)) : 'NaN';
        case 'f': return typeof a === 'number' ? String(a) : String(parseFloat(a));
        case 'o': case 'O': return preview(a, 2, true);
        case 'c': return '';
      }
      return m;
    });
    out.push(fmt);
    i = k;
  }
  for (; i < args.length; i++) out.push(preview(args[i], 1, false));
  return out.join(' ');
}
