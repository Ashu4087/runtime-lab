// Runtime Lab — routes for "V8 Engine Internals → Real V8" mode.
// Each POST runs the user's snippet in a fresh child `node` (process.execPath, no shell) with
// V8 diagnostic flags and returns { ok, parsed, raw, stderr, exitCode, timedOut, nodeVersion, v8Version, flags, … }.
// Messages follow the UI language (ctx.lang, from the x-lab-lang header); data that the browser may re-render
// after a language switch (e.g. status bit infos) is sent as { en, hi }.
import { bytecode, optTrace, natives, info, HttpError } from '../v8-lab/service.js';

function wrap(fn) {
  return async (ctx) => {
    try {
      const result = await fn(ctx.body, { lang: ctx.lang === 'hi' ? 'hi' : 'en' });
      ctx.json(result);
    } catch (err) {
      if (err instanceof HttpError || err?.status) {
        ctx.json({ ok: false, error: err.message, syntax: err.syntax || null }, err.status || 400);
        return;
      }
      throw err;
    }
  };
}

export default [
  { method: 'GET', path: '/api/v8/info', handler: async (ctx) => ctx.json(await info()) },
  { method: 'POST', path: '/api/v8/bytecode', handler: wrap(bytecode) },
  { method: 'POST', path: '/api/v8/opt-trace', handler: wrap(optTrace) },
  { method: 'POST', path: '/api/v8/natives', handler: wrap(natives) },
];
