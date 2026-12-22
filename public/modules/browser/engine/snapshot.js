// Runtime Lab — Browser engine: immutable memory snapshots (stack, environments, heap).
// Records are cached per (object|env, version) and frozen, so consecutive steps share them.
import { JSObject, JSArray, JSFunction, JSPromise, PrivateName, isAccessor } from './values.js';
import { preview, className, fnSignature, domPreview } from './format.js';

const freeze = Object.freeze;

/** serialized value: {t, v?, id?} */
export function ser(v) {
  if (v === undefined) return U;
  if (v === null) return N;
  switch (typeof v) {
    case 'number': return freeze({ t: 'num', v: Object.is(v, -0) ? '-0' : String(v) });
    case 'string': return freeze({ t: 'str', v: v.length > 200 ? v.slice(0, 200) + '…' : v });
    case 'boolean': return v ? T : F;
    case 'bigint': return freeze({ t: 'big', v: `${v}n` });
    case 'symbol': return freeze({ t: 'sym', v: v.toString() });
  }
  if (v instanceof JSObject) {
    if (v.builtin) return freeze({ t: 'native', v: nativeLabel(v) });
    return freeze({ t: 'ref', id: v.id, v: shortLabel(v) });
  }
  return freeze({ t: 'str', v: String(v) });
}
const U = freeze({ t: 'undef', v: 'undefined' });
const N = freeze({ t: 'null', v: 'null' });
const T = freeze({ t: 'bool', v: 'true' });
const F = freeze({ t: 'bool', v: 'false' });
export const TDZ = freeze({ t: 'tdz', v: '<uninitialized>' });

function nativeLabel(o) {
  if (o instanceof JSFunction) return `ƒ ${o.displayName || o.name || ''}() [native]`;
  if (o.cls === 'Window') return 'Window (global object)';
  if (o.domNode) return domPreview(o.domNode);
  const ctorD = o.getOwn('constructor');
  if (ctorD && !isAccessor(ctorD) && ctorD.value instanceof JSFunction) return `${ctorD.value.name}.prototype`;
  return o.cls || 'Object';
}

export function kindOf(o) {
  if (o instanceof JSFunction) return 'function';
  if (o instanceof JSArray) return 'array';
  if (o instanceof JSPromise) return 'promise';
  if (o.errorData) return 'error';
  if (o.mapData) return o.cls === 'Set' || o.cls === 'WeakSet' ? 'set' : 'map';
  if (o.domNode) return 'dom';
  if (o.genState) return 'generator';
  if (o.dateValue !== undefined) return 'date';
  if (o.regex) return 'regexp';
  if (o.cls === 'Arguments') return 'arguments';
  if (o.cls === 'Window') return 'window';
  return 'object';
}

export function shortLabel(o) {
  if (o instanceof JSFunction) {
    if (o.isClass) return `class ${o.name}`;
    if (o.bound) return `ƒ ${o.name}`;
    if (o.resolverFor) return `ƒ ${o.resolverKind} (Promise#${o.resolverFor.id})`;
    return o.isArrow ? `${o.name ? o.name + ' ' : ''}() => {…}` : `ƒ ${o.name || '(anonymous)'}`;
  }
  if (o instanceof JSArray) return `Array(${o.arr.length})`;
  if (o instanceof JSPromise) return `Promise {<${o.state}>}`;
  if (o.domNode) return domPreview(o.domNode);
  if (o.mapData || o.errorData || o.regex || o.dateValue !== undefined || o.genState) return preview(o, 0);
  const keys = [];
  for (const [k, d] of o.props) {
    if (typeof k !== 'string' || !d.enumerable) continue;
    keys.push(k);
    if (keys.length > 3) break;
  }
  const cn = className(o);
  const body = `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}`;
  return cn === 'Object' ? body : `${cn} ${body}`;
}

export class Snapshotter {
  constructor(I, host) {
    this.I = I;
    this.host = host;
    this.objCache = new Map();
    this.envCache = new Map();
    this.last = null;
    this.lastKey = '';
  }

  objRec(o) {
    const c = this.objCache.get(o.id);
    if (c && c.ver === o.ver && c.state === (o.state ?? '') && !o.lazyProto && !o.domNode) return c.rec;
    const rec = this.buildObj(o);
    this.objCache.set(o.id, { ver: o.ver, state: o.state ?? '', rec });
    return rec;
  }

  buildObj(o) {
    const kind = kindOf(o);
    const props = [];
    const refs = [];
    const envRefs = [];
    const addRef = (v) => {
      if (v instanceof JSObject && !v.builtin) refs.push(v.id);
    };
    const showNonEnum = o.isClassProto || o.ownerFn || (o instanceof JSFunction && o.isClass);
    if (kind === 'array') {
      const a = o.arr;
      for (let i = 0; i < a.length && i < 200; i++) {
        if (!(i in a)) {
          props.push(freeze([String(i), freeze({ t: 'hole', v: 'empty' })]));
          continue;
        }
        props.push(freeze([String(i), ser(a[i])]));
        addRef(a[i]);
      }
    }
    if (kind !== 'dom') {
      for (const [k, d] of o.props) {
        if (typeof k === 'symbol') continue;
        if (kind === 'function' && (k === 'length' || k === 'name')) continue;
        if (!d.enumerable && !showNonEnum && !(o.errorData && (k === 'message'))) {
          if (!(kind === 'function' && k === 'prototype' && d.value instanceof JSObject && !d.value.builtin)) continue;
        }
        const key = typeof k === 'string' ? k : String(k);
        if (isAccessor(d)) {
          props.push(freeze([key, freeze({ t: 'acc', v: `${d.get ? 'get' : ''}${d.get && d.set ? '/' : ''}${d.set ? 'set' : ''} (...)` }), d.enumerable ? '' : 'ne']));
          if (d.get) addRef(d.get);
          if (d.set) addRef(d.set);
        } else {
          props.push(freeze([key, ser(d.value), d.enumerable ? '' : 'ne']));
          addRef(d.value);
        }
      }
      if (o.privates) {
        for (const [k, slot] of o.privates) {
          if (slot.method) continue;
          props.push(freeze([k.desc, ser(slot.value), 'private']));
          addRef(slot.value);
        }
      }
    }
    if (o.weakTarget) props.push(freeze(['[[WeakRefTarget]] (weak)', ser(o.weakTarget), 'weak'])); // not added to refs: weak!
    const rec = { id: o.id, kind, cls: className(o), label: shortLabel(o), props: freeze(props), internal: !!o.internal };
    if (o.proto && !o.proto.builtin) {
      rec.proto = ser(o.proto);
      addRef(o.proto);
    } else if (o.proto) rec.proto = ser(o.proto);
    if (!o.extensible) rec.frozen = o.frozenLevel || 'non-extensible';
    if (o instanceof JSFunction) {
      const n = o.node;
      let fenv = o.env;
      while (fenv && fenv.funcNameScope) fenv = fenv.outer; // hide the spec's named-fn-expression scope
      rec.fn = freeze({
        name: o.name,
        sig: fnSignature(o),
        line: n?.loc?.start.line ?? null,
        endLine: n?.loc?.end.line ?? null,
        envId: fenv ? fenv.id : null,
        envName: fenv ? fenv.name : null,
        arrow: !!o.isArrow,
        async: !!o.isAsync,
        gen: !!o.isGenerator,
        cls: !!o.isClass,
        kind: o.kind || '',
        bound: o.bound ? freeze({ target: ser(o.bound.target), thisArg: ser(o.bound.thisArg), args: freeze(o.bound.args.map(ser)) }) : null,
        resolver: o.resolverFor ? `${o.resolverKind} for Promise#${o.resolverFor.id}` : null,
        native: !!o.native,
        src: n && n.start != null ? this.I.source.slice(n.start, Math.min(n.end, n.start + 240)) : '',
      });
      if (o.env && o.env.kind !== 'global') envRefs.push(o.env.id);
      if (o.bound) {
        addRef(o.bound.target);
        addRef(o.bound.thisArg);
        o.bound.args.forEach(addRef);
      }
      if (o.resolverFor) addRef(o.resolverFor);
      if (o.userFn) addRef(o.userFn);
    }
    if (o instanceof JSPromise) {
      const reactions = o.fulfillReactions.map((r, i) => {
        const fr = o.rejectReactions[i];
        const hf = r.handler;
        const hr = fr?.handler;
        if (hf && !hf.cont) addRef(hf);
        if (hr && !hr.cont) addRef(hr);
        if (r.capability?.promise) addRef(r.capability.promise);
        if (hf?.cont && hf.frame) for (let e = hf.frame.env; e && e.kind !== 'global'; e = e.outer) envRefs.push(e.id);
        return freeze({
          onFulfilled: hf ? (hf.cont ? hf.label : shortLabel(hf)) : null,
          onRejected: hr ? (hr.cont ? hr.label : shortLabel(hr)) : null,
          fid: hf && !hf.cont ? hf.id : null,
          rid: hr && !hr.cont ? hr.id : null,
          derived: r.capability?.promise ? r.capability.promise.id : null,
        });
      });
      rec.promise = freeze({ state: o.state, result: ser(o.result), handled: o.isHandled, reactions: freeze(reactions) });
      addRef(o.result);
    }
    if (o.mapData && !o.weak) {
      const entries = [];
      for (const [k, v] of o.mapData) {
        if (entries.length >= 100) break;
        entries.push(freeze([ser(k), ser(v)]));
        addRef(k);
        addRef(v);
      }
      rec.entries = freeze(entries);
      rec.size = o.mapData.size;
    }
    if (o.errorData) rec.error = preview(o, 1, true);

    if (o.domNode) rec.dom = domPreview(o.domNode);
    if (o.genState) {
      rec.gen = o.genState.state;
      for (let e = o.genState.frame.env; e && e.kind !== 'global'; e = e.outer) envRefs.push(e.id);
    }
    if (o.dateValue !== undefined) rec.date = new Date(o.dateValue).toISOString();
    rec.refs = freeze([...new Set(refs)]);
    rec.envRefs = freeze([...new Set(envRefs)]);
    return freeze(rec);
  }

  envRec(e) {
    const I = this.I;
    const gv = e.kind === 'global' ? `${I.globalObj.ver}` : '';
    const c = this.envCache.get(e.id);
    if (c && c.ver === e.ver && c.gv === gv) return c.rec;
    const vars = [];
    const refs = [];
    const add = (name, kind, init, value) => {
      vars.push(freeze([name, freeze({ k: kind, v: init ? ser(value) : TDZ })]));
      if (init && value instanceof JSObject && !value.builtin) refs.push(value.id);
    };
    if (e.kind === 'global') {
      for (const n of [...e.varNames, ...e.implicitNames]) {
        const d = I.globalObj.getOwn(n);
        if (!d) continue;
        add(n, e.implicitNames.has(n) ? 'implicit' : d.value instanceof JSFunction && d.value.node?.type === 'FunctionDeclaration' ? 'function' : 'var', true, isAccessor(d) ? undefined : d.value);
      }
      for (const [n, b] of e.vars) add(n, b.kind, b.init, b.value);
    } else {
      for (const [n, b] of e.vars) add(n, b.kind, b.init, b.value);
    }
    const rec = {
      id: e.id,
      kind: e.kind,
      name: e.name,
      outer: e.outer ? e.outer.id : null,
      vars: freeze(vars),
      iteration: e.iteration ?? null,
      nameScope: !!e.funcNameScope,
    };
    if (e.hasThis && e.kind === 'function') {
      rec.thisV = e.thisInit ? ser(e.thisValue) : TDZ;
      if (e.thisInit && e.thisValue instanceof JSObject && !e.thisValue.builtin) refs.push(e.thisValue.id);
    }
    rec.refs = freeze(refs);
    if (e.fn) rec.fnId = e.fn.builtin ? null : e.fn.id;
    const frozen = freeze(rec);
    this.envCache.set(e.id, { ver: e.ver, gv, rec: frozen });
    return frozen;
  }

  /**
   * Build the memory part of a snapshot.
   * hostRoots: { objects: JSObject[], envs: Env[] } extra roots (queued callbacks, timers, listeners …)
   */
  take(hostRoots, key) {
    if (key && key === this.lastKey && this.last) return this.last;
    const I = this.I;
    const envs = new Map();
    const reach = new Set();
    const objQueue = [];
    const envQueue = [];
    const pushObj = (o) => {
      if (o instanceof JSObject && !o.builtin && !reach.has(o.id)) {
        reach.add(o.id);
        objQueue.push(o);
      }
    };
    const pushEnv = (e) => {
      if (e && !envs.has(e.id)) {
        envs.set(e.id, null);
        envQueue.push(e);
      }
    };
    // roots
    pushEnv(I.globalEnv);
    for (const f of I.stack) {
      pushEnv(f.env);
      pushEnv(f.varEnv);
    }
    for (const f of I.suspended) pushEnv(f.env);
    for (const o of hostRoots.objects) pushObj(o);
    for (const e of hostRoots.envs) pushEnv(e);
    const envObjById = new Map();
    while (objQueue.length || envQueue.length) {
      while (envQueue.length) {
        const e = envQueue.pop();
        envObjById.set(e.id, e);
        const rec = this.envRec(e);
        envs.set(e.id, rec);
        if (e.outer) pushEnv(e.outer);
        for (const id of rec.refs) pushObj(I.realm.heap.get(id));
        if (e.fn && !e.fn.builtin) pushObj(e.fn);
      }
      while (objQueue.length) {
        const o = objQueue.pop();
        const rec = this.objRec(o);
        for (const id of rec.refs) pushObj(I.realm.heap.get(id));
        if (o instanceof JSFunction && o.env) pushEnv(o.env);
        if (o.genState) pushEnv(o.genState.frame.env);
        if (o instanceof JSPromise) {
          for (const r of o.fulfillReactions) if (r.handler?.cont && r.handler.frame) pushEnv(r.handler.frame.env);
        }
      }
    }
    // heap = every tracked object still alive (reachable or garbage-not-yet-collected)
    const heap = [];
    for (const [id, o] of I.realm.heap) {
      const r = reach.has(id);
      if (o.internal && !r) continue;
      if (o.internal && o.iterResult) continue;
      heap.push(r ? this.objRec(o) : freeze({ ...this.objRec(o), garbage: true }));
    }
    const out = freeze({
      envs: freeze(Object.fromEntries(envs)),
      heap: freeze(heap),
    });
    this.last = out;
    this.lastKey = key;
    return out;
  }
}

/** Mark & sweep over a snapshot (used by the GC demo). Returns {marked:Set<id>, envMarked:Set<id>, order:[{type,id}]} */
export function markFromRoots(step) {
  const heapById = new Map(step.heap.map((o) => [o.id, o]));
  const marked = new Set();
  const envMarked = new Set();
  const order = [];
  const qO = [];
  const qE = [];
  const visitV = (v) => {
    if (v && v.t === 'ref' && !marked.has(v.id) && heapById.has(v.id)) {
      marked.add(v.id);
      qO.push(v.id);
      order.push({ type: 'obj', id: v.id });
    }
  };
  const visitE = (id) => {
    if (id != null && !envMarked.has(id) && step.envs[id]) {
      envMarked.add(id);
      qE.push(id);
      order.push({ type: 'env', id });
    }
  };
  for (const r of step.roots || []) {
    if (r.type === 'env') visitE(r.id);
    else visitV({ t: 'ref', id: r.id });
  }
  while (qO.length || qE.length) {
    while (qE.length) {
      const e = step.envs[qE.pop()];
      if (!e) continue;
      for (const [, b] of e.vars) visitV(b.v);
      if (e.thisV) visitV(e.thisV);
      visitE(e.outer);
    }
    while (qO.length) {
      const o = heapById.get(qO.pop());
      if (!o) continue;
      for (const id of o.refs) visitV({ t: 'ref', id });
      for (const id of o.envRefs || []) visitE(id);
      if (o.fn?.envId != null) visitE(o.fn.envId);
    }
  }
  return { marked, envMarked, order };
}
