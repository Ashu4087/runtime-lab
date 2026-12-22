// Test helpers: run a snippet natively (child Node process) and in the lab interpreter, compare console.log order.
import { execFileSync } from 'node:child_process';
import { runTrace, consoleOutput } from '../../public/modules/browser/engine/index.js';

/** Run code in a real Node process; returns stdout lines. Unhandled rejections are swallowed (browser keeps going). */
export function runNative(code) {
  const prelude = "process.on('unhandledRejection', () => {}); process.on('uncaughtException', (e) => { console.log('UNCAUGHT ' + (e && e.message)); });\n";
  // keep a leading 'use strict' directive first so strictness matches
  const m = /^\s*(['"])use strict\1;?/.exec(code);
  const full = m ? m[0] + '\n' + prelude + code.slice(m[0].length) : prelude + code;
  const out = execFileSync(process.execPath, ['-e', full], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\n').filter((l, i, a) => !(i === a.length - 1 && l === ''));
}

/** Run code in the lab interpreter; returns console.log lines (only `log` kind, like stdout). */
export function runLab(code, opts = {}) {
  const r = runTrace(code, { maxSteps: 20_000, ...opts });
  if (r.syntaxError) throw new Error(`syntax error: ${r.syntaxError.message} @${r.syntaxError.line}`);
  if (r.internalError) throw new Error(`internal error: ${r.internalError}`);
  return { lines: consoleOutput(r, ['log']).flatMap((l) => l.split('\n')), result: r };
}
