// Runtime Lab — V8 lab route: request validation + REAL integration runs (spawns the local `node`).
// Run: node --test tests/browser/v8*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import routes from '../../server/routes/v8-lab.js';
import { validateBody, buildProbe, ALLOWED_FLAGS, MAX_CODE } from '../../server/v8-lab/service.js';
import { runSnippet, filterSupported, buildPrelude } from '../../server/v8-lab/runner.js';
import { withLang } from '../../public/shared/i18n.js';

const handler = (method, path) => routes.find((r) => r.method === method && r.path === path).handler;

/** Fake ctx exactly like server.js builds it. */
async function call(method, path, body, lang = 'en') {
  let out = null;
  const ctx = {
    req: {},
    res: {},
    body,
    query: new URLSearchParams(),
    root: process.cwd(),
    lang,
    L: (en, hi) => (lang === 'hi' && hi != null ? hi : en),
    json: (obj, status = 200) => (out = { status, body: obj }),
    error: (status, message) => (out = { status, body: { error: message } }),
  };
  await handler(method, path)(ctx);
  return out;
}

test('routes are registered under /api/v8/…', () => {
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path}`).sort(), ['GET /api/v8/info', 'POST /api/v8/bytecode', 'POST /api/v8/natives', 'POST /api/v8/opt-trace']);
});

test('validation: code / fn / flags', async () => {
  assert.throws(() => validateBody(null), /JSON body/);
  assert.throws(() => validateBody({ code: 42 }), /string/);
  assert.throws(() => validateBody({ code: '   ' }), /empty/);
  assert.throws(() => validateBody({ code: 'x'.repeat(MAX_CODE + 1) }), /too large/);
  assert.throws(() => withLang('hi', () => validateBody({ code: '   ' })), /khaali/);
  assert.throws(() => withLang('hi', () => validateBody({ code: 'x'.repeat(MAX_CODE + 1) })), /bahut bada/);
  assert.throws(() => validateBody({ code: 'a\u0001b' }), /U\+0001/);
  for (const fn of ['a b', '1abc', '--print-bytecode', 'x;rm', 5]) assert.throws(() => validateBody({ code: 'f()', fn }, { needFn: true }), /identifier/, String(fn));
  assert.equal(validateBody({ code: 'f()', fn: '' }, { needFn: true }).fn, '');
  assert.equal(validateBody({ code: 'f()', fn: '$_ok1' }, { needFn: true }).fn, '$_ok1');
  for (const flags of [['--allow-natives-syntax'], ['--foo'], ['--trace-opt; rm -rf'], 'nope', [1]]) assert.throws(() => validateBody({ code: 'f()', flags }), /flag|array/i, JSON.stringify(flags));
  assert.deepEqual(validateBody({ code: 'f()', flags: ['--no-concurrent-recompilation', '--no-concurrent-recompilation'] }).flags, ['--no-concurrent-recompilation']);
  assert.ok(ALLOWED_FLAGS.every((f) => /^--[a-z-]+$/.test(f)));

  const bad = await call('POST', '/api/v8/bytecode', { code: 'f()', fn: 'not valid' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /identifier/);
  const syn = await call('POST', '/api/v8/opt-trace', { code: 'function (' });
  assert.equal(syn.status, 422);
  assert.equal(syn.body.syntax.line, 1);
});

test('language: route messages follow ctx.lang (x-lab-lang header)', async () => {
  const en = await call('POST', '/api/v8/bytecode', { code: '   ', fn: '' });
  assert.equal(en.status, 400);
  assert.equal(en.body.error, 'The code is empty');
  const hi = await call('POST', '/api/v8/bytecode', { code: '   ', fn: '' }, 'hi');
  assert.equal(hi.body.error, 'Code khaali hai');
  const badHi = await call('POST', '/api/v8/natives', { code: 'f()', flags: ['--foo'] }, 'hi');
  assert.match(badHi.body.error, /^Flag allowed nahi hai: --foo/);
  const esmEn = await call('POST', '/api/v8/opt-trace', { code: 'import x from "y";' });
  assert.equal(esmEn.status, 422);
  assert.match(esmEn.body.error, /remove import\/export/);
  const esmHi = await call('POST', '/api/v8/opt-trace', { code: 'import x from "y";' }, 'hi');
  assert.match(esmHi.body.error, /import\/export hata do/);
  // the language never leaks into the next request (withLang is synchronous and restores)
  const again = await call('POST', '/api/v8/bytecode', { code: '' });
  assert.equal(again.body.error, 'The code is empty');
});

test('probe code is appended after user code and only uses validated identifiers', () => {
  const p = buildProbe({ functions: ['add', '__labX', 'ok$'], variables: ['a', 'b'] });
  assert.deepEqual(p.functions, ['add', 'ok$']);
  assert.match(p.code, /%GetOptimizationStatus\(add\)/);
  assert.match(p.code, /%HaveSameMap\(a, b\)/);
  assert.match(buildPrelude({ natives: true }), /%OptimizeFunctionOnNextCall\(__labCal\)/);
  assert.doesNotMatch(buildPrelude({ natives: false }), /%/);
});

const SNIPPET = `function add(a, b) {
  return a + b;
}
const p1 = { x: 1, y: 2 };
const p2 = { x: 3, y: 4 };
const p3 = { y: 5, x: 6 };
const arr = [1, 2, 3];
arr.push(1.5);
for (let i = 0; i < 20000; i++) add(i, 1);
console.log('smi done');
add(1.5, 2);
console.log('done');
`;

test('integration: /api/v8/bytecode returns REAL Ignition bytecode with source lines', async () => {
  const r = await call('POST', '/api/v8/bytecode', { code: SNIPPET, fn: 'add' });
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.ok, true, b.stderr);
  assert.equal(b.nodeVersion, process.version);
  assert.equal(b.v8Version, process.versions.v8);
  assert.equal(b.timedOut, false);
  assert.deepEqual(b.flags, ['--print-bytecode', '--print-bytecode-filter=add']);
  const fn = b.parsed.functions[0];
  assert.equal(fn.name, 'add');
  assert.deepEqual(fn.instructions.map((i) => i.opcode), ['Ldar', 'Add', 'Return']);
  const add = fn.instructions[1];
  assert.equal(add.line, 2, 'source position mapped to the editor line');
  assert.equal(SNIPPET.slice(add.pos, add.pos + 1), '+');
  assert.deepEqual(b.parsed.params, ['a', 'b']);
  assert.deepEqual(b.parsed.logs.map((l) => l.text), ['smi done', 'done']);
  assert.match(b.raw, /generated bytecode for function: add/);
  // never-called function → nothing printed (lazy compilation)
  const lazy = await call('POST', '/api/v8/bytecode', { code: 'function neverCalled(x) { return x * 2; }\n', fn: 'neverCalled' });
  assert.equal(lazy.body.parsed.functions.length, 0);
  // …but a parenthesized function expression is compiled eagerly (PIFE heuristic) even if never called
  const pife = await call('POST', '/api/v8/bytecode', { code: 'const f = (function alsoNeverCalled(x) { return x * 2; });\n', fn: 'alsoNeverCalled' });
  assert.equal(pife.body.parsed.functions.length, 1, 'PIFE → eager compile');
});

test('integration: /api/v8/opt-trace shows TurboFan + "not a Smi" deopt for add()', async () => {
  const r = await call('POST', '/api/v8/opt-trace', { code: SNIPPET, flags: ['--no-concurrent-recompilation', '--trace-deopt-verbose'] });
  assert.equal(r.status, 200);
  const b = r.body;
  assert.equal(b.ok, true, b.stderr);
  assert.ok(b.flags.includes('--trace-opt') && b.flags.includes('--trace-deopt'));
  const tl = b.parsed.timeline;
  const idx = (pred) => tl.findIndex(pred);
  assert.ok(idx((e) => e.t === 'log' && e.text === 'smi done') < idx((e) => e.t === 'log' && e.text === 'done'));
  const v8major = Number(process.versions.v8.split('.')[0]);
  if (v8major < 11) {
    // V8 10.x (Node 18) OSRs the top-level loop and inlines add() instead of optimizing add itself — real version difference.
    assert.ok(tl.some((e) => e.t === 'trace') || tl.length >= 2);
    return;
  }
  const evs = tl.filter((e) => e.t === 'trace' && e.fn === 'add');
  assert.ok(evs.some((e) => e.ev === 'mark' && e.reason === 'hot and stable'), JSON.stringify(evs.map((e) => e.ev)));
  assert.ok(evs.some((e) => e.ev === 'compiled' && (e.target === 'TURBOFAN' || e.target === 'MAGLEV')));
  const deopt = evs.find((e) => e.ev === 'deopt');
  assert.equal(deopt.reason, 'not a Smi');
  assert.equal(deopt.sourceLine, 2, '--trace-deopt-verbose position mapped to user.cjs line');
  // order: compiled … log("smi done") … deopt … log("done")
  assert.ok(idx((e) => e.t === 'log' && e.text === 'smi done') < idx((e) => e.ev === 'deopt' && e.fn === 'add'));
  assert.ok(idx((e) => e.ev === 'deopt' && e.fn === 'add') < idx((e) => e.t === 'log' && e.text === 'done'));
  assert.equal(b.parsed.summary.find((s) => s.fn === 'add').deopts[0], 'not a Smi');
  assert.doesNotMatch(b.raw + b.stderr, /rtlab-v8-/, 'temp dir path scrubbed');
});

test('integration: /api/v8/natives decodes status bits, real Maps, %HaveSameMap, elements kinds', async () => {
  const r = await call('POST', '/api/v8/natives', { code: SNIPPET, flags: ['--no-concurrent-recompilation'] });
  const b = r.body;
  assert.equal(b.ok, true, b.stderr);
  assert.ok(b.flags.includes('--allow-natives-syntax'));
  assert.equal(b.parsed.calibration.layoutVerified, true);
  const add = b.parsed.functions.find((f) => f.name === 'add');
  assert.ok(add && add.decoded.bits.some((x) => x.name === 'IsFunction'));
  const same = (a, c) => b.parsed.sameMap.find((s) => s.a === a && s.b === c).same;
  assert.equal(same('p1', 'p2'), true, '{x,y} and {x,y} share a Map');
  assert.equal(same('p1', 'p3'), false, '{y,x} is a different Map');
  const objs = Object.fromEntries(b.parsed.objects.map((o) => [o.name, o]));
  assert.equal(objs.arr.elementsKind, 'PACKED_DOUBLE_ELEMENTS');
  assert.equal(objs.p1.debug.mapAddress, objs.p2.debug.mapAddress);
  assert.deepEqual(objs.p1.debug.properties.map((p) => `${p.name}@${p.location}`), ['x@in-object', 'y@in-object']);
  assert.ok(b.parsed.mapGroups.some((g) => g.members.join() === 'p1,p2'));
});

test('integration: delete → dictionary mode is visible in the real probe', async () => {
  const r = await call('POST', '/api/v8/natives', { code: 'const o = { a: 1, b: 2, c: 3 };\ndelete o.b;\nconst k = { a: 1 };\n' });
  const o = r.body.parsed.objects.find((x) => x.name === 'o');
  assert.equal(o.fast, false);
  assert.equal(o.debug.fastProperties, false);
  assert.equal(r.body.parsed.objects.find((x) => x.name === 'k').fast, true);
});

test('runner: timeout kills the child, output cap, temp dir always removed, runtime errors reported', async () => {
  const t = await runSnippet({ code: 'while (true) {}', flags: [], timeoutMs: 400 });
  assert.equal(t.timedOut, true);
  assert.equal(fs.existsSync(t.dir), false, 'temp dir cleaned');
  const big = await runSnippet({ code: "for (let i = 0; i < 1e6; i++) console.log('x'.repeat(50));", flags: [], maxOutput: 4096 });
  assert.equal(big.truncated, true);
  assert.ok(big.stdout.length <= 4096);
  assert.equal(fs.existsSync(big.dir), false);
  const err = await call('POST', '/api/v8/opt-trace', { code: 'const o = undefined;\no.x;\n' });
  assert.equal(err.body.ok, false);
  assert.match(err.body.runtimeError, /TypeError/);
  assert.equal(err.body.runtimeErrorLine, 2);
});

test('flags this V8 does not know are skipped (node would exit with "bad option")', async () => {
  const { flags, skipped } = await filterSupported(['--trace-opt', '--definitely-not-a-v8-flag', '--no-sparkplug']);
  assert.deepEqual(flags, ['--trace-opt', '--no-sparkplug']);
  assert.deepEqual(skipped, ['--definitely-not-a-v8-flag']);
  const info = await call('GET', '/api/v8/info');
  assert.equal(info.body.ok, true);
  assert.equal(info.body.nodeVersion, process.version);
  assert.ok(Array.isArray(info.body.supportedFlags));
});
