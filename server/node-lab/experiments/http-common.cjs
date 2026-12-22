'use strict';
// HTTP lifecycle experiment — helpers shared by the client (http.cjs) and server (http-server.cjs) processes.
//
// Both processes append NDJSON events to the same trace file (rec.cjs opens it with O_APPEND; every
// flush is a single write, so lines never interleave). Timestamps use the raw monotonic clock
// (process.hrtime → uv_hrtime → CLOCK_MONOTONIC / QueryPerformanceCounter / mach_absolute_time),
// which is shared by all processes on the machine, so client and server events can be merged.
const path = require('path');
const fs = require('fs');
const rec = require('../rec.cjs');

/** Absolute monotonic time in ms (same clock in every process on this machine). */
const hr = () => Number(process.hrtime.bigint()) / 1e6;

function makeEmitter(side) {
  /** Record one lifecycle event and flush immediately (the server may crash at any moment). */
  return function ev(k, o) {
    rec.emit(Object.assign({ e: 'h', k, s: side, T: hr() }, o));
    rec.flush();
  };
}

/** Clock sync record: rec.now() (used by console/err events of capture.cjs) ↔ absolute T. */
function clockEvent(side) {
  const t = rec.now();
  const T = hr();
  rec.emit({ e: 'h', k: 'clock', s: side, t, T, pid: process.pid });
  rec.flush();
}

const RAW_CAP = 3000; // bytes of raw text kept per request per direction

/** Bytes → readable text: CR/LF made visible, other control bytes as \xNN. */
function rawText(buf, max) {
  const b = buf.length > max ? buf.subarray(0, max) : buf;
  let out = '';
  for (const c of b) {
    if (c === 13) out += '\\r';
    else if (c === 10) out += '\\n\n';
    else if (c === 9) out += '\t';
    else if (c < 32 || c === 127) out += `\\x${c.toString(16).padStart(2, '0')}`;
    else if (c >= 128) out += `\\x${c.toString(16)}`;
    else out += String.fromCharCode(c);
  }
  return out;
}

function toBuf(chunk, enc) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof chunk === 'string') return Buffer.from(chunk, typeof enc === 'string' && Buffer.isEncoding(enc) ? enc : 'utf8');
  return Buffer.alloc(0);
}

/** Remove temp-dir paths from text that leaves the child (stderr fallback). */
function stripDir(text) {
  let out = String(text || '');
  const dir = process.env.RTLAB_DIR;
  if (!dir) return out;
  const variants = new Set([dir]);
  try {
    variants.add(fs.realpathSync(dir));
  } catch {}
  for (const v of [...variants]) {
    variants.add(v.replace(/\\/g, '/'));
    try {
      variants.add(require('url').pathToFileURL(v).href);
    } catch {}
  }
  for (const v of [...variants].sort((a, b) => b.length - a.length)) out = out.split(v + path.sep).join('').split(v + '/').join('').split(v).join('');
  return out;
}

const PARAMS = (() => {
  try {
    return JSON.parse(process.env.RTLAB_PARAMS || '{}');
  } catch {
    return {};
  }
})();

module.exports = { rec, hr, makeEmitter, clockEvent, rawText, toBuf, stripDir, RAW_CAP, PARAMS };
