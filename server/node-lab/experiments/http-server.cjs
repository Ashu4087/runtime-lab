'use strict';
// HTTP lifecycle experiment — SERVER process (forked by http.cjs, preloaded with capture.cjs).
// Runs the user's handler (RTLAB_DIR/handler.js) inside a real http.Server on 127.0.0.1:<ephemeral>
// and records every lifecycle event WITHOUT changing behaviour:
//   - request body chunks are observed by wrapping req.push (what the llhttp parser hands to
//     IncomingMessage) instead of adding a 'data' listener (that would switch the stream to flowing mode),
//   - response bytes on the wire are observed by wrapping the accepted socket's write(),
//   - res.writeHead / write / end are wrapped (pass-through), handler exceptions are re-thrown
//     (so a throwing handler really crashes this process, exactly like in production).
const http = require('http');
const path = require('path');
const { hr, makeEmitter, clockEvent, rawText, toBuf, RAW_CAP, PARAMS } = require('./http-common.cjs');
// capture.cjs is already preloaded (execArgv) → same instance; used for user-code line numbers.
const cap = require('../capture.cjs');
/** Line in handler.js that called the wrapped function (or undefined). */
const userLine = (skipFn) => {
  try {
    const s = cap.siteInfo(skipFn);
    return s.u && s.f === 'handler.js' ? s.l : undefined;
  } catch {
    return undefined;
  }
};

const ev = makeEmitter('s');
clockEvent('s');

let shuttingDown = false;
// Parent (client/coordinator) gone → nothing left to do. Covers lab timeouts / kills on every OS.
process.on('disconnect', () => {
  if (!shuttingDown) process.exit(0);
});
// Last-resort safety net (unref'd: it never keeps the loop alive by itself).
setTimeout(() => process.exit(3), Math.min(25000, Number(PARAMS.serverLifeMs) || 20000)).unref();

// Helper available to the user's handler as the global `lab` (values come from the toolbar).
globalThis.lab = Object.freeze({
  delay: Number(PARAMS.delay) || 0,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

let handler = require(path.join(process.env.RTLAB_DIR, 'handler.js'));
if (handler && typeof handler === 'object' && typeof handler.handler === 'function') handler = handler.handler;
if (typeof handler !== 'function') {
  ev('badHandler', { got: handler === null ? 'null' : typeof handler });
  process.exit(2);
}
const handlerLoc = cap.locateFn(handler);
const HANDLER_LINE = handlerLoc && handlerLoc.f === 'handler.js' ? handlerLoc.l : undefined;

let seq = 0;
const sockets = new Map(); // remotePort → socket info

const server = http.createServer(function onRequest(req, res) {
  const n = ++seq;
  const r = Number(req.headers['x-lab-req']) || n;
  const sock = req.socket;
  const conn = sock.remotePort;
  const si = sockets.get(conn);
  if (si) si.reqs++;
  sock._labRes = res;
  res._labR = r;
  ev('sreq', {
    r,
    n,
    conn,
    nth: si ? si.reqs : 1,
    method: req.method,
    url: req.url,
    hv: req.httpVersion,
    headers: req.rawHeaders.slice(0, 60),
    complete: req.complete,
  });

  // --- body: observe what the parser pushes into IncomingMessage (non-invasive)
  const origPush = req.push;
  let bodyBytes = 0;
  req.push = function push(chunk, enc) {
    if (chunk === null) ev('sbodyend', { r, conn, total: bodyBytes });
    else {
      const len = toBuf(chunk, enc).length;
      bodyBytes += len;
      ev('sdata', { r, conn, n: len, total: bodyBytes });
    }
    return origPush.apply(this, arguments);
  };
  req.on('end', () => ev('send', { r, conn, total: bodyBytes }));
  req.on('aborted', () => ev('saborted', { r, conn }));
  req.on('error', (e) => ev('serror', { r, conn, where: 'req', code: e.code, msg: e.message }));

  // --- response: pass-through wrappers
  let implicit = false;
  const origImplicit = res._implicitHeader;
  res._implicitHeader = function _implicitHeader() {
    implicit = true;
    try {
      return origImplicit.apply(this, arguments);
    } finally {
      implicit = false;
    }
  };
  const origWriteHead = res.writeHead;
  res.writeHead = function writeHead(status) {
    const T = hr(); // stamp the CALL time (bytes written inside appear after it)
    const out = origWriteHead.apply(this, arguments);
    let headers = [];
    try {
      headers = Object.entries(this.getHeaders()).map(([k, v]) => [k, String(v)]).slice(0, 30);
    } catch {}
    ev(implicit ? 'simplicit' : 'swhead', { r, conn, l: userLine(implicit ? undefined : writeHead), status: this.statusCode, msg: this.statusMessage, headers, chunked: !!this.chunkedEncoding, ka: !!this.shouldKeepAlive, T });
    return out;
  };
  const origWrite = res.write;
  res.write = function write(chunk, enc) {
    const len = chunk == null ? 0 : toBuf(chunk, enc).length;
    const l = userLine(write);
    const T = hr();
    const ret = origWrite.apply(this, arguments);
    ev('swrite', { r, conn, l, n: len, ret, wl: this.writableLength, hw: this.writableHighWaterMark, chunked: !!this.chunkedEncoding, T });
    return ret;
  };
  const origEnd = res.end;
  res.end = function end(chunk, enc) {
    const len = chunk == null || typeof chunk === 'function' ? 0 : toBuf(chunk, enc).length;
    const l = userLine(end);
    const T = hr();
    const hadHeaders = this.headersSent;
    const out = origEnd.apply(this, arguments);
    ev('send2', { r, conn, l, n: len, status: this.statusCode, chunked: !!this.chunkedEncoding, ka: !!this.shouldKeepAlive, implicitHeaders: !hadHeaders, T });
    return out;
  };
  res.on('drain', () => ev('sdrain', { r, conn }));
  res.on('finish', () => ev('sfinish', { r, conn }));
  res.on('close', () => ev('srclose', { r, conn, finished: res.writableFinished }));

  // --- run the user's handler (exceptions are re-thrown → real crash)
  ev('hstart', { r, conn, l: HANDLER_LINE });
  const t0 = process.hrtime.bigint();
  let ret;
  try {
    ret = handler(req, res);
  } catch (err) {
    ev('hthrow', { r, conn, l: HANDLER_LINE, dur: Number(process.hrtime.bigint() - t0) / 1e6, name: err && err.name, msg: String((err && err.message) || err).slice(0, 300) });
    throw err;
  }
  ev('hret', { r, conn, l: HANDLER_LINE, dur: Number(process.hrtime.bigint() - t0) / 1e6, async: !!(ret && typeof ret.then === 'function') });
  if (ret && typeof ret.then === 'function') {
    // Observe settlement but keep the real semantics: a rejection still ends up unhandled.
    ret.then(
      () => ev('hsettle', { r, conn, ok: true }),
      (err) => {
        ev('hsettle', { r, conn, ok: false, name: err && err.name, msg: String((err && err.message) || err).slice(0, 300) });
        throw err;
      }
    );
  }
});

server.on('connection', (socket) => {
  const conn = socket.remotePort;
  sockets.set(conn, { reqs: 0, socket });
  ev('sconn', { conn, local: socket.localPort });
  let rawSent = 0;
  const perReq = new Map();
  const origWrite = socket.write;
  socket.write = function write(chunk, enc) {
    const b = toBuf(chunk, typeof enc === 'string' ? enc : undefined);
    if (!b.length) return origWrite.apply(this, arguments);
    const res = socket._httpMessage || socket._labRes;
    const r = res && res._labR;
    const used = perReq.get(r) || 0;
    const keep = Math.max(0, RAW_CAP - used);
    perReq.set(r, used + b.length);
    rawSent += b.length;
    ev('sraw', { r, conn, n: b.length, text: keep ? rawText(b, keep) : '', cut: b.length > keep ? 1 : 0, total: rawSent });
    return origWrite.apply(this, arguments);
  };
  socket.on('end', () => ev('sfin', { conn }));
  socket.on('timeout', () => ev('stimeout', { conn }));
  socket.on('error', (e) => ev('serror', { conn, where: 'socket', code: e.code, msg: e.message }));
  socket.on('close', (hadError) => {
    sockets.delete(conn);
    ev('ssclose', { conn, hadError, total: rawSent });
  });
});
server.on('clientError', (err, socket) => {
  ev('serror', { conn: socket && socket.remotePort, where: 'clientError', code: err.code, msg: err.message });
  try {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  } catch {}
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  ev('listen', { port, kaTimeout: server.keepAliveTimeout, headersTimeout: server.headersTimeout, requestTimeout: server.requestTimeout });
  if (process.send) process.send({ type: 'port', port });
});

process.on('message', (m) => {
  if (!m || m.type !== 'shutdown') return;
  shuttingDown = true;
  ev('shutdown', { open: sockets.size });
  server.close(() => {
    ev('sclosed', {});
    try {
      process.disconnect();
    } catch {}
  });
  // closeAllConnections exists since Node 18.2; fall back to destroying the sockets we track.
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  else for (const { socket } of sockets.values()) socket.destroy();
});
