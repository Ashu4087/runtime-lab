// HTTP Request Lifecycle — server side.
//   POST /api/node/http/run  { handler, method, path, headers, bodySize, bodyChunks, bodyGapMs,
//                              keepAlive, requests, mode, delay }
// Runs experiments/http.cjs (client + coordinator) which forks experiments/http-server.cjs (your
// handler inside a real http.Server). Both record lifecycle events; we merge them on the shared
// monotonic clock and return a clean, sorted timeline.
import path from 'node:path';
import { runNode, checkSyntax, clientSignal, route, v, CAPTURE, EXPERIMENTS, LabError, msg } from './runner.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const TOKEN_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;
const VALUE_RE = /^[\t\x20-\x7e]{0,256}$/;
const PATH_RE = /^\/[\x21-\x7e]{0,199}$/;
const RESERVED = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'x-lab-req', 'upgrade', 'expect']);

/** Validate + normalise the request body into experiment params. Throws LabError(400). */
export function parseParams(body = {}) {
  const handler = v.str(body.handler, 'handler', { max: 30000, allowEmpty: false });
  const method = v.oneOf(body.method ?? 'GET', 'method', METHODS);
  const p = v.str(body.path ?? '/', 'path', { max: 200 });
  if (!PATH_RE.test(p)) throw new LabError(400, msg('path must start with "/" and contain no spaces / control characters', 'path "/" se shuru hona chahiye, bina spaces / control characters ke'));
  const headers = [];
  const rawHeaders = body.headers ?? [];
  if (!Array.isArray(rawHeaders)) throw new LabError(400, msg('headers must be an array of [name, value]', 'headers [name, value] ka array hona chahiye'));
  if (rawHeaders.length > 10) throw new LabError(400, msg('At most 10 custom headers', 'Max 10 custom headers'));
  for (const h of rawHeaders) {
    if (!Array.isArray(h) || h.length !== 2 || typeof h[0] !== 'string' || typeof h[1] !== 'string') throw new LabError(400, msg('each header must be [name, value] strings', 'har header [name, value] strings hona chahiye'));
    const [name, value] = [h[0].trim(), h[1]];
    if (!name) continue;
    if (!TOKEN_RE.test(name)) throw new LabError(400, msg(`Invalid header name: ${name.slice(0, 40)}`, `Header ka naam galat hai: ${name.slice(0, 40)}`));
    if (!VALUE_RE.test(value)) throw new LabError(400, msg(`Invalid value for header ${name} (no newlines, max 256 characters)`, `Header ${name} ki value galat hai (newline nahi, max 256 characters)`));
    if (RESERVED.has(name.toLowerCase()))
      throw new LabError(400, msg(`Header "${name}" is managed by Node itself (or used by the lab) — don't set it`, `Header "${name}" Node khud manage karta hai (ya lab use karta hai) — isko set mat karo`));
    headers.push([name, value]);
  }
  const bodySize = v.int(body.bodySize, 'bodySize', { min: 0, max: 1024 * 1024, def: 0 });
  const bodyChunks = v.int(body.bodyChunks, 'bodyChunks', { min: 1, max: 8, def: 1 });
  const bodyGapMs = v.int(body.bodyGapMs, 'bodyGapMs', { min: 0, max: 500, def: 15 });
  const keepAlive = v.bool(body.keepAlive, 'keepAlive', { def: true });
  const requests = v.int(body.requests, 'requests', { min: 1, max: 10, def: 1 });
  const maxSockets = v.int(body.maxSockets, 'maxSockets', { min: 0, max: 10, def: 0 }); // 0 = Infinity
  const mode = v.oneOf(body.mode ?? 'sequential', 'mode', ['sequential', 'concurrent']);
  const delay = v.int(body.delay, 'delay', { min: 0, max: 3000, def: 0 });
  if (requests * delay > 15000)
    throw new LabError(400, msg(`requests × delay = ${requests * delay} ms — too long. Keep it at 15000 ms or less.`, `requests × delay = ${requests * delay} ms — bahut lamba. Max 15000 ms rakho.`));
  if (bodySize > 0 && (method === 'GET' || method === 'HEAD')) {
    // allowed by HTTP, but confusing — keep it explicit
  }
  // Worst case all requests are serialized behind a blocking handler.
  const budget = 4000 + requests * (delay + bodyChunks * bodyGapMs + 200);
  const deadlineMs = Math.min(16000, budget);
  // generous margin: after the client deadline the harness still shuts the server down (≤ 1.5 s) and exits
  const timeoutMs = Math.min(20000, deadlineMs + 4000);
  return { handler, params: { method, path: p, headers, bodySize, bodyChunks, bodyGapMs, keepAlive, maxSockets, requests, mode, delay, deadlineMs, serverLifeMs: timeoutMs + 3000 }, timeoutMs };
}

/** Merge client + server events on the shared clock and summarise. Pure (exported for tests). */
export function buildResult(r, params) {
  const out = {
    node: r.node,
    platform: r.platform,
    params,
    exitCode: r.exitCode,
    timedOut: r.timedOut,
    traceCapped: r.traceCapped,
    outputCapped: r.outputCapped,
    durationMs: r.durationMs,
    timeoutMs: r.timeoutMs,
    events: [],
    logs: [],
    errors: [],
    requests: [],
    conns: [],
    server: {},
  };
  const all = r.events || [];
  const clocks = all.filter((e) => e.e === 'h' && e.k === 'clock');
  const offS = clocks.find((c) => c.s === 's');
  const sOffset = offS ? offS.T - offS.t : null;
  const hev = all.filter((e) => e.e === 'h' && e.k !== 'clock');
  const T0 = Math.min(...clocks.map((c) => c.T), ...hev.map((e) => e.T));
  const seq = [];
  hev.forEach((e, i) => seq.push({ ...e, _o: i }));
  // console output + uncaught errors come from the server process (only it runs user code)
  for (const e of all) {
    if ((e.e === 'log' || e.e === 'err') && sOffset != null) seq.push({ ...e, T: e.t + sOffset, s: 's', k: e.e, _o: 1e6 + seq.length });
  }
  seq.sort((a, b) => a.T - b.T || a._o - b._o);

  // connection ids: client socket sid ↔ port ↔ server conn (remotePort)
  const sidPort = new Map();
  for (const e of seq) if (e.k === 'cconnect' && e.conn) sidPort.set(e.sid, e.conn);
  const connOrder = [];
  const connLabel = (port) => {
    if (port == null) return null;
    let i = connOrder.indexOf(port);
    if (i < 0) {
      connOrder.push(port);
      i = connOrder.length - 1;
    }
    return i + 1;
  };

  for (const e of seq) {
    const { _o, e: kind, ...rest } = e;
    const ev = { ...rest, ms: Math.round((e.T - T0) * 1000) / 1000 };
    delete ev.T;
    delete ev.t;
    if (ev.sid != null && ev.conn == null && sidPort.has(ev.sid)) ev.conn = sidPort.get(ev.sid);
    if (ev.conn != null) ev.c = connLabel(ev.conn);
    if (kind === 'log') {
      out.logs.push({ ms: ev.ms, text: e.text, lv: e.lv, l: e.l, f: e.f });
      ev.k = 'log';
    } else if (kind === 'err') {
      out.errors.push({ ms: ev.ms, origin: e.origin, name: e.name, msg: e.msg, stack: e.stack, frames: e.frames });
      ev.k = 'crash';
      delete ev.stack;
    }
    delete ev.x;
    out.events.push(ev);
  }
  // per-request summary
  const reqs = new Map();
  const R = (i) => {
    if (!reqs.has(i)) reqs.set(i, { r: i, reqBytes: 0, resBytes: 0, reqRaw: '', resRaw: '', reqCut: false, resCut: false, bodyChunks: 0, bodyBytes: 0, writes: 0 });
    return reqs.get(i);
  };
  for (const e of out.events) {
    if (e.r == null) continue;
    const q = R(e.r);
    switch (e.k) {
      case 'creq': Object.assign(q, { method: e.method, path: e.path, tStart: e.ms }); break;
      case 'csocket': Object.assign(q, { reused: e.reused, sid: e.sid }); if (e.c) q.conn = e.c; break;
      case 'cconnect': q.tConnect = e.ms; break;
      case 'craw': q.reqBytes += e.n; q.reqRaw += e.text || ''; q.reqCut ||= !!e.cut; if (e.c) q.conn = e.c; break;
      case 'sreq': Object.assign(q, { tReq: e.ms, nth: e.nth, conn: e.c ?? q.conn, url: e.url }); break;
      case 'sdata': q.bodyChunks++; q.bodyBytes += e.n; break;
      case 'hstart': q.tHandler = e.ms; break;
      case 'hret': Object.assign(q, { tHandlerRet: e.ms, handlerMs: e.ms - (q.tHandler ?? e.ms), async: e.async }); break;
      case 'hthrow': Object.assign(q, { tHandlerRet: e.ms, handlerMs: e.ms - (q.tHandler ?? e.ms), threw: e.msg }); break;
      case 'swrite': q.writes++; break;
      case 'send2': q.tEndCall = e.ms; q.status = e.status; q.chunked = e.chunked; break;
      case 'sraw': q.resWireBytes = (q.resWireBytes || 0) + e.n; break;
      case 'sfinish': q.tFinish = e.ms; break;
      case 'cresponse': Object.assign(q, { tResponse: e.ms, status: e.status }); break;
      case 'cbytes': q.resBytes += e.n; q.resRaw += e.text || ''; q.resCut ||= !!e.cut; break;
      case 'cend': q.tEnd = e.ms; q.bodyIn = e.total; break;
      case 'cerror': q.error = `${e.code || ''} ${e.msg || ''}`.trim(); q.tEnd ??= e.ms; break;
      default:
    }
  }
  out.requests = [...reqs.values()].sort((a, b) => a.r - b.r);
  out.conns = connOrder.map((port, i) => {
    const evs = out.events.filter((e) => e.c === i + 1);
    return {
      id: i + 1,
      port,
      opened: evs.find((e) => e.k === 'sconn' || e.k === 'cconnect')?.ms ?? null,
      closed: evs.filter((e) => e.k === 'cclose' || e.k === 'ssclose').map((e) => e.ms).pop() ?? null,
      requests: [...new Set(evs.filter((e) => e.r != null).map((e) => e.r))],
    };
  });
  const listen = out.events.find((e) => e.k === 'listen');
  const sexit = out.events.find((e) => e.k === 'sexit');
  out.server = { port: listen?.port ?? null, keepAliveTimeout: listen?.kaTimeout ?? null, exit: sexit ? { code: sexit.code, signal: sexit.signal } : null, crashed: !!(sexit && sexit.code && sexit.code !== 0) };
  if (!listen && !out.errors.length) {
    const st = out.events.find((e) => e.k === 'sstderr');
    if (st) out.startupError = st.text;
  }
  if (r.stderr) out.stderr = r.stderr.slice(0, 4000);
  return out;
}

export async function runHttpExperiment(body, { signal } = {}) {
  const { handler, params, timeoutMs } = parseParams(body);
  const syntax = checkSyntax(handler, 'handler.js');
  if (syntax) return { syntaxError: syntax, node: process.version, params, events: [], requests: [], conns: [], logs: [], errors: [] };
  const r = await runNode({
    files: { 'handler.js': handler },
    entry: path.join(EXPERIMENTS, 'http.cjs'),
    preload: [CAPTURE],
    env: { RTLAB_PARAMS: JSON.stringify(params) },
    timeoutMs,
    maxEvents: 20000,
    signal,
  });
  return buildResult(r, params);
}

export default [route('POST', '/api/node/http/run', (body, ctx) => runHttpExperiment(body, { signal: clientSignal(ctx) }))];
