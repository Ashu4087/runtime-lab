// Runtime Lab — Browser engine public API.
//
//   import { runTrace } from './engine/index.js';
//   const r = runTrace(code, { maxSteps: 5000, html, userEvents: [{ at: 50, selector: '#btn', type: 'click' }] });
//   r.steps     → immutable snapshots (replay with the shared Player)
//   r.console   → console lines (each step has consoleLen = how many were printed by then)
//   r.timeline  → main-thread events {type, start, end, label}   r.frames → rendered frames
//   r.syntaxError / r.stop (step cap, starvation …) / r.internalError
import { parse } from '../../../vendor/acorn.mjs';
import { Interpreter } from './interpreter.js';
import { BrowserHost, FRAME_MS, DEFAULT_HTML } from './host.js';
import { T, bi } from './lang.js';

export { FRAME_MS, DEFAULT_HTML };

export function parseCode(code) {
  try {
    const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowHashBang: true });
    return { ast };
  } catch (e) {
    const line = e.loc?.line ?? null;
    const col = e.loc?.column ?? null;
    let message = String(e.message || e).replace(/\s*\(\d+:\d+\)\s*$/, '');
    let hint = '';
    if (/await/.test(message) || (/Unexpected/.test(message) && /\bawait\b/.test(code.split('\n')[(line || 1) - 1] || ''))) {
      hint = bi(
        'Top-level `await` only works in ES modules; this is a classic <script> — wrap the code in `async function main(){ … }`.',
        'Top-level `await` sirf ES modules mein chalta hai; yahan classic <script> hai — code ko `async function main(){ … }` mein wrap karo.'
      );
    }
    return { syntaxError: { message, line, col, hint } };
  }
}

export function runTrace(code, opts = {}) {
  const t0 = Date.now();
  const p = parseCode(code);
  if (p.syntaxError) return { syntaxError: p.syntaxError, steps: [], console: [], timeline: [], frames: [] };
  const host = new BrowserHost(opts);
  const interp = new Interpreter(host, { source: code, maxDepth: opts.maxDepth, maxOps: opts.maxOps, maxMs: opts.maxMs });
  const internalError = host.run(p.ast);
  const steps = host.steps;
  // post-process: line of the next step (for "next line" hints in the editor)
  const out = steps.map((s, i) => {
    let next = null;
    for (let j = i + 1; j < steps.length; j++) if (steps[j].line != null) {
      next = steps[j].line;
      break;
    }
    return Object.freeze({ ...s, nextLine: next });
  });
  return {
    steps: out,
    console: host.console,
    timeline: host.timeline,
    frames: host.frames,
    stop: host.stopReason,
    internalError: internalError ? String(internalError.stack || internalError) : null,
    stats: {
      ms: Date.now() - t0,
      steps: steps.length,
      virtualTime: host.time,
      tasks: host.tasksRun,
      frames: host.frames.length,
      dropped: host.frames.reduce((a, f) => a + f.dropped, 0),
      longTasks: host.longTasks,
      forcedLayouts: host.forcedLayouts,
    },
  };
}

/** just the console output lines (text) — handy for tests / predict mode */
export function consoleOutput(result, kinds = ['log', 'info', 'warn', 'error']) {
  return result.console.filter((l) => kinds.includes(l.kind)).map((l) => T(l.text));
}
