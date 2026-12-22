// Event Loop Phases — server side.
//   POST /api/node/event-loop/run     { code, timeoutMs? }       → traced run (async_hooks tracer)
//   POST /api/node/event-loop/repeat  { code, runs? }            → run N times WITHOUT tracer, compare outputs
import { runNode, checkSyntax, clientSignal, route, v, TRACER, LabError } from './runner.js';

const MAX_CODE = 60000;

export async function traceRun({ code, timeoutMs = 8000, env = {}, signal, maxEvents }) {
  const syntax = checkSyntax(code, 'main.js');
  if (syntax) return { syntaxError: syntax, events: [], node: process.version };
  return runNode({ files: { 'main.js': code }, preload: [TRACER], timeoutMs, env, signal, maxEvents });
}

/** Plain run (no tracer, no console patch): the most faithful timing. Returns stdout lines. */
export async function plainRun({ code, timeoutMs = 3000, signal }) {
  const r = await runNode({ files: { 'main.js': code }, preload: [], timeoutMs, signal, maxOutput: 64 * 1024 });
  return { lines: r.stdout.split(/\r?\n/).filter((l) => l.length), exitCode: r.exitCode, timedOut: r.timedOut, stderr: r.stderr.slice(0, 2000) };
}

export default [
  route('POST', '/api/node/event-loop/run', async (body, ctx) => {
    const code = v.str(body.code, 'code', { max: MAX_CODE, allowEmpty: false });
    const timeoutMs = v.int(body.timeoutMs, 'timeoutMs', { min: 500, max: 20000, def: 8000 });
    return traceRun({ code, timeoutMs, signal: clientSignal(ctx) });
  }),

  route('POST', '/api/node/event-loop/repeat', async (body, ctx) => {
    const code = v.str(body.code, 'code', { max: MAX_CODE, allowEmpty: false });
    const runs = v.int(body.runs, 'runs', { min: 2, max: 40, def: 20 });
    const syntax = checkSyntax(code, 'main.js');
    if (syntax) return { syntaxError: syntax };
    const signal = clientSignal(ctx);
    const outcomes = new Map();
    const t0 = Date.now();
    const results = [];
    // sequential on purpose: parallel runs would compete for CPU and skew the race
    for (let i = 0; i < runs; i++) {
      if (signal.aborted) throw new LabError(499, 'aborted');
      const r = await plainRun({ code, signal });
      results.push(r);
      const key = r.timedOut ? '(timeout)' : r.lines.join('\n');
      outcomes.set(key, (outcomes.get(key) || 0) + 1);
      if (Date.now() - t0 > 25000) break;
    }
    return {
      node: process.version,
      runs: results.length,
      outcomes: [...outcomes.entries()].map(([out, count]) => ({ lines: out ? out.split('\n') : [], count })).sort((a, b) => b.count - a.count),
      errors: results.filter((r) => r.exitCode !== 0).map((r) => r.stderr).slice(0, 2),
      ms: Date.now() - t0,
    };
  }),
];
