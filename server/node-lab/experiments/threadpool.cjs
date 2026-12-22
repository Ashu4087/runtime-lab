'use strict';
// Runtime Lab — libuv thread pool experiments (runs INSIDE the child process).
// Params come from RTLAB_PARAMS (JSON). UV_THREADPOOL_SIZE is set by the runner's env, before
// the pool exists (libuv reads it once, when the first work item is queued).
//
// mode 'pool' : N concurrent tasks of one kind (+ optional non-pool work running at the same time)
// mode 'sync' : pbkdf2Sync on the main thread vs async pbkdf2 on the pool, heartbeat timer measuring lag
//
// Everything is recorded with rec.emit() (sync file writes) and the process exits by itself.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const dns = require('dns');
const http = require('http');
const ah = require('async_hooks');
const rec = require('../rec.cjs');

const P = JSON.parse(process.env.RTLAB_PARAMS || '{}');
const now = rec.now;
const MB = 1024 * 1024;

// Safety net: an experiment must never hang (the runner would kill it anyway).
setTimeout(() => {
  rec.emit({ e: 'warn', msg: 'experiment safety timeout' });
  process.exit(3);
}, Math.max(2000, (P.limitMs || 12000) - 500)).unref();

/* ------------------------------------------------------------------ pool request tracking (async_hooks) */
// Which pool requests belong to which task: every async resource created while a task's own callbacks run
// (or by submit()) inherits the task index through its trigger chain.
const POOL_TYPES = /^(FSREQCALLBACK|FSREQPROMISE|GETADDRINFOREQWRAP|ZLIB|PBKDF2REQUEST|SCRYPTREQUEST|RANDOMBYTESREQUEST)$/;
const owner = new Map(); // asyncId → task index
let submitting = null; // task index during submit()
const reqs = []; // {id, type, task, t0, done: []}
const reqById = new Map();
ah.createHook({
  init(id, type, trig) {
    let task = submitting;
    if (task == null && owner.has(trig)) task = owner.get(trig);
    if (task == null && owner.has(ah.executionAsyncId())) task = owner.get(ah.executionAsyncId());
    if (task == null) return;
    owner.set(id, task);
    if (POOL_TYPES.test(type)) {
      const r = { id, type, task, t0: now(), done: [] };
      reqs.push(r);
      reqById.set(id, r);
    }
  },
  before(id) {
    const r = reqById.get(id);
    if (r) r.done.push(now());
  },
}).enable();

/* ------------------------------------------------------------------ task kinds */
const KINDS = {
  pbkdf2: (cb) => crypto.pbkdf2('secret', 'salt', P.iterations || 100000, 64, 'sha512', cb),
  scrypt: (cb) => crypto.scrypt('secret', 'salt', 64, { N: 2 ** (P.scryptLog2 || 14), r: 8, p: 1, maxmem: 512 * MB }, cb),
  fs: (cb) => fs.readFile(P._file, cb),
  zlib: (cb) => zlib.gzip(P._buf, cb),
  dns: (cb) => dns.lookup('localhost', { family: 4 }, cb),
};

function warmUp(kind) {
  // Initialise the pool threads + the crypto/zlib machinery so the first task isn't penalised.
  return new Promise((resolve) => {
    if (kind === 'pbkdf2') crypto.pbkdf2('w', 's', 1, 8, 'sha512', () => resolve());
    else if (kind === 'scrypt') crypto.scrypt('w', 's', 8, { N: 16, r: 1, p: 1 }, () => resolve());
    else if (kind === 'zlib') zlib.gzip(Buffer.alloc(16), () => resolve());
    else if (kind === 'dns') dns.lookup('localhost', { family: 4 }, () => resolve());
    else fs.stat(__filename, () => resolve());
  });
}

/* ------------------------------------------------------------------ heartbeat (main-thread responsiveness) */
function heartbeat(everyMs) {
  const samples = [];
  let last = now();
  const iv = setInterval(() => {
    const t = now();
    samples.push([Math.round(t * 1000) / 1000, Math.max(0, Math.round((t - last - everyMs) * 1000) / 1000)]);
    last = t;
  }, everyMs);
  return {
    stop() {
      clearInterval(iv);
      return samples;
    },
  };
}

/* ------------------------------------------------------------------ mode: pool */
async function poolRun() {
  const kind = P.kind;
  const n = P.n;
  if (kind === 'fs') {
    P._file = path.join(process.env.RTLAB_DIR || __dirname, 'data.bin');
    fs.writeFileSync(P._file, crypto.randomBytes((P.sizeMB || 8) * MB));
  }
  if (kind === 'zlib') P._buf = crypto.randomBytes((P.sizeMB || 2) * MB);

  let server = null;
  let port = 0;
  if (P.httpN > 0) {
    server = http.createServer((req, res) => res.end('ok'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  }
  await warmUp(kind);
  if (P.httpN > 0 && P.httpHost === 'localhost') {
    // warm the resolver too (first getaddrinfo can be slow), so we only see QUEUEING effects later
    await new Promise((r) => dns.lookup('localhost', { family: 4 }, r));
  }

  const hb = P.heartbeat ? heartbeat(P.heartbeat) : null;
  const T0 = now();
  rec.emit({ e: 't0', t: T0, kind, n, pool: Number(process.env.UV_THREADPOOL_SIZE) || 4, cpus: require('os').cpus().length });
  const tasks = [];
  const pending = [];
  for (let i = 0; i < n; i++) {
    const task = { i, kind, submit: now(), done: null };
    tasks.push(task);
    pending.push(
      new Promise((resolve) => {
        submitting = i;
        try {
          KINDS[kind]((err) => {
            task.done = now();
            if (err) task.err = String(err.message || err);
            resolve();
          });
        } finally {
          submitting = null;
        }
      })
    );
  }
  const httpReqs = [];
  for (let j = 0; j < (P.httpN || 0); j++) {
    const hr = { j, start: now(), end: null, host: P.httpHost };
    httpReqs.push(hr);
    pending.push(
      new Promise((resolve) => {
        submitting = `h${j}`;
        const req = http.get({ host: P.httpHost === 'localhost' ? 'localhost' : '127.0.0.1', family: 4, port, path: `/${j}`, agent: false }, (res) => {
          res.resume();
          res.on('end', () => {
            hr.end = now();
            resolve();
          });
        });
        submitting = null;
        req.on('error', (e) => {
          hr.end = now();
          hr.err = e.message;
          resolve();
        });
      })
    );
  }
  await Promise.all(pending);
  const samples = hb ? hb.stop() : [];
  if (server) server.close();
  rec.emit({
    e: 'result',
    mode: 'pool',
    kind,
    n,
    pool: Number(process.env.UV_THREADPOOL_SIZE) || 4,
    poolEnv: process.env.UV_THREADPOOL_SIZE || null,
    cpus: require('os').cpus().length,
    t0: T0,
    tasks: tasks.map((t) => ({ i: t.i, submit: t.submit - T0, done: t.done - T0, err: t.err })),
    reqs: reqs.filter((r) => r.t0 >= T0 - 0.001).map((r) => ({ type: r.type, task: r.task, t0: r.t0 - T0, done: r.done.map((d) => d - T0) })),
    http: httpReqs.map((r) => ({ j: r.j, start: r.start - T0, end: r.end - T0, err: r.err, host: r.host })),
    heartbeat: samples.map(([t, lag]) => [t - T0, lag]),
    params: { iterations: P.iterations, scryptLog2: P.scryptLog2, sizeMB: P.sizeMB },
  });
}

/* ------------------------------------------------------------------ mode: sync vs async */
async function syncRun() {
  const n = P.n;
  const iters = P.iterations || 100000;
  const { monitorEventLoopDelay } = require('perf_hooks');
  await warmUp('pbkdf2');
  const eld = monitorEventLoopDelay({ resolution: 2 });
  const hb = heartbeat(P.heartbeat || 5);
  eld.enable();
  const T0 = now();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const stat = () => {
    const s = { max: eld.max / 1e6, mean: eld.mean / 1e6, p99: eld.percentile(99) / 1e6 };
    eld.reset();
    return s;
  };
  // NB: reset() makes the histogram skip the next sample, so reset a little BEFORE each segment
  await wait(30);
  stat();
  await wait(20);
  // A) synchronous: main thread does the work → nothing else can run
  const syncTasks = [];
  const aStart = now();
  for (let i = 0; i < n; i++) {
    const s = now();
    crypto.pbkdf2Sync('secret', 'salt', iters, 64, 'sha512');
    syncTasks.push({ i, start: s - T0, end: now() - T0 });
  }
  const aEnd = now();
  await wait(60);
  const eldSync = stat();
  await wait(20);
  // B) asynchronous: same work on the libuv thread pool
  const asyncTasks = [];
  const bStart = now();
  await Promise.all(
    Array.from({ length: n }, (_, i) => {
      const t = { i, submit: now() - T0, done: null };
      asyncTasks.push(t);
      return new Promise((resolve) =>
        crypto.pbkdf2('secret', 'salt', iters, 64, 'sha512', () => {
          t.done = now() - T0;
          resolve();
        })
      );
    })
  );
  const bEnd = now();
  await wait(60);
  const eldAsync = stat();
  const samples = hb.stop();
  eld.disable();
  rec.emit({
    e: 'result',
    mode: 'sync',
    n,
    iterations: iters,
    pool: Number(process.env.UV_THREADPOOL_SIZE) || 4,
    cpus: require('os').cpus().length,
    sync: { start: aStart - T0, end: aEnd - T0, tasks: syncTasks, eld: eldSync },
    async: { start: bStart - T0, end: bEnd - T0, tasks: asyncTasks, eld: eldAsync },
    heartbeat: samples.map(([t, lag]) => [t - T0, lag]),
    heartbeatMs: P.heartbeat || 5,
  });
}

(P.mode === 'sync' ? syncRun() : poolRun()).catch((err) => {
  rec.emit({ e: 'err', origin: 'experiment', name: err.name, msg: String(err.message || err), stack: String(err.stack || ''), frames: [], t: now() });
  process.exitCode = 1;
});
