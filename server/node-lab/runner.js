// Runtime Lab — run code in a REAL Node.js child process and collect its trace.
//
//   const r = await runNode({ files: { 'main.js': code }, preload: [TRACER], env: { UV_THREADPOOL_SIZE: '2' } });
//   r → { events, stdout, stderr, exitCode, signal, timedOut, outputCapped, traceCapped, durationMs, node }
//
// Safety / portability rules (Windows · macOS · Linux):
//   - always process.execPath, never a shell; args passed as an array,
//   - every run gets its own temp dir under os.tmpdir() (user files in <tmp>/app, trace in <tmp>/trace.ndjson),
//     removed afterwards (with retries — Windows can hold file locks for a moment),
//   - hard timeout → kill (kill() = TerminateProcess on Windows, SIGTERM then SIGKILL on POSIX),
//   - stdout/stderr byte caps (kill when exceeded), trace size cap, concurrency limit,
//   - NODE_OPTIONS from the server's environment is NOT inherited (it could inject flags/loaders).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LAB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const TRACER = path.join(LAB_DIR, 'tracer.cjs');
export const CAPTURE = path.join(LAB_DIR, 'capture.cjs');
export const REC = path.join(LAB_DIR, 'rec.cjs');
export const EXPERIMENTS = path.join(LAB_DIR, 'experiments');

export const LIMITS = {
  defaultTimeoutMs: 8000,
  maxTimeoutMs: 20000,
  maxOutput: 256 * 1024,
  maxTraceBytes: 16 * 1024 * 1024,
  maxEvents: 20000,
  maxFiles: 12,
  maxFileBytes: 200 * 1024,
  maxTotalBytes: 400 * 1024,
  maxConcurrent: Math.max(2, Math.min(4, (os.cpus()?.length || 2) - 1)),
  maxQueue: 16,
};

/**
 * Error with an HTTP status, understood by server.js (err.status).
 * `message` may be a plain string or a bilingual { en, hi } value: err.message is the English text,
 * err.hi the Hinglish one; route() sends the one matching the UI language (ctx.lang).
 */
export class LabError extends Error {
  constructor(status, message) {
    const bil = message != null && typeof message === 'object';
    super(bil ? message.en : message);
    this.status = status;
    if (bil && message.hi) this.hi = message.hi;
  }
}

/** Bilingual message value for LabError / results: msg('English', 'Hinglish'). */
export const msg = (en, hi) => ({ en, hi });

/** Error text in the caller's language ('en' | 'hi'). */
export function errorText(err, lang = 'en') {
  return lang === 'hi' && err?.hi ? err.hi : err?.message || String(err);
}

/* ------------------------------------------------------------------ concurrency gate */
let active = 0;
const waiting = [];
function acquire(signal) {
  if (active < LIMITS.maxConcurrent) {
    active++;
    return Promise.resolve();
  }
  if (waiting.length >= LIMITS.maxQueue) throw new LabError(429, msg('The lab is busy (too many runs at once). Please try again in a moment.', 'Lab busy hai (bahut saare runs ek saath). Thodi der baad try karo.'));
  return new Promise((resolve, reject) => {
    const w = { resolve, reject };
    waiting.push(w);
    signal?.addEventListener?.('abort', () => {
      const i = waiting.indexOf(w);
      if (i >= 0) {
        waiting.splice(i, 1);
        reject(new LabError(499, 'aborted'));
      }
    });
  });
}
function release() {
  const next = waiting.shift();
  if (next) next.resolve();
  else active = Math.max(0, active - 1);
}
export function gateStats() {
  return { active, waiting: waiting.length, max: LIMITS.maxConcurrent };
}

/* ------------------------------------------------------------------ helpers */
const FILE_RE = /^(?:[A-Za-z0-9_][\w.-]{0,63}\/){0,3}[A-Za-z0-9_][\w.-]{0,63}$/;

function validateFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new LabError(400, msg('files must be an object { name: content }', 'files ek object hona chahiye { name: content }'));
  const entries = Object.entries(files);
  if (entries.length > LIMITS.maxFiles) throw new LabError(400, msg(`At most ${LIMITS.maxFiles} files are allowed`, `Max ${LIMITS.maxFiles} files allowed hain`));
  let total = 0;
  for (const [name, content] of entries) {
    if (!FILE_RE.test(name) || name.split('/').some((p) => p === '..' || p === '.')) throw new LabError(400, msg(`Invalid file name: ${name}`, `File ka naam galat hai: ${name}`));
    if (typeof content !== 'string') throw new LabError(400, msg(`File ${name}: content must be a string`, `File ${name}: content string hona chahiye`));
    const bytes = Buffer.byteLength(content);
    if (bytes > LIMITS.maxFileBytes) throw new LabError(400, msg(`File ${name} is too large (max ${LIMITS.maxFileBytes / 1024} KB)`, `File ${name} bahut badi hai (max ${LIMITS.maxFileBytes / 1024} KB)`));
    total += bytes;
  }
  if (total > LIMITS.maxTotalBytes) throw new LabError(400, msg('Code is too large', 'Code bahut bada hai'));
  return entries;
}

function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  } catch {
    // last resort: try again a bit later (Windows AV / file locks)
    setTimeout(() => {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch {}
    }, 1500).unref();
  }
}

/** All textual forms of a directory path that can show up in stack traces / output. */
function pathVariants(dir) {
  const set = new Set([dir]);
  try {
    set.add(fs.realpathSync(dir));
  } catch {}
  try {
    set.add(fs.realpathSync.native(dir));
  } catch {}
  for (const d of [...set]) {
    set.add(pathToFileURL(d).href);
    if (process.platform === 'win32') set.add(d.replace(/\\/g, '/'));
  }
  return [...set].sort((a, b) => b.length - a.length);
}

const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function makeSanitizer(appDir) {
  const flags = process.platform === 'win32' ? 'gi' : 'g';
  const rules = [];
  for (const v of pathVariants(appDir)) rules.push([new RegExp(escRe(v) + '[\\\\/]', flags), '']);
  for (const v of pathVariants(LAB_DIR)) rules.push([new RegExp(escRe(v) + '[\\\\/]', flags), '<lab>/']);
  return (text) => {
    let out = String(text ?? '');
    for (const [re, rep] of rules) out = out.replace(re, rep);
    return out;
  };
}

function parseTrace(file, maxBytes) {
  let raw = '';
  let truncated = false;
  try {
    const st = fs.statSync(file);
    if (st.size > maxBytes) {
      truncated = true;
      const fd = fs.openSync(file, 'r');
      const b = Buffer.alloc(maxBytes);
      fs.readSync(fd, b, 0, maxBytes, 0);
      fs.closeSync(fd);
      raw = b.toString('utf8');
    } else raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { events: [], truncated: false };
  }
  const events = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      /* torn last line after a hard kill */
    }
  }
  return { events, truncated };
}

/**
 * Compile-only syntax check of a CommonJS file (nothing is executed).
 * @returns {null | {message:string, line:number, col:number|null, text:string}}
 */
export function checkSyntax(code, filename = 'main.js') {
  try {
    vm.compileFunction(code, ['exports', 'require', 'module', '__filename', '__dirname'], { filename });
    return null;
  } catch (err) {
    if (!(err instanceof SyntaxError) && err?.name !== 'SyntaxError') return null;
    const stack = String(err.stack || '');
    const m = stack.match(new RegExp(`^${escRe(filename)}:(\\d+)\\n([^\\n]*)\\n(\\s*)\\^`, 'm'));
    const line = m ? Number(m[1]) : null;
    const col = m ? m[3].length + 1 : null;
    return { message: `${err.name}: ${err.message}`, line, col, text: m ? m[2] : '' };
  }
}

/* ------------------------------------------------------------------ the runner */
/**
 * @param {object} o
 * @param {Record<string,string>} [o.files]   user files written to <tmp>/app (cwd of the child)
 * @param {string} [o.entry]                  entry file: relative (inside app dir) or absolute (e.g. an experiment harness)
 * @param {string[]} [o.preload]              absolute paths passed with --require
 * @param {string[]} [o.nodeArgs]             extra node flags (validated by caller!)
 * @param {string[]} [o.args]                 argv for the script
 * @param {Record<string,string>} [o.env]     extra env vars (e.g. UV_THREADPOOL_SIZE)
 * @param {number} [o.timeoutMs]
 * @param {number} [o.maxEvents]
 * @param {boolean} [o.stopOnCap]
 * @param {AbortSignal} [o.signal]
 */
export async function runNode(o = {}) {
  const entries = validateFiles(o.files || {});
  const timeoutMs = Math.min(LIMITS.maxTimeoutMs, Math.max(200, Number(o.timeoutMs) || LIMITS.defaultTimeoutMs));
  const maxOutput = Math.min(LIMITS.maxOutput, Number(o.maxOutput) || LIMITS.maxOutput);
  const maxEvents = Math.min(100000, Number(o.maxEvents) || LIMITS.maxEvents);
  const signal = o.signal;
  if (signal?.aborted) throw new LabError(499, 'aborted');

  await acquire(signal);
  let root = null;
  try {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rtlab-node-')));
    const appDir = path.join(root, 'app');
    fs.mkdirSync(appDir);
    const names = new Set();
    for (const [name, content] of entries) {
      const p = path.join(appDir, ...name.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
      names.add(name);
    }
    if (!names.has('package.json')) fs.writeFileSync(path.join(appDir, 'package.json'), '{ "type": "commonjs" }\n');
    const traceFile = path.join(root, 'trace.ndjson');
    const entry = o.entry || 'main.js';
    const entryPath = path.isAbsolute(entry) ? entry : path.join(appDir, ...entry.split('/'));

    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(NODE_OPTIONS|NODE_INSPECT_.*|NODE_REPL_.*|UV_THREADPOOL_SIZE|NODE_DEBUG|NODE_DEBUG_NATIVE)$/i.test(k)) delete env[k];
    Object.assign(env, {
      RTLAB_DIR: appDir,
      RTLAB_TRACE: traceFile,
      RTLAB_MAX_EVENTS: String(maxEvents),
      RTLAB_STOP_ON_CAP: o.stopOnCap === false ? '0' : '1',
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    });
    for (const [k, v] of Object.entries(o.env || {})) if (v != null) env[k] = String(v);

    const argv = [];
    for (const p of o.preload || []) argv.push('--require', p);
    argv.push(...(o.nodeArgs || []), entryPath, ...(o.args || []).map(String));

    const sanitize = makeSanitizer(appDir);
    const t0 = process.hrtime.bigint();
    const result = await new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let outBytes = 0;
      let timedOut = false;
      let outputCapped = false;
      let aborted = false;
      let done = false;
      let child;
      try {
        child = spawn(process.execPath, argv, { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (err) {
        resolve({ spawnError: err.message });
        return;
      }
      let killTimer = null;
      const kill = () => {
        if (child.exitCode != null || child.signalCode != null) return;
        try {
          child.kill();
        } catch {}
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
        }, 1500);
      };
      const onData = (which) => (chunk) => {
        outBytes += chunk.length;
        if (outBytes > maxOutput) {
          if (!outputCapped) {
            outputCapped = true;
            kill();
          }
          return;
        }
        if (which === 'out') stdout += chunk.toString('utf8');
        else stderr += chunk.toString('utf8');
      };
      child.stdout.on('data', onData('out'));
      child.stderr.on('data', onData('err'));
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeoutMs);
      const onAbort = () => {
        aborted = true;
        kill();
      };
      signal?.addEventListener?.('abort', onAbort);

      const finish = (code, sig) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        signal?.removeEventListener?.('abort', onAbort);
        resolve({ exitCode: code, signal: sig, stdout, stderr, timedOut, outputCapped, aborted });
      };
      child.on('error', (err) => {
        stderr += `\n[spawn error] ${err.message}`;
        finish(null, null);
      });
      child.on('exit', (code, sig) => {
        // give stdio a moment to drain; grandchildren could keep the pipes open forever
        const t = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          finish(code, sig);
        }, 300);
        child.once('close', () => {
          clearTimeout(t);
          finish(code, sig);
        });
      });
    });
    const durationMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (result.spawnError) throw new LabError(500, `Could not start Node: ${result.spawnError}`);
    if (result.aborted) throw new LabError(499, 'aborted');

    const { events, truncated } = parseTrace(traceFile, LIMITS.maxTraceBytes);
    for (const ev of events) {
      if (ev.e === 'log' && ev.text) ev.text = sanitize(ev.text);
      if (ev.e === 'err') {
        ev.stack = sanitize(ev.stack);
        ev.msg = sanitize(ev.msg);
      }
    }
    return {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      outputCapped: result.outputCapped,
      traceCapped: events.some((e) => e.e === 'cap'),
      traceTruncated: truncated,
      durationMs: Math.round(durationMs * 10) / 10,
      timeoutMs,
      stdout: sanitize(result.stdout),
      stderr: sanitize(result.stderr),
      events,
    };
  } finally {
    if (root) rmrf(root);
    release();
  }
}

/** Build an AbortSignal that fires when the HTTP client goes away (tab closed / request aborted). */
export function clientSignal(ctx) {
  const ac = new AbortController();
  ctx.res.on('close', () => {
    if (!ctx.res.writableFinished) ac.abort();
  });
  return ac.signal;
}

/** Wrap a route handler: maps LabError/validation errors to JSON errors. */
export function route(method, p, fn) {
  return {
    method,
    path: p,
    handler: async (ctx) => {
      try {
        const out = await fn(ctx.body || {}, ctx);
        if (!ctx.res.headersSent) ctx.json(out);
      } catch (err) {
        if (ctx.res.headersSent || ctx.res.destroyed) return;
        const status = err.status || 500;
        if (status >= 500) console.error('[node-lab]', err);
        ctx.json({ error: errorText(err, ctx.lang) }, status === 499 ? 400 : status);
      }
    },
  };
}

/* ------------------------------------------------------------------ body validation */
export const v = {
  str(val, name, { max = 100000, def, allowEmpty = true } = {}) {
    if (val == null && def !== undefined) return def;
    if (typeof val !== 'string') throw new LabError(400, msg(`${name} must be a string`, `${name} string hona chahiye`));
    if (!allowEmpty && !val.trim()) throw new LabError(400, msg(`${name} is empty`, `${name} khaali hai`));
    if (val.length > max) throw new LabError(400, msg(`${name} is too long (max ${max} characters)`, `${name} bahut lamba hai (max ${max} characters)`));
    return val;
  },
  int(val, name, { min = 0, max = 1e9, def } = {}) {
    if ((val == null || val === '') && def !== undefined) return def;
    const n = Number(val);
    if (!Number.isFinite(n) || Math.floor(n) !== n) throw new LabError(400, msg(`${name} must be a whole number`, `${name} whole number hona chahiye`));
    if (n < min || n > max) throw new LabError(400, msg(`${name} must be between ${min} and ${max}`, `${name} ${min} aur ${max} ke beech hona chahiye`));
    return n;
  },
  num(val, name, { min = -1e12, max = 1e12, def } = {}) {
    if ((val == null || val === '') && def !== undefined) return def;
    const n = Number(val);
    if (!Number.isFinite(n) || n < min || n > max) throw new LabError(400, msg(`${name} must be a number between ${min} and ${max}`, `${name} ${min} aur ${max} ke beech ka number hona chahiye`));
    return n;
  },
  bool(val, name, { def = false } = {}) {
    if (val == null) return def;
    if (typeof val !== 'boolean') throw new LabError(400, msg(`${name} must be true or false`, `${name} true ya false hona chahiye`));
    return val;
  },
  oneOf(val, name, list, { def } = {}) {
    if (val == null && def !== undefined) return def;
    if (!list.includes(val)) throw new LabError(400, msg(`${name} must be one of: ${list.join(', ')}`, `${name} inme se ek hona chahiye: ${list.join(', ')}`));
    return val;
  },
};
