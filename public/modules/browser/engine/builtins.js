// Runtime Lab — Browser engine: ECMAScript built-ins for the interpreter.
// Higher-order built-ins (map, forEach, sort, Promise executor, …) are *generator* natives that call
// interpreted callbacks through interp.call(), so the callback frames show up on the call stack.
import { JSObject, JSArray, JSFunction, JSPromise, JSThrow, PrivateName, isObject, isCallable, typeOf, toIndex, isAccessor } from './values.js';
import { preview, formatConsoleArgs, className } from './format.js';
import { B, L, bi } from './lang.js';

export function installBuiltins(I) {
  const realm = I.realm;
  const X = (I.intrinsics = realm.intrinsics);

  // ---------------------------------------------------------------- helpers
  const method = (obj, name, length, impl, opts = {}) => {
    const f = I.fn(typeof name === 'symbol' ? `[${name.description}]` : name, length, impl, opts);
    if (opts.display) f.displayName = opts.display;
    obj.props.set(name, { value: f, writable: true, enumerable: false, configurable: true });
    return f;
  };
  const getter = (obj, name, impl, setter) => {
    const g = I.fn(`get ${typeof name === 'symbol' ? name.description : name}`, 0, impl);
    const s = setter ? I.fn(`set ${name}`, 1, setter) : undefined;
    obj.props.set(name, { acc: true, get: g, set: s, enumerable: false, configurable: true });
  };
  const value = (obj, name, v, enumerable = false) => obj.props.set(name, { value: v, writable: false, enumerable, configurable: false });
  const ctor = (name, length, call, construct, proto, opts = {}) => {
    const f = I.fn(name, length, call, { construct, gen: opts.gen });
    if (opts.genConstruct) f.nativeGenConstruct = true;
    f.props.set('prototype', { value: proto, writable: false, enumerable: false, configurable: false });
    proto.props.set('constructor', { value: f, writable: true, enumerable: false, configurable: true });
    return f;
  };
  const err = (type, msg) => I.throwError(type, msg);
  const str = (v) => (typeof v === 'string' ? v : I.drive(I.toString(v)));
  const num = (v) => (typeof v === 'number' ? v : I.drive(I.toNumber(v)));
  const toInt = (v) => {
    const n = num(v);
    if (Number.isNaN(n)) return 0;
    if (!Number.isFinite(n)) return n;
    return Math.trunc(n);
  };
  const protoFromNewTarget = function* (nt, fallback) {
    if (!nt) return fallback;
    const p = yield* I.get(nt, 'prototype');
    return isObject(p) ? p : fallback;
  };
  const cbInfo = (info, via) => ({ node: info?.node, reason: 'callback', via });

  // ---------------------------------------------------------------- core prototypes
  X.ObjectPrototype = new JSObject(realm, null, 'Object');
  X.FunctionPrototype = new JSFunction(realm, { name: '', native: () => undefined, proto: X.ObjectPrototype });
  for (const n of ['Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Error', 'Promise', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'Iterator', 'ArrayIterator', 'MapIterator', 'SetIterator', 'StringIterator']) {
    X[`${n}Prototype`] = new JSObject(realm, X.ObjectPrototype, n);
  }
  X.ArrayPrototype = new JSArray(realm, [], X.ObjectPrototype);
  X.GeneratorPrototype = new JSObject(realm, X.IteratorPrototype, 'Generator');
  for (const n of ['ArrayIterator', 'MapIterator', 'SetIterator', 'StringIterator']) X[`${n}Prototype`].proto = X.IteratorPrototype;

  // ---------------------------------------------------------------- global object
  const G = (I.globalObj = new JSObject(realm, X.ObjectPrototype, 'Window'));
  X.Global = G;
  const defGlobal = (name, v) => G.props.set(name, { value: v, writable: true, enumerable: false, configurable: true });
  G.props.set('undefined', { value: undefined, writable: false, enumerable: false, configurable: false });
  G.props.set('NaN', { value: NaN, writable: false, enumerable: false, configurable: false });
  G.props.set('Infinity', { value: Infinity, writable: false, enumerable: false, configurable: false });
  defGlobal('globalThis', G);
  defGlobal('window', G);
  defGlobal('self', G);

  // ---------------------------------------------------------------- Object
  const ObjectCtor = ctor(
    'Object', 1,
    (_t, [v]) => (v === null || v === undefined ? I.newObject() : I.toObject(v)),
    (args) => (args[0] === null || args[0] === undefined ? I.newObject() : I.toObject(args[0])),
    X.ObjectPrototype
  );
  X.Object = ObjectCtor;
  defGlobal('Object', ObjectCtor);
  const ownEnumKeys = (o) => o.ownKeys().filter((k) => typeof k === 'string' && o.getOwn(k)?.enumerable);
  method(ObjectCtor, 'keys', 1, (_t, [o]) => I.newArray(ownEnumKeys(I.toObject(o))));
  method(ObjectCtor, 'values', 1, function* (_t, [o]) {
    o = I.toObject(o);
    const out = [];
    for (const k of ownEnumKeys(o)) out.push(yield* I.get(o, k));
    return I.newArray(out);
  }, { gen: true });
  method(ObjectCtor, 'entries', 1, function* (_t, [o]) {
    o = I.toObject(o);
    const out = [];
    for (const k of ownEnumKeys(o)) out.push(I.newArray([k, yield* I.get(o, k)]));
    return I.newArray(out);
  }, { gen: true });
  method(ObjectCtor, 'assign', 2, function* (_t, [target, ...sources]) {
    const to = I.toObject(target);
    for (const s of sources) {
      if (s === null || s === undefined) continue;
      const from = I.toObject(s);
      for (const k of from.ownKeys()) {
        const d = from.getOwn(k);
        if (d && d.enumerable) {
          const v = yield* I.get(from, k);
          const ok = yield* I.set(to, k, v);
          if (!ok) err('TypeError', `Cannot assign to read only property '${String(k)}' of object`);
        }
      }
    }
    return to;
  }, { gen: true });
  const freezeLike = (o, level) => {
    if (!isObject(o)) return o;
    o.extensible = false;
    if (o instanceof JSArray) {
      if (level === 'freeze') o.frozen = true;
      o.sealed = true;
    }
    for (const [, d] of o.props) {
      d.configurable = false;
      if (level === 'freeze' && !isAccessor(d)) d.writable = false;
    }
    o.frozenLevel = level;
    o.touch();
    return o;
  };
  method(ObjectCtor, 'freeze', 1, (_t, [o]) => {
    I.note('Object.freeze', bi('The object is now **frozen**: no new properties can be added and existing ones cannot be changed or deleted (**shallow** — nested objects are not frozen).', 'Object ab **frozen** hai: na nayi property add hogi, na existing change/delete hogi (**shallow** — nested objects freeze nahi hote).'));
    return freezeLike(o, 'freeze');
  });
  method(ObjectCtor, 'seal', 1, (_t, [o]) => freezeLike(o, 'seal'));
  method(ObjectCtor, 'preventExtensions', 1, (_t, [o]) => {
    if (isObject(o)) {
      o.extensible = false;
      o.touch();
    }
    return o;
  });
  method(ObjectCtor, 'isFrozen', 1, (_t, [o]) => !isObject(o) || (!o.extensible && o.ownKeys().every((k) => { const d = o.getOwn(k); return !d.configurable && (isAccessor(d) || !d.writable); })));
  method(ObjectCtor, 'isSealed', 1, (_t, [o]) => !isObject(o) || (!o.extensible && o.ownKeys().every((k) => !o.getOwn(k).configurable)));
  method(ObjectCtor, 'isExtensible', 1, (_t, [o]) => isObject(o) && o.extensible);
  const toDescriptor = function* (d) {
    if (!isObject(d)) err('TypeError', `Property description must be an object: ${preview(d, 0)}`);
    const out = {};
    for (const k of ['enumerable', 'configurable', 'writable']) if (I.hasProperty(d, k)) out[k] = I.toBoolean(yield* I.get(d, k));
    if (I.hasProperty(d, 'value')) out.value = yield* I.get(d, 'value');
    if (I.hasProperty(d, 'get')) out.get = yield* I.get(d, 'get');
    if (I.hasProperty(d, 'set')) out.set = yield* I.get(d, 'set');
    if ((out.get || out.set) && ('value' in out || 'writable' in out)) err('TypeError', 'Invalid property descriptor. Cannot both specify accessors and a value or writable attribute');
    return out;
  };
  const defineProp = function* (o, k, dObj) {
    const d = yield* toDescriptor(dObj);
    const full = o.getOwn(k) ? d : { value: undefined, writable: false, enumerable: false, configurable: false, ...d };
    if (full.get || full.set) {
      delete full.value;
      delete full.writable;
    }
    if (!o.defineOwn(k, full)) err('TypeError', `Cannot redefine property: ${String(k)}`);
  };
  method(ObjectCtor, 'defineProperty', 3, function* (_t, [o, k, d]) {
    if (!isObject(o)) err('TypeError', 'Object.defineProperty called on non-object');
    yield* defineProp(o, yield* I.toPropertyKey(k), d);
    return o;
  }, { gen: true });
  method(ObjectCtor, 'defineProperties', 2, function* (_t, [o, props]) {
    if (!isObject(o)) err('TypeError', 'Object.defineProperties called on non-object');
    const p = I.toObject(props);
    for (const k of ownEnumKeys(p)) yield* defineProp(o, k, yield* I.get(p, k));
    return o;
  }, { gen: true });
  method(ObjectCtor, 'create', 2, function* (_t, [proto, props]) {
    if (proto !== null && !isObject(proto)) err('TypeError', `Object prototype may only be an Object or null: ${preview(proto, 0)}`);
    const o = I.newObject(proto);
    if (props !== undefined) {
      const p = I.toObject(props);
      for (const k of ownEnumKeys(p)) yield* defineProp(o, k, yield* I.get(p, k));
    }
    return o;
  }, { gen: true });
  method(ObjectCtor, 'getPrototypeOf', 1, (_t, [o]) => (isObject(o) ? o.proto : I.protoForPrimitive(I.toObject(o) && o)));
  method(ObjectCtor, 'setPrototypeOf', 2, (_t, [o, p]) => {
    if (p !== null && !isObject(p)) err('TypeError', `Object prototype may only be an Object or null: ${preview(p, 0)}`);
    if (isObject(o) && !o.setProto(p)) err('TypeError', 'Cyclic __proto__ value');
    return o;
  });
  method(ObjectCtor, 'getOwnPropertyNames', 1, (_t, [o]) => I.newArray(I.toObject(o).ownKeys().filter((k) => typeof k === 'string')));
  method(ObjectCtor, 'getOwnPropertySymbols', 1, (_t, [o]) => I.newArray(I.toObject(o).ownKeys().filter((k) => typeof k === 'symbol')));
  const fromDescriptor = (d) => {
    if (!d) return undefined;
    const o = I.newObject();
    if (isAccessor(d)) {
      I.createDataProperty(o, 'get', d.get);
      I.createDataProperty(o, 'set', d.set);
    } else {
      I.createDataProperty(o, 'value', d.value);
      I.createDataProperty(o, 'writable', d.writable);
    }
    I.createDataProperty(o, 'enumerable', d.enumerable);
    I.createDataProperty(o, 'configurable', d.configurable);
    return o;
  };
  method(ObjectCtor, 'getOwnPropertyDescriptor', 2, (_t, [o, k]) => fromDescriptor(I.toObject(o).getOwn(I.drive(I.toPropertyKey(k)))));
  method(ObjectCtor, 'getOwnPropertyDescriptors', 1, (_t, [o]) => {
    o = I.toObject(o);
    const r = I.newObject();
    for (const k of o.ownKeys()) I.createDataProperty(r, k, fromDescriptor(o.getOwn(k)));
    return r;
  });
  method(ObjectCtor, 'fromEntries', 1, function* (_t, [it]) {
    const o = I.newObject();
    for (const e of yield* I.iterableToList(it)) {
      const k = yield* I.toPropertyKey(yield* I.get(e, '0'));
      I.createDataProperty(o, k, yield* I.get(e, '1'));
    }
    return o;
  }, { gen: true });
  method(ObjectCtor, 'hasOwn', 2, (_t, [o, k]) => !!I.toObject(o).getOwn(I.drive(I.toPropertyKey(k))));
  method(ObjectCtor, 'is', 2, (_t, [a, b]) => Object.is(a, b));
  method(ObjectCtor, 'groupBy', 2, function* (_t, [items, cb], info) {
    const o = I.newObject(null);
    let i = 0;
    for (const v of yield* I.iterableToList(items)) {
      const k = yield* I.toPropertyKey(yield* I.call(cb, undefined, [v, i++], cbInfo(info, 'Object.groupBy')));
      let arr = o.getOwn(k)?.value;
      if (!arr) I.createDataProperty(o, k, (arr = I.newArray([])));
      arr.arr.push(v);
    }
    return o;
  }, { gen: true });

  const OP = X.ObjectPrototype;
  method(OP, 'hasOwnProperty', 1, (t, [k]) => !!I.toObject(t).getOwn(I.drive(I.toPropertyKey(k))));
  method(OP, 'isPrototypeOf', 1, (t, [v]) => {
    if (!isObject(v)) return false;
    for (let p = v.proto; p; p = p.proto) if (p === t) return true;
    return false;
  });
  method(OP, 'propertyIsEnumerable', 1, (t, [k]) => !!I.toObject(t).getOwn(I.drive(I.toPropertyKey(k)))?.enumerable);
  const toStringTag = (t) => {
    if (t === undefined) return '[object Undefined]';
    if (t === null) return '[object Null]';
    if (t instanceof JSArray) return '[object Array]';
    if (t instanceof JSFunction) return '[object Function]';
    if (t?.errorData) return '[object Error]';
    if (t?.dateValue !== undefined) return '[object Date]';
    if (t?.regex) return '[object RegExp]';
    if (typeof t === 'string') return '[object String]';
    if (typeof t === 'number') return '[object Number]';
    if (typeof t === 'boolean') return '[object Boolean]';
    if (isObject(t)) {
      const tag = I.findProp(t, Symbol.toStringTag);
      if (tag && !isAccessor(tag) && typeof tag.value === 'string') return `[object ${tag.value}]`;
      if (t.cls === 'Arguments') return '[object Arguments]';
    }
    return '[object Object]';
  };
  method(OP, 'toString', 0, (t) => toStringTag(t));
  method(OP, 'toLocaleString', 0, function* (t) {
    const f = yield* I.get(t, 'toString');
    return yield* I.call(f, t, []);
  }, { gen: true });
  method(OP, 'valueOf', 0, (t) => I.toObject(t));
  getter(OP, '__proto__', (t) => (isObject(t) ? t.proto : I.protoForPrimitive(t)), (t, [p]) => {
    if (isObject(t) && (isObject(p) || p === null)) t.setProto(p);
    return undefined;
  });

  // ---------------------------------------------------------------- Function
  const FP = X.FunctionPrototype;
  const FunctionCtor = ctor('Function', 1, () => err('EvalError', L('Function constructor / eval is disabled in this lab (creating a function from a code string)', 'Function constructor / eval is lab mein disabled hai (code string se function banana)')), () => err('EvalError', L('Function constructor is disabled in this lab', 'Function constructor is lab mein disabled hai')), FP);
  defGlobal('Function', FunctionCtor);
  method(FP, 'call', 1, function* (t, [thisArg, ...args], info) {
    if (!isCallable(t)) err('TypeError', 'Function.prototype.call called on non-function');
    return yield* I.call(t, thisArg, args, { node: info?.node, reason: 'bound' });
  }, { gen: true, display: 'Function.prototype.call' });
  method(FP, 'apply', 2, function* (t, [thisArg, arr], info) {
    if (!isCallable(t)) err('TypeError', 'Function.prototype.apply was called on non-function');
    const args = arr === null || arr === undefined ? [] : yield* arrayLikeToList(arr);
    return yield* I.call(t, thisArg, args, { node: info?.node, reason: 'bound' });
  }, { gen: true, display: 'Function.prototype.apply' });
  method(FP, 'bind', 1, (t, [thisArg, ...args]) => {
    if (!isCallable(t)) err('TypeError', 'Bind must be called on a function');
    const b = new JSFunction(realm, { name: `bound ${t.name}`, length: Math.max(0, (t.getOwn('length')?.value ?? 0) - args.length), bound: { target: t, thisArg, args }, proto: t.proto });
    I.note('bind', B(() => L(`\`${t.name || 'function'}.bind(${preview(thisArg, 0)})\` created a **new bound function** whose \`this\` is always ${preview(thisArg, 0)}.`, `\`${t.name || 'function'}.bind(${preview(thisArg, 0)})\` ne ek **naya bound function** banaya jiska \`this\` hamesha ${preview(thisArg, 0)} rahega.`)));
    return b;
  });
  method(FP, 'toString', 0, (t) => {
    if (!isCallable(t)) err('TypeError', 'Function.prototype.toString requires that \'this\' be a Function');
    if (t.native || !t.node || t.node.start == null) return `function ${t.name}() { [native code] }`;
    return I.source.slice(t.node.start, t.node.end);
  });
  X.FunctionHasInstance = method(FP, Symbol.hasInstance, 1, function* (t, [v]) {
    if (!isCallable(t)) return false;
    return yield* I.ordinaryHasInstance(t, v);
  }, { gen: true });

  // ---------------------------------------------------------------- Symbol
  const SymbolCtor = ctor('Symbol', 0, (_t, [d]) => Symbol(d === undefined ? undefined : str(d)), null, X.SymbolPrototype);
  SymbolCtor.construct = undefined;
  defGlobal('Symbol', SymbolCtor);
  for (const n of ['iterator', 'asyncIterator', 'hasInstance', 'toPrimitive', 'toStringTag', 'species']) value(SymbolCtor, n, Symbol[n]);
  method(SymbolCtor, 'for', 1, (_t, [k]) => Symbol.for(str(k)));
  method(X.SymbolPrototype, 'toString', 0, (t) => (typeof t === 'symbol' ? t.toString() : err('TypeError', 'not a symbol')));
  getter(X.SymbolPrototype, 'description', (t) => (typeof t === 'symbol' ? t.description : undefined));

  // ---------------------------------------------------------------- Error types
  const makeErrorCtor = (type, parentProto, parentCtor) => {
    const proto = type === 'Error' ? X.ErrorPrototype : (X[`${type}Prototype`] = new JSObject(realm, parentProto, type));
    const create = function* (args, nt) {
      const o = I.newObject(yield* protoFromNewTarget(nt, proto), 'Error');
      o.errorData = true;
      let msgArg = args[0];
      let opts = args[1];
      if (type === 'AggregateError') {
        const errors = yield* I.iterableToList(args[0]);
        o.props.set('errors', { value: I.newArray(errors), writable: true, enumerable: false, configurable: true });
        msgArg = args[1];
        opts = args[2];
      }
      if (msgArg !== undefined) o.props.set('message', { value: str(msgArg), writable: true, enumerable: false, configurable: true });
      if (isObject(opts) && I.hasProperty(opts, 'cause')) o.props.set('cause', { value: yield* I.get(opts, 'cause'), writable: true, enumerable: false, configurable: true });
      const nameV = yield* I.get(o, 'name');
      const m = msgArg === undefined ? '' : str(msgArg);
      o.props.set('stack', { value: `${nameV}${m ? `: ${m}` : ''}${I.stackTrace(I.frame?.kind === 'native' ? 1 : 0)}`, writable: true, enumerable: false, configurable: true });
      return o;
    };
    const C = ctor(type, 1, function* (_t, args) {
      return yield* create(args, null);
    }, create, proto, { gen: true, genConstruct: true });
    if (parentCtor) C.proto = parentCtor;
    proto.props.set('name', { value: type, writable: true, enumerable: false, configurable: true });
    proto.props.set('message', { value: '', writable: true, enumerable: false, configurable: true });
    X[type] = C;
    defGlobal(type, C);
    return C;
  };
  const ErrorCtor = makeErrorCtor('Error', X.ObjectPrototype);
  method(X.ErrorPrototype, 'toString', 0, function* (t) {
    if (!isObject(t)) err('TypeError', 'Error.prototype.toString called on non-object');
    const n = yield* I.get(t, 'name');
    const m = yield* I.get(t, 'message');
    const ns = n === undefined ? 'Error' : yield* I.toString(n);
    const ms = m === undefined ? '' : yield* I.toString(m);
    return !ns ? ms : !ms ? ns : `${ns}: ${ms}`;
  }, { gen: true });
  for (const t of ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError']) makeErrorCtor(t, X.ErrorPrototype, ErrorCtor);

  // ---------------------------------------------------------------- Array
  const AP = X.ArrayPrototype;
  const arrayLikeToList = function* (o) {
    if (o instanceof JSArray) return o.arr.slice();
    if (!isObject(o)) err('TypeError', 'CreateListFromArrayLike called on non-object');
    const len = toInt(yield* I.get(o, 'length'));
    const out = [];
    for (let i = 0; i < len; i++) out.push(yield* I.get(o, String(i)));
    return out;
  };
  const ArrayCtor = ctor('Array', 1, (_t, args) => makeArray(args), (args) => makeArray(args), AP);
  function makeArray(args) {
    if (args.length === 1 && typeof args[0] === 'number') {
      if (!Number.isInteger(args[0]) || args[0] < 0 || args[0] >= 2 ** 32) err('RangeError', 'Invalid array length');
      return I.newArray(new Array(args[0]));
    }
    return I.newArray(args.slice());
  }
  X.Array = ArrayCtor;
  defGlobal('Array', ArrayCtor);
  method(ArrayCtor, 'isArray', 1, (_t, [v]) => v instanceof JSArray);
  method(ArrayCtor, 'of', 0, (_t, args) => I.newArray(args.slice()));
  method(ArrayCtor, 'from', 1, function* (_t, [src, mapFn, thisArg], info) {
    let list;
    if (src === null || src === undefined) err('TypeError', `${preview(src, 0)} is not iterable`);
    const iter = isObject(src) || typeof src === 'string' ? yield* I.get(src, Symbol.iterator) : undefined;
    if (iter !== undefined && iter !== null) list = yield* I.iterableToList(src);
    else list = yield* arrayLikeToList(I.toObject(src));
    if (mapFn !== undefined) {
      if (!isCallable(mapFn)) err('TypeError', `${preview(mapFn, 0)} is not a function`);
      for (let i = 0; i < list.length; i++) list[i] = yield* I.call(mapFn, thisArg, [list[i], i], cbInfo(info, 'Array.from'));
    }
    return I.newArray(list);
  }, { gen: true, display: 'Array.from' });
  getter(ArrayCtor, Symbol.species, (t) => t);

  const thisArr = (t, name) => {
    if (t instanceof JSArray) return t;
    if (t === null || t === undefined) err('TypeError', `Array.prototype.${name} called on null or undefined`);
    return null;
  };
  const len = function* (o) {
    if (o instanceof JSArray) return o.arr.length;
    return toInt(yield* I.get(o, 'length'));
  };
  const getI = function* (o, i) {
    if (o instanceof JSArray) {
      if (i in o.arr) return o.arr[i];
    }
    return yield* I.get(o, String(i));
  };
  const hasI = (o, i) => (o instanceof JSArray ? i in o.arr || I.hasProperty(o, String(i)) : I.hasProperty(o, String(i)));
  const requireCb = (cb) => {
    if (!isCallable(cb)) err('TypeError', `${preview(cb, 0)} is not a function`);
  };
  const mutate = (a) => {
    if (a.frozen) err('TypeError', `Cannot add property ${a.arr.length}, object is not extensible`);
    a.touch();
  };

  const iterMethod = (name, fn) =>
    method(AP, name, 1, function* (t, args, info) {
      const o = thisArr(t, name) || I.toObject(t);
      return yield* fn(o, args, cbInfo(info, `Array.prototype.${name}`));
    }, { gen: true, display: `Array.prototype.${name}` });

  iterMethod('forEach', function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const n = yield* len(o);
    for (let i = 0; i < n; i++) if (hasI(o, i)) yield* I.call(cb, thisArg, [yield* getI(o, i), i, o], ci);
    return undefined;
  });
  iterMethod('map', function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const n = yield* len(o);
    const out = new Array(n);
    const A = I.newArray(out);
    for (let i = 0; i < n; i++) if (hasI(o, i)) {
      out[i] = yield* I.call(cb, thisArg, [yield* getI(o, i), i, o], ci);
      A.touch();
    }
    return A;
  });
  iterMethod('filter', function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const n = yield* len(o);
    const out = [];
    const A = I.newArray(out);
    for (let i = 0; i < n; i++) if (hasI(o, i)) {
      const v = yield* getI(o, i);
      if (I.toBoolean(yield* I.call(cb, thisArg, [v, i, o], ci))) {
        out.push(v);
        A.touch();
      }
    }
    return A;
  });
  const reducer = (right) => function* (o, args, ci) {
    const [cb] = args;
    requireCb(cb);
    const n = yield* len(o);
    let i = right ? n - 1 : 0;
    const step = right ? -1 : 1;
    let acc;
    if (args.length >= 2) acc = args[1];
    else {
      while (right ? i >= 0 : i < n) {
        if (hasI(o, i)) break;
        i += step;
      }
      if (right ? i < 0 : i >= n) err('TypeError', 'Reduce of empty array with no initial value');
      acc = yield* getI(o, i);
      i += step;
    }
    for (; right ? i >= 0 : i < n; i += step) if (hasI(o, i)) acc = yield* I.call(cb, undefined, [acc, yield* getI(o, i), i, o], ci);
    return acc;
  };
  iterMethod('reduce', reducer(false));
  iterMethod('reduceRight', reducer(true));
  const finder = (kind, fromEnd) => function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const n = yield* len(o);
    for (let k = 0; k < n; k++) {
      const i = fromEnd ? n - 1 - k : k;
      const v = yield* getI(o, i);
      if (I.toBoolean(yield* I.call(cb, thisArg, [v, i, o], ci))) return kind === 'value' ? v : i;
    }
    return kind === 'value' ? undefined : -1;
  };
  iterMethod('find', finder('value', false));
  iterMethod('findIndex', finder('index', false));
  iterMethod('findLast', finder('value', true));
  iterMethod('findLastIndex', finder('index', true));
  iterMethod('some', function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const n = yield* len(o);
    for (let i = 0; i < n; i++) if (hasI(o, i) && I.toBoolean(yield* I.call(cb, thisArg, [yield* getI(o, i), i, o], ci))) return true;
    return false;
  });
  iterMethod('every', function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const n = yield* len(o);
    for (let i = 0; i < n; i++) if (hasI(o, i) && !I.toBoolean(yield* I.call(cb, thisArg, [yield* getI(o, i), i, o], ci))) return false;
    return true;
  });
  const flatten = function* (target, src, depth, mapper, thisArg, ci) {
    const n = yield* len(src);
    for (let i = 0; i < n; i++) {
      if (!hasI(src, i)) continue;
      let v = yield* getI(src, i);
      if (mapper) v = yield* I.call(mapper, thisArg, [v, i, src], ci);
      if (depth > 0 && v instanceof JSArray) yield* flatten(target, v, depth - 1, null, null, ci);
      else target.push(v);
    }
  };
  iterMethod('flatMap', function* (o, [cb, thisArg], ci) {
    requireCb(cb);
    const out = [];
    yield* flatten(out, o, 1, cb, thisArg, ci);
    return I.newArray(out);
  });
  iterMethod('flat', function* (o, [d]) {
    const out = [];
    yield* flatten(out, o, d === undefined ? 1 : toInt(d), null, null, null);
    return I.newArray(out);
  });
  const sortCompare = function* (cmp, a, b, ci) {
    if (a === undefined && b === undefined) return 0;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    if (cmp !== undefined) {
      const r = yield* I.toNumber(yield* I.call(cmp, undefined, [a, b], ci));
      return Number.isNaN(r) ? 0 : r;
    }
    const as = yield* I.toString(a);
    const bs = yield* I.toString(b);
    return as < bs ? -1 : as > bs ? 1 : 0;
  };
  const mergeSort = function* (items, cmp, ci) {
    if (items.length <= 1) return items;
    const mid = items.length >> 1;
    const l = yield* mergeSort(items.slice(0, mid), cmp, ci);
    const r = yield* mergeSort(items.slice(mid), cmp, ci);
    const out = [];
    let i = 0;
    let j = 0;
    while (i < l.length && j < r.length) {
      if ((yield* sortCompare(cmp, l[i], r[j], ci)) <= 0) out.push(l[i++]);
      else out.push(r[j++]);
    }
    while (i < l.length) out.push(l[i++]);
    while (j < r.length) out.push(r[j++]);
    return out;
  };
  const doSort = function* (o, cmp, ci) {
    if (cmp !== undefined) requireCb(cmp);
    const n = yield* len(o);
    const items = [];
    for (let i = 0; i < n; i++) if (hasI(o, i)) items.push(yield* getI(o, i));
    return yield* mergeSort(items, cmp, ci);
  };
  iterMethod('sort', function* (o, [cmp], ci) {
    const sorted = yield* doSort(o, cmp, ci);
    const n = yield* len(o);
    if (o instanceof JSArray) {
      mutate(o);
      o.arr.length = 0;
      sorted.forEach((v, i) => (o.arr[i] = v));
      o.arr.length = n;
      o.touch();
    } else {
      for (let i = 0; i < sorted.length; i++) yield* I.set(o, String(i), sorted[i]);
    }
    return o;
  });
  iterMethod('toSorted', function* (o, [cmp], ci) {
    return I.newArray(yield* doSort(o, cmp, ci));
  });

  const simple = (name, length, fn) =>
    method(AP, name, length, (t, args) => {
      const a = thisArr(t, name);
      if (!a) {
        // generic array-like: copy to a temp array, run, (no write-back for non-mutating)
        const o = I.toObject(t);
        const tmp = I.newArray(I.drive(arrayLikeToList(o)));
        tmp.internal = true;
        return fn(tmp, args, o);
      }
      return fn(a, args, a);
    }, { display: `Array.prototype.${name}` });
  const relIndex = (v, n, dflt) => {
    if (v === undefined) return dflt;
    const k = toInt(v);
    return k < 0 ? Math.max(n + k, 0) : Math.min(k, n);
  };
  simple('push', 1, (a, args) => {
    mutate(a);
    a.arr.push(...args);
    a.touch();
    return a.arr.length;
  });
  simple('pop', 0, (a) => {
    mutate(a);
    const v = a.arr.pop();
    a.touch();
    return v;
  });
  simple('shift', 0, (a) => {
    mutate(a);
    const v = a.arr.shift();
    a.touch();
    return v;
  });
  simple('unshift', 1, (a, args) => {
    mutate(a);
    a.arr.unshift(...args);
    a.touch();
    return a.arr.length;
  });
  simple('slice', 2, (a, [s, e]) => {
    const n = a.arr.length;
    return I.newArray(a.arr.slice(relIndex(s, n, 0), relIndex(e, n, n)));
  });
  simple('splice', 2, (a, [s, dc, ...items], orig) => {
    mutate(a);
    const n = a.arr.length;
    const start = relIndex(s, n, 0);
    const del = s === undefined ? 0 : dc === undefined ? n - start : Math.min(Math.max(toInt(dc), 0), n - start);
    const removed = a.arr.splice(start, del, ...items);
    a.touch();
    return I.newArray(removed);
  });
  simple('concat', 1, (a, args) => {
    const out = a.arr.slice();
    for (const x of args) {
      if (x instanceof JSArray) {
        const base = out.length;
        out.length = base + x.arr.length;
        for (const k of Object.keys(x.arr)) out[base + Number(k)] = x.arr[k];
      } else out.push(x);
    }
    return I.newArray(out);
  });
  simple('join', 1, (a, [sep]) => {
    const s = sep === undefined ? ',' : str(sep);
    const parts = [];
    for (let i = 0; i < a.arr.length; i++) {
      const v = a.arr[i];
      parts.push(v === undefined || v === null ? '' : str(v));
    }
    return parts.join(s);
  });
  simple('reverse', 0, (a) => {
    mutate(a);
    a.arr.reverse();
    a.touch();
    return a;
  });
  simple('indexOf', 1, (a, [v, from]) => {
    const n = a.arr.length;
    for (let i = relIndex(from, n, 0); i < n; i++) if (i in a.arr && a.arr[i] === v) return i;
    return -1;
  });
  simple('lastIndexOf', 1, (a, [v]) => {
    for (let i = a.arr.length - 1; i >= 0; i--) if (i in a.arr && a.arr[i] === v) return i;
    return -1;
  });
  simple('includes', 1, (a, [v, from]) => {
    const n = a.arr.length;
    for (let i = relIndex(from, n, 0); i < n; i++) if (Object.is(a.arr[i], v) || (a.arr[i] === v)) return true;
    return false;
  });
  simple('at', 1, (a, [i]) => {
    const n = a.arr.length;
    let k = toInt(i);
    if (k < 0) k += n;
    return k < 0 || k >= n ? undefined : a.arr[k];
  });
  simple('fill', 1, (a, [v, s, e]) => {
    mutate(a);
    const n = a.arr.length;
    for (let i = relIndex(s, n, 0); i < relIndex(e, n, n); i++) a.arr[i] = v;
    a.touch();
    return a;
  });
  simple('toReversed', 0, (a) => I.newArray(a.arr.slice().reverse()));
  simple('with', 2, (a, [i, v]) => {
    const out = a.arr.slice();
    let k = toInt(i);
    if (k < 0) k += out.length;
    if (k < 0 || k >= out.length) err('RangeError', 'Invalid index : ' + i);
    out[k] = v;
    return I.newArray(out);
  });
  method(AP, 'toString', 0, function* (t) {
    const j = yield* I.get(t, 'join');
    if (isCallable(j)) return yield* I.call(j, t, []);
    return toStringTag(t);
  }, { gen: true });

  // array iterators
  const makeListIterator = (proto, nextFn) => {
    const it = I.internalObject(proto);
    it.iterNext = nextFn;
    return it;
  };
  method(X.IteratorPrototype, Symbol.iterator, 0, (t) => t);
  method(X.ArrayIteratorPrototype, 'next', 0, (t) => {
    if (!t?.iterNext) err('TypeError', 'next method called on incompatible receiver');
    return t.iterNext();
  });
  value(X.ArrayIteratorPrototype, Symbol.toStringTag, 'Array Iterator');
  const arrayIter = (kind) => (t) => {
    const o = I.toObject(t);
    let i = 0;
    let done = false;
    return makeListIterator(X.ArrayIteratorPrototype, () => {
      if (done) return I.iterResult(undefined, true);
      const n = I.drive(len(o));
      if (i >= n) {
        done = true;
        return I.iterResult(undefined, true);
      }
      const k = i++;
      if (kind === 'keys') return I.iterResult(k, false);
      const v = I.drive(getI(o, k));
      return I.iterResult(kind === 'values' ? v : I.newArray([k, v]), false);
    });
  };
  X.ArrayValues = method(AP, 'values', 0, arrayIter('values'));
  AP.props.set(Symbol.iterator, { value: X.ArrayValues, writable: true, enumerable: false, configurable: true });
  method(AP, 'keys', 0, arrayIter('keys'));
  method(AP, 'entries', 0, arrayIter('entries'));

  // ---------------------------------------------------------------- String
  const SP = X.StringPrototype;
  const StringCtor = ctor('String', 1, (_t, args) => (args.length ? (typeof args[0] === 'symbol' ? args[0].toString() : str(args[0])) : ''), (args) => I.toObject(args.length ? str(args[0]) : ''), SP);
  defGlobal('String', StringCtor);
  method(StringCtor, 'fromCharCode', 1, (_t, args) => String.fromCharCode(...args.map(num)));
  method(StringCtor, 'raw', 1, function* (_t, [strs, ...subs]) {
    const raw = yield* I.get(strs, 'raw');
    const parts = yield* arrayLikeToList(raw);
    let out = '';
    for (let i = 0; i < parts.length; i++) {
      out += str(parts[i]);
      if (i < subs.length && i < parts.length - 1) out += str(subs[i]);
    }
    return out;
  }, { gen: true });
  const thisStr = (t, name) => {
    if (t === null || t === undefined) err('TypeError', `String.prototype.${name} called on null or undefined`);
    if (isObject(t) && t.primitiveValue !== undefined) return String(t.primitiveValue);
    return str(t);
  };
  const unwrapArg = (a) => (isObject(a) && a.regex ? a.regex : typeof a === 'string' || typeof a === 'number' || typeof a === 'boolean' || a === undefined || a === null ? a : str(a));
  const wrapResult = (r) => {
    if (Array.isArray(r)) {
      const A = I.newArray(r.map((x) => x));
      if (r.index !== undefined) I.createDataProperty(A, 'index', r.index);
      if (r.input !== undefined) I.createDataProperty(A, 'input', r.input);
      if (r.groups !== undefined) I.createDataProperty(A, 'groups', r.groups ? jsonToValue(r.groups) : undefined);
      return A;
    }
    return r;
  };
  for (const name of ['charAt', 'charCodeAt', 'codePointAt', 'at', 'indexOf', 'lastIndexOf', 'includes', 'startsWith', 'endsWith', 'slice', 'substring', 'substr', 'toUpperCase', 'toLowerCase', 'toLocaleUpperCase', 'toLocaleLowerCase', 'trim', 'trimStart', 'trimEnd', 'padStart', 'padEnd', 'repeat', 'concat', 'localeCompare', 'normalize', 'search', 'split', 'match', 'isWellFormed']) {
    if (!String.prototype[name]) continue;
    method(SP, name, String.prototype[name].length, (t, args) => {
      const s = thisStr(t, name);
      return wrapResult(String.prototype[name].apply(s, args.map(unwrapArg)));
    });
  }
  method(SP, 'matchAll', 1, (t, [re]) => {
    const s = thisStr(t, 'matchAll');
    const results = [...s.matchAll(unwrapArg(re))].map(wrapResult);
    let i = 0;
    return makeListIterator(X.ArrayIteratorPrototype, () => (i < results.length ? I.iterResult(results[i++], false) : I.iterResult(undefined, true)));
  });
  const replaceImpl = (all) => function* (t, [pat, rep], info) {
    const s = thisStr(t, all ? 'replaceAll' : 'replace');
    const p = unwrapArg(pat);
    if (!isCallable(rep)) return all ? s.replaceAll(p, str(rep)) : s.replace(p, str(rep));
    // function replacer → call through the interpreter for every match
    const calls = [];
    (all ? s.replaceAll : s.replace).call(s, p, (...m) => {
      calls.push(m);
      return '';
    });
    const outs = [];
    for (const m of calls) {
      const groupsIdx = typeof m[m.length - 1] === 'object' ? 1 : 0;
      const args = m.slice(0, m.length - groupsIdx);
      outs.push(yield* I.toString(yield* I.call(rep, undefined, args, cbInfo(info, 'String.prototype.replace'))));
    }
    let k = 0;
    return (all ? s.replaceAll : s.replace).call(s, p, () => outs[k++]);
  };
  method(SP, 'replace', 2, replaceImpl(false), { gen: true });
  method(SP, 'replaceAll', 2, replaceImpl(true), { gen: true });
  method(SP, 'toString', 0, (t) => thisStr(t, 'toString'));
  method(SP, 'valueOf', 0, (t) => thisStr(t, 'valueOf'));
  method(SP, Symbol.iterator, 0, (t) => {
    const chars = [...thisStr(t, 'iterator')];
    let i = 0;
    return makeListIterator(X.ArrayIteratorPrototype, () => (i < chars.length ? I.iterResult(chars[i++], false) : I.iterResult(undefined, true)));
  });

  // ---------------------------------------------------------------- Number / Boolean / BigInt
  const NP = X.NumberPrototype;
  const NumberCtor = ctor('Number', 1, (_t, args) => (args.length ? numeric(args[0]) : 0), (args) => I.toObject(args.length ? numeric(args[0]) : 0), NP);
  function numeric(v) {
    const n = I.drive(I.toNumeric(v));
    return typeof n === 'bigint' ? Number(n) : n;
  }
  defGlobal('Number', NumberCtor);
  for (const k of ['MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER', 'EPSILON', 'MAX_VALUE', 'MIN_VALUE', 'POSITIVE_INFINITY', 'NEGATIVE_INFINITY', 'NaN']) value(NumberCtor, k, Number[k]);
  for (const k of ['isInteger', 'isFinite', 'isNaN', 'isSafeInteger']) method(NumberCtor, k, 1, (_t, [v]) => Number[k](v));
  method(NumberCtor, 'parseFloat', 1, (_t, [v]) => parseFloat(str(v)));
  method(NumberCtor, 'parseInt', 2, (_t, [v, r]) => parseInt(str(v), r === undefined ? undefined : num(r)));
  const thisNum = (t) => {
    if (typeof t === 'number') return t;
    if (isObject(t) && typeof t.primitiveValue === 'number') return t.primitiveValue;
    err('TypeError', 'Number.prototype method called on incompatible receiver');
  };
  for (const name of ['toFixed', 'toPrecision', 'toExponential', 'toString', 'toLocaleString', 'valueOf']) {
    method(NP, name, 1, (t, args) => Number.prototype[name].apply(thisNum(t), args.map((a) => (isObject(a) ? str(a) : a))));
  }
  const BP = X.BooleanPrototype;
  const BooleanCtor = ctor('Boolean', 1, (_t, [v]) => I.toBoolean(v), (args) => I.toObject(I.toBoolean(args[0])), BP);
  defGlobal('Boolean', BooleanCtor);
  method(BP, 'toString', 0, (t) => String(typeof t === 'boolean' ? t : t?.primitiveValue));
  method(BP, 'valueOf', 0, (t) => (typeof t === 'boolean' ? t : t?.primitiveValue));
  const BigIntCtor = ctor('BigInt', 1, (_t, [v]) => BigInt(isObject(v) ? str(v) : v), null, X.BigIntPrototype);
  BigIntCtor.construct = undefined;
  defGlobal('BigInt', BigIntCtor);
  method(X.BigIntPrototype, 'toString', 0, (t, [r]) => (typeof t === 'bigint' ? t.toString(r) : err('TypeError', 'not a BigInt')));

  // ---------------------------------------------------------------- global functions
  defGlobal('parseInt', I.fn('parseInt', 2, (_t, [v, r]) => parseInt(str(v), r === undefined ? undefined : num(r))));
  defGlobal('parseFloat', I.fn('parseFloat', 1, (_t, [v]) => parseFloat(str(v))));
  defGlobal('isNaN', I.fn('isNaN', 1, (_t, [v]) => Number.isNaN(num(v))));
  defGlobal('isFinite', I.fn('isFinite', 1, (_t, [v]) => Number.isFinite(num(v))));
  for (const n of ['encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI']) defGlobal(n, I.fn(n, 1, (_t, [v]) => globalThis[n](str(v))));
  defGlobal('eval', I.fn('eval', 1, () => err('EvalError', L('eval() is disabled in this lab', 'eval() is lab mein disabled hai'))));

  // ---------------------------------------------------------------- Math
  const MathObj = new JSObject(realm, X.ObjectPrototype, 'Math');
  value(MathObj, Symbol.toStringTag, 'Math');
  for (const k of ['PI', 'E', 'LN2', 'LN10', 'LOG2E', 'LOG10E', 'SQRT2', 'SQRT1_2']) value(MathObj, k, Math[k]);
  for (const k of Object.getOwnPropertyNames(Math)) {
    if (typeof Math[k] !== 'function' || k === 'random') continue;
    method(MathObj, k, Math[k].length, (_t, args) => Math[k](...args.map(num)));
  }
  // deterministic PRNG so a run is reproducible (mulberry32)
  let seed = 0x2545f491;
  method(MathObj, 'random', 0, () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  });
  defGlobal('Math', MathObj);

  // ---------------------------------------------------------------- JSON
  const JSONObj = new JSObject(realm, X.ObjectPrototype, 'JSON');
  value(JSONObj, Symbol.toStringTag, 'JSON');
  function jsonToValue(v) {
    if (Array.isArray(v)) return I.newArray(v.map(jsonToValue));
    if (v && typeof v === 'object') {
      const o = I.newObject();
      for (const [k, x] of Object.entries(v)) I.createDataProperty(o, k, jsonToValue(x));
      return o;
    }
    return v;
  }
  method(JSONObj, 'parse', 2, (_t, [text]) => {
    let v;
    try {
      v = JSON.parse(str(text));
    } catch (e) {
      err('SyntaxError', e.message);
    }
    return jsonToValue(v);
  });
  method(JSONObj, 'stringify', 3, function* (_t, [v, replacer, space], info) {
    const stack = [];
    let indent = '';
    if (typeof space === 'number') indent = ' '.repeat(Math.min(10, Math.max(0, Math.trunc(space))));
    else if (typeof space === 'string') indent = space.slice(0, 10);
    const allow = replacer instanceof JSArray ? replacer.arr.map((x) => String(x)) : null;
    const repFn = isCallable(replacer) ? replacer : null;
    const quote = (s) => JSON.stringify(s);
    const ser = function* (holder, key, gap) {
      let val = yield* I.get(holder, key);
      if (isObject(val) || typeof val === 'bigint') {
        const toJSON = yield* I.get(val, 'toJSON');
        if (isCallable(toJSON)) val = yield* I.call(toJSON, val, [key], cbInfo(info, 'JSON.stringify'));
      }
      if (repFn) val = yield* I.call(repFn, holder, [key, val], cbInfo(info, 'JSON.stringify'));
      if (isObject(val) && val.primitiveValue !== undefined) val = val.primitiveValue;
      if (val === null) return 'null';
      if (typeof val === 'boolean') return String(val);
      if (typeof val === 'string') return quote(val);
      if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'null';
      if (typeof val === 'bigint') err('TypeError', 'Do not know how to serialize a BigInt');
      if (!isObject(val) || isCallable(val)) return undefined;
      if (stack.includes(val)) err('TypeError', 'Converting circular structure to JSON');
      stack.push(val);
      const inner = gap + indent;
      let out;
      if (val instanceof JSArray) {
        const parts = [];
        for (let i = 0; i < val.arr.length; i++) parts.push((yield* ser(val, String(i), inner)) ?? 'null');
        out = !parts.length ? '[]' : indent ? `[\n${inner}${parts.join(`,\n${inner}`)}\n${gap}]` : `[${parts.join(',')}]`;
      } else {
        const keys = allow || ownEnumKeys(val);
        const parts = [];
        for (const k of keys) {
          const s = yield* ser(val, k, inner);
          if (s !== undefined) parts.push(`${quote(k)}:${indent ? ' ' : ''}${s}`);
        }
        out = !parts.length ? '{}' : indent ? `{\n${inner}${parts.join(`,\n${inner}`)}\n${gap}}` : `{${parts.join(',')}}`;
      }
      stack.pop();
      return out;
    };
    const wrapper = I.newObject();
    wrapper.internal = true;
    I.createDataProperty(wrapper, '', v);
    return yield* ser(wrapper, '', '');
  }, { gen: true, display: 'JSON.stringify' });
  defGlobal('JSON', JSONObj);

  // ---------------------------------------------------------------- Reflect (subset)
  const ReflectObj = new JSObject(realm, X.ObjectPrototype, 'Reflect');
  method(ReflectObj, 'ownKeys', 1, (_t, [o]) => I.newArray(o.ownKeys()));
  method(ReflectObj, 'has', 2, (_t, [o, k]) => I.hasProperty(o, I.drive(I.toPropertyKey(k))));
  method(ReflectObj, 'get', 2, function* (_t, [o, k, r]) {
    return yield* I.get(o, yield* I.toPropertyKey(k), r === undefined ? o : r);
  }, { gen: true });
  method(ReflectObj, 'set', 3, function* (_t, [o, k, v]) {
    return yield* I.set(o, yield* I.toPropertyKey(k), v);
  }, { gen: true });
  method(ReflectObj, 'getPrototypeOf', 1, (_t, [o]) => o.proto);
  method(ReflectObj, 'apply', 3, function* (_t, [f, th, args]) {
    return yield* I.call(f, th, yield* arrayLikeToList(args));
  }, { gen: true });
  method(ReflectObj, 'construct', 2, function* (_t, [F, args, nt]) {
    return yield* I.construct(F, yield* arrayLikeToList(args), nt === undefined ? F : nt);
  }, { gen: true });
  defGlobal('Reflect', ReflectObj);

  // ---------------------------------------------------------------- RegExp
  const RP = X.RegExpPrototype;
  const RegExpCtor = ctor('RegExp', 2, (_t, [p, f]) => I.makeRegExp(isObject(p) && p.regex ? p.regex.source : str(p ?? '(?:)'), f === undefined ? (isObject(p) && p.regex ? p.regex.flags : '') : str(f)), (args) => I.makeRegExp(isObject(args[0]) && args[0].regex ? args[0].regex.source : str(args[0] ?? '(?:)'), args[1] === undefined ? '' : str(args[1])), RP);
  defGlobal('RegExp', RegExpCtor);
  const withLastIndex = (t, fn) => {
    if (!t?.regex) err('TypeError', 'RegExp method called on incompatible receiver');
    t.regex.lastIndex = t.getOwn('lastIndex').value;
    const r = fn(t.regex);
    t.props.get('lastIndex').value = t.regex.lastIndex;
    t.touch();
    return r;
  };
  method(RP, 'test', 1, (t, [s]) => withLastIndex(t, (re) => re.test(str(s))));
  method(RP, 'exec', 1, (t, [s]) => withLastIndex(t, (re) => wrapResult(re.exec(str(s)))));
  method(RP, 'toString', 0, (t) => String(t.regex));
  for (const k of ['source', 'flags', 'global', 'ignoreCase', 'multiline', 'sticky', 'unicode']) getter(RP, k, (t) => t?.regex?.[k]);

  // ---------------------------------------------------------------- Map / Set / WeakMap / WeakSet
  const collection = (name, isSet, weak) => {
    const P = X[`${name}Prototype`];
    const C = ctor(name, 0, () => err('TypeError', `Constructor ${name} requires 'new'`), function* (args, nt) {
      const o = I.newObject(yield* protoFromNewTarget(nt, P), name);
      o.mapData = weak ? new WeakMap() : new Map();
      o.weak = weak;
      if (args[0] !== undefined && args[0] !== null) {
        const adder = yield* I.get(o, isSet ? 'add' : 'set');
        for (const item of yield* I.iterableToList(args[0])) {
          if (isSet) yield* I.call(adder, o, [item]);
          else {
            if (!isObject(item)) err('TypeError', `Iterator value ${preview(item, 0)} is not an entry object`);
            yield* I.call(adder, o, [yield* I.get(item, '0'), yield* I.get(item, '1')]);
          }
        }
      }
      return o;
    }, P);
    C.nativeGenConstruct = true;
    value(P, Symbol.toStringTag, name);
    const data = (t) => {
      if (!t?.mapData || t.cls !== name) err('TypeError', `Method ${name}.prototype.* called on incompatible receiver ${preview(t, 0)}`);
      return t.mapData;
    };
    const keyOk = (k) => {
      if (weak && !isObject(k)) err('TypeError', `Invalid value used ${isSet ? 'in weak set' : 'as weak map key'}`);
      return Object.is(k, -0) ? 0 : k;
    };
    if (isSet) {
      method(P, 'add', 1, (t, [v]) => {
        data(t).set(keyOk(v), v);
        if (!weak) data(t).size;
        t.touch();
        return t;
      });
    } else {
      method(P, 'set', 2, (t, [k, v]) => {
        const d = data(t);
        const key = keyOk(k);
        if (!weak && d.has(key)) d.set(key, v);
        else d.set(key, v);
        t.touch();
        return t;
      });
      method(P, 'get', 1, (t, [k]) => data(t).get(k));
    }
    method(P, 'has', 1, (t, [k]) => data(t).has(k));
    method(P, 'delete', 1, (t, [k]) => {
      const r = data(t).delete(k);
      t.touch();
      return r;
    });
    if (weak) return C;
    method(P, 'clear', 0, (t) => {
      data(t).clear();
      t.touch();
      return undefined;
    });
    getter(P, 'size', (t) => data(t).size);
    method(P, 'forEach', 1, function* (t, [cb, thisArg], info) {
      const d = data(t);
      requireCb(cb);
      for (const [k, v] of d) yield* I.call(cb, thisArg, [v, isSet ? v : k, t], cbInfo(info, `${name}.prototype.forEach`));
      return undefined;
    }, { gen: true, display: `${name}.prototype.forEach` });
    const IP = X[`${name}IteratorPrototype`];
    method(IP, 'next', 0, (t) => t.iterNext());
    value(IP, Symbol.toStringTag, `${name} Iterator`);
    const iterOf = (kind) => (t) => {
      const it = data(t).entries();
      return makeListIterator(IP, () => {
        const r = it.next();
        if (r.done) return I.iterResult(undefined, true);
        const [k, v] = r.value;
        return I.iterResult(kind === 'keys' ? k : kind === 'values' ? v : I.newArray([k, v]), false);
      });
    };
    method(P, 'keys', 0, iterOf('keys'));
    const vals = method(P, 'values', 0, iterOf('values'));
    const ents = method(P, 'entries', 0, iterOf('entries'));
    P.props.set(Symbol.iterator, { value: isSet ? vals : ents, writable: true, enumerable: false, configurable: true });
    return C;
  };
  defGlobal('Map', collection('Map', false, false));
  defGlobal('Set', collection('Set', true, false));
  defGlobal('WeakMap', collection('WeakMap', false, true));
  defGlobal('WeakSet', collection('WeakSet', true, true));

  // ---------------------------------------------------------------- WeakRef (target is NOT a strong reference)
  const WRP = new JSObject(realm, X.ObjectPrototype, 'WeakRef');
  const WeakRefCtor = ctor('WeakRef', 1, () => err('TypeError', "Constructor WeakRef requires 'new'"), function* (args, nt) {
    if (!isObject(args[0])) err('TypeError', 'WeakRef: target must be an object');
    const o = I.newObject(yield* protoFromNewTarget(nt, WRP), 'WeakRef');
    o.weakTarget = args[0];
    I.note('WeakRef', bi("A WeakRef holds its target **weakly** — it alone does not keep the object alive through GC. (The simulation never runs GC on its own, so `deref()` always returns the object; the GC demo shows the target as unreachable.)", 'WeakRef target ko **weakly** pakadta hai — sirf isi ke bharose object GC se nahi bachega. (Simulation mein GC khud nahi chalta, isliye `deref()` hamesha object deta hai; GC demo mein target unreachable dikhega.)'), 'heap');
    return o;
  }, WRP);
  WeakRefCtor.nativeGenConstruct = true;
  method(WRP, 'deref', 0, (t) => t?.weakTarget);
  value(WRP, Symbol.toStringTag, 'WeakRef');
  defGlobal('WeakRef', WeakRefCtor);

  // ---------------------------------------------------------------- Date (virtual clock)
  const DP = X.DatePrototype;
  const now = () => I.host.epochNow?.() ?? Date.now();
  const DateCtor = ctor('Date', 7, () => new Date(now()).toString(), function* (args, nt) {
    const o = I.newObject(yield* protoFromNewTarget(nt, DP), 'Date');
    if (args.length === 0) o.dateValue = now();
    else if (args.length === 1) o.dateValue = isObject(args[0]) && args[0].dateValue !== undefined ? args[0].dateValue : new Date(isObject(args[0]) ? str(args[0]) : args[0]).getTime();
    else o.dateValue = new Date(...args.map(num)).getTime();
    return o;
  }, DP);
  DateCtor.nativeGenConstruct = true;
  method(DateCtor, 'now', 0, () => Math.floor(now()));
  method(DateCtor, 'parse', 1, (_t, [s]) => Date.parse(str(s)));
  defGlobal('Date', DateCtor);
  for (const name of Object.getOwnPropertyNames(Date.prototype)) {
    if (name === 'constructor' || typeof Date.prototype[name] !== 'function') continue;
    method(DP, name, Date.prototype[name].length, (t, args) => {
      if (t?.dateValue === undefined) err('TypeError', 'this is not a Date object.');
      const d = new Date(t.dateValue);
      const r = d[name](...args.map((a) => (isObject(a) ? str(a) : a)));
      if (name.startsWith('set')) {
        t.dateValue = d.getTime();
        t.touch();
      }
      return r;
    });
  }

  // ---------------------------------------------------------------- Generators
  const GP = X.GeneratorPrototype;
  method(GP, 'next', 1, (t, [v], info) => I.generatorResume(t, 'next', v, info?.node));
  method(GP, 'return', 1, (t, [v], info) => I.generatorResume(t, 'return', v, info?.node));
  method(GP, 'throw', 1, (t, [v], info) => I.generatorResume(t, 'throw', v, info?.node));
  value(GP, Symbol.toStringTag, 'Generator');

  // ---------------------------------------------------------------- Promise (ECMAScript spec)
  installPromise(I, { method, getter, ctor, err, defGlobal, cbInfo, arrayLikeToList });

  // ---------------------------------------------------------------- console (host prints)
  const consoleObj = new JSObject(realm, X.ObjectPrototype, 'console');
  const counts = new Map();
  const timers = new Map();
  let groupDepth = 0;
  const out = (level, args, info, text) => I.host.log(level, args, info, text ?? '  '.repeat(groupDepth) + formatConsoleArgs(args));
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) method(consoleObj, level, 0, (_t, args, info) => out(level === 'debug' ? 'log' : level, args, info));
  method(consoleObj, 'dir', 0, (_t, args, info) => out('log', args.slice(0, 1), info));
  method(consoleObj, 'table', 1, (_t, [data], info) => {
    if (!isObject(data)) return out('log', [data], info);
    const rows = [];
    for (const k of ownEnumKeys(data)) {
      const v = data.getOwn(k).value;
      rows.push(`${k}\t${isObject(v) && !(v instanceof JSFunction) ? ownEnumKeys(v).map((kk) => `${kk}: ${preview(v.getOwn(kk).value, 0, true)}`).join('\t') : preview(v, 0, true)}`);
    }
    return out('log', [data], info, `(index)\tvalues\n${rows.join('\n')}`);
  });
  method(consoleObj, 'group', 0, (_t, args, info) => {
    out('log', args.length ? args : ['console.group'], info);
    groupDepth++;
  });
  method(consoleObj, 'groupEnd', 0, () => {
    groupDepth = Math.max(0, groupDepth - 1);
  });
  method(consoleObj, 'count', 0, (_t, [label = 'default'], info) => {
    const k = str(label);
    counts.set(k, (counts.get(k) || 0) + 1);
    return out('log', [], info, `${k}: ${counts.get(k)}`);
  });
  method(consoleObj, 'time', 0, (_t, [label = 'default']) => {
    timers.set(str(label), I.host.now());
  });
  method(consoleObj, 'timeEnd', 0, (_t, [label = 'default'], info) => {
    const k = str(label);
    if (!timers.has(k)) return out('warn', [], info, `Timer '${k}' does not exist`);
    const ms = I.host.now() - timers.get(k);
    timers.delete(k);
    return out('log', [], info, `${k}: ${ms.toFixed(3)} ms (virtual)`);
  });
  method(consoleObj, 'assert', 0, (_t, [cond, ...args], info) => {
    if (!I.toBoolean(cond)) out('error', args, info, `Assertion failed${args.length ? ': ' + formatConsoleArgs(args) : ''}`);
  });
  method(consoleObj, 'trace', 0, (_t, args, info) => out('log', args, info, `console.trace${args.length ? ' ' + formatConsoleArgs(args) : ''}${I.stackTrace()}`));
  method(consoleObj, 'clear', 0, (_t, _a, info) => out('sys', [], info, 'Console was cleared'));
  defGlobal('console', consoleObj);

  // structuredClone (simplified deep clone of plain data)
  defGlobal('structuredClone', I.fn('structuredClone', 1, (_t, [v]) => {
    const seen = new Map();
    const clone = (x) => {
      if (!isObject(x)) return x;
      if (isCallable(x)) err('DataCloneError' in X ? 'DataCloneError' : 'TypeError', `${preview(x, 0)} could not be cloned.`);
      if (seen.has(x)) return seen.get(x);
      if (x instanceof JSArray) {
        const a = I.newArray([]);
        seen.set(x, a);
        x.arr.forEach((e, i) => (a.arr[i] = clone(e)));
        return a;
      }
      const o = I.newObject();
      seen.set(x, o);
      for (const k of ownEnumKeys(x)) I.createDataProperty(o, k, clone(x.getOwn(k).value));
      return o;
    };
    return clone(v);
  }));

  // helpers used by the host
  I.ownEnumKeys = ownEnumKeys;
  I.jsonToValue = jsonToValue;
  I.className = className;
  I.typeOf = typeOf;
}

// ==================================================================================================== Promise
function installPromise(I, { method, getter, ctor, err, defGlobal, cbInfo }) {
  const X = I.intrinsics;
  const PP = X.PromisePrototype;

  const PromiseCtor = ctor('Promise', 1, () => err('TypeError', "Promise constructor cannot be invoked without 'new'"), function* (args, nt, info) {
    const executor = args[0];
    if (!isCallable(executor)) err('TypeError', `Promise resolver ${preview(executor, 0)} is not a function`);
    let proto = PP;
    if (nt && nt !== X.Promise) {
      const p = yield* I.get(nt, 'prototype');
      if (isObject(p)) proto = p;
    }
    const promise = new JSPromise(I.realm, proto);
    const { resolve, reject } = I.createResolvingFunctions(promise);
    I.note(`new Promise → Promise #${promise.id}`, bi(`New promise #${promise.id} created (state: **pending**). The executor function runs **right now (synchronously)** — the Promise constructor is not async!`, `Naya promise #${promise.id} bana (state: **pending**). Executor function **abhi turant (synchronously)** chalega — Promise constructor async nahi hai!`), 'micro');
    try {
      yield* I.call(executor, undefined, [resolve, reject], { node: info?.node, reason: 'executor' });
    } catch (e) {
      if (e instanceof JSThrow) I.drive(I.call(reject, undefined, [e.value]));
      else throw e;
    }
    return promise;
  }, PP);
  PromiseCtor.nativeGenConstruct = true;
  X.Promise = PromiseCtor;
  defGlobal('Promise', PromiseCtor);
  getter(PromiseCtor, Symbol.species, (t) => t);
  PP.props.set(Symbol.toStringTag, { value: 'Promise', writable: false, enumerable: false, configurable: true });

  const speciesCtor = function* (o) {
    const C = yield* I.get(o, 'constructor');
    if (C === undefined || C === X.Promise) return X.Promise;
    if (!isObject(C)) err('TypeError', 'The .constructor property is not an object');
    const S = yield* I.get(C, Symbol.species);
    if (S === undefined || S === null) return X.Promise;
    if (isCallable(S) && S.isConstructor) return S;
    err('TypeError', 'object.constructor[Symbol.species] is not a constructor');
  };

  method(PP, 'then', 2, function* (t, [onF, onR], info) {
    if (!(t instanceof JSPromise)) err('TypeError', `Method Promise.prototype.then called on incompatible receiver ${preview(t, 0)}`);
    const C = yield* speciesCtor(t);
    const cap = yield* I.newPromiseCapabilityFor(C);
    const st = t.state;
    I.performPromiseThen(t, onF, onR, cap);
    const h = isCallable(onF) ? onF : isCallable(onR) ? onR : null;
    const which = () => (isCallable(onF) && isCallable(onR) ? 'then(onFulfilled, onRejected)' : isCallable(onF) ? 'then callback' : isCallable(onR) ? 'onRejected callback' : L('then (no handler)', 'then (bina handler)'));
    const hName = h ? ` (\`${h.name || I.fnLabel(h)}\`)` : '';
    if (st === 'pending')
      I.note(
        `.then() → reaction register`,
        B(() => L(
          `Promise #${t.id} is still **pending**, so the ${which()}${hName} was stored inside the promise as a **reaction**. When it settles, the callback goes to the microtask queue. \`then\` returned the new promise #${cap.promise.id}.`,
          `Promise #${t.id} abhi **pending** hai, isliye ${which()}${hName} ko promise ke andar **reaction** ki tarah save kiya gaya. Jab ye settle hoga tab callback microtask queue mein jayega. \`then\` ne naya promise #${cap.promise.id} return kiya.`
        )),
        'micro',
        { primary: true }
      );
    else
      I.note(
        `.then() → microtask queue`,
        B(() => L(
          `Promise #${t.id} is already **${st}**, so the reaction job for the ${which()} went **straight to the microtask queue**. (The callback does not run yet — the current code / call stack must finish first.) \`then\` returned the new promise #${cap.promise.id}.`,
          `Promise #${t.id} already **${st}** hai, isliye ${which()} ka reaction job **seedha microtask queue** mein gaya. (Callback abhi nahi chalega — pehle current code / call stack khaali hoga.) \`then\` ne naya promise #${cap.promise.id} return kiya.`
        )),
        'micro',
        { primary: true }
      );
    return cap.promise;
  }, { gen: true, display: 'Promise.prototype.then' });

  method(PP, 'catch', 1, function* (t, [onR], info) {
    const then = yield* I.get(t, 'then');
    if (!isCallable(then)) err('TypeError', 'then is not a function');
    return yield* I.call(then, t, [undefined, onR], { node: info?.node, reason: 'method' });
  }, { gen: true, display: 'Promise.prototype.catch' });

  method(PP, 'finally', 1, function* (t, [onFinally], info) {
    if (!isObject(t)) err('TypeError', 'Promise.prototype.finally called on a non-object');
    const C = yield* speciesCtor(t);
    let thenFinally;
    let catchFinally;
    if (!isCallable(onFinally)) {
      thenFinally = catchFinally = onFinally;
    } else {
      thenFinally = I.fn('thenFinally', 1, function* (_t, [value]) {
        const result = yield* I.call(onFinally, undefined, [], { node: info?.node, reason: 'microtask' });
        const p = I.promiseResolve(C, result);
        const valueThunk = I.fn('', 0, () => value);
        valueThunk.internal = true;
        const then = yield* I.get(p, 'then');
        return yield* I.call(then, p, [valueThunk]);
      }, { gen: true });
      catchFinally = I.fn('catchFinally', 1, function* (_t, [reason]) {
        const result = yield* I.call(onFinally, undefined, [], { node: info?.node, reason: 'microtask' });
        const p = I.promiseResolve(C, result);
        const thrower = I.fn('', 0, () => {
          throw new JSThrow(reason);
        });
        thrower.internal = true;
        const then = yield* I.get(p, 'then');
        return yield* I.call(then, p, [thrower]);
      }, { gen: true });
      thenFinally.internal = catchFinally.internal = true;
      thenFinally.userFn = catchFinally.userFn = onFinally;
    }
    const then = yield* I.get(t, 'then');
    return yield* I.call(then, t, [thenFinally, catchFinally], { node: info?.node, reason: 'method' });
  }, { gen: true, display: 'Promise.prototype.finally' });

  method(PromiseCtor, 'resolve', 1, (C, [x]) => {
    if (!isObject(C)) err('TypeError', 'PromiseResolve called on non-object');
    const p = I.promiseResolve(C, x);
    if (p === x) I.note('Promise.resolve(promise)', bi(`\`Promise.resolve\` already got a native promise, so it returned **that same promise** (#${p.id}) — no new promise.`, `\`Promise.resolve\` ko already ek native promise mila, toh **wahi promise** (#${p.id}) return hua — koi naya promise nahi.`), 'micro');
    else {
      const ful = p.state === 'fulfilled' ? preview(p.result, 1) : null;
      I.note(`Promise.resolve → Promise #${p.id}`, bi(`New promise #${p.id} ${ful != null ? `is **fulfilled** immediately (${ful})` : 'created'}.`, `Naya promise #${p.id} ${ful != null ? `turant **fulfilled** (${ful})` : 'bana'}.`), 'micro', { low: true });
    }
    return p;
  });
  method(PromiseCtor, 'reject', 1, function* (C, [r]) {
    const cap = yield* I.newPromiseCapabilityFor(C);
    yield* I.call(cap.reject, undefined, [r]);
    return cap.promise;
  }, { gen: true });
  method(PromiseCtor, 'withResolvers', 0, function* (C) {
    const cap = yield* I.newPromiseCapabilityFor(C);
    const o = I.newObject();
    I.createDataProperty(o, 'promise', cap.promise);
    I.createDataProperty(o, 'resolve', cap.resolve);
    I.createDataProperty(o, 'reject', cap.reject);
    return o;
  }, { gen: true });

  // Promise.all / allSettled / any / race — PerformPromiseAll & friends, step by step per spec.
  const combinator = (name, perElement) =>
    method(PromiseCtor, name, 1, function* (C, [iterable], info) {
      const cap = yield* I.newPromiseCapabilityFor(C);
      let it = null;
      try {
        const promiseResolve = yield* I.get(C, 'resolve');
        if (!isCallable(promiseResolve)) err('TypeError', 'Promise resolve is not a function');
        it = yield* I.getIterator(iterable, null);
        const values = [];
        const state = { remaining: 1 };
        let index = 0;
        for (;;) {
          const r = yield* I.iterStep(it);
          if (r.done) {
            it = null;
            state.remaining--;
            if (name === 'race') return cap.promise;
            if (state.remaining === 0) {
              if (name === 'any') {
                const e = yield* I.construct(X.AggregateError, [I.newArray(values), 'All promises were rejected'], X.AggregateError);
                yield* I.call(cap.reject, undefined, [e]);
              } else yield* I.call(cap.resolve, undefined, [I.newArray(values)]);
            }
            return cap.promise;
          }
          const nextPromise = yield* I.call(promiseResolve, C, [r.value]);
          let onF;
          let onR;
          if (name === 'race') {
            onF = cap.resolve;
            onR = cap.reject;
          } else {
            values.push(undefined);
            [onF, onR] = perElement(index, values, cap, state);
            state.remaining++;
          }
          const then = yield* I.get(nextPromise, 'then');
          yield* I.call(then, nextPromise, [onF, onR]);
          index++;
        }
      } catch (e) {
        if (!(e instanceof JSThrow)) throw e;
        if (it) yield* I.iterClose(it, true);
        yield* I.call(cap.reject, undefined, [e.value]);
        return cap.promise;
      }
    }, { gen: true, display: `Promise.${name}` });

  const elementFn = (name, fn) => {
    const f = I.fn('', 1, fn);
    f.internal = true;
    f.displayName = name;
    return f;
  };
  combinator('all', (index, values, cap, state) => {
    let called = false;
    const onF = elementFn('Promise.all resolve element', (_t, [x]) => {
      if (called) return undefined;
      called = true;
      values[index] = x;
      if (--state.remaining === 0) I.drive(I.call(cap.resolve, undefined, [I.newArray(values)]));
      return undefined;
    });
    return [onF, cap.reject];
  });
  combinator('allSettled', (index, values, cap, state) => {
    let called = false;
    const settle = (status) => elementFn(`Promise.allSettled ${status} element`, (_t, [x]) => {
      if (called) return undefined;
      called = true;
      const o = I.newObject();
      I.createDataProperty(o, 'status', status);
      I.createDataProperty(o, status === 'fulfilled' ? 'value' : 'reason', x);
      values[index] = o;
      if (--state.remaining === 0) I.drive(I.call(cap.resolve, undefined, [I.newArray(values)]));
      return undefined;
    });
    return [settle('fulfilled'), settle('rejected')];
  });
  combinator('any', (index, errors, cap, state) => {
    let called = false;
    const onR = elementFn('Promise.any reject element', (_t, [x]) => {
      if (called) return undefined;
      called = true;
      errors[index] = x;
      if (--state.remaining === 0) {
        const e = I.drive(I.construct(X.AggregateError, [I.newArray(errors), 'All promises were rejected'], X.AggregateError));
        I.drive(I.call(cap.reject, undefined, [e]));
      }
      return undefined;
    });
    return [cap.resolve, onR];
  });
  combinator('race', () => []);
}
