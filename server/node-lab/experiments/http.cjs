'use strict';
// HTTP lifecycle experiment — CLIENT + coordinator process (entry started by the lab runner).
//
// Why two processes? In real life client and server are different programs. Keeping them apart means:
//   - a handler that blocks the CPU blocks only the server's event loop (the client keeps sending
//     and timing honestly),
//   - a handler that throws really crashes the server process, and the client really sees
//     "socket hang up" / ECONNRESET.
// The server is forked with an IPC channel (used only for "port" + "shutdown" control messages).
// If this process dies (lab timeout), the server gets 'disconnect' and exits too.
const http = require('http');
const path = require('path');
const { fork } = require('child_process');
const { makeEmitter, clockEvent, rawText, toBuf, stripDir, RAW_CAP, PARAMS } = require('./http-common.cjs');

const ev = makeEmitter('c');
clockEvent('c');

const P = {
  method: PARAMS.method || 'GET',
  path: PARAMS.path || '/',
  headers: Array.isArray(PARAMS.headers) ? PARAMS.headers : [],
  bodySize: Math.max(0, Math.min(1024 * 1024, Number(PARAMS.bodySize) || 0)),
  bodyChunks: Math.max(1, Math.min(8, Number(PARAMS.bodyChunks) || 1)),
  bodyGapMs: Math.max(0, Math.min(500, Number(PARAMS.bodyGapMs) || 0)),
  keepAlive: !!PARAMS.keepAlive,
  // 0 / missing = Infinity (Node's default). Note: a non-keepAlive Agent with a FINITE maxSockets
  // still sends `Connection: keep-alive` (sockets may be reused for queued requests).
  maxSockets: Number(PARAMS.maxSockets) > 0 ? Math.min(10, Number(PARAMS.maxSockets)) : Infinity,
  requests: Math.max(1, Math.min(10, Number(PARAMS.requests) || 1)),
  mode: PARAMS.mode === 'concurrent' ? 'concurrent' : 'sequential',
  deadlineMs: Math.max(1000, Math.min(19000, Number(PARAMS.deadlineMs) || 6000)),
};

let serverExited = false;
let serverExit = null;
let stderrText = '';
let finished = false;

const child = fork(path.join(__dirname, 'http-server.cjs'), [], {
  cwd: process.env.RTLAB_DIR || process.cwd(),
  env: process.env,
  execArgv: process.execArgv, // keeps --require capture.cjs → console/errors of the handler are recorded
  stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  windowsHide: true,
});
ev('spawn', { pid: child.pid });
child.stderr.on('data', (d) => {
  if (stderrText.length < 8000) stderrText += d.toString('utf8');
});
const exited = new Promise((resolve) => {
  child.on('exit', (code, signal) => {
    serverExited = true;
    serverExit = { code, signal };
    ev('sexit', { code, signal });
    resolve();
  });
});
child.on('error', (e) => ev('cerror', { where: 'spawn', code: e.code, msg: e.message }));

const pending = new Set();
const deadline = setTimeout(() => {
  ev('cdeadline', { open: pending.size, started });
  for (const req of pending) req.destroy(new Error('lab deadline: no response'));
  if (!started && !serverExited) child.kill(); // server never started listening
}, P.deadlineMs);

child.on('message', (m) => {
  if (m && m.type === 'port') run(m.port).catch((e) => ev('cerror', { where: 'harness', msg: String(e && e.message) }));
});
exited.then(() => {
  // Server died before telling us its port (handler failed to load / crashed on startup).
  if (!started) finish();
});

let started = false;
let sockSeq = 0;

function makeBody(n) {
  const pattern = 'abcdefghijklmnopqrstuvwxyz0123456789\n';
  return Buffer.from(pattern.repeat(Math.ceil(n / pattern.length)).slice(0, n));
}

async function run(port) {
  started = true;
  const agent = new http.Agent({ keepAlive: P.keepAlive, maxSockets: P.maxSockets });
  agent.on('free', (socket) => ev('cfree', { sid: socket._labId, conn: socket._labPort, ka: P.keepAlive }));
  ev('cagent', { keepAlive: P.keepAlive, maxSockets: Number.isFinite(P.maxSockets) ? P.maxSockets : null });
  const ids = Array.from({ length: P.requests }, (_, i) => i + 1);
  if (P.mode === 'concurrent') await Promise.all(ids.map((i) => doRequest(i, port, agent)));
  else for (const i of ids) await doRequest(i, port, agent);
  clearTimeout(deadline);
  ev('cdone', {});
  agent.destroy(); // closes idle keep-alive sockets (client side 'close')
  await new Promise((r) => setTimeout(r, 40));
  if (!serverExited && child.connected) child.send({ type: 'shutdown' });
  const kill = setTimeout(() => {
    if (!serverExited) {
      ev('skill', {});
      child.kill();
    }
  }, 1500);
  await exited;
  clearTimeout(kill);
  finish();
}

function finish() {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  if (stderrText) ev('sstderr', { text: stripDir(stderrText).slice(0, 6000) });
  ev('cend2', { serverExit });
}

function doRequest(i, port, agent) {
  return new Promise((resolve) => {
    // A request is finished when the response ended AND our request body was fully sent
    // (a server may answer before reading the whole body) — or when it errored.
    let settled = false;
    let resDone = false;
    let reqDone = false;
    const settle = () => {
      if (!settled) {
        settled = true;
        pending.delete(req);
        resolve();
      }
    };
    const done = (force) => {
      if (force === true) return settle();
      resDone = true;
      if (reqDone) settle();
    };
    const headers = {};
    for (const [k, v] of P.headers) headers[k] = v;
    headers['x-lab-req'] = String(i);
    const body = P.bodySize > 0 ? makeBody(P.bodySize) : null;
    if (body && P.bodyChunks === 1 && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'text/plain';
    ev('creq', { r: i, method: P.method, path: P.path, body: body ? body.length : 0, chunks: body ? P.bodyChunks : 0 });
    const req = http.request({ host: '127.0.0.1', port, method: P.method, path: P.path, headers, agent });
    pending.add(req);
    req._labR = i;
    let rawIn = 0;
    req.on('socket', (socket) => {
      const reused = !!socket._labId;
      if (!reused) {
        socket._labId = ++sockSeq;
        socket._labOut = new Map();
        const origWrite = socket.write;
        socket.write = function write(chunk, enc) {
          const b = toBuf(chunk, typeof enc === 'string' ? enc : undefined);
          if (!b.length) return origWrite.apply(this, arguments);
          const r = socket._httpMessage && socket._httpMessage._labR;
          const used = socket._labOut.get(r) || 0;
          const keep = Math.max(0, RAW_CAP - used);
          socket._labOut.set(r, used + b.length);
          ev('craw', { r, sid: socket._labId, conn: socket._labPort, n: b.length, text: keep ? rawText(b, keep) : '', cut: b.length > keep ? 1 : 0, connected: !socket.connecting });
          return origWrite.apply(this, arguments);
        };
        socket.on('connect', () => {
          socket._labPort = socket.localPort;
          ev('cconnect', { r: socket._httpMessage && socket._httpMessage._labR, sid: socket._labId, conn: socket.localPort });
        });
        socket._labIn = new Map();
        socket.on('data', (d) => {
          const r = socket._httpMessage && socket._httpMessage._labR;
          const used = socket._labIn.get(r) || 0;
          const keep = Math.max(0, RAW_CAP - used);
          socket._labIn.set(r, used + d.length);
          ev('cbytes', { r, sid: socket._labId, conn: socket._labPort, n: d.length, text: keep ? rawText(d, keep) : '', cut: d.length > keep ? 1 : 0 });
        });
        socket.on('end', () => ev('cfin', { sid: socket._labId, conn: socket._labPort }));
        socket.on('close', (hadError) => ev('cclose', { sid: socket._labId, conn: socket._labPort, hadError }));
      }
      ev('csocket', { r: i, sid: socket._labId, reused, conn: socket._labPort || null });
    });
    req.on('finish', () => {
      reqDone = true;
      ev('cfinish', { r: i });
      if (resDone) settle();
    });
    req.on('response', (res) => {
      const raw = res.rawHeaders.slice(0, 60);
      ev('cresponse', { r: i, status: res.statusCode, msg: res.statusMessage, hv: res.httpVersion, headers: raw });
      res.on('data', (c) => {
        rawIn += c.length;
        ev('cdata', { r: i, n: c.length, total: rawIn });
      });
      res.on('end', () => {
        ev('cend', { r: i, total: rawIn });
        done();
      });
      res.on('aborted', () => ev('caborted', { r: i }));
      res.on('error', (e) => {
        ev('cerror', { r: i, where: 'response', code: e.code, msg: e.message });
        done(true);
      });
      res.on('close', () => done());
    });
    req.on('error', (e) => {
      ev('cerror', { r: i, where: 'request', code: e.code, msg: e.message });
      done(true);
    });
    req.on('close', () => setTimeout(() => (resDone || req.destroyed) && reqDone ? settle() : req.destroyed && settle(), 5));

    if (!body) req.end();
    else if (P.bodyChunks === 1) req.end(body);
    else {
      const size = Math.ceil(body.length / P.bodyChunks);
      let off = 0;
      const step = () => {
        if (req.destroyed) return;
        const part = body.subarray(off, off + size);
        off += size;
        if (off >= body.length) req.end(part);
        else {
          req.write(part);
          setTimeout(step, P.bodyGapMs);
        }
      };
      step();
    }
  });
}
