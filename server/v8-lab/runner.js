// Runtime Lab — runs a snippet in a REAL child Node process with V8 diagnostic flags.
//
// Safety / robustness:
//   - always process.execPath with an args array (no shell), NODE_OPTIONS cleared
//   - fresh temp dir per run (fs.mkdtemp(os.tmpdir())), ALWAYS removed afterwards
//   - hard timeout (default 8 s) → kill; stdout/stderr capped (default 512 KB) → kill
//   - at most MAX_CONCURRENT children at once
//   - flags: only from the caller's allow-list AND only if this Node's V8 knows them
//     (an unknown flag makes node exit with "bad option")
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MARK } from './parsers.js';

export const DEFAULT_TIMEOUT_MS = 8000;
export const DEFAULT_MAX_OUTPUT = 512 * 1024;
const MAX_CONCURRENT = 3;

/* ------------------------------------------------------------------ concurrency gate */
let running = 0;
const waiters = [];
async function acquire() {
  if (running < MAX_CONCURRENT) {
    running++;
    return;
  }
  await new Promise((r) => waiters.push(r));
  running++;
}
function release() {
  running--;
  const next = waiters.shift();
  if (next) next();
}

/* ------------------------------------------------------------------ which V8 flags does this node know? */
let flagsPromise = null;
/** @returns {Promise<Map<string, {type:string}>>} flag name (without --) → info */
export function supportedV8Flags() {
  if (!flagsPromise) {
    flagsPromise = new Promise((resolve) => {
      execFile(process.execPath, ['--v8-options'], { maxBuffer: 8 * 1024 * 1024, timeout: 10000, windowsHide: true, env: cleanEnv() }, (err, stdout) => {
        const map = new Map();
        if (!err || stdout) {
          const lines = String(stdout || '').split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const m = /^\s+--([a-z0-9-]+)(?: |$)/.exec(lines[i]);
            if (!m) continue;
            const t = /type: (\w+)/.exec(lines[i + 1] || '');
            map.set(m[1].replace(/_/g, '-'), { type: t ? t[1] : 'unknown' });
          }
        }
        resolve(map);
      });
    });
  }
  return flagsPromise;
}

/** Keep only flags this V8 understands ("--no-x" is fine when "--x" is a bool flag). */
export async function filterSupported(flags) {
  const known = await supportedV8Flags();
  if (!known.size) return { flags: [...flags], skipped: [] }; // couldn't detect → let node decide
  const ok = [];
  const skipped = [];
  for (const f of flags) {
    const name = f.replace(/^--/, '').split('=')[0];
    const base = name.startsWith('no-') ? name.slice(3) : name;
    const info = known.get(name) || known.get(base);
    if (info && (name === base || info.type === 'bool')) ok.push(f);
    else skipped.push(f);
  }
  return { flags: ok, skipped };
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_V8_COVERAGE;
  delete env.NODE_INSPECT_RESUME_ON_START;
  env.NODE_NO_WARNINGS = '1';
  return env;
}

/* ------------------------------------------------------------------ prelude (main.cjs) */

/**
 * The prelude:
 *  - replaces console.* with SYNCHRONOUS fd-1 writes tagged with MARK, so user logs and V8's own
 *    stdout prints (bytecode, trace lines, DebugPrint) stay in true chronological order on every OS
 *  - optional calibration of %GetOptimizationStatus bits (natives mode)
 *  - prints MARK USER_BEGIN, then require('./user.cjs')
 */
export function buildPrelude({ natives = false } = {}) {
  const M = JSON.stringify(MARK);
  return `'use strict';
const __labFs = require('fs');
const __labUtil = require('util');
const __labM = ${M};
const __labSab = new Int32Array(new SharedArrayBuffer(4));
function __labOut(s) {
  const buf = Buffer.from(String(s));
  let off = 0, spins = 0;
  while (off < buf.length) {
    try { off += __labFs.writeSync(1, buf, off); }
    catch (e) { if (e && e.code === 'EAGAIN' && spins++ < 5000) { Atomics.wait(__labSab, 0, 0, 1); continue; } return; }
  }
}
for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
  console[k] = function () { __labOut(__labM + 'LOG ' + k + ' ' + JSON.stringify(__labUtil.format.apply(null, arguments)) + '\\n'); };
}
Object.defineProperty(globalThis, '__lab', { value: Object.freeze({
  data(kind, obj) { __labOut(__labM + kind + ' ' + JSON.stringify(obj) + '\\n'); },
  dpBegin(label) { __labOut(__labM + 'DP_BEGIN ' + JSON.stringify(label) + '\\n'); },
  dpEnd() { __labOut('\\n' + __labM + 'DP_END\\n'); },
}), enumerable: false });
${
  natives
    ? `function __labCal(a) { return a + 1; }
%PrepareFunctionForOptimization(__labCal); __labCal(1); __labCal(2);
const __labS0 = %GetOptimizationStatus(__labCal);
%OptimizeFunctionOnNextCall(__labCal); __labCal(3);
const __labS1 = %GetOptimizationStatus(__labCal);
__labOut(__labM + 'CAL ' + JSON.stringify([__labS0, __labS1]) + '\\n');
`
    : ''
}process.on('exit', function (code) { __labOut(__labM + 'MARK USER_END\\n'); });
__labOut(__labM + 'MARK USER_BEGIN\\n');
try { require('./user.cjs'); }
catch (e) { __labOut(__labM + 'ERROR ' + JSON.stringify(String((e && e.stack) || e)) + '\\n'); process.exitCode = 1; }
`;
}

/* ------------------------------------------------------------------ run */

/**
 * @param {{code:string, flags:string[], natives?:boolean, appendix?:string, timeoutMs?:number, maxOutput?:number}} o
 * @returns {Promise<{stdout:string, stderr:string, exitCode:number|null, signal:string|null, timedOut:boolean,
 *                    truncated:boolean, args:string[], dir:string, durationMs:number}>}
 */
export async function runSnippet({ code, flags = [], natives = false, appendix = '', timeoutMs = DEFAULT_TIMEOUT_MS, maxOutput = DEFAULT_MAX_OUTPUT }) {
  await acquire();
  let dir = null;
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rtlab-v8-'));
    // .cjs: CommonJS regardless of any package.json "type" above the temp dir.
    // The user's code is written byte-for-byte first, so V8 source positions = offsets in the editor.
    await fs.writeFile(path.join(dir, 'user.cjs'), code + (appendix ? '\n' + appendix : ''), 'utf8');
    await fs.writeFile(path.join(dir, 'main.cjs'), buildPrelude({ natives }), 'utf8');
    const args = [...flags, 'main.cjs'];
    const started = Date.now();
    const res = await new Promise((resolve) => {
      let child;
      try {
        child = spawn(process.execPath, args, { cwd: dir, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (err) {
        resolve({ stdout: '', stderr: String(err?.message || err), exitCode: null, signal: null, timedOut: false, truncated: false });
        return;
      }
      const out = [];
      const errChunks = [];
      let outLen = 0;
      let errLen = 0;
      let truncated = false;
      let timedOut = false;
      let done = false;
      const kill = () => {
        try {
          child.kill('SIGKILL');
        } catch {}
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeoutMs);
      child.stdout.on('data', (c) => {
        if (outLen >= maxOutput) return;
        const room = maxOutput - outLen;
        out.push(c.length > room ? c.subarray(0, room) : c);
        outLen += Math.min(c.length, room);
        if (outLen >= maxOutput) {
          truncated = true;
          kill();
        }
      });
      child.stderr.on('data', (c) => {
        if (errLen >= maxOutput) return;
        const room = maxOutput - errLen;
        errChunks.push(c.length > room ? c.subarray(0, room) : c);
        errLen += Math.min(c.length, room);
        if (errLen >= maxOutput) {
          truncated = true;
          kill();
        }
      });
      const finish = (exitCode, signal, extraErr = '') => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8') + extraErr,
          exitCode,
          signal,
          timedOut,
          truncated,
        });
      };
      child.stdout.on('error', () => {});
      child.stderr.on('error', () => {});
      child.on('error', (err) => finish(null, null, String(err?.message || err)));
      child.on('close', (codeNum, signal) => finish(codeNum, signal));
    });
    return { ...res, args, dir, durationMs: Date.now() - started };
  } finally {
    release();
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
