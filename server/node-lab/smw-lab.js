// Streams, Modules & Workers — server side (/api/node/streams|modules|workers/run).
// Every run is a REAL Node child process (runner.js) with a small instrumentation preload:
//   streams → experiments/streams-trace.cjs (wraps stream prototypes; user code = main.js)
//   modules → experiments/modules-trace.cjs (wraps Module._load/_resolveFilename/_compile; user project = files)
//   workers → experiments/workers.cjs       (harness entry; user CPU work function = work.js)
import path from 'node:path';
import { runNode, checkSyntax, clientSignal, route, v, CAPTURE, EXPERIMENTS, LabError, msg } from './runner.js';

const STREAMS_TRACE = path.join(EXPERIMENTS, 'streams-trace.cjs');
const MODULES_TRACE = path.join(EXPERIMENTS, 'modules-trace.cjs');
const WORKERS = path.join(EXPERIMENTS, 'workers.cjs');
const MAX_CODE = 40000;

/* ------------------------------------------------------------------ streams */
export async function runStreams(body, signal) {
  const code = v.str(body.code, 'code', { max: MAX_CODE, allowEmpty: false });
  const p = body.params || {};
  const params = {
    hwm: v.int(p.hwm, 'params.hwm', { min: 1, max: 1024 * 1024, def: 4096 }),
    chunkSize: v.int(p.chunkSize, 'params.chunkSize', { min: 1, max: 1024 * 1024, def: 1024 }),
    chunks: v.int(p.chunks, 'params.chunks', { min: 1, max: 2000, def: 40 }),
    delay: v.int(p.delay, 'params.delay', { min: 0, max: 200, def: 10 }),
  };
  const sampleMs = v.int(body.sampleMs, 'sampleMs', { min: 2, max: 50, def: 5 });
  const syntax = checkSyntax(code, 'main.js');
  if (syntax) return { syntaxError: { ...syntax, file: 'main.js' }, events: [], params };
  const r = await runNode({
    files: { 'main.js': code },
    preload: [STREAMS_TRACE],
    env: { RTLAB_PARAMS: JSON.stringify({ params, sampleMs }) },
    timeoutMs: v.int(body.timeoutMs, 'timeoutMs', { min: 1000, max: 15000, def: 10000 }),
    maxEvents: 40000,
    signal,
  });
  return { ...r, params };
}

/* ------------------------------------------------------------------ modules */
const MOD_FILE_RE = /^(?:[a-z0-9_][\w-]{0,30}\.(?:js|cjs|json)|node_modules\/[a-z0-9_][\w.-]{0,30}\/(?:[a-z0-9_][\w-]{0,30}\.(?:js|cjs|json)))$/i;

export async function runModules(body, signal) {
  const files = body.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new LabError(400, msg('files must be an object { "index.js": "…" }', 'files ek object hona chahiye { "index.js": "…" }'));
  const names = Object.keys(files);
  if (names.length < 1 || names.length > 6) throw new LabError(400, msg('The project must have 1–6 files', 'Project mein 1–6 files honi chahiye'));
  if (!names.includes('index.js')) throw new LabError(400, msg('index.js (the entry file) is required', 'index.js (entry file) zaroori hai'));
  for (const n of names) {
    if (!MOD_FILE_RE.test(n)) throw new LabError(400, msg(`File name not allowed: ${n} (e.g. a.js, utils.js, data.json, node_modules/pkg/index.js)`, `File name allowed nahi: ${n} (e.g. a.js, utils.js, data.json, node_modules/pkg/index.js)`));
    if (n === 'package.json') throw new LabError(400, msg('A root package.json is not allowed (the lab project must stay CommonJS)', 'Root package.json allowed nahi (lab project CommonJS hi rehna chahiye)'));
    v.str(files[n], `files[${n}]`, { max: MAX_CODE });
  }
  for (const n of names) {
    if (/\.json$/i.test(n)) {
      try {
        JSON.parse(files[n]);
      } catch (err) {
        return { syntaxError: { file: n, message: `JSON parse error: ${err.message}`, line: null, col: null, text: '' }, events: [] };
      }
    } else {
      const se = checkSyntax(files[n], n);
      if (se) return { syntaxError: { ...se, file: n }, events: [] };
    }
  }
  return runNode({ files, entry: 'index.js', preload: [MODULES_TRACE], timeoutMs: 6000, maxEvents: 20000, signal });
}

/* ------------------------------------------------------------------ workers */
export async function runWorkers(body, signal) {
  const exp = v.oneOf(body.exp, 'exp', ['block', 'message', 'atomics'], { def: 'block' });
  const p = body.params || {};
  let params;
  const files = {};
  if (exp === 'block') {
    const workCode = v.str(body.workCode, 'workCode', { max: MAX_CODE, allowEmpty: false });
    const se = checkSyntax(workCode, 'work.js');
    if (se) return { syntaxError: { ...se, file: 'work.js' }, events: [], exp };
    files['work.js'] = workCode;
    const modes = Array.isArray(p.modes) ? p.modes.filter((m) => m === 'main' || m === 'worker') : ['main', 'worker'];
    params = {
      exp,
      n: v.int(p.n, 'params.n', { min: 1, max: 50_000_000, def: 3_000_000 }),
      hbMs: v.int(p.hbMs, 'params.hbMs', { min: 2, max: 50, def: 10 }),
      gapMs: v.int(p.gapMs, 'params.gapMs', { min: 50, max: 500, def: 150 }),
      modes: modes.length ? modes : ['main', 'worker'],
    };
  } else if (exp === 'message') {
    params = {
      exp,
      bytes: v.int(p.bytes, 'params.bytes', { min: 16, max: 16 * 1024 * 1024, def: 1024 * 1024 }),
      count: v.int(p.count, 'params.count', { min: 1, max: 20, def: 5 }),
      payload: v.oneOf(p.payload, 'params.payload', ['buffer', 'object', 'string'], { def: 'buffer' }),
    };
  } else {
    const modes = Array.isArray(p.modes) ? p.modes.filter((m) => m === 'plain' || m === 'atomic') : ['plain', 'atomic'];
    params = {
      exp,
      workers: v.int(p.workers, 'params.workers', { min: 1, max: 8, def: 4 }),
      iterations: v.int(p.iterations, 'params.iterations', { min: 1, max: 5_000_000, def: 1_000_000 }),
      modes: modes.length ? modes : ['plain', 'atomic'],
    };
  }
  const r = await runNode({
    files,
    entry: WORKERS,
    preload: [CAPTURE],
    env: { RTLAB_PARAMS: JSON.stringify(params) },
    timeoutMs: 15000,
    maxEvents: 20000,
    signal,
  });
  return { ...r, exp, params };
}

export default [
  route('POST', '/api/node/streams/run', (body, ctx) => runStreams(body, clientSignal(ctx))),
  route('POST', '/api/node/modules/run', (body, ctx) => runModules(body, clientSignal(ctx))),
  route('POST', '/api/node/workers/run', (body, ctx) => runWorkers(body, clientSignal(ctx))),
];
