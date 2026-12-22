'use strict';
// Worker threads inherit the parent's execArgv (--require …). We only trace/capture the MAIN thread:
// a second copy inside a worker would write interleaved events with colliding async ids.
if (!require('worker_threads').isMainThread) {
  module.exports = null;
  return;
}
// Runtime Lab — event-loop tracer. Preloaded into the child with `--require tracer.cjs`.
//
// Uses async_hooks to observe every async resource the program creates and every callback the
// event loop runs:
//   init(id, type, triggerId)  → "something was scheduled" (+ the user's call site from the stack)
//   before(id) / after(id)     → "the loop is running this resource's callback now"
//   promiseResolve(id)         → a promise settled (its .then reactions become runnable)
//   destroy(id)                → resource gone (e.g. clearTimeout before it ran)
// plus: console output (capture.cjs), EventEmitter.emit for user listeners, handle.close() requests,
// main-module start/end, uncaught errors, exit. Everything is buffered + written synchronously by rec.cjs.
//
// The tracer itself never creates async resources (no timers, no promises, no streams).
const ah = require('async_hooks');
const EventEmitter = require('events');
const Module = require('module');
const cap = require('./capture.cjs');

const { rec } = cap;

// Resource types that are libuv HANDLES (long-lived; have a close() → close-callbacks phase).
const HANDLE_TYPES = new Set(['TCPWRAP', 'TCPSERVERWRAP', 'PIPEWRAP', 'PIPESERVERWRAP', 'UDPWRAP', 'TTYWRAP', 'PROCESSWRAP', 'FSEVENTWRAP', 'SIGNALWRAP', 'STATWATCHER']);
// Types whose JS callback we can read from the resource object (to find its source line).
const CB_PROP = { Timeout: '_onTimeout', Immediate: '_onImmediate', TickObject: 'callback', Microtask: 'callback' };

const userish = new Set(); // async ids created by user code or caused by user resources
const keep = new Map(); // id → resource object (only for CB_PROP types created by user code)
let depth = 0;

function isHookFrame(c) {
  const f = c.getFileName && c.getFileName();
  return !!f && (f.startsWith('node:internal/async_hooks') || f.startsWith('node:internal/promise_hooks'));
}
function isMachineryFrame(c) {
  const f = c.getFileName && c.getFileName();
  return !f || f === '<anonymous>' || isHookFrame(c);
}

function init(id, type, trig, resource) {
  try {
    const x = ah.executionAsyncId();
    const s = cap.siteInfo(init);
    const ev = { e: 'init', id, type, trig, x, t: rec.now() };
    if (s.u) {
      ev.u = 1;
      ev.f = s.f;
      ev.l = s.l;
      ev.c = s.c;
      if (s.fn) ev.fn = s.fn;
      if (s.api && !isHookFrame(s.cs[s.userIdx - 1])) ev.api = s.api;
      if (type === 'PROMISE') {
        // "direct" = created by the user's own promise syntax (.then / await / new Promise / async fn),
        // not by Node's internal JS that happens to run below user code.
        let direct = true;
        for (let i = 0; i < s.userIdx; i++) if (!isMachineryFrame(s.cs[i])) direct = false;
        ev.pd = direct ? 1 : 0;
      }
      userish.add(id);
    } else if (userish.has(trig) || userish.has(x)) {
      ev.u = 2;
      userish.add(id);
    } else {
      ev.u = 0;
    }
    if (type === 'Timeout' && resource) {
      ev.ms = resource._idleTimeout;
      ev.rep = resource._repeat != null ? 1 : 0;
    }
    if (ev.u && CB_PROP[type]) keep.set(id, { res: resource, type });
    if (ev.u && HANDLE_TYPES.has(type)) wrapClose(id, resource);
    rec.emit(ev);
  } catch {
    /* a throwing async hook would kill the process — never let that happen */
  }
}

function before(id) {
  try {
    depth++;
    const ev = { e: 'b', id, t: rec.now() };
    const k = keep.get(id);
    if (k) {
      const loc = cap.locateFn(k.res && k.res[CB_PROP[k.type]]);
      if (loc) {
        ev.cf = loc.f;
        ev.cl = loc.l;
        ev.ce = loc.end;
      }
      if (!(k.type === 'Timeout' && k.res._repeat)) keep.delete(id);
    }
    if (depth > 1) ev.n = depth - 1;
    rec.emit(ev);
  } catch {}
}

function after(id) {
  try {
    depth = Math.max(0, depth - 1);
    rec.emit({ e: 'a', id, t: rec.now() });
    if (depth === 0) rec.flush();
  } catch {}
}

function promiseResolve(id) {
  try {
    if (userish.has(id)) rec.emit({ e: 'r', id, t: rec.now() });
  } catch {}
}

function destroy(id) {
  try {
    keep.delete(id);
    if (userish.has(id)) rec.emit({ e: 'd', id, t: rec.now() });
  } catch {}
}

function wrapClose(id, handle) {
  try {
    const orig = handle && handle.close;
    if (typeof orig !== 'function') return;
    handle.close = function close(...args) {
      try {
        const ev = { e: 'hclose', id, t: rec.now(), cb: typeof args[0] === 'function' ? 1 : 0 };
        const s = cap.siteInfo(close);
        if (s.u) {
          ev.f = s.f;
          ev.l = s.l;
          if (s.api) ev.api = s.api;
        }
        rec.emit(ev);
      } catch {}
      return orig.apply(this, args);
    };
  } catch {}
}

/* ------------------------------------------------------------------ EventEmitter: user listeners */
const origEmit = EventEmitter.prototype.emit;
EventEmitter.prototype.emit = function emit(type) {
  try {
    if (typeof type === 'string' && type !== 'newListener' && type !== 'removeListener') {
      const evs = this._events;
      const l = evs && evs[type];
      if (l) {
        const list = typeof l === 'function' ? [l] : Array.isArray(l) ? l : [];
        let ls = null;
        let f = null;
        for (const fn of list) {
          const loc = cap.locateFn(fn.listener || fn);
          if (loc) {
            (ls || (ls = [])).push(loc.l);
            f = f || loc.f;
          }
        }
        if (ls) {
          const ctor = (this.constructor && this.constructor.name) || 'EventEmitter';
          rec.emit({ e: 'emit', name: type, ctor: this === process ? 'process' : ctor, ls, f, t: rec.now(), x: ah.executionAsyncId() });
        }
      }
    }
  } catch {}
  return origEmit.apply(this, arguments);
};

/* ------------------------------------------------------------------ user module start / end */
const origCompile = Module.prototype._compile;
Module.prototype._compile = function _compile(content, filename) {
  const rel = cap.userRel(filename);
  if (!rel) return origCompile.apply(this, arguments);
  const main = this.id === '.' || require.main === this ? 1 : 0;
  rec.emit({ e: 'mod', f: rel, main, t: rec.now() });
  let ok = 0;
  try {
    const r = origCompile.apply(this, arguments);
    ok = 1;
    return r;
  } finally {
    rec.emit({ e: 'modEnd', f: rel, main, ok, t: rec.now() });
    if (main) rec.flush();
  }
};

/* ------------------------------------------------------------------ safety: stop runaway programs */
rec.onCap = () => {
  if (!rec.STOP_ON_CAP) return;
  // Infinite nextTick / promise recursion would otherwise spin until the timeout.
  process.exitCode = 99;
  process.reallyExit ? process.reallyExit(99) : process.exit(99);
};

cap.errorHook = () => rec.flush();

ah.createHook({ init, before, after, promiseResolve, destroy }).enable();
rec.emit({ e: 'hooks', t: rec.now() });
