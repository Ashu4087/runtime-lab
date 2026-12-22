'use strict';
// Runtime Lab — streams instrumentation (preloaded with --require into the child).
//
// The user's code (main.js) creates REAL node:stream objects. We observe them by wrapping a few
// prototype methods (no behaviour change, no async resources created by us except one unref'd sampler):
//   Readable.prototype.push   → {e:'push'} before + {e:'ret',k:'push'} after (return value = "buffer still below highWaterMark?")
//   Readable.prototype.read   → lazily wraps the instance's _read  → {e:'read'} (stream asked the producer for more)
//   Writable/Duplex .write    → {e:'write'} before + {e:'ret',k:'write'} after (false = backpressure signal)
//   instance._write           → {e:'wstart'} / {e:'wdone'} (consumer started / finished one chunk)
//   stream.emit               → drain / pause / resume / data / end / finish / close / error / pipe / unpipe
//   sampler (setInterval, unref) → buffered lengths of every known stream + process.memoryUsage()
// Chunk objects get stable ids (WeakMap) so the UI can follow one chunk from push → write → consume.
const cap = require('../capture.cjs');
const { rec } = cap;
const stream = require('stream');
const { Readable, Writable, Duplex, Transform } = stream;

let P = {};
try {
  P = JSON.parse(process.env.RTLAB_PARAMS || '{}') || {};
} catch {}

const info = new WeakMap(); // stream → {id, name}
const known = []; // strong refs (tiny programs)
let nextId = 1;
const chunkIds = new WeakMap();
let nextChunk = 1;

function kindOf(s) {
  if (s instanceof Transform) return 'transform';
  if (s instanceof Duplex) return 'duplex';
  if (s instanceof Readable) return 'readable';
  if (s instanceof Writable) return 'writable';
  return 'stream';
}

function site() {
  const s = cap.siteInfo(site);
  return s.u ? { f: s.f, l: s.l } : null;
}

function sid(s, userSite) {
  let i = info.get(s);
  if (!i) {
    i = { id: nextId++, name: null, user: false };
    info.set(s, i);
    known.push(s);
    let ctor = 'Stream';
    try {
      ctor = (s.constructor && s.constructor.name) || 'Stream';
    } catch {}
    rec.emit({
      e: 'stream',
      s: i.id,
      kind: kindOf(s),
      ctor,
      rhwm: safe(() => s.readableHighWaterMark),
      whwm: safe(() => s.writableHighWaterMark),
      robj: safe(() => s.readableObjectMode) ? 1 : 0,
      wobj: safe(() => s.writableObjectMode) ? 1 : 0,
      t: rec.now(),
    });
  }
  if (userSite && !i.user) {
    i.user = true;
    rec.emit({ e: 'user', s: i.id, f: userSite.f, l: userSite.l });
  }
  return i.id;
}

function safe(fn) {
  try {
    const v = fn();
    return v == null ? null : v;
  } catch {
    return null;
  }
}

function sizeOf(chunk) {
  if (chunk == null) return 0;
  if (typeof chunk === 'string') return Buffer.byteLength(chunk);
  if (typeof chunk.byteLength === 'number') return chunk.byteLength;
  if (typeof chunk.length === 'number') return chunk.length;
  return 1;
}

function cid(chunk) {
  if (chunk == null || (typeof chunk !== 'object' && typeof chunk !== 'function')) return null;
  let id = chunkIds.get(chunk);
  if (!id) {
    id = nextChunk++;
    chunkIds.set(chunk, id);
  }
  return id;
}

/* ------------------------------------------------------------------ Readable.push / read */
const origPush = Readable.prototype.push;
Readable.prototype.push = function push(chunk, encoding) {
  const st = site();
  const id = sid(this, st);
  hookRead(this);
  const ev = { e: 'push', s: id, size: sizeOf(chunk), eof: chunk === null ? 1 : 0, rl: safe(() => this.readableLength), t: rec.now() };
  const c = cid(chunk);
  if (c) ev.c = c;
  if (st) {
    ev.f = st.f;
    ev.l = st.l;
  }
  rec.emit(ev);
  const ret = origPush.apply(this, arguments);
  rec.emit({ e: 'ret', k: 'push', s: id, ret: !!ret, rl: safe(() => this.readableLength), t: rec.now() });
  return ret;
};

const hookedR = new WeakSet();
function hookRead(s) {
  if (hookedR.has(s)) return;
  hookedR.add(s);
  const orig = s._read;
  if (typeof orig !== 'function') return;
  const loc = cap.locateFn(orig);
  if (loc) rec.emit({ e: 'fn', k: 'read', s: sid(s), f: loc.f, l: loc.l, end: loc.end });
  try {
    s._read = function _read(n) {
      rec.emit({ e: 'read', s: sid(this), n, rl: safe(() => this.readableLength), t: rec.now() });
      return orig.apply(this, arguments);
    };
  } catch {}
}
const origRead = Readable.prototype.read;
Readable.prototype.read = function read() {
  if (!hookedR.has(this)) hookRead(this);
  return origRead.apply(this, arguments);
};

/* ------------------------------------------------------------------ Writable.write / _write */
const hookedW = new WeakSet();
function hookWrite(s) {
  if (hookedW.has(s)) return;
  hookedW.add(s);
  const orig = s._write;
  if (typeof orig !== 'function') return;
  const loc = cap.locateFn(orig);
  if (loc) rec.emit({ e: 'fn', k: 'write', s: sid(s), f: loc.f, l: loc.l, end: loc.end });
  let seq = 0;
  try {
    s._write = function _write(chunk, enc, cb) {
      const id = sid(this);
      const n = ++seq;
      const c = cid(chunk);
      const ev = { e: 'wstart', s: id, n, size: sizeOf(chunk), wl: safe(() => this.writableLength), t: rec.now() };
      if (c) ev.c = c;
      rec.emit(ev);
      let called = false;
      const self = this;
      return orig.call(this, chunk, enc, function onDone(err) {
        if (!called) {
          called = true;
          const d = { e: 'wdone', s: id, n, wl: safe(() => self.writableLength), t: rec.now() };
          if (c) d.c = c;
          if (err) d.err = String((err && err.message) || err).slice(0, 300);
          rec.emit(d);
        }
        return cb.apply(this, arguments);
      });
    };
  } catch {}
}

function wrapWrite(proto) {
  const orig = proto.write;
  if (typeof orig !== 'function' || orig.__rtlab) return;
  const w = function write(chunk) {
    const st = site();
    const id = sid(this, st);
    hookWrite(this);
    const ev = { e: 'write', s: id, size: sizeOf(chunk), wl: safe(() => this.writableLength), t: rec.now() };
    const c = cid(chunk);
    if (c) ev.c = c;
    if (st) {
      ev.f = st.f;
      ev.l = st.l;
    }
    rec.emit(ev);
    const ret = orig.apply(this, arguments);
    rec.emit({ e: 'ret', k: 'write', s: id, ret: !!ret, wl: safe(() => this.writableLength), t: rec.now() });
    return ret;
  };
  w.__rtlab = true;
  proto.write = w;
}
wrapWrite(Writable.prototype);
wrapWrite(Duplex.prototype); // Duplex copied Writable's methods at load time

function wrapEnd(proto) {
  const orig = proto.end;
  if (typeof orig !== 'function' || orig.__rtlab) return;
  const w = function end() {
    const st = site();
    const ev = { e: 'endcall', s: sid(this, st), wl: safe(() => this.writableLength), t: rec.now() };
    if (st) {
      ev.f = st.f;
      ev.l = st.l;
    }
    rec.emit(ev);
    return orig.apply(this, arguments);
  };
  w.__rtlab = true;
  proto.end = w;
}
wrapEnd(Writable.prototype);
wrapEnd(Duplex.prototype);

/* ------------------------------------------------------------------ events */
const EVENTS = new Set(['drain', 'pause', 'resume', 'data', 'end', 'finish', 'close', 'error', 'pipe', 'unpipe']);
const EE = require('events');
function wrapEmit(proto) {
  const base = Object.prototype.hasOwnProperty.call(proto, 'emit') ? proto.emit : null;
  const w = function emit(name) {
    if (typeof name === 'string' && EVENTS.has(name)) {
      try {
        const needSite = name === 'pause' || name === 'resume' || name === 'pipe' || name === 'unpipe';
        const st = needSite ? site() : null;
        const ev = { e: 'ev', name, s: sid(this, st), t: rec.now(), wl: safe(() => this.writableLength), rl: safe(() => this.readableLength) };
        if (name === 'data') {
          ev.size = sizeOf(arguments[1]);
          const c = cid(arguments[1]);
          if (c) ev.c = c;
        }
        if (name === 'pipe' || name === 'unpipe') ev.src = sid(arguments[1]);
        if (name === 'error') ev.msg = String((arguments[1] && arguments[1].message) || arguments[1]).slice(0, 300);
        if (st) {
          ev.f = st.f;
          ev.l = st.l;
        }
        rec.emit(ev);
      } catch {}
    }
    return (base || EE.prototype.emit).apply(this, arguments);
  };
  proto.emit = w;
}
wrapEmit(Readable.prototype);
wrapEmit(Writable.prototype);

/* ------------------------------------------------------------------ sampler */
const sampleMs = Math.max(2, Math.min(100, Number(P.sampleMs) || 5));
let samples = 0;
function sample() {
  try {
    const st = [];
    for (const s of known) {
      const i = info.get(s);
      st.push([i.id, safe(() => s.writableLength), safe(() => s.readableLength), safe(() => (s.readableFlowing === true ? 1 : s.readableFlowing === false ? 0 : null))]);
    }
    const m = process.memoryUsage();
    rec.emit({ e: 'sample', t: rec.now(), st, rss: m.rss, heap: m.heapUsed, ab: m.arrayBuffers, ext: m.external });
    if (++samples % 10 === 0) rec.flush(); // partial trace survives a timeout kill
  } catch {}
}
const iv = setInterval(sample, sampleMs);
iv.unref();
sample();
cap.exitHook = sample;

/* ------------------------------------------------------------------ LAB global for user code */
globalThis.LAB = Object.freeze({
  ...P.params,
  /** Give a stream a friendly name in the visualizer. Returns the stream. */
  name(s, label) {
    const id = sid(s, site());
    const i = info.get(s);
    if (i) i.name = String(label).slice(0, 40);
    rec.emit({ e: 'name', s: id, name: String(label).slice(0, 40) });
    return s;
  },
});
