'use strict';
// Worker threads inherit the parent's execArgv (--require …). We only trace/capture the MAIN thread:
// a second copy inside a worker would write interleaved events with colliding async ids.
if (!require('worker_threads').isMainThread) {
  module.exports = null;
  return;
}
// Runtime Lab — child-side capture helpers (preloaded with --require, or required by tracer.cjs /
// experiment harnesses). Responsibilities:
//   - know which files are the USER's files (everything inside RTLAB_DIR),
//   - capture the call site (file/line/col) of the user code that triggered something,
//   - replace console.* so output is recorded into the trace (in order, with line numbers) instead of
//     touching process.stdout (which would create a pipe handle and change the loop),
//   - record uncaught errors (mapped to user lines) and the process exit.
// Nothing here creates async resources.
const fs = require('fs');
const path = require('path');
const util = require('util');
const { fileURLToPath, pathToFileURL } = require('url');
const ah = require('async_hooks');
const rec = require('./rec.cjs');

const IS_WIN = process.platform === 'win32';
const norm = (p) => (IS_WIN ? String(p).replace(/\//g, '\\').toLowerCase() : String(p));

/* ------------------------------------------------------------------ user files */
const prefixes = new Set();
const RAW_DIR = process.env.RTLAB_DIR ? path.resolve(process.env.RTLAB_DIR) : '';
if (RAW_DIR) {
  prefixes.add(norm(RAW_DIR));
  for (const fn of [fs.realpathSync, fs.realpathSync.native]) {
    try {
      prefixes.add(norm(fn(RAW_DIR)));
    } catch {}
  }
}
const prefixList = [...prefixes].map((p) => (p.endsWith(path.sep) ? p : p + path.sep));

function toPath(fileName) {
  if (!fileName) return '';
  if (fileName.startsWith('file://')) {
    try {
      return fileURLToPath(fileName);
    } catch {
      return '';
    }
  }
  return fileName;
}

/** Relative user file name ('main.js', 'lib/a.js') or null if not a user file. */
function userRel(fileName) {
  const p = toPath(fileName);
  if (!p || !prefixList.length) return null;
  const n = norm(p);
  for (const pre of prefixList) if (n.startsWith(pre)) return p.slice(pre.length).replace(/\\/g, '/');
  return null;
}

/* ------------------------------------------------------------------ user sources (lazy) */
let sources = null; // [{ name, src, starts:number[] }]
function loadSources() {
  if (sources) return sources;
  sources = [];
  if (!RAW_DIR) return sources;
  const walk = (dir, rel, depth) => {
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (sources.length >= 30) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < 3 && e.name !== 'node_modules') walk(path.join(dir, e.name), r, depth + 1);
      } else if (/\.(c|m)?js$/.test(e.name)) {
        try {
          const src = fs.readFileSync(path.join(dir, e.name), 'utf8');
          if (src.length > 400000) continue;
          const starts = [0];
          for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
          sources.push({ name: r, src, starts });
        } catch {}
      }
    }
  };
  walk(RAW_DIR, '', 0);
  return sources;
}

function lineOf(file, idx) {
  const s = file.starts;
  let lo = 0;
  let hi = s.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (s[mid] <= idx) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Text of a user source line (1-based), or ''. */
function sourceLine(rel, line) {
  const f = loadSources().find((x) => x.name === rel);
  if (!f || line < 1 || line > f.starts.length) return '';
  const a = f.starts[line - 1];
  const b = line < f.starts.length ? f.starts[line] - 1 : f.src.length;
  return f.src.slice(a, b);
}

const fnCache = new WeakMap();
const fnToString = Function.prototype.toString;
/**
 * Where is this function defined in the user's code? Uses Function.prototype.toString (V8 returns the
 * exact source text) and searches the user files for it. Returns {f, l, end} or null (native / internal / ambiguous).
 */
function locateFn(fn) {
  if (typeof fn !== 'function') return null;
  const cached = fnCache.get(fn);
  if (cached !== undefined) return cached;
  let found = null;
  try {
    const src = fnToString.call(fn);
    if (src.length >= 6 && !/\{\s*\[native code\]\s*\}$/.test(src)) {
      for (const file of loadSources()) {
        const i = file.src.indexOf(src);
        if (i >= 0) {
          found = { f: file.name, l: lineOf(file, i), end: lineOf(file, i + src.length - 1) };
          break;
        }
      }
    }
  } catch {}
  fnCache.set(fn, found);
  return found;
}

/* ------------------------------------------------------------------ call sites */
function callsites(skipFn) {
  const prevPrep = Error.prepareStackTrace;
  const prevLimit = Error.stackTraceLimit;
  let cs = [];
  try {
    Error.stackTraceLimit = 40;
    Error.prepareStackTrace = (_, c) => c;
    const holder = {};
    Error.captureStackTrace(holder, skipFn || callsites);
    cs = holder.stack || [];
  } catch {
    cs = [];
  } finally {
    Error.prepareStackTrace = prevPrep;
    Error.stackTraceLimit = prevLimit;
  }
  return Array.isArray(cs) ? cs : [];
}

/**
 * Analyse the current stack: first user frame + the API frame right above it (the function the user
 * called, e.g. setTimeout / readFile / then) + the first frame after the async_hooks machinery.
 */
function siteInfo(skipFn) {
  const cs = callsites(skipFn);
  let user = -1;
  for (let i = 0; i < cs.length; i++) {
    const rel = userRel(cs[i].getFileName && cs[i].getFileName());
    if (rel) {
      user = i;
      break;
    }
  }
  if (user < 0) return { u: false, cs };
  const fr = cs[user];
  const rel = userRel(fr.getFileName());
  let api = null;
  if (user > 0) {
    const a = cs[user - 1];
    api = (a.getFunctionName && a.getFunctionName()) || (a.getMethodName && a.getMethodName()) || null;
  }
  return {
    u: true,
    cs,
    userIdx: user,
    f: rel,
    l: fr.getLineNumber(),
    c: fr.getColumnNumber(),
    fn: fr.getFunctionName() || null,
    api,
  };
}

/* ------------------------------------------------------------------ stack text mapping */
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let stripRes = null;
/** Remove the temp-dir prefix (plain path, forward-slash variant, file:// URL) from any text. */
function stripPaths(text) {
  if (!stripRes) {
    const list = new Set();
    for (const pre of prefixList) {
      list.add(pre);
      if (IS_WIN) list.add(pre.replace(/\\/g, '/'));
      try {
        list.add(pathToFileURL(pre).href);
      } catch {}
    }
    stripRes = [...list].sort((a, b) => b.length - a.length).map((x) => new RegExp(escRe(x), IS_WIN ? 'gi' : 'g'));
  }
  let out = String(text);
  for (const re of stripRes) out = out.replace(re, '');
  return out;
}

function mapStack(stack) {
  if (!stack) return { text: '', frames: [] };
  const text = stripPaths(stack);
  const frames = [];
  const files = new Set(loadSources().map((s) => s.name));
  const re = /([\w./\\-]+\.(?:c|m)?js):(\d+)(?::(\d+))?/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1].replace(/\\/g, '/');
    if (files.has(name)) frames.push({ f: name, l: Number(m[2]), c: m[3] ? Number(m[3]) : null });
  }
  return { text, frames };
}

/* ------------------------------------------------------------------ console capture */
const MAX_LINE = 4000;
let consoleLevel = null;
let consoleSite = null;
let logHook = null; // tracer can observe log events (e.g. to flush)

function recordLog(stream, chunk) {
  let text = String(chunk);
  if (text.endsWith('\n')) text = text.slice(0, -1);
  if (text.length > MAX_LINE) text = text.slice(0, MAX_LINE) + ` … (+${text.length - MAX_LINE} chars)`;
  const lv = consoleLevel || (stream === 'err' ? 'error' : 'log');
  const ev = { e: 'log', lv, text, t: rec.now(), x: ah.executionAsyncId() };
  if (consoleSite) {
    ev.f = consoleSite.f;
    ev.l = consoleSite.l;
  }
  rec.emit(ev);
  rec.flush(); // a real console.log is a write syscall too, so flushing here keeps timing realistic
  if (logHook) logHook(ev);
}

const sinkOut = { write: (c) => (recordLog('out', c), true), once() {}, on() {}, removeListener() {}, emit() {} };
const sinkErr = { write: (c) => (recordLog('err', c), true), once() {}, on() {}, removeListener() {}, emit() {} };
const labConsole = new console.Console({ stdout: sinkOut, stderr: sinkErr, ignoreErrors: false, colorMode: false });

const LEVEL = { log: 'log', info: 'info', debug: 'log', warn: 'warn', error: 'error', trace: 'error', dir: 'log', dirxml: 'log', table: 'log', count: 'log', countReset: 'warn', time: 'log', timeEnd: 'log', timeLog: 'log', assert: 'error', group: 'log', groupCollapsed: 'log', groupEnd: 'log' };
for (const m of Object.keys(LEVEL)) {
  if (typeof labConsole[m] !== 'function') continue;
  const impl = labConsole[m];
  const wrapper = function (...args) {
    const site = siteInfo(wrapper);
    const prevL = consoleLevel;
    const prevS = consoleSite;
    consoleLevel = LEVEL[m];
    consoleSite = site.u ? { f: site.f, l: site.l } : null;
    try {
      return impl(...args);
    } finally {
      consoleLevel = prevL;
      consoleSite = prevS;
    }
  };
  try {
    Object.defineProperty(wrapper, 'name', { value: m });
  } catch {}
  console[m] = wrapper;
}

/* ------------------------------------------------------------------ errors & exit */
let errorHook = null;
process.on('uncaughtExceptionMonitor', (err, origin) => {
  let name = 'Error';
  let msg = String(err);
  let stack = '';
  try {
    if (err && typeof err === 'object') {
      name = err.name || err.constructor?.name || 'Error';
      msg = err.message != null ? String(err.message) : util.inspect(err);
      stack = String(err.stack || '');
    } else {
      msg = util.inspect(err);
    }
  } catch {}
  const mapped = mapStack(stack);
  rec.emit({ e: 'err', origin, name, msg: msg.slice(0, 2000), stack: mapped.text.slice(0, 6000), frames: mapped.frames.slice(0, 20), t: rec.now(), x: ah.executionAsyncId() });
  if (errorHook) errorHook();
  rec.flush();
});

let exitHook = null;
let exited = false;
const EventEmitter = require('events');
const baseEmit = process.emit;
// If process.emit is the plain EventEmitter one, look it up dynamically so a later patch of
// EventEmitter.prototype.emit (tracer) also sees process events like 'beforeExit'.
const callEmit = baseEmit === EventEmitter.prototype.emit ? (self, a) => EventEmitter.prototype.emit.apply(self, a) : (self, a) => baseEmit.apply(self, a);
process.emit = function emit(ev) {
  if (ev !== 'exit') return callEmit(this, arguments);
  try {
    return callEmit(this, arguments);
  } finally {
    if (!exited) {
      exited = true;
      if (exitHook) {
        try {
          exitHook();
        } catch {}
      }
      rec.emit({ e: 'exit', code: process.exitCode ?? arguments[1] ?? 0, t: rec.now() });
      rec.close();
    }
  }
};

rec.emit({ e: 'start', t: rec.now(), node: process.version, platform: process.platform, arch: process.arch, pool: process.env.UV_THREADPOOL_SIZE || null, pid: process.pid });

module.exports = {
  rec,
  userRel,
  siteInfo,
  callsites,
  locateFn,
  sourceLine,
  loadSources,
  mapStack,
  stripPaths,
  set logHook(fn) {
    logHook = fn;
  },
  set errorHook(fn) {
    errorHook = fn;
  },
  set exitHook(fn) {
    exitHook = fn;
  },
};
