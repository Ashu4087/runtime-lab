'use strict';
// Runtime Lab — worker_threads experiments (entry script; capture.cjs is preloaded for console/errors).
//   RTLAB_PARAMS = { exp: 'block' | 'message' | 'atomics', ... }
//
// Clocks: main + workers both use performance.timeOrigin + performance.now() (absolute ms) and we convert
// worker times to the recorder's clock with one offset measured at start — good to well under 0.1 ms.
const path = require('path');
const { Worker } = require('worker_threads');
const { performance, monitorEventLoopDelay } = require('perf_hooks');
const cap = require('../capture.cjs');
const { rec } = cap;

let P = {};
try {
  P = JSON.parse(process.env.RTLAB_PARAMS || '{}') || {};
} catch {}
const DIR = process.env.RTLAB_DIR || process.cwd();
const abs = () => performance.timeOrigin + performance.now();
const OFFSET = abs() - rec.now();
const toT = (a) => a - OFFSET;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function workerError(err, extra) {
  const mapped = cap.mapStack(String((err && err.stack) || err));
  rec.emit({ e: 'werr', name: (err && err.name) || 'Error', msg: cap.stripPaths(String((err && err.message) || err)).slice(0, 500), stack: mapped.text.slice(0, 4000), frames: mapped.frames.slice(0, 10), t: rec.now(), ...extra });
}

/* ================================================================== 1. blocking: main vs worker */
const BLOCK_WORKER = `
const { parentPort, workerData } = require('worker_threads');
const { performance } = require('perf_hooks');
const abs = () => performance.timeOrigin + performance.now();
parentPort.postMessage({ type: 'boot', abs: abs() });
const work = require(workerData.file);
const t0 = abs();
parentPort.postMessage({ type: 'start', abs: t0 });
const result = work(workerData.n);
parentPort.postMessage({ type: 'done', abs: abs(), t0, result: typeof result === 'object' ? JSON.stringify(result) : String(result) });
`;

async function block() {
  const hbMs = Math.max(2, Math.min(50, Number(P.hbMs) || 10));
  const n = Number(P.n) || 1000;
  const gap = Math.max(50, Math.min(500, Number(P.gapMs) || 150));
  const modes = Array.isArray(P.modes) && P.modes.length ? P.modes : ['main', 'worker'];
  const file = path.join(DIR, 'work.js');
  rec.emit({ e: 'cfg', exp: 'block', hbMs, n, modes, gap, t: rec.now() });

  let last = rec.now();
  let seq = 0;
  const hb = setInterval(() => {
    const now = rec.now();
    rec.emit({ e: 'hb', i: ++seq, t: now, gap: now - last, lag: Math.max(0, now - last - hbMs) });
    last = now;
    rec.flush(); // keep the trace on disk even if the run gets killed (timeout)
  }, hbMs);

  const h = monitorEventLoopDelay({ resolution: 10 });
  const stats = () => ({ max: h.max / 1e6, mean: h.mean / 1e6, p99: h.percentile(99) / 1e6, count: h.count });

  // try/finally: if the user's work() throws on the main thread, stop the heartbeat so the process can exit
  try {
    for (const mode of modes) {
      // enable the histogram BEFORE the idle gap: it ignores its very first timer sample
      h.reset();
      h.enable();
      await sleep(gap);
      const t0 = rec.now();
      rec.emit({ e: 'phase', mode, k: 'start', t: t0 });
      rec.flush();
      if (mode === 'main') {
        const work = require(file); // user code: an error here rejects → reported as werr with work.js:line
        const tw = rec.now();
        const result = work(n);
        const t1 = rec.now();
        rec.emit({ e: 'work', mode, where: 'main', t0: tw, t1, result: String(typeof result === 'object' ? JSON.stringify(result) : result).slice(0, 200) });
      } else {
        await new Promise((resolve) => {
          let w;
          try {
            w = new Worker(BLOCK_WORKER, { eval: true, execArgv: [], workerData: { file, n }, stdout: false, stderr: false });
          } catch (err) {
            workerError(err, { mode });
            resolve();
            return;
          }
          rec.emit({ e: 'wspawn', mode, tid: w.threadId, t: rec.now() });
          w.on('online', () => rec.emit({ e: 'wonline', mode, tid: w.threadId, t: rec.now() }));
          w.on('message', (m) => {
            const tr = rec.now();
            if (m.type === 'boot') rec.emit({ e: 'wboot', mode, t: toT(m.abs), tr });
            if (m.type === 'start') rec.emit({ e: 'wstart', mode, t: toT(m.abs), tr });
            if (m.type === 'done') rec.emit({ e: 'work', mode, where: 'worker', t0: toT(m.t0), t1: toT(m.abs), tr, result: String(m.result).slice(0, 200) });
          });
          w.on('error', (err) => workerError(err, { mode }));
          w.on('exit', (code) => {
            rec.emit({ e: 'wexit', mode, code, t: rec.now() });
            resolve();
          });
        });
      }
      await sleep(gap);
      h.disable();
      rec.emit({ e: 'phase', mode, k: 'end', t: rec.now(), loop: stats() });
    }
    await sleep(Math.min(gap, 80));
  } finally {
    clearInterval(hb);
    h.disable();
  }
}

/* ================================================================== 2. postMessage cost */
const ECHO_WORKER = `
const { parentPort } = require('worker_threads');
const { performance } = require('perf_hooks');
const abs = () => performance.timeOrigin + performance.now();
parentPort.on('message', (m) => {
  const recv = abs();
  let size = 0;
  const p = m.payload;
  if (p && typeof p.byteLength === 'number') size = p.byteLength;
  else if (typeof p === 'string') size = p.length;
  else if (Array.isArray(p)) size = p.length;
  parentPort.postMessage({ i: m.i, recv, size });
});
`;

function makePayload(kind, bytes) {
  if (kind === 'string') return 'x'.repeat(bytes);
  if (kind === 'object') {
    // ~bytes worth of small objects (structured clone has to walk every one of them)
    const per = 64;
    const n = Math.max(1, Math.floor(bytes / per));
    const arr = new Array(n);
    for (let i = 0; i < n; i++) arr[i] = { id: i, name: 'item' + i, ok: i % 2 === 0, tags: ['a', 'b'] };
    return arr;
  }
  const u = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i += 4096) u[i] = i & 255;
  return u;
}

async function message() {
  const bytes = Math.max(16, Math.min(16 * 1024 * 1024, Number(P.bytes) || 1024 * 1024));
  const count = Math.max(1, Math.min(20, Number(P.count) || 5));
  const kind = ['buffer', 'object', 'string'].includes(P.payload) ? P.payload : 'buffer';
  const modes = kind === 'buffer' ? ['clone', 'transfer'] : ['clone'];
  rec.emit({ e: 'cfg', exp: 'message', bytes, count, payload: kind, modes, t: rec.now() });

  const w = new Worker(ECHO_WORKER, { eval: true, execArgv: [] });
  rec.emit({ e: 'wspawn', tid: w.threadId, t: rec.now() });
  w.on('error', (err) => workerError(err, {}));
  await new Promise((r) => w.once('online', r));
  rec.emit({ e: 'wonline', tid: w.threadId, t: rec.now() });
  const pending = new Map();
  w.on('message', (m) => {
    const p = pending.get(m.i);
    if (p) {
      pending.delete(m.i);
      p({ recv: toT(m.recv), size: m.size, back: rec.now() });
    }
  });
  let i = 0;
  for (const mode of modes) {
    for (let k = 0; k < count; k++) {
      const id = ++i;
      const payload = makePayload(kind, bytes);
      const ready = new Promise((r) => pending.set(id, r));
      const t0 = rec.now();
      if (mode === 'transfer') w.postMessage({ i: id, payload }, [payload.buffer]);
      else w.postMessage({ i: id, payload });
      const t1 = rec.now();
      const detached = mode === 'transfer' ? payload.byteLength === 0 : false;
      const r = await ready;
      rec.emit({ e: 'msg', i: id, mode, payload: kind, bytes, t0, t1, tr: r.recv, tb: r.back, size: r.size, detached: detached ? 1 : 0 });
      rec.flush();
      await sleep(5);
    }
  }
  await w.terminate();
  rec.emit({ e: 'wexit', t: rec.now() });
}

/* ================================================================== 3. SharedArrayBuffer + Atomics */
const COUNTER_WORKER = `
const { parentPort, workerData } = require('worker_threads');
const { performance } = require('perf_hooks');
const abs = () => performance.timeOrigin + performance.now();
const arr = new Int32Array(workerData.shared);
parentPort.postMessage({ type: 'ready' });
Atomics.wait(arr, 1, 0);            // all workers start at the same moment
const t0 = abs();
const N = workerData.iterations;
if (workerData.mode === 'atomic') {
  for (let i = 0; i < N; i++) Atomics.add(arr, 0, 1);
} else {
  for (let i = 0; i < N; i++) arr[0]++;   // read → add → write: race!
}
parentPort.postMessage({ type: 'done', t0, t1: abs() });
`;

async function atomics() {
  const workers = Math.max(1, Math.min(8, Number(P.workers) || 4));
  const iterations = Math.max(1, Math.min(5_000_000, Number(P.iterations) || 1_000_000));
  const modes = Array.isArray(P.modes) && P.modes.length ? P.modes.filter((m) => m === 'plain' || m === 'atomic') : ['plain', 'atomic'];
  rec.emit({ e: 'cfg', exp: 'atomics', workers, iterations, modes, t: rec.now() });
  for (const mode of modes) {
    const sab = new SharedArrayBuffer(8);
    const arr = new Int32Array(sab);
    rec.emit({ e: 'phase', mode, k: 'start', t: rec.now() });
    const ws = [];
    const readyAll = [];
    const doneAll = [];
    for (let k = 0; k < workers; k++) {
      const w = new Worker(COUNTER_WORKER, { eval: true, execArgv: [], workerData: { shared: sab, iterations, mode } });
      const tid = w.threadId;
      rec.emit({ e: 'wspawn', mode, k, tid, t: rec.now() });
      w.on('error', (err) => workerError(err, { mode, k }));
      readyAll.push(new Promise((r) => w.on('message', (m) => m.type === 'ready' && (rec.emit({ e: 'wready', mode, k, tid, t: rec.now() }), r()))));
      doneAll.push(
        new Promise((r) =>
          w.on('message', (m) => {
            if (m.type === 'done') {
              rec.emit({ e: 'wdone', mode, k, tid, t0: toT(m.t0), t1: toT(m.t1), t: rec.now() });
              r();
            }
          })
        )
      );
      ws.push(w);
    }
    await Promise.all(readyAll);
    rec.emit({ e: 'go', mode, t: rec.now() });
    rec.flush();
    Atomics.store(arr, 1, 1);
    Atomics.notify(arr, 1);
    await Promise.all(doneAll);
    const total = Atomics.load(arr, 0);
    rec.emit({ e: 'count', mode, expected: workers * iterations, actual: total, lost: workers * iterations - total, t: rec.now() });
    await Promise.all(ws.map((w) => w.terminate()));
    rec.emit({ e: 'phase', mode, k: 'end', t: rec.now() });
  }
}

const EXPS = { block, message, atomics };
(EXPS[P.exp] || block)().then(
  () => rec.emit({ e: 'done', t: rec.now() }),
  (err) => {
    workerError(err, { fatal: 1 });
    process.exitCode = 1;
  }
);
