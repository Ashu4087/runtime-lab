// Runtime Lab — Browser engine: step-able tree-walking interpreter over acorn's AST.
// DOM-free so Node tests can import it.
//
// Design:
//  - Every evaluator is a *generator function*. Ordinary execution just `yield*`s through them; the only
//    values that are ever actually yielded are suspension signals: {type:'await'} (caught at the async
//    function boundary) and {type:'yield'} (caught at the generator boundary). That is how an async function
//    can stop in the middle of a deeply nested expression and resume later from a microtask.
//  - Snapshots are taken synchronously through host.record() at statement boundaries & interesting events,
//    so the whole run is recorded up front and the UI just replays it.
//  - Promise / async / await follow the ECMAScript spec exactly (same tick counts as V8).
import { JSObject, JSArray, JSFunction, JSPromise, JSThrow, Abort, GenReturn, SHORT_CIRCUIT, PrivateName, Realm, isObject, isCallable, typeOf, toIndex, isAccessor } from './values.js';
import { installBuiltins } from './builtins.js';
import { preview } from './format.js';
import { B, L, T, bi } from './lang.js';

let ENV_VER = 0;
/** global monotonic counter of environment mutations (used to memoize snapshots) */
export const envVersion = () => ENV_VER;

export class Env {
  /**
   * kind: 'global' | 'function' | 'block' | 'catch' | 'class'
   */
  constructor(interp, kind, outer, name) {
    this.id = interp.nextEnvId++;
    this.kind = kind;
    this.outer = outer;
    this.name = name;
    /** @type {Map<string, {kind:string, value:any, init:boolean}>} */
    this.vars = new Map();
    this.ver = 0;
    this.hasThis = false;
    ENV_VER++;
  }
  declare(name, kind, value, init = true) {
    this.vars.set(name, { kind, value, init });
    this.ver++;
    ENV_VER++;
  }
  touch() {
    this.ver++;
    ENV_VER++;
  }
}

// ---------------------------------------------------------------------------------------------- scope analysis
const scopeCache = new WeakMap();

function collectPatternNames(p, out) {
  if (!p) return out;
  switch (p.type) {
    case 'Identifier': out.push(p.name); break;
    case 'ObjectPattern': for (const pr of p.properties) collectPatternNames(pr.type === 'RestElement' ? pr.argument : pr.value, out); break;
    case 'ArrayPattern': for (const e of p.elements) if (e) collectPatternNames(e, out); break;
    case 'AssignmentPattern': collectPatternNames(p.left, out); break;
    case 'RestElement': collectPatternNames(p.argument, out); break;
  }
  return out;
}

/** var-scoped declarations of a function body / script (not entering nested functions) */
function varScope(bodyNode) {
  let info = scopeCache.get(bodyNode);
  if (info) return info;
  const varNames = [];
  const funcDecls = [];
  const lexDecls = []; // top-level let/const/class
  const annexB = []; // function declarations nested in blocks (sloppy mode web-compat hoisting)
  const stmts = Array.isArray(bodyNode) ? bodyNode : bodyNode.body;
  const walk = (s, top) => {
    if (!s) return;
    switch (s.type) {
      case 'VariableDeclaration':
        if (s.kind === 'var') for (const d of s.declarations) collectPatternNames(d.id, []).forEach((n) => varNames.push(n));
        else if (top) for (const d of s.declarations) collectPatternNames(d.id, []).forEach((n) => lexDecls.push({ name: n, kind: s.kind, node: s }));
        break;
      case 'FunctionDeclaration':
        if (top) funcDecls.push(s);
        else annexB.push(s);
        break;
      case 'ClassDeclaration':
        if (top) lexDecls.push({ name: s.id.name, kind: 'class', node: s });
        break;
      case 'BlockStatement': s.body.forEach((x) => walk(x, false)); break;
      case 'IfStatement': walk(s.consequent, false); walk(s.alternate, false); break;
      case 'ForStatement': walk(s.init, false); walk(s.body, false); break;
      case 'ForInStatement': case 'ForOfStatement': walk(s.left, false); walk(s.body, false); break;
      case 'WhileStatement': case 'DoWhileStatement': walk(s.body, false); break;
      case 'LabeledStatement': walk(s.body, top); break;
      case 'TryStatement': walk(s.block, false); if (s.handler) walk(s.handler.body, false); walk(s.finalizer, false); break;
      case 'SwitchStatement': for (const c of s.cases) c.consequent.forEach((x) => walk(x, false)); break;
    }
  };
  stmts.forEach((s) => walk(s, true));
  info = { varNames: [...new Set(varNames)], funcDecls, lexDecls, annexB };
  scopeCache.set(bodyNode, info);
  return info;
}

/** lexically-scoped declarations directly inside a block (or switch cases) */
function blockScope(node, stmts) {
  let info = scopeCache.get(node);
  if (info) return info;
  const lex = [];
  for (const s of stmts) {
    if (s.type === 'VariableDeclaration' && s.kind !== 'var') for (const d of s.declarations) collectPatternNames(d.id, []).forEach((n) => lex.push({ name: n, kind: s.kind }));
    else if (s.type === 'ClassDeclaration') lex.push({ name: s.id.name, kind: 'class' });
    else if (s.type === 'FunctionDeclaration') lex.push({ name: s.id.name, kind: 'function', node: s });
  }
  info = { lex };
  scopeCache.set(node, info);
  return info;
}

function hasUseStrict(stmts) {
  for (const s of stmts) {
    if (s.type === 'ExpressionStatement' && s.directive != null) {
      if (s.directive === 'use strict') return true;
    } else break;
  }
  return false;
}

const usesArgumentsCache = new WeakMap();
function usesArguments(fnNode) {
  if (usesArgumentsCache.has(fnNode)) return usesArgumentsCache.get(fnNode);
  let found = false;
  const visit = (n, root) => {
    if (found || !n || typeof n.type !== 'string') return;
    if (!root && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression')) return; // own arguments
    if (n.type === 'Identifier' && n.name === 'arguments') { found = true; return; }
    for (const k in n) {
      if (k === 'loc' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === 'string' && visit(c, false));
      else if (v && typeof v.type === 'string') visit(v, false);
    }
  };
  visit(fnNode.body, false);
  fnNode.params.forEach((p) => visit(p, false));
  usesArgumentsCache.set(fnNode, found);
  return found;
}

// ---------------------------------------------------------------------------------------------- interpreter
export class Interpreter {
  /**
   * @param {object} host  { record(kind, info), enqueueMicrotask(job), trackRejection(p, op), log(level,args,node), installGlobals(interp), now() }
   * @param {object} opts  { source, maxOps, maxDepth, maxMs }
   */
  constructor(host, opts = {}) {
    this.host = host;
    this.source = opts.source || '';
    this.maxOps = opts.maxOps ?? 4_000_000;
    this.maxDepth = opts.maxDepth ?? 180;
    this.maxMs = opts.maxMs ?? 4000;
    this.t0 = Date.now();
    this.ops = 0;
    this.nextEnvId = 1;
    this.nextFrameId = 1;
    this.realm = new Realm();
    /** execution context stack */
    this.stack = [];
    /** notes collected during the current statement → used for the step explanation */
    this.notes = [];
    /** suspended async functions / generators (for the visualizer) */
    this.suspended = new Set();
    this.scriptStrict = false;
    installBuiltins(this);
    this.globalEnv = new Env(this, 'global', null, 'Global');
    this.globalEnv.hasThis = true;
    this.globalEnv.thisInit = true;
    this.globalEnv.thisValue = this.globalObj;
    this.globalEnv.varNames = new Set();
    this.globalEnv.implicitNames = new Set();
    host.installGlobals?.(this);
    this.realm.tracking = true;
  }

  get frame() {
    return this.stack[this.stack.length - 1];
  }

  // ------------------------------------------------------------------ helpers
  tick() {
    if (++this.ops > this.maxOps) throw new Abort('ops', bi('Too many operations (infinite loop?) — simulation stopped.', 'Bahut zyada operations (infinite loop?) — simulation roka gaya.'));
    if ((this.ops & 2047) === 0 && Date.now() - this.t0 > this.maxMs)
      throw new Abort('time', bi('The simulation ran for too long (infinite loop?) — stopped so the tab does not freeze.', 'Simulation bahut der se chal raha tha (infinite loop?) — roka gaya taaki tab freeze na ho.'));
  }

  note(title, text, kind = 'stack', extra) {
    this.notes.push({ title, text, kind, ...extra });
  }

  record(kind, node, info = {}) {
    const f = this.frame;
    if (f && node?.loc && kind !== 'call') {
      f.line = node.loc.start.line;
      f.col = node.loc.start.column;
    }
    this.host.record(kind, node, info);
    this.notes = [];
  }

  srcOf(node, max = 60) {
    if (!node || node.start == null) return '';
    let s = this.source.slice(node.start, node.end).replace(/\s+/g, ' ');
    if (s.length > max) s = s.slice(0, max - 1) + '…';
    return s;
  }

  pv(v, depth = 1) {
    return preview(v, depth);
  }

  makeError(type, message) {
    const proto = this.intrinsics[`${type}Prototype`] || this.intrinsics.ErrorPrototype;
    const e = new JSObject(this.realm, proto, 'Error');
    e.errorData = true;
    e.props.set('message', { value: message, writable: true, enumerable: false, configurable: true });
    e.props.set('stack', { value: `${type}: ${message}${this.stackTrace()}`, writable: true, enumerable: false, configurable: true });
    return e;
  }

  stackTrace(skipTop = 0) {
    let out = '';
    for (let i = this.stack.length - 1 - skipTop; i >= 0 && this.stack.length - i <= 10 + skipTop; i--) {
      const f = this.stack[i];
      if (f.kind === 'native') {
        out += `\n    at ${f.name} (<native>)`;
        continue;
      }
      const loc = `script.js:${f.line ?? '?'}:${(f.col ?? 0) + 1}`;
      if (f.kind === 'global' || !f.name || f.name === '(anonymous)') out += `\n    at ${loc}`;
      else out += `\n    at ${f.isAsync && f.resumed ? 'async ' : ''}${f.name} (${loc})`;
    }
    return out;
  }

  /** throw a JS error created by the engine (with a step so the learner sees where it happened) */
  throwError(type, message, node) {
    const err = this.makeError(type, message);
    if (node) this.note(`⚠️ ${type} thrown`, B(() => L(`**${type}: ${message}**\nThe exception now travels up the call stack until some \`catch\` handles it.`, `**${type}: ${message}**\nAb exception call stack mein upar ki taraf propagate hoga jab tak koi \`catch\` na mile.`)), 'err');
    throw new JSThrow(err);
  }

  /** run a generator that must not suspend (getters, natives called from non-generator code) */
  drive(gen) {
    const r = gen.next();
    if (!r.done) throw new Error('internal: unexpected suspension outside async/generator boundary');
    return r.value;
  }

  newObject(proto, cls) {
    return new JSObject(this.realm, proto, cls);
  }
  newArray(items = []) {
    return new JSArray(this.realm, items);
  }
  /** internal helper objects (iterator results etc.) — hidden from the heap view */
  internalObject(proto) {
    const o = new JSObject(this.realm, proto);
    o.internal = true;
    return o;
  }

  /** create a native function. impl(thisArg, args, info) — or a generator function when opts.gen */
  fn(name, length, impl, opts = {}) {
    return new JSFunction(this.realm, { name, length, native: impl, nativeGen: !!opts.gen, construct: opts.construct, internal: opts.internal, ...opts.extra });
  }

  // ------------------------------------------------------------------ property access (spec-ish)
  /** property key conversion */
  *toPropertyKey(v) {
    if (typeof v === 'symbol') return v;
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return String(v);
    if (isObject(v)) {
      const p = yield* this.toPrimitive(v, 'string');
      return typeof p === 'symbol' ? p : String(p);
    }
    return String(v);
  }

  protoForPrimitive(v) {
    const I = this.intrinsics;
    switch (typeof v) {
      case 'string': return I.StringPrototype;
      case 'number': return I.NumberPrototype;
      case 'boolean': return I.BooleanPrototype;
      case 'symbol': return I.SymbolPrototype;
      case 'bigint': return I.BigIntPrototype;
    }
    return null;
  }

  /** [[Get]] — obj may be a primitive (property lookup on its prototype) */
  *get(obj, key, receiver = obj) {
    let o;
    if (typeof obj === 'string') {
      if (key === 'length') return obj.length;
      const i = toIndex(key);
      if (i >= 0) return i < obj.length ? obj[i] : undefined;
      o = this.intrinsics.StringPrototype;
    } else if (!isObject(obj)) {
      o = this.protoForPrimitive(obj);
    } else o = obj;
    while (o) {
      if (o.getHook) {
        const r = o.getHook(key, receiver);
        if (r !== undefined) return r.value;
      }
      const d = o.getOwn(key);
      if (d) {
        if (isAccessor(d)) {
          if (!d.get) return undefined;
          return yield* this.call(d.get, receiver, [], { reason: 'getter' });
        }
        return d.value;
      }
      o = o.proto;
    }
    return undefined;
  }

  /** [[Set]] returns boolean success */
  *set(obj, key, value, receiver = obj) {
    if (!isObject(obj)) {
      // primitives: setters on prototype could run; otherwise silently ignored (sloppy)
      const proto = this.protoForPrimitive(obj);
      const d = proto && this.findProp(proto, key);
      if (d && isAccessor(d) && d.set) {
        yield* this.call(d.set, receiver, [value], { reason: 'setter' });
        return true;
      }
      return false;
    }
    if (obj.setHook) {
      const handled = obj.setHook(key, value);
      if (handled !== undefined) return handled;
    }
    // fast path: own writable data property
    if (obj === receiver && obj.writeOwnData(key, value)) return true;
    let o = obj;
    let found = null;
    while (o) {
      if (o.setHook && o !== obj) {
        const handled = o.setHook(key, value, receiver);
        if (handled !== undefined) return handled;
      }
      const d = o.getOwn(key);
      if (d) {
        found = d;
        break;
      }
      o = o.proto;
    }
    if (found) {
      if (isAccessor(found)) {
        if (!found.set) return false;
        yield* this.call(found.set, receiver, [value], { reason: 'setter' });
        return true;
      }
      if (!found.writable) return false;
    }
    if (!isObject(receiver)) return false;
    const own = receiver.getOwn(key);
    if (own) {
      if (isAccessor(own) || !own.writable) return false;
      return receiver.defineOwn(key, { value });
    }
    return receiver.defineOwn(key, { value, writable: true, enumerable: true, configurable: true });
  }

  findProp(o, key) {
    while (o) {
      const d = o.getOwn(key);
      if (d) return d;
      o = o.proto;
    }
    return undefined;
  }

  hasProperty(o, key) {
    while (o) {
      if (o.getHook && o.getHook(key, o) !== undefined) return true;
      if (o.getOwn(key)) return true;
      o = o.proto;
    }
    return false;
  }

  createDataProperty(o, key, value) {
    return o.defineOwn(key, { value, writable: true, enumerable: true, configurable: true });
  }

  /** member read with V8-style error messages */
  *getMember(obj, key, node) {
    if (obj === undefined || obj === null) {
      const k = typeof key === 'symbol' ? key.toString() : key instanceof PrivateName ? key.desc : String(key);
      this.throwError('TypeError', `Cannot read properties of ${obj === null ? 'null' : 'undefined'} (reading '${k}')`, node);
    }
    if (key instanceof PrivateName) return this.privateGet(obj, key, node);
    if (obj instanceof JSArray && typeof key === 'number' && Number.isInteger(key) && key >= 0) {
      if (key in obj.arr) return obj.arr[key];
      key = String(key);
    } else if (typeof key === 'number') key = String(key);
    return yield* this.get(obj, key);
  }

  *setMember(obj, key, value, node) {
    if (obj === undefined || obj === null) {
      const k = typeof key === 'symbol' ? key.toString() : key instanceof PrivateName ? key.desc : String(key);
      this.throwError('TypeError', `Cannot set properties of ${obj === null ? 'null' : 'undefined'} (setting '${k}')`, node);
    }
    if (key instanceof PrivateName) return this.privateSet(obj, key, value, node);
    if (typeof key === 'number') key = String(key);
    const ok = yield* this.set(obj, key, value);
    if (!ok && this.isStrict()) {
      const k = typeof key === 'symbol' ? key.toString() : key;
      if (isObject(obj) && !obj.extensible && !obj.getOwn(key)) this.throwError('TypeError', `Cannot add property ${k}, object is not extensible`, node);
      this.throwError('TypeError', `Cannot assign to read only property '${k}' of object '${this.pv(obj, 0)}'`, node);
    }
    if (!ok && isObject(obj)) {
      const k = typeof key === 'symbol' ? key.toString() : key;
      this.note(bi('Assignment ignored', 'Assignment ignore hua'), B(() => L(`\`${k}\` is read-only / frozen — in sloppy mode the assignment is silently ignored (strict mode would throw a TypeError).`, `\`${k}\` read-only / frozen hai — sloppy mode mein assignment chup-chaap ignore ho jata hai (strict mode mein TypeError aata).`)), 'warn');
    }
    return value;
  }

  privateGet(obj, key, node) {
    if (!isObject(obj) || !obj.privates || !obj.privates.has(key)) this.throwError('TypeError', `Cannot read private member ${key.desc} from an object whose class did not declare it`, node);
    const slot = obj.privates.get(key);
    if (slot.getter !== undefined || slot.method) return slot.method ? slot.value : this.drive(this.call(slot.getter, obj, []));
    return slot.value;
  }
  privateSet(obj, key, value, node) {
    if (!isObject(obj) || !obj.privates || !obj.privates.has(key)) this.throwError('TypeError', `Cannot write private member ${key.desc} to an object whose class did not declare it`, node);
    const slot = obj.privates.get(key);
    if (slot.method) this.throwError('TypeError', `Private method is not writable`, node);
    slot.value = value;
    obj.touch();
    return value;
  }

  isStrict() {
    const f = this.frame;
    return f ? !!f.strict : this.scriptStrict;
  }

  // ------------------------------------------------------------------ conversions
  *toPrimitive(v, hint = 'default') {
    if (!isObject(v)) return v;
    const exotic = yield* this.get(v, Symbol.toPrimitive);
    if (exotic !== undefined && exotic !== null) {
      if (!isCallable(exotic)) this.throwError('TypeError', 'Symbol.toPrimitive is not a function');
      const r = yield* this.call(exotic, v, [hint]);
      if (isObject(r)) this.throwError('TypeError', 'Cannot convert object to primitive value');
      return r;
    }
    const order = hint === 'string' ? ['toString', 'valueOf'] : ['valueOf', 'toString'];
    for (const name of order) {
      const m = yield* this.get(v, name);
      if (isCallable(m)) {
        const r = yield* this.call(m, v, [], { reason: 'toPrimitive' });
        if (!isObject(r)) return r;
      }
    }
    this.throwError('TypeError', 'Cannot convert object to primitive value');
  }
  *toString(v) {
    if (typeof v === 'string') return v;
    if (typeof v === 'symbol') this.throwError('TypeError', 'Cannot convert a Symbol value to a string');
    if (isObject(v)) v = yield* this.toPrimitive(v, 'string');
    if (typeof v === 'symbol') this.throwError('TypeError', 'Cannot convert a Symbol value to a string');
    return String(v);
  }
  *toNumber(v) {
    if (typeof v === 'number') return v;
    if (isObject(v)) v = yield* this.toPrimitive(v, 'number');
    if (typeof v === 'symbol') this.throwError('TypeError', 'Cannot convert a Symbol value to a number');
    if (typeof v === 'bigint') this.throwError('TypeError', 'Cannot convert a BigInt value to a number');
    return Number(v);
  }
  *toNumeric(v) {
    if (isObject(v)) v = yield* this.toPrimitive(v, 'number');
    if (typeof v === 'bigint') return v;
    if (typeof v === 'symbol') this.throwError('TypeError', 'Cannot convert a Symbol value to a number');
    return Number(v);
  }
  toBoolean(v) {
    if (isObject(v)) return true;
    return !!v;
  }
  toObject(v, node) {
    if (v === null || v === undefined) this.throwError('TypeError', `Cannot convert undefined or null to object`, node);
    if (isObject(v)) return v;
    // primitive wrapper (simplified: a plain object whose proto is the primitive's prototype)
    const w = new JSObject(this.realm, this.protoForPrimitive(v), typeof v === 'string' ? 'String' : typeof v === 'number' ? 'Number' : 'Boolean');
    w.primitiveValue = v;
    w.internal = true;
    if (typeof v === 'string') {
      for (let i = 0; i < v.length; i++) w.props.set(String(i), { value: v[i], writable: false, enumerable: true, configurable: false });
      w.props.set('length', { value: v.length, writable: false, enumerable: false, configurable: false });
    }
    return w;
  }

  *looseEquals(a, b) {
    if (isObject(a) && isObject(b)) return a === b;
    if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
    if (isObject(a)) {
      if (b === null || b === undefined) return false;
      a = yield* this.toPrimitive(a);
      return yield* this.looseEquals(a, b);
    }
    if (isObject(b)) {
      if (a === null || a === undefined) return false;
      b = yield* this.toPrimitive(b);
      return yield* this.looseEquals(a, b);
    }
    // eslint-disable-next-line eqeqeq
    return a == b;
  }

  /** native op on primitives; converts native TypeErrors (BigInt mixing etc.) into JS TypeErrors */
  nativeOp(fn, node) {
    try {
      return fn();
    } catch (e) {
      if (e instanceof JSThrow || e instanceof Abort) throw e;
      this.throwError(e?.name === 'RangeError' ? 'RangeError' : 'TypeError', e?.message || String(e), node);
    }
  }

  *binary(op, l, r, node) {
    switch (op) {
      case '+': {
        const lp = yield* this.toPrimitive(l);
        const rp = yield* this.toPrimitive(r);
        if (typeof lp === 'string' || typeof rp === 'string') {
          const ls = typeof lp === 'string' ? lp : yield* this.toString(lp);
          const rs = typeof rp === 'string' ? rp : yield* this.toString(rp);
          return ls + rs;
        }
        return this.nativeOp(() => lp + rp, node);
      }
      case '-': case '*': case '/': case '%': case '**': case '&': case '|': case '^': case '<<': case '>>': case '>>>': {
        const a = yield* this.toNumeric(l);
        const b = yield* this.toNumeric(r);
        return this.nativeOp(() => {
          switch (op) {
            case '-': return a - b;
            case '*': return a * b;
            case '/': return a / b;
            case '%': return a % b;
            case '**': return a ** b;
            case '&': return a & b;
            case '|': return a | b;
            case '^': return a ^ b;
            case '<<': return a << b;
            case '>>': return a >> b;
            case '>>>': return a >>> b;
          }
        }, node);
      }
      case '<': case '>': case '<=': case '>=': {
        const a = yield* this.toPrimitive(l, 'number');
        const b = yield* this.toPrimitive(r, 'number');
        return this.nativeOp(() => (op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b), node);
      }
      case '===': return l === r || (Number.isNaN(l) && false);
      case '!==': return l !== r;
      case '==': return yield* this.looseEquals(l, r);
      case '!=': return !(yield* this.looseEquals(l, r));
      case 'instanceof': return yield* this.instanceOf(l, r, node);
      case 'in': {
        if (!isObject(r)) this.throwError('TypeError', `Cannot use 'in' operator to search for '${typeof l === 'symbol' ? l.toString() : String(l)}' in ${this.pv(r, 0)}`, node);
        if (l instanceof PrivateName) return !!r.privates?.has(l);
        const k = yield* this.toPropertyKey(l);
        return this.hasProperty(r, k);
      }
    }
    throw new Error(`internal: unknown operator ${op}`);
  }

  *instanceOf(v, C, node) {
    if (!isObject(C)) this.throwError('TypeError', `Right-hand side of 'instanceof' is not ${isCallable(C) ? 'callable' : 'an object'}`, node);
    const h = yield* this.get(C, Symbol.hasInstance);
    if (h !== undefined && h !== null && h !== this.intrinsics.FunctionHasInstance) {
      return this.toBoolean(yield* this.call(h, C, [v]));
    }
    if (!isCallable(C)) this.throwError('TypeError', `Right-hand side of 'instanceof' is not callable`, node);
    return yield* this.ordinaryHasInstance(C, v);
  }
  *ordinaryHasInstance(C, O) {
    if (C.bound) return yield* this.instanceOf(O, C.bound.target);
    if (!isObject(O)) return false;
    const P = yield* this.get(C, 'prototype');
    if (!isObject(P)) this.throwError('TypeError', `Function has non-object prototype '${this.pv(P, 0)}' in instanceof check`);
    for (let o = O.proto; o; o = o.proto) if (o === P) return true;
    return false;
  }

  // ------------------------------------------------------------------ environments & identifiers
  newEnv(kind, outer, name) {
    return new Env(this, kind, outer, name);
  }

  resolve(name, env) {
    for (let e = env; e; e = e.outer) {
      const b = e.vars.get(name);
      if (b) return { env: e, b };
      if (e.kind === 'global') {
        if (this.hasProperty(this.globalObj, name)) return { env: e, global: true };
        return null;
      }
    }
    return null;
  }

  *getIdentifier(name, node) {
    const r = this.resolve(name, this.frame.env);
    if (!r) this.throwError('ReferenceError', `${name} is not defined`, node);
    if (r.b) {
      if (!r.b.init) this.throwError('ReferenceError', `Cannot access '${name}' before initialization`, node);
      return r.b.value;
    }
    return yield* this.get(this.globalObj, name);
  }

  *setIdentifier(name, value, node) {
    const r = this.resolve(name, this.frame.env);
    if (!r) {
      if (this.isStrict()) this.throwError('ReferenceError', `${name} is not defined`, node);
      this.globalObj.defineOwn(name, { value, writable: true, enumerable: true, configurable: true });
      this.globalEnv.implicitNames.add(name);
      this.globalEnv.touch();
      this.note(bi('Implicit global created!', 'Implicit global bana!'), B(() => L(`\`${name}\` was never declared, so in sloppy mode it became a property of the **global object (window)**. Strict mode would throw a ReferenceError.`, `\`${name}\` kahin declare nahi tha, isliye sloppy mode mein ye **global object (window)** pe property ban gaya. Strict mode mein ye ReferenceError hota.`)), 'warn');
      return;
    }
    if (r.b) {
      if (!r.b.init) this.throwError('ReferenceError', `Cannot access '${name}' before initialization`, node);
      if (r.b.kind === 'const' || r.b.kind === 'class-inner') this.throwError('TypeError', 'Assignment to constant variable.', node);
      r.b.value = value;
      r.env.touch();
      return;
    }
    const ok = yield* this.set(this.globalObj, name, value);
    if (!ok && this.isStrict()) this.throwError('TypeError', `Cannot assign to read only property '${name}' of object '#<Window>'`, node);
    this.globalEnv.touch();
  }

  /** initialize a let/const/class binding (ends TDZ) or var/param in `env` */
  initBinding(env, name, value) {
    const b = env.vars.get(name);
    if (b) {
      b.value = value;
      b.init = true;
      env.touch();
    } else if (env.kind === 'global') {
      this.globalObj.defineOwn(name, { value });
      env.touch();
    }
  }

  resolveThis(node) {
    let e = this.frame.env;
    while (e && !e.hasThis) e = e.outer;
    if (!e) return undefined;
    if (!e.thisInit)
      this.throwError('ReferenceError', "Must call super constructor in derived class before accessing 'this' or returning from derived constructor", node);
    return e.thisValue;
  }

  thisEnv() {
    let e = this.frame.env;
    while (e && !e.hasThis) e = e.outer;
    return e;
  }

  // ------------------------------------------------------------------ program
  /** GlobalDeclarationInstantiation + run the script body (called inside the script task) */
  *evalProgram(ast) {
    const strict = hasUseStrict(ast.body);
    this.scriptStrict = strict;
    const frame = this.pushFrame({ kind: 'global', name: '(global)', env: this.globalEnv, strict, line: 1, phase: 'creation', thisReason: 'global' });
    const info = varScope(ast);
    const ge = this.globalEnv;
    const hoisted = [];
    for (const n of info.varNames) {
      if (!this.globalObj.getOwn(n)) this.globalObj.defineOwn(n, { value: undefined, writable: true, enumerable: true, configurable: false });
      ge.varNames.add(n);
      hoisted.push(`\`var ${n}\` → undefined`);
    }
    for (const fd of info.funcDecls) {
      const f = this.makeClosure(fd, ge);
      this.globalObj.defineOwn(fd.id.name, { value: f, writable: true, enumerable: true, configurable: false });
      ge.varNames.add(fd.id.name);
      hoisted.push(`\`function ${fd.id.name}\` → poora function object`);
    }
    if (!strict) {
      for (const fd of info.annexB) {
        const n = fd.id.name;
        if (!ge.varNames.has(n) && !info.lexDecls.some((d) => d.name === n)) {
          if (!this.globalObj.getOwn(n)) this.globalObj.defineOwn(n, { value: undefined, writable: true, enumerable: true, configurable: false });
          ge.varNames.add(n);
        }
      }
    }
    for (const d of info.lexDecls) {
      ge.declare(d.name, d.kind, undefined, false);
      hoisted.push(`\`${d.kind} ${d.name}\` → <uninitialized> (TDZ)`);
    }
    ge.touch();
    this.record('create', null, {
      title: bi('Global Execution Context created (creation phase)', 'Global Execution Context bana (creation phase)'),
      text: B(() =>
        L('**Before** the script runs, the engine scans the whole code (**creation phase / hoisting**):\n', 'Script chalne se **pehle** engine poore code ko scan karta hai (**creation phase / hoisting**):\n') +
        (hoisted.length ? hoisted.map((x) => '• ' + x).join('\n') : L('• no declarations', '• koi declaration nahi')) +
        L(`\n\`this\` = window (global object).${strict ? ' **"use strict"** mode is on.' : ''} Now the **execution phase** starts, line by line.`, `\n\`this\` = window (global object).${strict ? ' **"use strict"** mode on hai.' : ''} Ab **execution phase** line-by-line shuru hoga.`)
      ),
      phase: 'creation',
    });
    frame.phase = 'execution';
    try {
      yield* this.evalStatements(ast.body);
    } finally {
      this.popFrame(frame);
    }
  }

  pushFrame(f) {
    const frame = { id: this.nextFrameId++, kind: 'function', line: null, col: 0, phase: 'execution', ...f };
    if (frame.varEnv === undefined) frame.varEnv = frame.env;
    this.stack.push(frame);
    return frame;
  }
  popFrame(frame) {
    const i = this.stack.lastIndexOf(frame);
    if (i >= 0) this.stack.splice(i, 1);
  }

  // ------------------------------------------------------------------ statements
  *evalStatements(list) {
    for (const s of list) {
      const c = yield* this.evalStatement(s);
      if (c) return c;
    }
    return undefined;
  }

  *evalBlock(node, name = 'Block') {
    const { lex } = blockScope(node, node.body);
    if (!lex.length) return yield* this.evalStatements(node.body);
    const f = this.frame;
    const saved = f.env;
    const env = this.newEnv('block', saved, name);
    this.instantiateBlock(env, lex);
    f.env = env;
    try {
      return yield* this.evalStatements(node.body);
    } finally {
      f.env = saved;
    }
  }

  instantiateBlock(env, lex) {
    for (const d of lex) {
      if (d.kind === 'function') {
        env.declare(d.name, 'function', this.makeClosure(d.node, env), true);
      } else env.declare(d.name, d.kind, undefined, false);
    }
  }

  stmtLine(node) {
    return node?.loc?.start.line;
  }

  *evalStatement(node, labels) {
    this.tick();
    const f = this.frame;
    if (node.loc) {
      f.line = node.loc.start.line;
      f.col = node.loc.start.column;
    }
    switch (node.type) {
      case 'ExpressionStatement': {
        if (node.directive) return undefined;
        const v = yield* this.evalExpr(node.expression);
        this.stmtStep(node, v);
        return undefined;
      }
      case 'VariableDeclaration': {
        yield* this.evalVarDecl(node);
        this.stmtStep(node);
        return undefined;
      }
      case 'FunctionDeclaration': {
        // hoisted already. Annex B: copy block-level function binding to the function-level var.
        const env = f.env;
        if (env.kind === 'block' && !f.strict) {
          const b = env.vars.get(node.id.name);
          const r = this.resolve(node.id.name, f.varEnv);
          if (b && r) {
            if (r.b) {
              r.b.value = b.value;
              r.env.touch();
            } else if (r.global) {
              this.globalObj.defineOwn(node.id.name, { value: b.value });
              this.globalEnv.touch();
            }
          }
        }
        return undefined;
      }
      case 'ClassDeclaration': {
        const C = yield* this.evalClass(node);
        this.initBinding(f.env, node.id.name, C);
        this.stmtStep(node, C);
        return undefined;
      }
      case 'ReturnStatement': {
        const v = node.argument ? yield* this.evalExpr(node.argument) : undefined;
        return { type: 'return', value: v, node };
      }
      case 'IfStatement': {
        const t = yield* this.evalExpr(node.test);
        const b = this.toBoolean(t);
        this.record('stmt', node, {
          title: `if (${this.srcOf(node.test, 40)}) → ${b}`,
          text: B(() => L(
            `Condition \`${this.srcOf(node.test)}\` evaluates to **${this.pv(t)}** (${b ? 'truthy' : 'falsy'}), so ${b ? 'the **if** block runs' : node.alternate ? 'the **else** block runs' : 'the block is skipped'}.`,
            `Condition \`${this.srcOf(node.test)}\` ka result **${this.pv(t)}** (${b ? 'truthy' : 'falsy'}) hai, isliye ${b ? '**if** wala block' : node.alternate ? '**else** wala block' : 'block skip'} chalega.`
          )),
          short: true,
        });
        if (b) return yield* this.evalStatement(node.consequent);
        if (node.alternate) return yield* this.evalStatement(node.alternate);
        return undefined;
      }
      case 'BlockStatement':
        return yield* this.evalBlock(node);
      case 'EmptyStatement':
        this.record('stmt', node, { title: 'Empty statement', text: bi('`;` — nothing happened.', '`;` — kuch nahi hua.'), short: true });
        return undefined;
      case 'ForStatement':
        return yield* this.evalFor(node, labels);
      case 'ForInStatement':
      case 'ForOfStatement':
        return yield* this.evalForInOf(node, labels);
      case 'WhileStatement':
        return yield* this.evalWhile(node, labels, false);
      case 'DoWhileStatement':
        return yield* this.evalWhile(node, labels, true);
      case 'BreakStatement':
        return { type: 'break', label: node.label?.name };
      case 'ContinueStatement':
        return { type: 'continue', label: node.label?.name };
      case 'LabeledStatement': {
        const set = new Set(labels || []);
        set.add(node.label.name);
        const c = yield* this.evalStatement(node.body, set);
        if (c && c.type === 'break' && c.label === node.label.name) return undefined;
        return c;
      }
      case 'SwitchStatement':
        return yield* this.evalSwitch(node, labels);
      case 'ThrowStatement': {
        const v = yield* this.evalExpr(node.argument);
        this.record('throw', node, {
          title: `throw ${this.pv(v)}`,
          text: B(() => L(
            `\`throw\`: **${this.pv(v)}**. Normal flow stops here — the engine walks up the call stack looking for the nearest \`try/catch\`. If there is none, this becomes an **uncaught** error.`,
            `\`throw\` hua: **${this.pv(v)}**. Ab normal flow ruk gaya — engine call stack mein upar ki taraf sabse nazdeeki \`try/catch\` dhoondhega. Na mila toh ye **uncaught** error ban jayega.`
          )),
          kind: 'err',
        });
        throw new JSThrow(v);
      }
      case 'TryStatement':
        return yield* this.evalTry(node);
      case 'DebuggerStatement':
        this.record('stmt', node, { title: '🐞 debugger', text: bi('`debugger` statement: with DevTools open, execution would pause here. The player treats it like a breakpoint too.', '`debugger` statement: DevTools khula ho toh yahan execution pause hota. Yahan bhi player ise breakpoint ki tarah treat karta hai.'), debugger: true });
        return undefined;
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
        this.throwError('SyntaxError', L('Cannot use import/export outside a module (this lab runs a classic <script>)', 'Cannot use import/export outside a module (ye lab classic <script> chalata hai)'), node);
        break;
      default:
        this.throwError('SyntaxError', `Unsupported statement: ${node.type} (simplified engine)`, node);
    }
    return undefined;
  }

  /** statement-completed step with a generated explanation */
  /** notes minus low-priority ones (unless only those exist) */
  importantNotes() {
    const imp = this.notes.filter((n) => !n.low);
    return imp.length ? imp : this.notes;
  }

  stmtStep(node, value) {
    const notes = this.importantNotes();
    let title;
    let text;
    let kind;
    if (notes.length) {
      const main = notes.find((n) => n.primary) || notes[0];
      title = main.title;
      text = notes.length === 1 ? main.text : B(() => notes.map((n) => `• **${T(n.title)}** — ${T(n.text)}`).join('\n'));
      kind = main.kind;
    } else {
      ({ title, text } = this.describe(node, value));
    }
    this.record('stmt', node, { title, text, kind });
  }

  describe(node, value) {
    const src = this.srcOf(node, 70);
    if (node.type === 'VariableDeclaration') {
      const parts = node.declarations.map((d) => {
        const names = collectPatternNames(d.id, []);
        return names
          .map((n) => {
            const r = this.resolve(n, this.frame.env);
            const v = r?.b ? r.b.value : r?.global ? this.globalObj.getOwn(n)?.value : undefined;
            return `\`${n}\` = ${this.pv(v)}`;
          })
          .join(', ');
      });
      const list = parts.join(', ');
      const text =
        node.kind !== 'var'
          ? bi(`${list} (the \`${node.kind}\` binding is now initialized — TDZ over)`, `${list} (\`${node.kind}\` binding ab initialize hua — TDZ khatam)`)
          : bi(`${list} (\`var\` was already hoisted with \`undefined\`; now the value is assigned)`, `${list} (\`var\` pehle se hoisted tha \`undefined\` ke saath, ab value assign hui)`);
      return { title: `${node.kind} declaration`, text };
    }
    if (node.type === 'ClassDeclaration') {
      const n = node.id.name;
      return { title: `class ${n}`, text: bi(`Class \`${n}\` created: a constructor function + a \`prototype\` object (methods live there). The class binding's TDZ is now over.`, `Class \`${n}\` bani: constructor function + \`prototype\` object (methods wahan rehte hain). Class binding ka TDZ ab khatam.`) };
    }
    const e = node.expression;
    if (e?.type === 'AssignmentExpression') {
      const l = this.srcOf(e.left);
      const v = this.pv(value);
      return { title: `Assignment`, text: bi(`\`${l}\` ${e.operator} … → the value is now **${v}**.`, `\`${l}\` ${e.operator} … → ab value **${v}** hai.`) };
    }
    if (e?.type === 'UpdateExpression') return { title: `${this.srcOf(e)}`, text: bi(`\`${this.srcOf(e.argument)}\` updated.`, `\`${this.srcOf(e.argument)}\` update hua.`) };
    const res = value !== undefined ? this.pv(value) : null;
    if (e?.type === 'CallExpression' || e?.type === 'AwaitExpression' || e?.type === 'NewExpression')
      return { title: `Line ${node.loc.start.line} complete`, text: bi(`\`${src}\` completed${res != null ? `, result: **${res}**` : ''}.`, `\`${src}\` complete hua${res != null ? `, result: **${res}**` : ''}.`) };
    return { title: `Line ${node.loc.start.line}`, text: bi(`\`${src}\` executed${res != null ? ` → **${res}**` : ''}.`, `\`${src}\` execute hua${res != null ? ` → **${res}**` : ''}.`) };
  }

  *evalVarDecl(node) {
    for (const d of node.declarations) {
      if (node.kind === 'var') {
        if (!d.init) continue;
        const v = yield* this.evalExpr(d.init, d.id.type === 'Identifier' ? d.id.name : undefined);
        yield* this.bindPattern(d.id, v, 'assign', undefined, d.init);
      } else {
        const v = d.init ? yield* this.evalExpr(d.init, d.id.type === 'Identifier' ? d.id.name : undefined) : undefined;
        yield* this.bindPattern(d.id, v, 'init', undefined, d.init);
      }
    }
  }

  /**
   * Bind a pattern. mode: 'init' (let/const/param — initialize in current env), 'assign' (PutValue)
   */
  *bindPattern(p, value, mode, env, srcNode) {
    switch (p.type) {
      case 'Identifier':
        if (mode === 'init') this.initBinding(env || this.frame.env, p.name, value);
        else yield* this.setIdentifier(p.name, value, p);
        return;
      case 'MemberExpression': {
        const obj = yield* this.evalExpr(p.object);
        const key = yield* this.memberKey(p);
        yield* this.setMember(obj, key, value, p);
        return;
      }
      case 'AssignmentPattern': {
        let v = value;
        if (v === undefined) v = yield* this.evalExpr(p.right, p.left.type === 'Identifier' ? p.left.name : undefined);
        yield* this.bindPattern(p.left, v, mode, env);
        return;
      }
      case 'ObjectPattern': {
        if (value === null || value === undefined) {
          const first = p.properties[0];
          const pname = first && first.type === 'Property' && !first.computed ? first.key.name ?? first.key.value : null;
          this.throwError('TypeError', pname != null ? `Cannot destructure property '${pname}' of '${this.pv(value, 0)}' as it is ${value === null ? 'null' : 'undefined'}.` : `Cannot destructure '${this.pv(value, 0)}' as it is ${value === null ? 'null' : 'undefined'}.`, p);
        }
        const used = [];
        for (const prop of p.properties) {
          if (prop.type === 'RestElement') {
            const rest = this.newObject();
            const src = this.toObject(value);
            for (const k of src.ownKeys()) {
              if (used.includes(k)) continue;
              const d = src.getOwn(k);
              if (d && d.enumerable) this.createDataProperty(rest, k, yield* this.get(src, k));
            }
            yield* this.bindPattern(prop.argument, rest, mode, env);
          } else {
            const key = prop.computed ? yield* this.toPropertyKey(yield* this.evalExpr(prop.key)) : prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value);
            used.push(key);
            const v = yield* this.get(value, key);
            yield* this.bindPattern(prop.value, v, mode, env);
          }
        }
        return;
      }
      case 'ArrayPattern': {
        const it = yield* this.getIterator(value, srcNode || null);
        let done = false;
        try {
          for (const el of p.elements) {
            if (el && el.type === 'RestElement') {
              const rest = [];
              while (!done) {
                const r = yield* this.iterStep(it);
                if (r.done) done = true;
                else rest.push(r.value);
              }
              yield* this.bindPattern(el.argument, this.newArray(rest), mode, env);
              continue;
            }
            let v;
            if (!done) {
              const r = yield* this.iterStep(it);
              if (r.done) done = true;
              else v = r.value;
            }
            if (el) yield* this.bindPattern(el, v, mode, env);
          }
        } catch (e) {
          if (!done && e instanceof JSThrow) yield* this.iterClose(it, true);
          throw e;
        }
        if (!done) yield* this.iterClose(it, false);
        return;
      }
    }
    this.throwError('SyntaxError', `Unsupported pattern ${p.type}`, p);
  }

  loopStep(node, title, text) {
    this.record('stmt', node, { title, text, kind: 'loop', short: true });
  }

  copyIterationEnv(env) {
    const n = this.newEnv('block', env.outer, env.name);
    for (const [k, b] of env.vars) n.vars.set(k, { ...b });
    n.iteration = (env.iteration || 0) + 1;
    return n;
  }

  *evalFor(node, labels) {
    const f = this.frame;
    const saved = f.env;
    let perIter = false;
    try {
      if (node.init && node.init.type === 'VariableDeclaration' && node.init.kind !== 'var') {
        const env = this.newEnv('block', saved, `for (${node.init.kind} …)`);
        env.iteration = 0;
        for (const d of node.init.declarations) for (const n of collectPatternNames(d.id, [])) env.declare(n, node.init.kind, undefined, false);
        f.env = env;
        perIter = node.init.kind === 'let';
      }
      if (node.init) {
        if (node.init.type === 'VariableDeclaration') yield* this.evalVarDecl(node.init);
        else yield* this.evalExpr(node.init);
      }
      if (perIter) f.env = this.copyIterationEnv(f.env);
      let iter = 0;
      for (;;) {
        this.tick();
        if (node.test) {
          const t = yield* this.evalExpr(node.test);
          const b = this.toBoolean(t);
          const src = this.srcOf(node.test);
          const showScope = perIter && b && iter === 0;
          this.loopStep(
            node,
            `loop: ${this.srcOf(node.test, 40)} → ${b}`,
            bi(
              `Loop condition \`${src}\` → **${b}**${b ? `, iteration #${iter + 1} runs` : ', loop ends'}.${showScope ? ' (every iteration gets a **new** `let` environment — closures capture that copy)' : ''}`,
              `Loop condition \`${src}\` → **${b}**${b ? `, iteration #${iter + 1} chalega` : ', loop khatam'}.${showScope ? ' (har iteration ka **naya** `let` environment — closures isi copy ko capture karte hain)' : ''}`
            )
          );
          if (!b) break;
        } else this.loopStep(node, `for(;;) iteration #${iter + 1}`, bi('No condition → the loop keeps running until a `break`.', 'Condition nahi hai → loop chalta rahega jab tak `break` na ho.'));
        const c = yield* this.evalStatement(node.body);
        if (c) {
          if (c.type === 'break' && (!c.label || labels?.has(c.label))) break;
          if (!(c.type === 'continue' && (!c.label || labels?.has(c.label)))) return c;
        }
        if (perIter) f.env = this.copyIterationEnv(f.env);
        if (node.update) yield* this.evalExpr(node.update);
        iter++;
      }
    } finally {
      f.env = saved;
    }
    return undefined;
  }

  *evalWhile(node, labels, isDo) {
    let iter = 0;
    for (;;) {
      this.tick();
      if (!isDo || iter > 0) {
        const t = yield* this.evalExpr(node.test);
        const b = this.toBoolean(t);
        this.loopStep(node, `while (${this.srcOf(node.test, 40)}) → ${b}`, bi(`Condition \`${this.srcOf(node.test)}\` → **${b}**${b ? `, iteration #${iter + 1}` : ', loop ends'}.`, `Condition \`${this.srcOf(node.test)}\` → **${b}**${b ? `, iteration #${iter + 1}` : ', loop khatam'}.`));
        if (!b) break;
      }
      const c = yield* this.evalStatement(node.body);
      if (c) {
        if (c.type === 'break' && (!c.label || labels?.has(c.label))) break;
        if (!(c.type === 'continue' && (!c.label || labels?.has(c.label)))) return c;
      }
      iter++;
    }
    return undefined;
  }

  *evalForInOf(node, labels) {
    const f = this.frame;
    const saved = f.env;
    const isOf = node.type === 'ForOfStatement';
    if (node.await) this.throwError('SyntaxError', L('`for await` is not supported by this simplified engine', '`for await` is engine mein supported nahi hai (simplified engine)'), node);
    const decl = node.left.type === 'VariableDeclaration' ? node.left : null;
    const lexical = decl && decl.kind !== 'var';
    const right = yield* this.evalExpr(node.right);
    let keys = null;
    let it = null;
    if (isOf) it = yield* this.getIterator(right, node.right);
    else {
      keys = [];
      if (right !== null && right !== undefined) {
        const seen = new Set();
        for (let o = this.toObject(right); o; o = o.proto) {
          for (const k of o.ownKeys()) {
            if (typeof k === 'symbol' || seen.has(k)) continue;
            seen.add(k);
            const d = o.getOwn(k);
            if (d && d.enumerable) keys.push({ k, o });
          }
          if (o.builtin) break;
        }
      }
    }
    let i = 0;
    try {
      for (;;) {
        this.tick();
        let value;
        if (isOf) {
          const r = yield* this.iterStep(it);
          if (r.done) {
            it = null;
            this.loopStep(node, 'for…of: done', bi('The iterator returned `done: true` → loop ends.', 'Iterator ne `done: true` diya → loop khatam.'));
            break;
          }
          value = r.value;
        } else {
          if (i >= keys.length) {
            this.loopStep(node, 'for…in: done', bi('All enumerable keys visited → loop ends.', 'Saari enumerable keys ho gayi → loop khatam.'));
            break;
          }
          const { k, o } = keys[i];
          if (o === right && !o.getOwn(k)) {
            i++;
            continue; // deleted during iteration
          }
          value = k;
        }
        if (lexical) {
          const env = this.newEnv('block', saved, `for (${decl.kind} …) #${i + 1}`);
          for (const n of collectPatternNames(decl.declarations[0].id, [])) env.declare(n, decl.kind, undefined, false);
          f.env = env;
          yield* this.bindPattern(decl.declarations[0].id, value, 'init');
        } else if (decl) yield* this.bindPattern(decl.declarations[0].id, value, 'assign');
        else yield* this.bindPattern(node.left, value, 'assign');
        const pvv = this.pv(value);
        this.loopStep(
          node,
          `${isOf ? 'for…of' : 'for…in'} #${i + 1}: ${pvv}`,
          bi(
            `${isOf ? 'Next value from the iterator' : 'Next enumerable key'}: **${pvv}**${lexical ? ' (a new binding for every iteration)' : ''}.`,
            `${isOf ? 'Iterator se agli value' : 'Agli enumerable key'}: **${pvv}**${lexical ? ' (har iteration ka naya binding)' : ''}.`
          )
        );
        const c = yield* this.evalStatement(node.body);
        f.env = saved;
        i++;
        if (c) {
          if (c.type === 'break' && (!c.label || labels?.has(c.label))) break;
          if (!(c.type === 'continue' && (!c.label || labels?.has(c.label)))) {
            if (it) yield* this.iterClose(it, false);
            it = null;
            return c;
          }
        }
      }
      if (it) {
        yield* this.iterClose(it, false);
        it = null;
      }
    } catch (e) {
      if (it && e instanceof JSThrow) {
        try {
          yield* this.iterClose(it, true);
        } catch {}
      }
      throw e;
    } finally {
      f.env = saved;
    }
    return undefined;
  }

  *evalSwitch(node, labels) {
    const d = yield* this.evalExpr(node.discriminant);
    const f = this.frame;
    const saved = f.env;
    const all = node.cases.flatMap((c) => c.consequent);
    const { lex } = blockScope(node, all);
    if (lex.length) {
      const env = this.newEnv('block', saved, 'switch');
      this.instantiateBlock(env, lex);
      f.env = env;
    }
    try {
      let matched = -1;
      for (let i = 0; i < node.cases.length; i++) {
        const c = node.cases[i];
        if (!c.test) continue;
        const t = yield* this.evalExpr(c.test);
        if (t === d) {
          matched = i;
          break;
        }
      }
      if (matched < 0) matched = node.cases.findIndex((c) => !c.test);
      this.record('stmt', node, {
        title: `switch (${this.srcOf(node.discriminant, 30)})`,
        text: B(() =>
          matched < 0
            ? L(`Value **${this.pv(d)}** matched no case (\`===\` comparison) and there is no default.`, `Value **${this.pv(d)}** kisi case se match nahi hui (\`===\` comparison) aur default nahi hai.`)
            : node.cases[matched].test
              ? L(`Value **${this.pv(d)}** matched \`case ${this.srcOf(node.cases[matched].test)}\` with \`===\`. Statements run until \`break\` (with fall-through).`, `Value **${this.pv(d)}** \`case ${this.srcOf(node.cases[matched].test)}\` se \`===\` match hui. \`break\` tak (fall-through ke saath) statements chalenge.`)
              : L(`Value **${this.pv(d)}** matched no case → \`default\`. Statements run until \`break\` (with fall-through).`, `Value **${this.pv(d)}** kisi case se match nahi hui → \`default\`. \`break\` tak (fall-through ke saath) statements chalenge.`)
        ),
        short: true,
      });
      if (matched < 0) return undefined;
      for (let j = matched; j < node.cases.length; j++) {
        const c = yield* this.evalStatements(node.cases[j].consequent);
        if (c) {
          if (c.type === 'break' && (!c.label || labels?.has(c.label))) return undefined;
          return c;
        }
      }
    } finally {
      f.env = saved;
    }
    return undefined;
  }

  *evalTry(node) {
    let completion;
    let thrown = null;
    const f = this.frame;
    const depth = this.stack.length;
    const savedEnv = f.env;
    try {
      completion = yield* this.evalBlock(node.block);
    } catch (e) {
      // restore the stack (frames above us were unwound by the exception)
      while (this.stack.length > depth) this.stack.pop();
      f.env = savedEnv;
      if (e instanceof JSThrow && node.handler) {
        try {
          completion = yield* this.evalCatch(node.handler, e.value);
        } catch (e2) {
          if (!node.finalizer) throw e2;
          while (this.stack.length > depth) this.stack.pop();
          f.env = savedEnv;
          thrown = e2;
        }
      } else {
        if (!node.finalizer || e instanceof Abort || !(e instanceof JSThrow || e instanceof GenReturn)) throw e;
        thrown = e;
      }
    }
    if (node.finalizer) {
      this.record('stmt', node.finalizer, {
        title: 'finally block',
        text: B(() =>
          L('`finally` always runs — ', '`finally` hamesha chalta hai — ') +
          (thrown
            ? L('an exception is pending and will be re-thrown after finally (unless finally itself returns/throws)', 'exception pending hai, finally ke baad dobara throw hoga (agar finally khud return/throw na kare)')
            : completion?.type === 'return'
              ? L('try already did a `return`, but finally still runs first', 'try ne `return` kiya tha, phir bhi finally pehle chalega')
              : L('try/catch completed normally', 'try/catch normally complete hua')) +
          '.'
        ),
        short: true,
      });
      const fc = yield* this.evalBlock(node.finalizer);
      if (fc) return fc;
      if (thrown) throw thrown;
    }
    return completion;
  }

  *evalCatch(handler, value) {
    const f = this.frame;
    const saved = f.env;
    const env = this.newEnv('catch', saved, 'catch');
    if (handler.param) for (const n of collectPatternNames(handler.param, [])) env.declare(n, 'let', undefined, false);
    f.env = env;
    try {
      if (handler.param) yield* this.bindPattern(handler.param, value, 'init');
      this.record('stmt', handler, {
        title: bi('catch — exception caught', 'catch — exception pakda gaya'),
        text: B(() => L(
          `This \`catch\` caught the exception **${this.pv(value)}**${handler.param ? ` (in \`${this.srcOf(handler.param)}\`)` : ''}. The program now continues normally.`,
          `Exception **${this.pv(value)}** is \`catch\` ne pakad liya${handler.param ? ` (\`${this.srcOf(handler.param)}\` mein)` : ''}. Program ab normally aage chalega.`
        )),
        kind: 'ok',
      });
      return yield* this.evalBlock(handler.body, 'catch block');
    } finally {
      f.env = saved;
    }
  }

  // ------------------------------------------------------------------ iterators
  *getIterator(obj, node) {
    const method = obj === null || obj === undefined ? undefined : yield* this.get(obj, Symbol.iterator);
    if (!isCallable(method)) this.throwError('TypeError', `${node ? this.srcOf(node, 40) : this.pv(obj, 0)} is not iterable`, node);
    const iterator = yield* this.call(method, obj, [], { reason: 'iterator' });
    if (!isObject(iterator)) this.throwError('TypeError', 'Result of the Symbol.iterator method is not an object', node);
    const next = yield* this.get(iterator, 'next');
    return { iterator, next };
  }
  *iterStep(it) {
    const r = yield* this.call(it.next, it.iterator, [], { reason: 'iterator' });
    if (!isObject(r)) this.throwError('TypeError', `Iterator result ${this.pv(r, 0)} is not an object`);
    if (r.iterResult) return { done: r.iterResult.done, value: r.iterResult.value }; // fast path for our own results
    const done = this.toBoolean(yield* this.get(r, 'done'));
    return { done, value: done ? undefined : yield* this.get(r, 'value') };
  }
  *iterClose(it, isThrow) {
    const ret = yield* this.get(it.iterator, 'return');
    if (ret === undefined || ret === null) return;
    try {
      yield* this.call(ret, it.iterator, []);
    } catch (e) {
      if (!isThrow) throw e;
    }
  }
  iterResult(value, done) {
    const o = this.internalObject();
    o.props.set('value', { value, writable: true, enumerable: true, configurable: true });
    o.props.set('done', { value: done, writable: true, enumerable: true, configurable: true });
    o.iterResult = { value, done };
    return o;
  }
  /** collect an iterable into a native array */
  *iterableToList(v, node) {
    if (v instanceof JSArray && this.arrayIterPristine(v)) return v.arr.slice(); // fast path (same observable result)
    if (typeof v === 'string') return [...v];
    const it = yield* this.getIterator(v, node);
    const out = [];
    for (;;) {
      const r = yield* this.iterStep(it);
      if (r.done) return out;
      out.push(r.value);
    }
  }
  arrayIterPristine(a) {
    return a.proto === this.intrinsics.ArrayPrototype && !a.props.has(Symbol.iterator) && this.intrinsics.ArrayPrototype.getOwn(Symbol.iterator)?.value === this.intrinsics.ArrayValues;
  }

  // ------------------------------------------------------------------ expressions
  *evalExpr(node, nameHint) {
    this.tick();
    switch (node.type) {
      case 'Literal':
        if (node.regex) return this.makeRegExp(node.regex.pattern, node.regex.flags);
        if (node.bigint != null) return BigInt(node.bigint);
        return node.value;
      case 'Identifier':
        if (node.name === 'undefined') {
          const r = this.resolve('undefined', this.frame.env);
          if (r?.global) return undefined;
        }
        return yield* this.getIdentifier(node.name, node);
      case 'ThisExpression':
        return this.resolveThis(node);
      case 'TemplateLiteral': {
        let s = node.quasis[0].value.cooked;
        for (let i = 0; i < node.expressions.length; i++) {
          const v = yield* this.evalExpr(node.expressions[i]);
          s += yield* this.toString(v);
          s += node.quasis[i + 1].value.cooked;
        }
        return s;
      }
      case 'TaggedTemplateExpression': {
        const { fn, thisVal } = yield* this.evalCallee(node.tag);
        const q = node.quasi;
        const strings = this.newArray(q.quasis.map((x) => x.value.cooked));
        strings.defineOwn('raw', { value: this.newArray(q.quasis.map((x) => x.value.raw)), writable: false, enumerable: false, configurable: false });
        const args = [strings];
        for (const e of q.expressions) args.push(yield* this.evalExpr(e));
        if (!isCallable(fn)) this.throwError('TypeError', `${this.srcOf(node.tag)} is not a function`, node);
        return yield* this.call(fn, thisVal, args, { node, reason: 'plain' });
      }
      case 'ArrayExpression': {
        const items = [];
        let i = 0;
        for (const el of node.elements) {
          if (el === null) {
            i++;
            items.length = i;
            continue;
          }
          if (el.type === 'SpreadElement') {
            const list = yield* this.iterableToList(yield* this.evalExpr(el.argument), el.argument);
            for (const v of list) items[i++] = v;
          } else items[i++] = yield* this.evalExpr(el);
        }
        items.length = i;
        return this.newArray(items);
      }
      case 'ObjectExpression':
        return yield* this.evalObject(node);
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.makeClosure(node, this.frame.env, nameHint);
      case 'ClassExpression':
        return yield* this.evalClass(node, nameHint);
      case 'UnaryExpression':
        return yield* this.evalUnary(node);
      case 'UpdateExpression':
        return yield* this.evalUpdate(node);
      case 'BinaryExpression': {
        if (node.left.type === 'PrivateIdentifier') {
          const r = yield* this.evalExpr(node.right);
          return yield* this.binary('in', this.privateName(node.left.name), r, node);
        }
        const l = yield* this.evalExpr(node.left);
        const r = yield* this.evalExpr(node.right);
        return yield* this.binary(node.operator, l, r, node);
      }
      case 'LogicalExpression': {
        const l = yield* this.evalExpr(node.left);
        if (node.operator === '&&') return this.toBoolean(l) ? yield* this.evalExpr(node.right) : l;
        if (node.operator === '||') return this.toBoolean(l) ? l : yield* this.evalExpr(node.right);
        return l === null || l === undefined ? yield* this.evalExpr(node.right) : l; // ??
      }
      case 'AssignmentExpression':
        return yield* this.evalAssign(node);
      case 'ConditionalExpression': {
        const t = yield* this.evalExpr(node.test);
        return this.toBoolean(t) ? yield* this.evalExpr(node.consequent, nameHint) : yield* this.evalExpr(node.alternate, nameHint);
      }
      case 'CallExpression':
        return yield* this.evalCall(node);
      case 'NewExpression':
        return yield* this.evalNew(node);
      case 'MemberExpression': {
        if (node.object.type === 'Super') {
          const key = yield* this.memberKey(node);
          const base = this.superBase(node);
          return yield* this.get(base, key, this.resolveThis(node));
        }
        const obj = yield* this.evalExpr(node.object);
        if (node.optional && (obj === null || obj === undefined)) throw SHORT_CIRCUIT;
        const key = yield* this.memberKey(node);
        return yield* this.getMember(obj, key, node);
      }
      case 'ChainExpression':
        try {
          return yield* this.evalExpr(node.expression);
        } catch (e) {
          if (e === SHORT_CIRCUIT) return undefined;
          throw e;
        }
      case 'SequenceExpression': {
        let v;
        for (const e of node.expressions) v = yield* this.evalExpr(e);
        return v;
      }
      case 'ParenthesizedExpression':
        return yield* this.evalExpr(node.expression, nameHint);
      case 'AwaitExpression': {
        const v = yield* this.evalExpr(node.argument);
        return yield { type: 'await', value: v, node };
      }
      case 'YieldExpression':
        return yield* this.evalYield(node);
      case 'MetaProperty': {
        if (node.meta.name === 'new' && node.property.name === 'target') {
          const e = this.thisEnv();
          return e?.newTarget;
        }
        this.throwError('SyntaxError', L(`${node.meta.name}.${node.property.name} is not supported`, `${node.meta.name}.${node.property.name} supported nahi hai`), node);
        break;
      }
      case 'ImportExpression':
        this.throwError('SyntaxError', L('dynamic import() is not supported in this lab', 'dynamic import() is lab mein supported nahi hai'), node);
        break;
      default:
        this.throwError('SyntaxError', `Unsupported expression: ${node.type} (simplified engine)`, node);
    }
  }

  *memberKey(node) {
    if (node.computed) {
      const k = yield* this.evalExpr(node.property);
      if (typeof k === 'number' && Number.isInteger(k) && k >= 0) return k;
      return yield* this.toPropertyKey(k);
    }
    if (node.property.type === 'PrivateIdentifier') return this.privateName(node.property.name);
    return node.property.name;
  }

  privateName(name) {
    // resolve #name through class scopes
    for (let e = this.frame.env; e; e = e.outer) {
      if (e.privateNames?.has(name)) return e.privateNames.get(name);
    }
    this.throwError('SyntaxError', `Private field '#${name}' must be declared in an enclosing class`);
  }

  superBase(node) {
    const e = this.thisEnv();
    const home = e?.homeObject;
    if (!home) this.throwError('SyntaxError', "'super' keyword unexpected here", node);
    return home.proto;
  }

  *evalObject(node) {
    const obj = this.newObject();
    for (const p of node.properties) {
      if (p.type === 'SpreadElement') {
        const src = yield* this.evalExpr(p.argument);
        if (src === null || src === undefined) continue;
        const o = this.toObject(src);
        for (const k of o.ownKeys()) {
          const d = o.getOwn(k);
          if (d && d.enumerable) this.createDataProperty(obj, k, yield* this.get(o, k));
        }
        continue;
      }
      const key = p.computed ? yield* this.toPropertyKey(yield* this.evalExpr(p.key)) : p.key.type === 'Identifier' ? p.key.name : String(p.key.value);
      if (p.kind === 'get' || p.kind === 'set') {
        const fn = this.makeClosure(p.value, this.frame.env, `${p.kind} ${String(key)}`, { kind: p.kind === 'get' ? 'getter' : 'setter', homeObject: obj });
        const cur = obj.getOwn(key);
        obj.defineOwn(key, { [p.kind]: fn, enumerable: true, configurable: true, ...(cur && isAccessor(cur) ? { [p.kind === 'get' ? 'set' : 'get']: cur[p.kind === 'get' ? 'set' : 'get'] } : {}) });
        continue;
      }
      if (p.method) {
        const fn = this.makeClosure(p.value, this.frame.env, typeof key === 'symbol' ? `[${key.description}]` : key, { kind: 'method', homeObject: obj });
        this.createDataProperty(obj, key, fn);
        continue;
      }
      if (key === '__proto__' && !p.computed && !p.shorthand) {
        const v = yield* this.evalExpr(p.value);
        if (isObject(v) || v === null) obj.setProto(v);
        continue;
      }
      const v = yield* this.evalExpr(p.value, typeof key === 'string' ? key : undefined);
      this.createDataProperty(obj, key, v);
    }
    return obj;
  }

  *evalUnary(node) {
    const op = node.operator;
    if (op === 'typeof') {
      if (node.argument.type === 'Identifier') {
        const r = this.resolve(node.argument.name, this.frame.env);
        if (!r) return 'undefined';
      }
      return typeOf(yield* this.evalExpr(node.argument));
    }
    if (op === 'delete') {
      const a = node.argument;
      if (a.type === 'MemberExpression') {
        const obj = yield* this.evalExpr(a.object);
        const key = yield* this.memberKey(a);
        if (obj === null || obj === undefined) this.throwError('TypeError', `Cannot convert undefined or null to object`, node);
        if (!isObject(obj)) return true;
        const k = typeof key === 'number' ? String(key) : key;
        const ok = obj.deleteOwn(k);
        if (!ok && this.isStrict()) this.throwError('TypeError', `Cannot delete property '${String(k)}' of ${this.pv(obj, 0)}`, node);
        if (ok) this.note('delete', bi(`Property \`${this.srcOf(a)}\` was removed from the object. (In V8, \`delete\` can push an object into **dictionary (slow) mode**.)`, `\`${this.srcOf(a)}\` property object se hata di gayi. (V8 mein delete se object **dictionary (slow) mode** mein ja sakta hai.)`));
        return ok;
      }
      if (a.type === 'Identifier') {
        const r = this.resolve(a.name, this.frame.env);
        if (!r) return true;
        if (r.global && this.globalObj.getOwn(a.name)?.configurable) {
          this.globalObj.deleteOwn(a.name);
          this.globalEnv.implicitNames.delete(a.name);
          this.globalEnv.touch();
          return true;
        }
        return false;
      }
      yield* this.evalExpr(a);
      return true;
    }
    const v = yield* this.evalExpr(node.argument);
    switch (op) {
      case '!': return !this.toBoolean(v);
      case '-': { const n = yield* this.toNumeric(v); return -n; }
      case '+': return yield* this.toNumber(v);
      case '~': { const n = yield* this.toNumeric(v); return ~n; }
      case 'void': return undefined;
    }
    throw new Error(`internal: unary ${op}`);
  }

  *evalUpdate(node) {
    const a = node.argument;
    const delta = node.operator === '++' ? 1 : -1;
    if (a.type === 'Identifier') {
      const old = yield* this.toNumeric(yield* this.getIdentifier(a.name, a));
      const nv = typeof old === 'bigint' ? old + BigInt(delta) : old + delta;
      yield* this.setIdentifier(a.name, nv, a);
      return node.prefix ? nv : old;
    }
    if (a.type === 'MemberExpression') {
      const obj = yield* this.evalExpr(a.object);
      const key = yield* this.memberKey(a);
      const old = yield* this.toNumeric(yield* this.getMember(obj, key, a));
      const nv = typeof old === 'bigint' ? old + BigInt(delta) : old + delta;
      yield* this.setMember(obj, key, nv, a);
      return node.prefix ? nv : old;
    }
    this.throwError('SyntaxError', 'Invalid left-hand side expression in postfix operation', node);
  }

  *evalAssign(node) {
    const op = node.operator;
    const left = node.left;
    if (op === '=') {
      if (left.type === 'ObjectPattern' || left.type === 'ArrayPattern') {
        const v = yield* this.evalExpr(node.right);
        yield* this.bindPattern(left, v, 'assign');
        return v;
      }
      if (left.type === 'Identifier') {
        const v = yield* this.evalExpr(node.right, left.name);
        yield* this.setIdentifier(left.name, v, left);
        return v;
      }
      if (left.type === 'MemberExpression') {
        if (left.object.type === 'Super') {
          const key = yield* this.memberKey(left);
          const v = yield* this.evalExpr(node.right);
          yield* this.set(this.superBase(left), key, v, this.resolveThis(left));
          return v;
        }
        const obj = yield* this.evalExpr(left.object);
        const key = yield* this.memberKey(left);
        const v = yield* this.evalExpr(node.right);
        yield* this.setMember(obj, key, v, left);
        return v;
      }
      this.throwError('SyntaxError', 'Invalid left-hand side in assignment', node);
    }
    // compound
    let getOld;
    let setNew;
    if (left.type === 'Identifier') {
      getOld = () => this.getIdentifier(left.name, left);
      setNew = (v) => this.setIdentifier(left.name, v, left);
    } else if (left.type === 'MemberExpression') {
      const obj = yield* this.evalExpr(left.object);
      const key = yield* this.memberKey(left);
      getOld = () => this.getMember(obj, key, left);
      setNew = (v) => this.setMember(obj, key, v, left);
    } else this.throwError('SyntaxError', 'Invalid left-hand side in assignment', node);
    const old = yield* getOld();
    if (op === '&&=' || op === '||=' || op === '??=') {
      const skip = op === '&&=' ? !this.toBoolean(old) : op === '||=' ? this.toBoolean(old) : old !== null && old !== undefined;
      if (skip) return old;
      const v = yield* this.evalExpr(node.right, left.type === 'Identifier' ? left.name : undefined);
      yield* setNew(v);
      return v;
    }
    const r = yield* this.evalExpr(node.right);
    const v = yield* this.binary(op.slice(0, -1), old, r, node);
    yield* setNew(v);
    return v;
  }

  *evalArgs(args) {
    const out = [];
    for (const a of args) {
      if (a.type === 'SpreadElement') out.push(...(yield* this.iterableToList(yield* this.evalExpr(a.argument), a.argument)));
      else out.push(yield* this.evalExpr(a));
    }
    return out;
  }

  calleeText(callee) {
    if (callee.type === 'Identifier' || callee.type === 'MemberExpression' || callee.type === 'ThisExpression') return this.srcOf(callee, 60);
    if (callee.type === 'ChainExpression') return this.calleeText(callee.expression);
    return '(intermediate value)';
  }

  *evalCallee(callee) {
    if (callee.type === 'MemberExpression') {
      if (callee.object.type === 'Super') {
        const key = yield* this.memberKey(callee);
        const thisVal = this.resolveThis(callee);
        const fn = yield* this.get(this.superBase(callee), key, thisVal);
        return { fn, thisVal, member: true };
      }
      const obj = yield* this.evalExpr(callee.object);
      if (callee.optional && (obj === null || obj === undefined)) throw SHORT_CIRCUIT;
      const key = yield* this.memberKey(callee);
      const fn = yield* this.getMember(obj, key, callee);
      return { fn, thisVal: obj, member: true };
    }
    if (callee.type === 'ParenthesizedExpression') return yield* this.evalCallee(callee.expression);
    const fn = yield* this.evalExpr(callee);
    return { fn, thisVal: undefined, member: false };
  }

  *evalCall(node) {
    const callee = node.callee;
    if (callee.type === 'Super') return yield* this.evalSuperCall(node);
    const { fn, thisVal, member } = yield* this.evalCallee(callee);
    const args = yield* this.evalArgs(node.arguments);
    if (node.optional && (fn === null || fn === undefined)) throw SHORT_CIRCUIT;
    if (!isCallable(fn)) this.throwError('TypeError', `${this.calleeText(callee)} is not a function`, node);
    return yield* this.call(fn, thisVal, args, { node, reason: member ? 'method' : 'plain' });
  }

  *evalNew(node) {
    const C = yield* this.evalExpr(node.callee);
    const args = yield* this.evalArgs(node.arguments);
    if (!isCallable(C) || !C.isConstructor) this.throwError('TypeError', `${this.calleeText(node.callee)} is not a constructor`, node);
    return yield* this.construct(C, args, C, { node });
  }

  *evalSuperCall(node) {
    const e = this.thisEnv();
    const F = e?.fn;
    if (!F || !F.isClassCtor) this.throwError('SyntaxError', "'super' keyword unexpected here", node);
    const parent = F.proto;
    const args = yield* this.evalArgs(node.arguments);
    if (!isCallable(parent) || !parent.isConstructor) this.throwError('TypeError', 'Super constructor is not a constructor', node);
    const result = yield* this.construct(parent, args, e.newTarget, { node, reason: 'super' });
    if (e.thisInit) this.throwError('ReferenceError', 'Super constructor may only be called once', node);
    e.thisValue = result;
    e.thisInit = true;
    e.touch();
    yield* this.initFields(F, result);
    return undefined;
  }

  *evalYield(node) {
    if (node.delegate) {
      const inner = yield* this.evalExpr(node.argument);
      const it = yield* this.getIterator(inner, node.argument);
      let received = undefined;
      for (;;) {
        const r = yield* this.call(it.next, it.iterator, [received]);
        if (!isObject(r)) this.throwError('TypeError', 'Iterator result is not an object');
        const done = this.toBoolean(yield* this.get(r, 'done'));
        const value = yield* this.get(r, 'value');
        if (done) return value;
        received = yield { type: 'yield', value, node };
      }
    }
    const v = node.argument ? yield* this.evalExpr(node.argument) : undefined;
    return yield { type: 'yield', value: v, node };
  }

  makeRegExp(pattern, flags) {
    const o = this.newObject(this.intrinsics.RegExpPrototype, 'RegExp');
    try {
      o.regex = new RegExp(pattern, flags);
    } catch (e) {
      this.throwError('SyntaxError', e.message);
    }
    o.props.set('lastIndex', { value: 0, writable: true, enumerable: false, configurable: false });
    return o;
  }

  // ------------------------------------------------------------------ functions
  makeClosure(node, env, nameHint, extra = {}) {
    const isArrow = node.type === 'ArrowFunctionExpression';
    const bodyStrict = node.body.type === 'BlockStatement' && hasUseStrict(node.body.body);
    const strict = bodyStrict || extra.strict || (this.frame ? this.frame.strict : this.scriptStrict) || !!env?.classStrict;
    let name = node.id?.name ?? nameHint ?? '';
    let fenv = env;
    if (node.type === 'FunctionExpression' && node.id) {
      // named function expression: own scope with the name binding
      fenv = this.newEnv('block', env, `${node.id.name} (fn-expr name)`);
      fenv.funcNameScope = true;
    }
    const kind = extra.kind || (isArrow ? 'arrow' : 'normal');
    const f = new JSFunction(this.realm, {
      name,
      length: node.params.filter((p) => p.type !== 'RestElement' && p.type !== 'AssignmentPattern').length,
      node,
      env: fenv,
      isArrow,
      isAsync: !!node.async,
      isGenerator: !!node.generator,
      strict,
      kind,
      homeObject: extra.homeObject,
      lazyProto: !isArrow && kind === 'normal' && !node.async,
    });
    if (node.generator) f.lazyProto = true;
    if (fenv !== env) fenv.declare(node.id.name, 'const-fn', f, true);
    f.createdLine = node.loc?.start.line;
    return f;
  }

  /** [[Call]] */
  *call(f, thisArg, args, info = {}) {
    if (!isCallable(f)) this.throwError('TypeError', `${this.pv(f, 0)} is not a function`, info.node);
    if (f.bound) return yield* this.call(f.bound.target, f.bound.thisArg, [...f.bound.args, ...args], { ...info, reason: 'bound' });
    if (f.native) {
      if (f.nativeGen) {
        if (this.stack.length >= this.maxDepth) this.throwError('RangeError', 'Maximum call stack size exceeded', info.node);
        const frame = this.pushFrame({ kind: 'native', name: f.displayName || f.name, fn: f, env: this.frame?.env, strict: true, line: this.frame?.line, col: this.frame?.col });
        try {
          return yield* f.native(thisArg, args, info);
        } finally {
          this.popFrame(frame);
        }
      }
      return this.callNative(f, thisArg, args, info);
    }
    if (f.isClassCtor) this.throwError('TypeError', `Class constructor ${f.name} cannot be invoked without 'new'`, info.node);
    return yield* this.callUser(f, thisArg, args, info, undefined);
  }

  callNative(f, thisArg, args, info, newTarget) {
    try {
      return newTarget ? f.construct(args, newTarget, info) : f.native(thisArg, args, info);
    } catch (e) {
      if (e instanceof JSThrow || e instanceof Abort || e === SHORT_CIRCUIT || e instanceof GenReturn) throw e;
      if (e instanceof RangeError && /call stack/i.test(e.message)) throw e;
      // a native (delegated) builtin threw a real JS error → convert to an interpreted error
      const type = ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError'].includes(e?.name) ? e.name : 'Error';
      if (!(e instanceof Error) || e.message?.startsWith('internal')) throw e;
      throw new JSThrow(this.makeError(type, e.message));
    }
  }

  /** [[Construct]] */
  *construct(F, args, newTarget = F, info = {}) {
    if (F.bound) return yield* this.construct(F.bound.target, [...F.bound.args, ...args], newTarget === F ? F.bound.target : newTarget, info);
    if (F.native) {
      if (!F.construct) this.throwError('TypeError', `${F.name} is not a constructor`, info.node);
      if (F.nativeGenConstruct) {
        const frame = this.pushFrame({ kind: 'native', name: F.name, fn: F, env: this.frame?.env, strict: true, line: this.frame?.line });
        try {
          return yield* F.construct(args, newTarget, info);
        } finally {
          this.popFrame(frame);
        }
      }
      return this.callNative(F, undefined, args, info, newTarget);
    }
    if (F.defaultDerived) {
      // constructor(...args) { super(...args); }
      const parent = F.proto;
      if (!isCallable(parent) || !parent.isConstructor) this.throwError('TypeError', 'Super constructor is not a constructor', info.node);
      const obj = yield* this.construct(parent, args, newTarget, { ...info, reason: 'super' });
      yield* this.initFields(F, obj);
      return obj;
    }
    let thisVal;
    if (!F.derived) {
      const proto = yield* this.get(newTarget, 'prototype');
      thisVal = this.newObject(isObject(proto) ? proto : this.intrinsics.ObjectPrototype, F.isClassCtor ? F.name || 'Object' : 'Object');
      if (F.isClassCtor) thisVal.cls = (newTarget.name || F.name || 'Object');
      else thisVal.cls = F.name || 'Object';
      if (F.isClassCtor) yield* this.initFields(F, thisVal);
    }
    const result = yield* this.callUser(F, thisVal, args, { ...info, reason: info.reason || 'new' }, newTarget);
    if (isObject(result.value)) return result.value;
    if (F.derived) {
      if (result.value !== undefined) this.throwError('TypeError', 'Derived constructors may only return object or undefined', info.node);
      if (!result.env.thisInit) this.throwError('ReferenceError', "Must call super constructor in derived class before accessing 'this' or returning from derived constructor", info.node);
      return result.env.thisValue;
    }
    return thisVal;
  }

  *initFields(F, obj) {
    if (F.privateMethods) {
      obj.privates ||= new Map();
      for (const pm of F.privateMethods) obj.privates.set(pm.key, pm.slot);
    }
    if (!F.fields?.length) return;
    for (const field of F.fields) {
      let v;
      if (field.node.value) {
        // initializer runs like a method with this = obj
        const env = this.newEnv('function', F.classEnv, `${F.name} field initializer`);
        env.hasThis = true;
        env.thisValue = obj;
        env.thisInit = true;
        env.homeObject = F.prototypeObj;
        const fr = this.pushFrame({ kind: 'function', name: `<${F.name} field ${field.label}>`, env, strict: true, line: field.node.loc.start.line, fn: F });
        try {
          v = yield* this.evalExpr(field.node.value, typeof field.key === 'string' ? field.key : undefined);
        } finally {
          this.popFrame(fr);
        }
      }
      if (field.key instanceof PrivateName) {
        obj.privates ||= new Map();
        obj.privates.set(field.key, { value: v });
        obj.touch();
      } else this.createDataProperty(obj, field.key, v);
    }
  }

  thisDescription(f, thisArg, info, thisVal) {
    if (f.isArrow) return bi('arrow function — it has no own `this`; it uses the `this` of the outer scope (lexical)', 'arrow function — apna `this` nahi hota, bahar wale scope ka `this` (lexical) use hota hai');
    switch (info.reason) {
      case 'new': return bi('`new` call — a new empty object was created and `this` is bound to it', '`new` call — naya khaali object bana aur `this` usse bind hua');
      case 'super': return bi('`super()` — the parent constructor initializes the new object', '`super()` — parent constructor naye object ko initialize kar raha hai');
      case 'method': return bi(`method call (\`obj.${f.name || 'fn'}()\`) — \`this\` = the object left of the dot`, `method call (\`obj.${f.name || 'fn'}()\`) — \`this\` = dot ke left wala object`);
      case 'bound': return bi('`this` given explicitly via `bind`/`call`/`apply`', '`bind`/`call`/`apply` se explicitly diya gaya `this`');
      case 'getter': return bi('getter — `this` = the object the property was read from', 'getter — `this` = jis object pe property padhi gayi');
      default:
        if (thisArg === undefined || thisArg === null) return f.strict ? 'plain call, **strict mode** → `this` = undefined' : 'plain call, sloppy mode → `this` = window (global object)';
        return `\`this\` = ${this.pv(thisVal)}`;
    }
  }

  /** run a user (interpreted) function. Returns the raw completion value for constructors: {value, env} */
  *callUser(f, thisArg, args, info, newTarget) {
    if (this.stack.length >= this.maxDepth) {
      this.throwError('RangeError', 'Maximum call stack size exceeded', info.node);
    }
    let thisVal;
    if (!f.isArrow) {
      if (f.strict || newTarget) thisVal = thisArg;
      else thisVal = thisArg === null || thisArg === undefined ? this.globalObj : thisArg;
    }
    const name = f.name || '(anonymous)';
    const env = this.newEnv('function', f.env, `${name}()`);
    if (!f.isArrow) {
      env.hasThis = true;
      env.thisValue = thisVal;
      env.thisInit = !(newTarget && f.derived);
      env.fn = f;
      env.newTarget = newTarget;
      env.homeObject = f.homeObject;
    }
    if (info.reason === 'microtask' && f.isArrow) env.viaMicrotask = true;
    if (f.isAsync && f.isGenerator) this.throwError('SyntaxError', L("async generator functions (`async function*`) are not supported by this lab's simplified engine", 'async generator functions (`async function*`) is lab ke simplified engine mein supported nahi hain'), info.node);
    const callLine = info.node?.loc?.start.line ?? this.frame?.line;
    const frame = this.pushFrame({
      kind: 'function',
      name,
      fn: f,
      env,
      varEnv: env,
      strict: f.strict,
      line: f.node.loc.start.line,
      col: f.node.loc.start.column,
      callLine,
      phase: 'creation',
      isAsync: f.isAsync,
      isGenerator: f.isGenerator,
      thisReason: this.thisDescription(f, thisArg, info, thisVal),
      reason: info.reason,
    });
    let popped = false;
    try {
      yield* this.functionDeclarationInstantiation(f, env, args);
      if (f.isGenerator) {
        const g = this.createGenerator(f, frame);
        this.record('call', info.node || f.node, {
          title: bi(`${name}() → generator object created`, `${name}() → generator object bana`),
          text: bi(
            'Calling a generator function does **not** run its body — you only get a **generator object**. The body runs when `.next()` is called (pausing at every `yield`).',
            'Generator function call karne se body **nahi** chalti — sirf ek **generator object** milta hai. Body tab chalegi jab `.next()` call hoga (har `yield` pe pause).'
          ),
          kind: 'stack',
        });
        this.popFrame(frame);
        popped = true;
        return newTarget ? { value: g, env } : g;
      }
      this.emitCall(frame, f, info, args, env);
      frame.phase = 'execution';
      if (f.isAsync) {
        const p = this.startAsync(f, frame);
        this.popFrame(frame);
        popped = true;
        return p;
      }
      const c = yield* this.evalFunctionBody(f);
      this.emitReturn(frame, f, c);
      this.popFrame(frame);
      popped = true;
      return newTarget ? { value: c.value, env } : c.value;
    } finally {
      if (!popped) this.popFrame(frame);
    }
  }

  emitCall(frame, f, info, args, env) {
    const name = f.name || '(anonymous)';
    const bind = [];
    for (const [k, b] of env.vars) {
      if (bind.length > 8) break;
      bind.push(b.init ? `\`${k}\` = ${this.pv(b.value)}` : `\`${k}\` → <uninitialized> (TDZ)`);
    }
    const callSrc = info.node ? this.srcOf(info.node, 50) : '';
    const via = () =>
      info.reason === 'microtask' ? L('A callback from the microtask queue', 'Microtask queue se aaya callback') :
      info.reason === 'task' ? L('A callback from the task queue', 'Task queue se aaya callback') :
      info.reason === 'raf' ? 'requestAnimationFrame callback' :
      info.reason === 'event' ? 'Event listener' :
      info.node ? L(`\`${callSrc}\` on line ${info.node.loc.start.line}`, `Line ${info.node.loc.start.line} pe \`${callSrc}\``) : 'Callback';
    this.record('call', info.node && info.reason !== 'microtask' ? info.node : f.node, {
      title: bi(`${f.isAsync ? 'async ' : ''}${name}() — new Execution Context pushed`, `${f.isAsync ? 'async ' : ''}${name}() — naya Execution Context push`),
      text: B(() =>
        L(`${via()} → a new **Function Execution Context** was created for **${name}** and pushed onto the call stack.\n`, `${via()} → **${name}** ke liye naya **Function Execution Context** bana aur call stack pe push hua.\n`) +
        `**Creation phase:** ${bind.length ? bind.join(', ') : L('no local bindings', 'koi local binding nahi')}.\n` +
        `\`this\`: ${T(frame.thisReason)}.` +
        (f.isAsync ? L('\n`async` function: the body runs **synchronously** until the first `await`.', '\n`async` function: body **synchronously** chalegi pehle `await` tak.') : '') +
        (f.env && f.env.kind !== 'global' ? L(`\nScope chain: this function's outer = **${f.env.name}** (where the function was **defined** — lexical scope).`, `\nScope chain: is function ka outer = **${f.env.name}** (jahan function **define** hua tha — lexical scope).`) : '')
      ),
      kind: 'stack',
      phase: 'creation',
    });
  }

  emitReturn(frame, f, c) {
    const name = f.name || '(anonymous)';
    const node = c.node || (f.node.body.type === 'BlockStatement' ? { loc: { start: f.node.body.loc.end } } : f.node.body);
    frame.returning = { value: c.value };
    if (c.concise && this.notes.length) {
      const notes = this.importantNotes();
      const main = notes.find((n) => n.primary) || notes[0];
      this.notes = [];
      this.record('return', node, {
        title: B(() => `${T(main.title)} · ${name}() → ${this.pv(c.value)}`),
        text: B(() => L(
          `The arrow function's expression body \`${this.srcOf(f.node.body, 50)}\` ran:\n${notes.map((n) => `• ${T(n.text)}`).join('\n')}\nThen the implicit return **${this.pv(c.value)}** → the context is popped off the stack.`,
          `Arrow function ki expression body \`${this.srcOf(f.node.body, 50)}\` chali:\n${notes.map((n) => `• ${T(n.text)}`).join('\n')}\nPhir implicit return **${this.pv(c.value)}** → context stack se pop.`
        )),
        kind: main.kind === 'err' ? 'err' : 'stack',
      });
      return;
    }
    this.record('return', node, {
      title: `${name}() returned ${this.pv(c.value)}`,
      text: B(() => L(
        `${c.node ? 'Reached `return`' : 'End of the function body (implicit `return undefined`)'} → **${name}** returned **${this.pv(c.value)}**. Its execution context is now **popped** off the call stack${frame.env.vars.size ? '; its local variables survive only if some closure still references them' : ''}.`,
        `${c.node ? '`return` mila' : 'Function body khatam (implicit `return undefined`)'} → **${name}** ne **${this.pv(c.value)}** return kiya. Iska execution context ab call stack se **pop** hoga${frame.env.vars.size ? '; uske local variables tabhi bachenge jab koi closure unhe reference kar raha ho' : ''}.`
      )),
      kind: 'stack',
    });
  }

  *functionDeclarationInstantiation(f, env, args) {
    const node = f.node;
    const isArrow = f.isArrow;
    const paramNames = [];
    for (const p of node.params) collectPatternNames(p, paramNames);
    for (const n of paramNames) env.declare(n, 'param', undefined, false);
    if (!isArrow && !paramNames.includes('arguments') && usesArguments(node)) {
      const ao = this.newObject(this.intrinsics.ObjectPrototype, 'Arguments');
      args.forEach((a, i) => ao.props.set(String(i), { value: a, writable: true, enumerable: true, configurable: true }));
      ao.props.set('length', { value: args.length, writable: true, enumerable: false, configurable: true });
      ao.props.set(Symbol.iterator, { value: this.intrinsics.ArrayValues, writable: true, enumerable: false, configurable: true });
      env.declare('arguments', 'arguments', ao, true);
    }
    const simple = node.params.every((p) => p.type === 'Identifier');
    if (simple) {
      node.params.forEach((p, i) => {
        const b = env.vars.get(p.name);
        b.value = args[i];
        b.init = true;
      });
    } else {
      const f0 = this.frame;
      const saved = f0.env;
      f0.env = env;
      try {
        for (let i = 0; i < node.params.length; i++) {
          const p = node.params[i];
          if (p.type === 'RestElement') yield* this.bindPattern(p.argument, this.newArray(args.slice(i)), 'init', env);
          else yield* this.bindPattern(p, args[i], 'init', env);
        }
      } finally {
        f0.env = saved;
      }
    }
    if (node.body.type !== 'BlockStatement') return;
    const info = varScope(node.body);
    for (const n of info.varNames) if (!env.vars.has(n)) env.declare(n, 'var', undefined, true);
    if (!f.strict) for (const fd of info.annexB) if (!env.vars.has(fd.id.name) && !info.lexDecls.some((d) => d.name === fd.id.name)) env.declare(fd.id.name, 'var', undefined, true);
    for (const fd of info.funcDecls) {
      const fn = this.makeClosure(fd, env);
      if (env.vars.has(fd.id.name)) {
        const b = env.vars.get(fd.id.name);
        b.value = fn;
        b.init = true;
        b.kind = 'function';
      } else env.declare(fd.id.name, 'function', fn, true);
    }
    for (const d of info.lexDecls) env.declare(d.name, d.kind, undefined, false);
    env.touch();
  }

  /** returns {value, node} */
  *evalFunctionBody(f) {
    const body = f.node.body;
    if (body.type !== 'BlockStatement') {
      const v = yield* this.evalExpr(body);
      return { value: v, node: body, concise: true };
    }
    for (const s of body.body) {
      const c = yield* this.evalStatement(s);
      if (c && c.type === 'return') return { value: c.value, node: c.node };
    }
    return { value: undefined, node: null };
  }

  // ------------------------------------------------------------------ classes
  *evalClass(node, nameHint) {
    const name = node.id?.name ?? nameHint ?? '';
    const f = this.frame;
    const outer = f.env;
    const classEnv = this.newEnv('class', outer, `class ${name || '(anonymous)'}`);
    classEnv.classStrict = true;
    if (node.id) classEnv.declare(node.id.name, 'class-inner', undefined, false);
    // private names
    const privateNames = new Map();
    for (const m of node.body.body) if (m.key?.type === 'PrivateIdentifier') privateNames.set(m.key.name, privateNames.get(m.key.name) || new PrivateName(`#${m.key.name}`));
    if (privateNames.size) classEnv.privateNames = privateNames;
    f.env = classEnv;
    try {
      let protoParent = this.intrinsics.ObjectPrototype;
      let ctorParent = this.intrinsics.FunctionPrototype;
      let superclass = null;
      if (node.superClass) {
        superclass = yield* this.evalExpr(node.superClass);
        if (superclass === null) protoParent = null;
        else {
          if (!isCallable(superclass) || !superclass.isConstructor) this.throwError('TypeError', `Class extends value ${this.pv(superclass, 0)} is not a constructor or null`, node.superClass);
          protoParent = yield* this.get(superclass, 'prototype');
          if (protoParent !== null && !isObject(protoParent)) this.throwError('TypeError', 'Class extends value does not have valid prototype property', node.superClass);
          ctorParent = superclass;
        }
      }
      const proto = this.newObject(protoParent);
      proto.cls = name || 'Object';
      proto.isClassProto = true;
      const ctorNode = node.body.body.find((m) => m.type === 'MethodDefinition' && m.kind === 'constructor');
      let F;
      const derived = !!node.superClass;
      if (ctorNode) {
        F = this.makeClosure(ctorNode.value, classEnv, name, { kind: 'classCtor', homeObject: proto, strict: true });
      } else {
        // default constructor (synthesized)
        const synth = derived ? { type: 'FunctionExpression', params: [], body: null, loc: node.loc, start: node.start, end: node.end, defaultDerived: true } : { type: 'FunctionExpression', params: [], body: { type: 'BlockStatement', body: [], loc: node.loc }, loc: node.loc, start: node.start, end: node.end };
        F = new JSFunction(this.realm, { name, length: 0, node: synth, env: classEnv, strict: true, kind: 'classCtor', homeObject: proto });
        if (derived) F.defaultDerived = true;
      }
      F.isClassCtor = true;
      F.derived = derived;
      F.lazyProto = false;
      F.classEnv = classEnv;
      F.prototypeObj = proto;
      F.isClass = true;
      F.proto = ctorParent;
      F.props.set('prototype', { value: proto, writable: false, enumerable: false, configurable: false });
      proto.props.set('constructor', { value: F, writable: true, enumerable: false, configurable: true });
      F.fields = [];
      const staticInits = [];
      for (const m of node.body.body) {
        if (m.type === 'MethodDefinition') {
          if (m.kind === 'constructor') continue;
          const target = m.static ? F : proto;
          if (m.key.type === 'PrivateIdentifier') {
            const pn = privateNames.get(m.key.name);
            const fn = this.makeClosure(m.value, classEnv, `#${m.key.name}`, { kind: 'method', homeObject: target, strict: true });
            const slot = m.kind === 'get' ? { getter: fn } : m.kind === 'set' ? { setter: fn } : { method: true, value: fn };
            if (m.static) {
              F.privates ||= new Map();
              F.privates.set(pn, slot);
            } else (F.privateMethods ||= []).push({ key: pn, slot });
            continue;
          }
          const key = m.computed ? yield* this.toPropertyKey(yield* this.evalExpr(m.key)) : m.key.type === 'Identifier' ? m.key.name : String(m.key.value);
          if (m.kind === 'get' || m.kind === 'set') {
            const fn = this.makeClosure(m.value, classEnv, `${m.kind} ${String(key)}`, { kind: m.kind === 'get' ? 'getter' : 'setter', homeObject: target, strict: true });
            const cur = target.getOwn(key);
            target.defineOwn(key, { [m.kind]: fn, enumerable: false, configurable: true, ...(cur && isAccessor(cur) ? { [m.kind === 'get' ? 'set' : 'get']: cur[m.kind === 'get' ? 'set' : 'get'] } : {}) });
          } else {
            const fn = this.makeClosure(m.value, classEnv, typeof key === 'symbol' ? `[${key.description}]` : key, { kind: 'method', homeObject: target, strict: true });
            target.defineOwn(key, { value: fn, writable: true, enumerable: false, configurable: true });
          }
        } else if (m.type === 'PropertyDefinition') {
          const key = m.key.type === 'PrivateIdentifier' ? privateNames.get(m.key.name) : m.computed ? yield* this.toPropertyKey(yield* this.evalExpr(m.key)) : m.key.type === 'Identifier' ? m.key.name : String(m.key.value);
          const label = key instanceof PrivateName ? key.desc : String(key);
          if (m.static) staticInits.push({ type: 'field', key, node: m, label });
          else F.fields.push({ key, node: m, label });
        } else if (m.type === 'StaticBlock') staticInits.push({ type: 'block', node: m });
      }
      if (node.id) this.initBinding(classEnv, node.id.name, F);
      // static fields / blocks run with this = F
      for (const s of staticInits) {
        const env = this.newEnv('function', classEnv, `${name} static`);
        env.hasThis = true;
        env.thisValue = F;
        env.thisInit = true;
        env.homeObject = F;
        const fr = this.pushFrame({ kind: 'function', name: `<static ${name}>`, env, strict: true, line: s.node.loc.start.line });
        try {
          if (s.type === 'block') yield* this.evalStatements(s.node.body);
          else {
            const v = s.node.value ? yield* this.evalExpr(s.node.value) : undefined;
            if (s.key instanceof PrivateName) {
              F.privates ||= new Map();
              F.privates.set(s.key, { value: v });
            } else this.createDataProperty(F, s.key, v);
          }
        } finally {
          this.popFrame(fr);
        }
      }
      return F;
    } finally {
      f.env = outer;
    }
  }

  // ------------------------------------------------------------------ async functions
  startAsync(f, frame) {
    const cap = this.newPromiseCapability();
    frame.asyncPromise = cap.promise;
    frame.cap = cap;
    frame.gen = (function* (self) {
      return yield* self.evalFunctionBody(f);
    })(this);
    this.asyncStep(frame, 'next', undefined);
    return cap.promise;
  }

  /** resume / start an async function body. The frame must be on top of the stack. */
  asyncStep(frame, mode, value) {
    let r;
    for (;;) {
      try {
        r = mode === 'throw' ? frame.gen.throw(new JSThrow(value)) : frame.gen.next(value);
      } catch (e) {
        if (e instanceof JSThrow) {
          this.suspended.delete(frame);
          frame.done = true;
          this.callResolving(frame.cap.reject, e.value);
          this.notes = [];
          this.record('return', null, {
            title: `${frame.name}() — exception → promise REJECTED`,
            text: B(() => L(
              `The exception **${this.pv(e.value)}** was not caught inside the \`async\` function, so the call does not throw — instead its returned **promise is rejected**. Whatever \`.catch\`/\`await\` is attached to that promise will handle it.`,
              `\`async\` function ke andar exception **${this.pv(e.value)}** uncaught raha, isliye ye throw nahi karta — iska returned **promise reject** ho jata hai. Jo \`.catch\`/\`await\` is promise pe hai wahi ise handle karega.`
            )),
            kind: 'err',
          });
          return;
        }
        throw e;
      }
      if (r.done) {
        this.suspended.delete(frame);
        frame.done = true;
        const c = r.value;
        frame.returning = { value: c.value };
        const isThen = isObject(c.value) && this.isThenableNoSideEffect(c.value);
        this.callResolving(frame.cap.resolve, c.value);
        this.notes = [];
        this.record('return', c.node || null, {
          title: `${frame.name}() complete → promise resolve(${this.pv(c.value)})`,
          text: isThen
            ? bi(
                'The async function returned a **promise/thenable**. Per the spec the outer promise does not adopt it directly: a **NewPromiseResolveThenableJob** goes to the microtask queue and then attaches `then` → that costs **2 extra microtask ticks** (the famous `return await p` vs `return p` difference).',
                'Async function ne ek **promise/thenable** return kiya. Spec ke hisaab se outer promise isko seedha adopt nahi karta: **NewPromiseResolveThenableJob** microtask queue mein jayega, jo phir `then` lagayega → isliye **2 extra microtask ticks** lagte hain (`return await p` vs `return p` ka famous difference).'
              )
            : B(() => L(
                `The async function finished, so its returned promise is **fulfilled** with **${this.pv(c.value)}**. Reaction jobs of any \`then\`/\`await\` waiting on this promise go to the **microtask queue**.`,
                `Async function poora chal gaya, isliye uska returned promise **${this.pv(c.value)}** se **fulfill** hoga. Jo \`then\`/\`await\` is promise pe wait kar rahe hain unke reaction jobs **microtask queue** mein jayenge.`
              )),
          kind: 'micro',
        });
        return;
      }
      const sig = r.value;
      if (sig.type !== 'await') throw new Error('internal: yield inside async function');
      // Await(v): promise = ? PromiseResolve(%Promise%, v)
      let p;
      try {
        p = this.promiseResolve(this.intrinsics.Promise, sig.value);
      } catch (e) {
        if (e instanceof JSThrow) {
          mode = 'throw';
          value = e.value;
          continue;
        }
        throw e;
      }
      frame.awaiting = { promise: p, node: sig.node };
      this.suspended.add(frame);
      const self = this;
      const onFul = { cont: true, kind: 'await', frame, label: `resume ${frame.name}() after await`, run: (v) => self.resumeAsync(frame, 'next', v) };
      const onRej = { cont: true, kind: 'await', frame, label: `resume ${frame.name}() (throw) after await`, run: (v) => self.resumeAsync(frame, 'throw', v) };
      const wasSettled = p.state !== 'pending';
      const native = p === sig.value;
      this.performPromiseThen(p, onFul, onRej, null);
      this.record('await', sig.node, {
        title: `await → ${frame.name}() suspend`,
        text: B(() =>
          (native
            ? L(`\`await\` got a native promise (state: **${p.state}**)`, `\`await\` ko ek native promise mila (state: **${p.state}**)`)
            : L(`\`await ${this.pv(sig.value)}\`: the value is not a promise, so \`PromiseResolve\` wrapped it in an already-resolved promise`, `\`await ${this.pv(sig.value)}\`: value promise nahi hai, toh \`PromiseResolve\` ne use ek already-resolved promise mein wrap kiya`)) +
          L(
            `. ${frame.name}() is **suspended** right here: its execution context left the call stack (its state is saved on the heap). `,
            `. ${frame.name}() yahin **suspend** ho gaya: uska execution context call stack se hat gaya (state heap mein save hai). `
          ) +
          (wasSettled
            ? L('The promise is already settled, so the **resume job went to the microtask queue right away** (1 tick).', 'Promise already settled hai, isliye **resume job abhi microtask queue mein** chala gaya (1 tick).')
            : L('The promise is still pending — the resume job goes to the microtask queue when it settles.', 'Promise abhi pending hai — jab settle hoga tab resume job microtask queue mein jayega.')) +
          L(' Control now returns to the caller.', ' Control ab caller ko wapas jata hai.')
        ),
        kind: 'micro',
      });
      return;
    }
  }

  resumeAsync(frame, mode, value) {
    this.suspended.delete(frame);
    frame.awaitNode = frame.awaiting?.node;
    frame.awaiting = null;
    frame.resumed = true;
    this.stack.push(frame);
    try {
      this.record('resume', frame.awaitNode || null, {
        title: bi(`${frame.name}() resumes (after await)`, `${frame.name}() resume (await ke baad)`),
        text: B(() =>
          mode === 'throw'
            ? L(`The awaited promise was **rejected** → ${frame.name}() resumes and the exception **${this.pv(value)}** is thrown at the \`await\`.`, `Awaited promise **reject** hua tha → ${frame.name}() resume hua aur \`await\` wali jagah pe exception **${this.pv(value)}** throw hoga.`)
            : L(`A microtask brought ${frame.name}() back onto the call stack. The \`await\` expression's value = **${this.pv(value)}**. The next code runs now.`, `Microtask se ${frame.name}() wapas call stack pe aaya. \`await\` expression ki value = **${this.pv(value)}**. Ab agla code chalega.`)
        ),
        kind: 'micro',
      });
      this.asyncStep(frame, mode, value);
    } finally {
      this.popFrame(frame);
    }
  }

  // ------------------------------------------------------------------ generators
  createGenerator(f, frame) {
    let proto = f.getOwn('prototype')?.value;
    if (!isObject(proto)) proto = this.intrinsics.GeneratorPrototype;
    const g = this.newObject(proto, 'Generator');
    g.genState = { state: 'suspendedStart', frame, f };
    frame.phase = 'execution';
    g.genState.iter = (function* (self) {
      return yield* self.evalFunctionBody(f);
    })(this);
    return g;
  }

  generatorResume(g, mode, value, node) {
    const st = g?.genState;
    if (!st) this.throwError('TypeError', `next method called on incompatible receiver ${this.pv(g, 0)}`, node);
    if (st.state === 'executing') this.throwError('TypeError', 'Generator is already running', node);
    if (st.state === 'completed') {
      if (mode === 'throw') throw new JSThrow(value);
      return this.iterResult(mode === 'return' ? value : undefined, true);
    }
    if (st.state === 'suspendedStart' && mode !== 'next') {
      st.state = 'completed';
      if (mode === 'throw') throw new JSThrow(value);
      return this.iterResult(value, true);
    }
    const frame = st.frame;
    st.state = 'executing';
    this.suspended.delete(frame);
    this.stack.push(frame);
    let r;
    try {
      this.record('resume', null, {
        title: `${frame.name}() generator resume (.${mode}())`,
        text: B(() => L(`\`.${mode}(${this.pv(value)})\` → the generator's execution context is back on the call stack and continues after the previous \`yield\`.`, `\`.${mode}(${this.pv(value)})\` → generator ka execution context wapas call stack pe aaya aur pichhle \`yield\` se aage chala.`)),
        kind: 'stack',
      });
      try {
        r = mode === 'next' ? st.iter.next(value) : mode === 'throw' ? st.iter.throw(new JSThrow(value)) : st.iter.throw(new GenReturn(value));
      } catch (e) {
        st.state = 'completed';
        if (e instanceof GenReturn) return this.iterResult(e.value, true);
        throw e;
      }
    } finally {
      this.popFrame(frame);
    }
    if (r.done) {
      st.state = 'completed';
      this.record('return', r.value.node, { title: `${frame.name}() generator done`, text: B(() => L(`Generator finished: \`{ value: ${this.pv(r.value.value)}, done: true }\`.`, `Generator khatam: \`{ value: ${this.pv(r.value.value)}, done: true }\`.`)), kind: 'stack' });
      return this.iterResult(r.value.value, true);
    }
    st.state = 'suspendedYield';
    this.suspended.add(frame);
    this.record('yield', r.value.node, {
      title: `yield ${this.pv(r.value.value)}`,
      text: B(() => L(
        `The generator **paused** at \`yield\` → the caller got \`{ value: ${this.pv(r.value.value)}, done: false }\`. Its context left the stack, but its state is saved.`,
        `\`yield\` pe generator **pause** hua → caller ko \`{ value: ${this.pv(r.value.value)}, done: false }\` mila. Uska context stack se hata, par state save hai.`
      )),
      kind: 'stack',
    });
    return this.iterResult(r.value.value, false);
  }

  // ------------------------------------------------------------------ promises (ECMAScript spec, V8-exact ticks)
  newPromise() {
    return new JSPromise(this.realm);
  }
  newPromiseCapability() {
    const promise = this.newPromise();
    const { resolve, reject } = this.createResolvingFunctions(promise);
    return { promise, resolve, reject };
  }
  /** NewPromiseCapability(C) for arbitrary C (subclasses) — generator */
  *newPromiseCapabilityFor(C) {
    if (C === this.intrinsics.Promise) return this.newPromiseCapability();
    if (!isCallable(C) || !C.isConstructor) this.throwError('TypeError', 'Promise resolve or reject function is not callable');
    const cap = { promise: undefined, resolve: undefined, reject: undefined };
    const executor = this.fn('', 2, (_t, [res, rej]) => {
      if (cap.resolve !== undefined || cap.reject !== undefined) this.throwError('TypeError', 'Promise executor has already been invoked with non-undefined arguments');
      cap.resolve = res;
      cap.reject = rej;
    }, { internal: true });
    executor.internal = true;
    cap.promise = yield* this.construct(C, [executor], C);
    if (!isCallable(cap.resolve) || !isCallable(cap.reject)) this.throwError('TypeError', 'Promise resolve or reject function is not callable');
    return cap;
  }

  createResolvingFunctions(promise) {
    const state = { already: false };
    const resolve = this.fn('', 1, (_t, [resolution]) => {
      if (state.already) return undefined;
      state.already = true;
      this.resolvePromise(promise, resolution);
      return undefined;
    });
    const reject = this.fn('', 1, (_t, [reason]) => {
      if (state.already) return undefined;
      state.already = true;
      this.rejectPromise(promise, reason);
      return undefined;
    });
    resolve.internal = reject.internal = true;
    resolve.resolverFor = reject.resolverFor = promise;
    resolve.displayName = 'resolve';
    reject.displayName = 'reject';
    resolve.resolverKind = 'resolve';
    reject.resolverKind = 'reject';
    return { resolve, reject };
  }

  callResolving(fn, v) {
    this.drive(this.call(fn, undefined, [v]));
  }

  isThenableNoSideEffect(o) {
    const d = this.findProp(o, 'then');
    return d && !isAccessor(d) && isCallable(d.value);
  }

  /** Promise Resolve Functions steps 7-16 */
  resolvePromise(promise, resolution) {
    if (resolution === promise) return this.rejectPromise(promise, this.makeError('TypeError', 'Chaining cycle detected for promise #<Promise>'));
    if (!isObject(resolution)) return this.fulfillPromise(promise, resolution);
    let then;
    try {
      then = this.drive(this.get(resolution, 'then'));
    } catch (e) {
      if (e instanceof JSThrow) return this.rejectPromise(promise, e.value);
      throw e;
    }
    if (!isCallable(then)) return this.fulfillPromise(promise, resolution);
    // NewPromiseResolveThenableJob
    const native = resolution instanceof JSPromise;
    const self = this;
    this.host.enqueueMicrotask({
      kind: 'thenable',
      label: `PromiseResolveThenableJob (${native ? `adopt Promise#${resolution.id}` : 'thenable'})`,
      fnName: 'ResolveThenableJob',
      promiseId: promise.id,
      targetId: resolution.id,
      run() {
        const { resolve, reject } = self.createResolvingFunctions(promise);
        self.record('microtask', null, {
          title: 'PromiseResolveThenableJob',
          text: B(() => L(
            `This job makes promise #${promise.id} "adopt" ${native ? `promise #${resolution.id}` : 'the thenable'}: it calls \`${native ? `promise#${resolution.id}` : 'thenable'}.then(resolve, reject)\`. That is why resolving with a promise costs **extra ticks**.`,
            `Ye job promise #${promise.id} ko ${native ? `promise #${resolution.id}` : 'thenable'} se "adopt" karwata hai: \`${native ? `promise#${resolution.id}` : 'thenable'}.then(resolve, reject)\` call hota hai. Isi wajah se promise se resolve karna **extra ticks** leta hai.`
          )),
          kind: 'micro',
        });
        try {
          self.drive(self.call(then, resolution, [resolve, reject], { reason: 'thenable' }));
        } catch (e) {
          if (e instanceof JSThrow) self.drive(self.call(reject, undefined, [e.value]));
          else throw e;
        }
      },
    });
    this.note(
      bi('Resolved with a thenable', 'Thenable se resolve'),
      B(() => L(
        `Promise #${promise.id} was resolved with a ${native ? 'promise' : 'thenable'} → it is **not** fulfilled immediately; a **PromiseResolveThenableJob** went to the microtask queue.`,
        `Promise #${promise.id} ko ek ${native ? 'promise' : 'thenable'} se resolve kiya gaya → turant fulfill **nahi** hota; **PromiseResolveThenableJob** microtask queue mein gaya.`
      )),
      'micro'
    );
  }

  fulfillPromise(p, value) {
    const reactions = p.fulfillReactions;
    p.state = 'fulfilled';
    p.result = value;
    p.fulfillReactions = [];
    p.rejectReactions = [];
    p.touch();
    this.note(
      `Promise #${p.id} fulfilled`,
      B(() => L(
        `Promise #${p.id} is **fulfilled** (value: ${this.pv(value)})${reactions.length ? ` → its ${reactions.length} \`then\` reaction(s) went to the **microtask queue**` : ' — no `then` is registered yet'}.`,
        `Promise #${p.id} **fulfilled** hua (value: ${this.pv(value)})${reactions.length ? ` → uske ${reactions.length} \`then\` reaction(s) ab **microtask queue** mein gaye` : ' — abhi koi `then` registered nahi hai'}.`
      )),
      'micro',
      reactions.length ? undefined : { low: true }
    );
    this.triggerReactions(reactions, value);
  }

  rejectPromise(p, reason) {
    const reactions = p.rejectReactions;
    p.state = 'rejected';
    p.result = reason;
    p.fulfillReactions = [];
    p.rejectReactions = [];
    p.touch();
    if (!p.isHandled) this.host.trackRejection?.(p, 'reject');
    this.note(
      `Promise #${p.id} rejected`,
      B(() => L(
        `Promise #${p.id} is **rejected** (reason: ${this.pv(reason)})${reactions.length ? ` → ${reactions.length} reaction(s) went to the microtask queue` : p.isHandled ? '' : ' — no handler yet (this can become an unhandled rejection)'}.`,
        `Promise #${p.id} **rejected** hua (reason: ${this.pv(reason)})${reactions.length ? ` → ${reactions.length} reaction(s) microtask queue mein` : p.isHandled ? '' : ' — abhi koi handler nahi (unhandled rejection ban sakta hai)'}.`
      )),
      'err'
    );
    this.triggerReactions(reactions, reason);
  }

  triggerReactions(reactions, argument) {
    for (const r of reactions) this.enqueueReactionJob(r, argument);
  }

  enqueueReactionJob(reaction, argument) {
    const self = this;
    const h = reaction.handler;
    const label = h?.cont ? h.label : h ? `${reaction.type === 'fulfill' ? 'then' : 'catch'} callback: ${h.name || this.fnLabel(h)}` : `pass-through (${reaction.type === 'fulfill' ? 'no onFulfilled' : 'no onRejected'})`;
    this.host.enqueueMicrotask({
      kind: h?.cont ? 'await' : 'reaction',
      label,
      fnName: h?.cont ? h.frame?.name : h?.name || '',
      fnLine: h?.node?.loc?.start.line ?? h?.frame?.fn?.node?.loc?.start.line,
      handlerId: h && !h.cont ? h.id : undefined,
      promiseId: reaction.capability?.promise?.id,
      argument,
      run() {
        self.promiseReactionJob(reaction, argument);
      },
    });
  }

  fnLabel(f) {
    if (!f || !f.node) return '(native)';
    return this.srcOf(f.node, 40);
  }

  promiseReactionJob(reaction, argument) {
    const { capability, type, handler } = reaction;
    if (handler && handler.cont) {
      handler.run(argument);
      return;
    }
    let result;
    let abrupt = false;
    if (handler === undefined || handler === null) {
      result = argument;
      abrupt = type === 'reject';
      this.record('microtask', null, {
        title: `Reaction job (pass-through)`,
        text: B(() => L(
          `This \`then\` had no ${type === 'fulfill' ? 'onFulfilled' : 'onRejected'} handler, so the value/reason **${this.pv(argument)}** passed straight to the next promise #${capability?.promise?.id ?? '?'} (${abrupt ? 'reject' : 'fulfill'}).`,
          `Is \`then\` mein ${type === 'fulfill' ? 'onFulfilled' : 'onRejected'} handler nahi tha, isliye value/reason **${this.pv(argument)}** seedha agle promise #${capability?.promise?.id ?? '?'} ko pass ho gaya (${abrupt ? 'reject' : 'fulfill'}).`
        )),
        kind: 'micro',
      });
    } else {
      try {
        result = this.drive(this.call(handler, undefined, [argument], { reason: 'microtask' }));
      } catch (e) {
        if (e instanceof JSThrow) {
          result = e.value;
          abrupt = true;
        } else throw e;
      }
    }
    if (!capability) return;
    const dp = capability.promise;
    const chained = dp instanceof JSPromise ? dp.fulfillReactions.length : 0;
    this.callResolving(abrupt ? capability.reject : capability.resolve, result);
    if (chained && this.notes.length) {
      this.notes = [];
      this.record('microtask', null, {
        title: bi(
          `then() promise #${dp.id} ${dp.state === 'pending' ? 'is adopting' : dp.state} → next .then queued`,
          `then() ka promise #${dp.id} ${dp.state === 'pending' ? 'adopt ho raha hai' : dp.state} → agla .then queue`
        ),
        text: B(() => L(
          `Every \`.then()\` returns a **new promise**. The callback ${abrupt ? 'threw' : `returned **${this.pv(result)}**`}, so promise #${dp.id} ${dp.state === 'pending' ? '(was resolved with a promise and will adopt it)' : `is **${dp.state}**`} — and the ${chained} \`then\` reaction(s) chained on it are now in the microtask queue. **This is how promise chains advance one tick at a time.**`,
          `Har \`.then()\` ek **naya promise** return karta hai. Callback ${abrupt ? 'ne throw kiya' : `ne **${this.pv(result)}** return kiya`}, isliye promise #${dp.id} ${dp.state === 'pending' ? '(ek promise se resolve hua, adopt karega)' : `**${dp.state}** hua`} — aur uspe chained ${chained} \`then\` reaction(s) ab microtask queue mein. **Promise chains aise hi ek-ek tick aage badhti hain.**`
        )),
        kind: 'micro',
      });
    } else this.notes = [];
  }

  /** PerformPromiseThen. handlers may be JSFunction, undefined, or an await continuation {cont:true, run} */
  performPromiseThen(p, onFulfilled, onRejected, capability) {
    const ful = { type: 'fulfill', handler: isCallable(onFulfilled) || onFulfilled?.cont ? onFulfilled : undefined, capability };
    const rej = { type: 'reject', handler: isCallable(onRejected) || onRejected?.cont ? onRejected : undefined, capability };
    if (p.state === 'pending') {
      p.fulfillReactions.push(ful);
      p.rejectReactions.push(rej);
      p.touch();
    } else if (p.state === 'fulfilled') {
      this.enqueueReactionJob(ful, p.result);
    } else {
      if (!p.isHandled) this.host.trackRejection?.(p, 'handle');
      this.enqueueReactionJob(rej, p.result);
    }
    p.isHandled = true;
    return capability ? capability.promise : undefined;
  }

  /** PromiseResolve(C, x) — non-generator (constructor getter driven) */
  promiseResolve(C, x) {
    if (x instanceof JSPromise) {
      const ctor = this.drive(this.get(x, 'constructor'));
      if (ctor === C) return x;
    }
    if (C === this.intrinsics.Promise) {
      const cap = this.newPromiseCapability();
      this.callResolving(cap.resolve, x);
      return cap.promise;
    }
    const cap = this.drive(this.newPromiseCapabilityFor(C));
    this.drive(this.call(cap.resolve, undefined, [x]));
    return cap.promise;
  }
}

export { varScope, collectPatternNames };
