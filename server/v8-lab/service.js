// Runtime Lab — V8 lab service: validation + running + shaping parsed REAL V8 output into JSON.
import * as acorn from '../../public/vendor/acorn.mjs';
import { analyzeSource, IDENT_RE, lineColOf } from '../../public/modules/browser/v8/source.js';
import { runSnippet, filterSupported, DEFAULT_TIMEOUT_MS } from './runner.js';
import { parseStdout, decodeOptStatus, scrubPaths } from './parsers.js';
import { L, withLang } from '../../public/shared/i18n.js';

// Language: user-facing messages use L(). The browser's language comes per request (ctx.lang), so every
// synchronous step that can produce a message runs inside withLang(lang, …) (synchronous only — never across an await).
const inLang = (lang, fn) => withLang(lang === 'hi' ? 'hi' : 'en', fn);

export const MAX_CODE = 20_000;

/** Flags a request may add (exact strings). Mode-specific base flags are added by the server. */
export const ALLOWED_FLAGS = Object.freeze([
  '--trace-deopt-verbose',
  '--trace-baseline-batch-compilation',
  '--no-concurrent-recompilation',
  '--maglev',
  '--no-maglev',
  '--no-sparkplug',
  '--always-sparkplug',
  '--no-use-osr',
  '--no-turbofan',
  '--no-lazy-feedback-allocation',
]);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Validate { code, fn?, flags? }. Throws HttpError(400) with a message in the current language (see inLang). */
export function validateBody(body, { needFn = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, L('A JSON body is required: { code, … }', 'JSON body chahiye: { code, … }'));
  const { code } = body;
  if (typeof code !== 'string') throw new HttpError(400, L('`code` must be a string', '`code` string hona chahiye'));
  if (!code.trim()) throw new HttpError(400, L('The code is empty', 'Code khaali hai'));
  if (code.length > MAX_CODE) throw new HttpError(400, L(`The code is too large (${code.length} chars) — max ${MAX_CODE} chars`, `Code bahut bada hai (${code.length} chars) — max ${MAX_CODE} chars`));
  if (code.includes('\u0001')) throw new HttpError(400, L('The control character U+0001 is not allowed in the code', 'Code mein control character U+0001 allowed nahi hai'));
  let fn = null;
  if (needFn) {
    fn = body.fn ?? '';
    if (typeof fn !== 'string' || (fn !== '' && !IDENT_RE.test(fn)) || fn.length > 100)
      throw new HttpError(400, L('The function name must be a valid JS identifier (e.g. `add`), or "" (top-level/anonymous)', 'Function name valid JS identifier hona chahiye (e.g. `add`), ya "" (top-level/anonymous)'));
  }
  const flagsIn = body.flags ?? [];
  if (!Array.isArray(flagsIn) || flagsIn.length > 12) throw new HttpError(400, L('`flags` must be an array (max 12)', '`flags` array hona chahiye (max 12)'));
  for (const f of flagsIn) {
    if (typeof f !== 'string' || !ALLOWED_FLAGS.includes(f))
      throw new HttpError(400, L(`Flag not allowed: ${String(f).slice(0, 60)} (allowed: ${ALLOWED_FLAGS.join(' ')})`, `Flag allowed nahi hai: ${String(f).slice(0, 60)} (allowed: ${ALLOWED_FLAGS.join(' ')})`));
  }
  return { code, fn, flags: [...new Set(flagsIn)] };
}

export function versions() {
  return {
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    maglevBuild: process.config?.variables?.v8_enable_maglev ?? null,
    pointerCompression: process.config?.variables?.v8_enable_pointer_compression ?? null,
    platform: process.platform,
    arch: process.arch,
  };
}

function analyze(code) {
  const a = analyzeSource(code, acorn);
  if (!a.ok) {
    const e = new HttpError(422, `SyntaxError: ${a.error.message}${a.error.line ? ` (line ${a.error.line}:${(a.error.column ?? 0) + 1})` : ''}`);
    e.syntax = a.error;
    throw e;
  }
  return a;
}

/** Shared run + common response fields. */
async function execute({ code, baseFlags, flags, natives, appendix, analysis }) {
  const wanted = [...baseFlags, ...flags.filter((f) => !baseFlags.includes(f))];
  if (analysis.natives.length && !wanted.includes('--allow-natives-syntax')) wanted.push('--allow-natives-syntax');
  const { flags: used, skipped } = await filterSupported(wanted);
  const run = await runSnippet({ code, flags: used, natives, appendix, timeoutMs: DEFAULT_TIMEOUT_MS });
  const stdout = scrubPaths(run.stdout, run.dir);
  const stderr = scrubPaths(run.stderr, run.dir);
  const items = parseStdout(stdout);
  const beginIdx = items.findIndex((it) => it.type === 'marker' && it.name === 'USER_BEGIN');
  items.forEach((it, i) => (it.phase = beginIdx === -1 || i > beginIdx ? 'user' : 'bootstrap'));
  const err = items.find((it) => it.type === 'error');
  const errText = err ? String(err.text) : '';
  const errLine = firstUserLine(errText) ?? firstUserLine(stderr);
  return {
    items,
    common: {
      ok: !run.timedOut && run.exitCode === 0 && !err,
      raw: rawView(items, stdout),
      stderr,
      exitCode: run.exitCode,
      signal: run.signal,
      timedOut: run.timedOut,
      truncated: run.truncated,
      durationMs: run.durationMs,
      ...versions(),
      flags: used,
      skippedFlags: skipped,
      runtimeError: errText || (run.exitCode && stderr ? stderr.split('\n').find((l) => /Error/.test(l)) || null : null),
      runtimeErrorLine: errLine,
    },
  };
}

function firstUserLine(text) {
  const m = /user\.cjs:(\d+)/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

/** stdout with our markers turned back into what a human would have seen. */
function rawView(items, stdout) {
  const out = [];
  for (const it of items) {
    if (it.type === 'log') out.push(String(it.text));
    else if (it.type === 'text') out.push(it.text);
    else if (it.type === 'bytecode' || it.type === 'debugprint') out.push(it.raw);
    else if (it.type === 'trace') {
      out.push(it.line);
      if (it.positions) out.push(`            ;;; deoptimize at ${it.positions.map((p) => `<${p.file}:${p.line}:${p.column}>`).join(' inlined at ')}`);
      if (it.verbose) out.push(...it.verbose);
    } else if (it.type === 'error') out.push(String(it.text));
    else if (it.type === 'marker') out.push(`----- [lab] ${it.name} -----`);
  }
  const s = out.join('\n');
  return s.length ? s : stdout;
}

const userLogs = (items) => items.filter((i) => i.phase === 'user' && i.type === 'log').map(({ level, text }) => ({ level, text }));

/* ------------------------------------------------------------------ /api/v8/bytecode */
/** @param {object} body  @param {{lang?:'en'|'hi'}} [opts]  lang = UI language for messages (ctx.lang) */
export async function bytecode(body, { lang = 'en' } = {}) {
  const { code, fn, flags } = inLang(lang, () => validateBody(body, { needFn: true }));
  const analysis = inLang(lang, () => analyze(code));
  const { items, common } = await execute({
    code,
    analysis,
    baseFlags: ['--print-bytecode', `--print-bytecode-filter=${fn}`],
    flags: flags.filter((f) => ['--no-lazy-feedback-allocation'].includes(f)),
    natives: false,
  });
  const functions = items
    .filter((i) => i.type === 'bytecode')
    .map((b) => {
      const { type, raw, ...rest } = b;
      // positions from user.cjs are offsets into the editor text → add line/column
      for (const ins of rest.instructions || []) {
        if (ins.pos != null && ins.pos <= code.length && b.phase === 'user') Object.assign(ins, lineColOf(code, ins.pos));
      }
      return { ...rest, raw };
    });
  const userFns = functions.filter((f) => f.phase === 'user');
  return {
    ...common,
    parsed: {
      fn,
      functions: userFns,
      bootstrapCount: functions.length - userFns.length,
      logs: userLogs(items),
      knownFunctions: analysis.functionNames,
      params: paramsOf(analysis.ast, fn),
    },
  };
}

/** Parameter names of the first function called `fn` (a0, a1 … in bytecode). */
function paramsOf(ast, fn) {
  let found = null;
  const visit = (node) => {
    if (found || !node || typeof node.type !== 'string') return;
    const isFn = /Function/.test(node.type);
    if (isFn && node.id && node.id.name === fn) found = node;
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (k === 'loc') continue;
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v.type === 'string') {
        if (node.type === 'VariableDeclarator' && k === 'init' && /Function/.test(v.type) && node.id.name === fn && !found) found = v;
        if ((node.type === 'MethodDefinition' || node.type === 'Property') && k === 'value' && node.key?.name === fn && !found) found = v;
        visit(v);
      }
    }
  };
  visit(ast);
  if (!found) return [];
  return found.params.map((p) => (p.type === 'Identifier' ? p.name : p.type === 'AssignmentPattern' && p.left.type === 'Identifier' ? p.left.name : '…'));
}

/* ------------------------------------------------------------------ /api/v8/opt-trace */
export async function optTrace(body, { lang = 'en' } = {}) {
  const { code, flags } = inLang(lang, () => validateBody(body));
  const analysis = inLang(lang, () => analyze(code));
  const { items, common } = await execute({ code, analysis, baseFlags: ['--trace-opt', '--trace-deopt'], flags, natives: false });
  const userNames = new Set(analysis.functionNames.map((f) => f.name));
  const timeline = [];
  let bootstrapEvents = 0;
  let pendingBaseline = [];
  for (const it of items) {
    if (it.phase !== 'user') {
      if (it.type === 'trace') bootstrapEvents++;
      continue;
    }
    if (it.type === 'log') timeline.push({ t: 'log', level: it.level, text: String(it.text) });
    else if (it.type === 'error') timeline.push({ t: 'error', text: String(it.text) });
    else if (it.type === 'trace') {
      const { type, phase, verbose, ...ev } = it;
      if (ev.ev === 'baseline-enqueue') {
        if (userNames.has(ev.fn)) pendingBaseline.push(ev.fn);
        else continue;
      }
      if (ev.ev === 'baseline-batch') {
        if (!pendingBaseline.length) continue;
        ev.functions = pendingBaseline;
        pendingBaseline = [];
      }
      if (ev.ev === 'baseline-other' || ev.ev === 'deopt-end') continue;
      ev.user = ev.fn == null ? true : ev.fn === '' ? null : userNames.has(ev.fn);
      if (ev.positions) {
        ev.positions = ev.positions.map((p) => ({ ...p, user: /user\.cjs$/.test(p.file), file: p.file.replace(/^.*[\\/]/, '') }));
        const up = ev.positions.find((p) => p.user);
        if (up) ev.sourceLine = up.line;
      }
      if (verbose) ev.verboseLines = verbose.length;
      timeline.push({ t: 'trace', ...ev });
    } else if (it.type === 'text' && it.text.trim()) timeline.push({ t: 'text', text: it.text });
  }
  return {
    ...common,
    parsed: {
      timeline: timeline.slice(0, 3000),
      timelineTruncated: timeline.length > 3000,
      bootstrapEvents,
      summary: summarize(timeline),
      knownFunctions: analysis.functionNames,
    },
  };
}

function summarize(timeline) {
  const per = new Map();
  const get = (fn) => {
    const k = fn === '' ? '(anonymous / top-level)' : fn;
    if (!per.has(k)) per.set(k, { fn: k, marks: 0, optimized: [], deopts: [], baseline: false, final: 'Ignition' });
    return per.get(k);
  };
  for (const e of timeline) {
    if (e.t !== 'trace') continue;
    if (e.ev === 'baseline-batch') for (const f of e.functions || []) get(f).baseline = true;
    if (e.fn == null || e.user === false) continue;
    const s = get(e.fn);
    if (e.ev === 'mark') s.marks++;
    if (e.ev === 'compiled') {
      s.optimized.push(e.target + (e.osr ? ' (OSR)' : ''));
      s.final = e.target;
    }
    if (e.ev === 'deopt') {
      s.deopts.push(e.reason || e.kind);
      s.final = 'Ignition (after deopt)';
    }
  }
  return [...per.values()];
}

/* ------------------------------------------------------------------ /api/v8/natives */
const MAX_PROBE = 12;

/** Code appended AFTER the user's code (offsets of user code unchanged) to inspect top-level bindings. */
export function buildProbe(topLevel) {
  const fns = topLevel.functions.filter((n) => IDENT_RE.test(n) && !n.startsWith('__lab')).slice(0, MAX_PROBE);
  const vars = topLevel.variables.filter((n) => IDENT_RE.test(n) && !n.startsWith('__lab')).slice(0, MAX_PROBE);
  const L = [];
  L.push(';/* ---- Runtime Lab probe (auto-added after your code) ---- */');
  L.push('{ const __L = globalThis.__lab; if (__L) {');
  L.push("  __L.data('PROBE', 'begin');");
  for (const n of fns) {
    L.push(`  try { if (typeof ${n} === 'function') __L.data('STATUS', { name: ${JSON.stringify(n)}, status: %GetOptimizationStatus(${n}) }); } catch (e) {}`);
  }
  const isObj = (n) => `(typeof ${n} === 'object' && ${n} !== null)`;
  for (const n of vars) {
    L.push(
      `  try { if (${isObj(n)}) {` +
        ` const __arr = Array.isArray(${n});` +
        ` __L.data('OBJ', { name: ${JSON.stringify(n)}, isArray: __arr, length: __arr ? ${n}.length : null, fast: %HasFastProperties(${n}),` +
        ` smi: %HasSmiElements(${n}), double: %HasDoubleElements(${n}), object: %HasObjectElements(${n}), holey: %HasHoleyElements(${n}), dictElements: %HasDictionaryElements(${n}) });` +
        ` if (!__arr || ${n}.length <= 64) { __L.dpBegin(${JSON.stringify(n)}); %DebugPrint(${n}); __L.dpEnd(); } } } catch (e) {}`
    );
  }
  for (let i = 0; i < vars.length; i++) {
    for (let j = i + 1; j < vars.length; j++) {
      const a = vars[i];
      const b = vars[j];
      L.push(`  try { if (${isObj(a)} && ${isObj(b)}) __L.data('SAME', { a: ${JSON.stringify(a)}, b: ${JSON.stringify(b)}, same: %HaveSameMap(${a}, ${b}) }); } catch (e) {}`);
    }
  }
  L.push("  __L.data('PROBE', 'end');");
  L.push('} }');
  return { code: L.join('\n'), functions: fns, variables: vars };
}

export async function natives(body, { lang = 'en' } = {}) {
  const { code, flags } = inLang(lang, () => validateBody(body));
  const analysis = inLang(lang, () => analyze(code));
  const probe = buildProbe(analysis.topLevel);
  const { items, common } = await execute({ code, analysis, baseFlags: ['--allow-natives-syntax'], flags, natives: true, appendix: probe.code });
  const cal = items.find((i) => i.type === 'data' && i.kind === 'CAL');
  const calibration = cal && Array.isArray(cal.data) ? describeCalibration(cal.data) : null;
  const functions = [];
  const objects = [];
  const sameMap = [];
  const userDebugPrints = [];
  let inProbe = false;
  const byName = new Map();
  for (const it of items) {
    if (it.phase !== 'user') continue;
    if (it.type === 'data' && it.kind === 'PROBE') {
      inProbe = it.data === 'begin';
      continue;
    }
    if (it.type === 'data' && it.kind === 'STATUS') functions.push({ name: it.data.name, status: it.data.status, decoded: decodeOptStatus(it.data.status) });
    else if (it.type === 'data' && it.kind === 'OBJ') {
      const d = it.data;
      const o = { ...d, elementsKind: elementsKindFrom(d), debug: null };
      objects.push(o);
      byName.set(d.name, o);
    } else if (it.type === 'data' && it.kind === 'SAME') sameMap.push(it.data);
    else if (it.type === 'debugprint') {
      const { type, raw, phase, ...dp } = it;
      if (inProbe && it.label && byName.has(it.label)) byName.get(it.label).debug = { ...dp, raw };
      else userDebugPrints.push({ ...dp, raw });
    }
  }
  // group objects by real Map address (same address in one process = same hidden class)
  const groups = [];
  for (const o of objects) {
    const addr = o.debug?.mapAddress;
    if (!addr) continue;
    let g = groups.find((x) => x.mapAddress === addr);
    if (!g) groups.push((g = { mapAddress: addr, mapDesc: o.debug.mapDesc, members: [] }));
    g.members.push(o.name);
  }
  return {
    ...common,
    parsed: {
      calibration,
      functions,
      objects,
      sameMap,
      mapGroups: groups,
      userDebugPrints,
      logs: userLogs(items).filter((l) => true),
      probed: { functions: probe.functions, variables: probe.variables },
    },
  };
}

function elementsKindFrom(d) {
  if (d.dictElements) return 'DICTIONARY_ELEMENTS';
  const base = d.smi ? 'SMI_ELEMENTS' : d.double ? 'DOUBLE_ELEMENTS' : d.object ? 'ELEMENTS' : null;
  if (!base) return null;
  return `${d.holey ? 'HOLEY' : 'PACKED'}_${base}`;
}

function describeCalibration([s0, s1]) {
  const a = decodeOptStatus(s0);
  const b = decodeOptStatus(s1);
  const ok = a.bits.some((x) => x.name === 'Interpreted') && b.bits.some((x) => x.name === 'Optimized');
  return { interpreted: s0, optimized: s1, layoutVerified: ok, note: ok ? 'Bit layout verified on this V8' : 'Bit layout differs from the expected one — decoded names may be wrong on this V8 version' };
}

export async function info() {
  const { flags, skipped } = await filterSupported([...ALLOWED_FLAGS]);
  return { ok: true, ...versions(), allowedFlags: ALLOWED_FLAGS, supportedFlags: flags, unsupportedFlags: skipped, maxCode: MAX_CODE };
}
