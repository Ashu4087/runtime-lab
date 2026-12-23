// Runtime Lab — Browser engine: value model for the step-able JS interpreter.
// DOM-free (imported by Node tests too).
//
// Interpreted objects are instances of JSObject (our own object model, NOT native objects), so we can
// give every object a heap id, track mutations (version counters → cheap immutable snapshots) and
// keep the interpreted program fully sandboxed from the real page.
// Primitives (undefined, null, boolean, number, string, bigint, symbol) are plain native values.

/** A JS-level exception travelling through the interpreter (catchable by interpreted try/catch). */
export class JSThrow {
  constructor(value) {
    this.value = value;
  }
}

/** Hard stop of the whole simulation (step cap, time cap, …). NOT catchable by interpreted code. */
export class Abort extends Error {
  /** message may be a string or a bilingual { en, hi } value (kept in `.text` for the UI) */
  constructor(code, message, extra = {}) {
    super(typeof message === 'string' ? message : message?.en);
    this.code = code;
    this.text = message;
    Object.assign(this, extra);
  }
}

/** Injected into a suspended generator by generator.return(v) — behaves like a `return` completion. */
export class GenReturn {
  constructor(value) {
    this.value = value;
  }
}

/** Optional-chaining short circuit (a?.b when a is nullish) — caught by ChainExpression. */
export const SHORT_CIRCUIT = { shortCircuit: true };

export class Realm {
  constructor() {
    this.nextUserId = 1;
    this.nextBuiltinId = -1;
    this.tracking = false; // false while builtins are created
    /** @type {Map<number, JSObject>} user-visible heap (not yet garbage collected) */
    this.heap = new Map();
    this.intrinsics = {};
    this.heapVer = 0;
  }
  alloc(obj) {
    if (!this.tracking) {
      obj.builtin = true;
      return this.nextBuiltinId--;
    }
    const id = this.nextUserId++;
    this.heap.set(id, obj);
    this.heapVer++;
    return id;
  }
}

const INDEX_RE = /^(?:0|[1-9]\d*)$/;
/** canonical array index for a property key, or -1 */
export function toIndex(key) {
  if (typeof key === 'number') return Number.isInteger(key) && key >= 0 && key < 4294967295 ? key : -1;
  if (typeof key !== 'string' || !INDEX_RE.test(key)) return -1;
  const n = Number(key);
  return n < 4294967295 ? n : -1;
}

export function isAccessor(d) {
  return d && d.acc === true;
}

export function dataDesc(value, writable = true, enumerable = true, configurable = true) {
  return { value, writable, enumerable, configurable };
}

export class JSObject {
  /**
   * @param {Realm} realm
   * @param {JSObject|null|undefined} proto  undefined → Object.prototype
   */
  constructor(realm, proto, cls = 'Object') {
    this.realm = realm;
    this.proto = proto === undefined ? realm.intrinsics.ObjectPrototype || null : proto;
    this.cls = cls;
    /** @type {Map<string|symbol, any>} */
    this.props = new Map();
    this.extensible = true;
    this.ver = 0;
    this.id = realm.alloc(this);
  }
  touch() {
    this.ver++;
    this.realm.heapVer++;
  }
  getOwn(key) {
    return this.props.get(key);
  }
  /** Low-level define (ValidateAndApplyPropertyDescriptor, simplified). Returns success boolean. */
  defineOwn(key, desc) {
    const cur = this.getOwn(key);
    if (!cur) {
      if (!this.extensible) return false;
      this.props.set(key, normalizeDesc(desc));
      this.touch();
      return true;
    }
    if (!cur.configurable) {
      if (desc.configurable) return false;
      if (desc.enumerable !== undefined && desc.enumerable !== cur.enumerable) return false;
      if (!isAccessor(cur) && !cur.writable) {
        if (desc.writable) return false;
        if ('value' in desc && !Object.is(desc.value, cur.value)) return false;
        if (desc.get || desc.set) return false;
      }
    }
    if (desc.get !== undefined || desc.set !== undefined) {
      const next = { acc: true, get: desc.get ?? (isAccessor(cur) ? cur.get : undefined), set: desc.set ?? (isAccessor(cur) ? cur.set : undefined), enumerable: desc.enumerable ?? cur.enumerable, configurable: desc.configurable ?? cur.configurable };
      this.props.set(key, next);
    } else if (isAccessor(cur) && !('value' in desc) && desc.writable === undefined) {
      if (desc.enumerable !== undefined) cur.enumerable = desc.enumerable;
      if (desc.configurable !== undefined) cur.configurable = desc.configurable;
    } else {
      const next = isAccessor(cur) ? { value: undefined, writable: false, enumerable: cur.enumerable, configurable: cur.configurable } : cur;
      if ('value' in desc) next.value = desc.value;
      if (desc.writable !== undefined) next.writable = desc.writable;
      if (desc.enumerable !== undefined) next.enumerable = desc.enumerable;
      if (desc.configurable !== undefined) next.configurable = desc.configurable;
      this.props.set(key, next);
    }
    this.touch();
    return true;
  }
  /** fast path for ordinary data writes on an existing writable own property */
  writeOwnData(key, value) {
    const d = this.getOwn(key);
    if (d && !isAccessor(d) && d.writable) {
      d.value = value;
      this.touch();
      return true;
    }
    return false;
  }
  deleteOwn(key) {
    const d = this.getOwn(key);
    if (!d) return true;
    if (!d.configurable) return false;
    this.props.delete(key);
    this.touch();
    return true;
  }
  /** OrdinaryOwnPropertyKeys: integer keys ascending, then strings (insertion order), then symbols */
  ownKeys() {
    const ints = [];
    const strs = [];
    const syms = [];
    for (const k of this.props.keys()) {
      if (typeof k === 'symbol') syms.push(k);
      else if (toIndex(k) >= 0) ints.push(k);
      else strs.push(k);
    }
    ints.sort((a, b) => Number(a) - Number(b));
    return [...ints, ...strs, ...syms];
  }
  getProto() {
    return this.proto;
  }
  setProto(p) {
    if (p === this.proto) return true;
    if (!this.extensible) return false;
    for (let q = p; q; q = q.proto) if (q === this) return false;
    this.proto = p;
    this.touch();
    return true;
  }
}

function normalizeDesc(desc) {
  if (desc.get !== undefined || desc.set !== undefined || desc.acc) {
    return { acc: true, get: desc.get, set: desc.set, enumerable: !!desc.enumerable, configurable: !!desc.configurable };
  }
  return { value: desc.value, writable: !!desc.writable, enumerable: !!desc.enumerable, configurable: !!desc.configurable };
}

export class JSArray extends JSObject {
  constructor(realm, items = [], proto) {
    super(realm, proto === undefined ? realm.intrinsics.ArrayPrototype : proto, 'Array');
    /** dense-ish native array holding element values (holes = missing indices) */
    this.arr = items;
    this.frozen = false;
    this.sealed = false;
  }
  getOwn(key) {
    if (key === 'length') return { value: this.arr.length, writable: !this.frozen, enumerable: false, configurable: false };
    const i = toIndex(key);
    if (i >= 0) return i in this.arr ? { value: this.arr[i], writable: !this.frozen, enumerable: true, configurable: !this.frozen && !this.sealed } : undefined;
    return super.getOwn(key);
  }
  defineOwn(key, desc) {
    if (key === 'length') {
      if (this.frozen) return false;
      if ('value' in desc) this.setLength(desc.value);
      this.touch();
      return true;
    }
    const i = toIndex(key);
    if (i >= 0) {
      if (this.frozen) return false;
      if (!(i in this.arr) && (!this.extensible || this.sealed)) return false;
      if (desc.get || desc.set) return false; // accessor elements not supported (simplified)
      this.arr[i] = desc.value;
      this.touch();
      return true;
    }
    return super.defineOwn(key, desc);
  }
  writeOwnData(key, value) {
    const i = toIndex(key);
    if (i >= 0) {
      if (this.frozen || !(i in this.arr)) return false;
      this.arr[i] = value;
      this.touch();
      return true;
    }
    if (key === 'length') {
      if (this.frozen) return false;
      this.setLength(value);
      return true;
    }
    return super.writeOwnData(key, value);
  }
  setLength(n) {
    this.arr.length = n;
    this.touch();
  }
  deleteOwn(key) {
    const i = toIndex(key);
    if (i >= 0) {
      if (this.frozen || this.sealed) return !(i in this.arr);
      delete this.arr[i];
      this.touch();
      return true;
    }
    if (key === 'length') return false;
    return super.deleteOwn(key);
  }
  ownKeys() {
    const keys = [];
    for (const k of Object.keys(this.arr)) keys.push(k); // native: indices ascending for arrays
    keys.push('length');
    return keys.concat(super.ownKeys());
  }
}

export class JSFunction extends JSObject {
  /**
   * opts: { name, length, node, env, isArrow, isAsync, isGenerator, strict, homeObject,
   *         native, nativeGen, construct, isClassCtor, derived, fields, kind, source, internal }
   */
  constructor(realm, opts = {}) {
    super(realm, opts.proto === undefined ? realm.intrinsics.FunctionPrototype : opts.proto, 'Function');
    Object.assign(this, opts);
    delete this.proto;
    this.proto = opts.proto === undefined ? realm.intrinsics.FunctionPrototype || null : opts.proto;
    this.name = opts.name ?? '';
    this.props.set('length', { value: opts.length ?? 0, writable: false, enumerable: false, configurable: true });
    this.props.set('name', { value: this.name, writable: false, enumerable: false, configurable: true });
    /** lazily materialized `prototype` object for ordinary function declarations/expressions */
    this.lazyProto = !!opts.lazyProto;
  }
  materializeProto() {
    if (!this.lazyProto) return;
    this.lazyProto = false;
    const r = this.realm;
    const proto = new JSObject(r, this.isGenerator ? r.intrinsics.GeneratorPrototype : undefined);
    proto.ownerFn = this;
    if (!this.isGenerator) proto.props.set('constructor', { value: this, writable: true, enumerable: false, configurable: true });
    this.props.set('prototype', { value: proto, writable: true, enumerable: false, configurable: false });
  }
  getOwn(key) {
    if (key === 'prototype' && this.lazyProto) this.materializeProto();
    return super.getOwn(key);
  }
  ownKeys() {
    if (this.lazyProto) this.materializeProto();
    return super.ownKeys();
  }
  get isConstructor() {
    if (this.bound) return this.bound.target.isConstructor;
    if (this.native) return !!this.construct;
    return !this.isArrow && !this.isAsync && !this.isGenerator && this.kind !== 'method' && this.kind !== 'getter' && this.kind !== 'setter';
  }
}

export class JSPromise extends JSObject {
  constructor(realm, proto) {
    super(realm, proto === undefined ? realm.intrinsics.PromisePrototype : proto, 'Promise');
    this.state = 'pending';
    this.result = undefined;
    this.fulfillReactions = [];
    this.rejectReactions = [];
    this.isHandled = false;
  }
}

/** Private name (#x) key */
export class PrivateName {
  constructor(desc) {
    this.desc = desc;
  }
  toString() {
    return this.desc;
  }
}

export function isObject(v) {
  return v instanceof JSObject;
}
export function isCallable(v) {
  return v instanceof JSFunction;
}

/** typeof */
export function typeOf(v) {
  if (v === null) return 'object';
  if (v instanceof JSFunction) return 'function';
  if (v instanceof JSObject) return 'object';
  return typeof v;
}
