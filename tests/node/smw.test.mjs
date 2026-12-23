// Streams, Modules & Workers — server harnesses (real child processes) + pure trace models.
// Run: node --test tests/node/smw.test.mjs
// Assertions are about BEHAVIOUR (backpressure bounded vs unbounded, partial exports, lost updates…),
// not absolute timings, so they hold on slow / busy machines too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import routes, { runStreams, runModules, runWorkers } from '../../server/node-lab/smw-lab.js';
import { errorText } from '../../server/node-lab/runner.js';
import { buildStreamModel, buildModuleModel, buildWorkerModel } from '../../public/modules/node/smw-model.js';
import { STREAM_PRESETS, MODULE_PRESETS, WORKER_PRESETS, PRIMES, MSG_CODE, ATOMIC_CODE } from '../../public/modules/node/smw-presets.js';
import { T as tr, withLang } from '../../public/shared/i18n.js';

const T = { timeout: 90_000 };
const preset = (list, id) => list.find((p) => p.id === id);
/** Preset texts are bilingual bi(en, hi) values — resolve them (English by default). */
const codeOf = (p) => tr(p.code);
const filesOf = (p) => Object.fromEntries(Object.entries(p.files).map(([n, c]) => [n, tr(c)]));
const textOf = (steps) => steps.map((s) => `${tr(s.title)}\n${tr(s.text)}`).join('\n');
const HINGLISH = /\b(hai|hain|karo|nahi|mein|kiya|hua|raha|wala|abhi|pehle|dobara|jab|tak|kyunki)\b/i;

test('routes: three POST routes under /api/node/', () => {
  const paths = routes.map((r) => `${r.method} ${r.path}`).sort();
  assert.deepEqual(paths, ['POST /api/node/modules/run', 'POST /api/node/streams/run', 'POST /api/node/workers/run']);
});

/* ------------------------------------------------------------------ streams */
test('streams: pipe() keeps the writable buffer bounded (≈ highWaterMark) and pauses the producer', T, async () => {
  const p = preset(STREAM_PRESETS, 'pipe');
  const params = { hwm: 4096, chunkSize: 1024, chunks: 24, delay: 2 };
  const r = await runStreams({ code: codeOf(p), params });
  assert.equal(r.exitCode, 0, r.stderr);
  const m = buildStreamModel(r.events);
  const consumer = m.summary.find((s) => s.name === 'consumer');
  const producer = m.summary.find((s) => s.name === 'producer');
  assert.ok(consumer && producer, 'named streams found');
  assert.equal(consumer.nWrite, 24);
  assert.ok(consumer.peakWl <= params.hwm + params.chunkSize, `peak ${consumer.peakWl} should stay ≤ hwm + 1 chunk`);
  assert.ok(consumer.nFalse > 0, 'write() returned false at least once');
  assert.ok(consumer.nDrain > 0, "'drain' emitted");
  assert.ok(producer.nPause > 0, 'pipe() paused the producer');
  assert.ok(m.logs.some((l) => /all data consumed/.test(l.text)));
  // steps carry immutable snapshots + user lines
  assert.ok(m.steps.length > 50);
  assert.ok(m.steps.some((s) => s.line != null), 'steps point at user lines');
  assert.notEqual(m.steps[0].snap, m.steps[1].snap);
});

test('streams: naive for-loop ignores write() → buffer grows far beyond highWaterMark; pipeline stays bounded', T, async () => {
  const params = { hwm: 4096, chunkSize: 4096, chunks: 50, delay: 1 };
  const naive = await runStreams({ code: codeOf(preset(STREAM_PRESETS, 'naive-loop')), params });
  assert.equal(naive.exitCode, 0, naive.stderr);
  const mn = buildStreamModel(naive.events);
  const cn = mn.summary.find((s) => s.name === 'consumer');
  assert.ok(cn.peakWl >= params.chunks * params.chunkSize * 0.9, `naive peak ${cn.peakWl} ≈ all data buffered`);
  assert.ok(cn.peakWl > params.hwm * 10);
  assert.ok(cn.nFalse >= params.chunks - 1, 'practically every write() returned false — and was ignored');

  const good = await runStreams({ code: codeOf(preset(STREAM_PRESETS, 'pipeline')), params });
  const cg = buildStreamModel(good.events).summary.find((s) => s.name === 'consumer');
  assert.ok(cg.peakWl <= params.hwm + params.chunkSize, `pipeline peak ${cg.peakWl} bounded`);
});

test('streams: key-events-only model keeps backpressure milestones', T, async () => {
  const r = await runStreams({ code: codeOf(preset(STREAM_PRESETS, 'manual')), params: { hwm: 2048, chunkSize: 1024, chunks: 10, delay: 1 } });
  const m = buildStreamModel(r.events, { keyOnly: true });
  const titles = m.steps.map((s) => tr(s.title)).join('\n');
  assert.match(titles, /write\(chunk #\d+\) → false/);
  assert.match(titles, /emit\('drain'\)/);
  assert.match(titles, /paused/);
  // explanations: English by default, Hinglish for 'hi' (same steps, same order)
  const en = textOf(m.steps);
  assert.match(en, /backpressure signal/);
  assert.match(en, /That is backpressure/);
  assert.doesNotMatch(en, HINGLISH, 'no Hinglish words in the English explanations');
  const hi = withLang('hi', () => textOf(m.steps));
  assert.match(hi, /Yahi backpressure hai/);
  assert.match(hi, HINGLISH);
});

test('streams: syntax and runtime errors are mapped to main.js lines', T, async () => {
  const se = await runStreams({ code: "const x = 1;\nconst y = ;\n", params: {} });
  assert.equal(se.syntaxError.file, 'main.js');
  assert.equal(se.syntaxError.line, 2);
  const re = await runStreams({ code: "const { Writable } = require('stream');\nconst w = new Writable({ write(c, e, cb) { cb(); } });\nw.write('x');\nnull.boom;\n", params: {} });
  const err = re.events.find((e) => e.e === 'err');
  assert.ok(err, 'uncaught error recorded');
  assert.deepEqual(err.frames[0], { f: 'main.js', l: 4, c: 6 });
});

/* ------------------------------------------------------------------ modules */
test('modules: circular a ↔ b gives partial exports + cache hit, depth-first order', T, async () => {
  const r = await runModules({ files: filesOf(preset(MODULE_PRESETS, 'circular')) });
  assert.equal(r.exitCode, 0, r.stderr);
  const partial = r.events.find((e) => e.e === 'requireEnd' && e.partial);
  assert.ok(partial, 'a partial (circular) require happened');
  assert.equal(partial.to, 'a.js');
  assert.deepEqual(partial.exp.keys, [['done', 'false']]);
  const m = buildModuleModel(r.events);
  assert.deepEqual(m.order, ['index.js', 'a.js', 'b.js']);
  const edge = (k) => m.edges.find((e) => e.key === k);
  assert.ok(edge('b.js→a.js').kinds.includes('partial'));
  assert.ok(edge('index.js→b.js').kinds.includes('cached'), 'second require of b.js is a cache hit');
  assert.deepEqual(m.logs.map((l) => l.text), ['main starting', 'a starting', 'b starting', 'in b, a.done = false', 'b done', 'in a, b.done = true', 'a done', 'in main, a.done = true, b.done = true']);
  assert.ok(m.steps.some((s) => s.partial && tr(s.title).startsWith('CIRCULAR')));
  const en = textOf(m.steps);
  assert.match(en, /\*\*Cycle!\*\* `a\.js` is itself still loading/);
  assert.doesNotMatch(en, HINGLISH, 'no Hinglish words in the English explanations');
  const hi = withLang('hi', () => textOf(m.steps));
  assert.match(hi, /abhi khud load ho raha hai/);
  assert.ok(Array.isArray(m.wrapper) && m.wrapper[0].includes('__dirname'));
});

test('modules: cache delete re-executes, exports gotcha, resolution kinds, throw removes from cache', T, async () => {
  const cache = await runModules({ files: filesOf(preset(MODULE_PRESETS, 'cache')) });
  const logs = cache.events.filter((e) => e.e === 'log').map((e) => e.text);
  assert.equal(logs.filter((t) => /module body executing/.test(t)).length, 2, 'counter.js ran twice (after delete require.cache)');
  assert.ok(logs.includes('c2.count = 2 | same object? true'));

  const ex = await runModules({ files: filesOf(preset(MODULE_PRESETS, 'exports')) });
  const bad = ex.events.find((e) => e.e === 'requireEnd' && e.to === 'bad.js');
  assert.equal(bad.exp.type, 'object');
  assert.equal(bad.exp.n, 0, "exports = fn doesn't change module.exports");
  const mixed = ex.events.find((e) => e.e === 'execEnd' && e.f === 'mixed.js');
  assert.equal(mixed.replaced, 1);
  assert.deepEqual(mixed.exp.keys.map((k) => k[0]), ['c']);

  const res = await runModules({ files: filesOf(preset(MODULE_PRESETS, 'resolution')) });
  assert.equal(res.exitCode, 0, res.stderr);
  const kinds = Object.fromEntries(res.events.filter((e) => e.e === 'resolve' && !e.err).map((e) => [e.req, e.kind]));
  assert.equal(kinds.greet, 'package');
  assert.equal(kinds['./utils'], 'path');
  const miss = res.events.find((e) => e.e === 'resolve' && e.req === 'lodash');
  assert.equal(miss.err, 'MODULE_NOT_FOUND');
  assert.ok(miss.paths.length >= 2 && miss.paths[0] === './node_modules');
  assert.ok(res.events.some((e) => e.e === 'json' && e.f === 'data.json'));
  assert.ok(res.events.some((e) => e.e === 'requireEnd' && e.builtin && e.req === 'node:path'));

  const flaky = await runModules({ files: filesOf(preset(MODULE_PRESETS, 'flaky')) });
  const fl = flaky.events.filter((e) => e.e === 'log').map((e) => e.text);
  assert.ok(fl.includes('caught: first load failed'));
  assert.ok(fl.includes('flaky.js still in require.cache? false'));
  assert.equal(flaky.events.filter((e) => e.e === 'exec' && e.f === 'flaky.js').length, 2);
});

test('modules: validation + per-file syntax errors', T, async () => {
  await assert.rejects(runModules({ files: { 'a.js': '1' } }), /index\.js/);
  await assert.rejects(runModules({ files: { 'index.js': '', '../x.js': '' } }), (err) => {
    assert.match(err.message, /File name not allowed: \.\.\/x\.js/, 'English by default');
    assert.match(errorText(err, 'hi'), /File name allowed nahi: \.\.\/x\.js/, 'Hinglish for the hi UI');
    assert.equal(errorText(err, 'en'), err.message);
    return true;
  });
  await assert.rejects(runModules({ files: { 'a.js': '1' } }), (err) => /required/.test(err.message) && /zaroori hai/.test(errorText(err, 'hi')));
  const r = await runModules({ files: { 'index.js': "require('./a')", 'a.js': 'const x = ;' } });
  assert.equal(r.syntaxError.file, 'a.js');
  assert.equal(r.syntaxError.line, 1);
  const j = await runModules({ files: { 'index.js': "require('./d.json')", 'd.json': '{bad' } });
  assert.equal(j.syntaxError.file, 'd.json');
});

/* ------------------------------------------------------------------ workers */
test('workers: CPU work on the main thread blocks the heartbeat; in a Worker it does not', T, async () => {
  const p = preset(WORKER_PRESETS, 'spin'); // busy-wait 300 ms: same duration on any CPU
  const r = await runWorkers({ exp: 'block', workCode: tr(p.work), params: { n: 300, hbMs: 10 } });
  assert.equal(r.exitCode, 0, r.stderr);
  const m = buildWorkerModel(r.events, 'block');
  assert.ok(m.works.main && m.works.worker, 'both modes ran');
  const lagDuring = (w) => m.hb.filter(([t]) => t >= w.t0 && t <= w.t1 + 40).reduce((mx, x) => Math.max(mx, x[1]), 0);
  const mainLag = lagDuring(m.works.main);
  const workerLag = lagDuring(m.works.worker);
  assert.ok(mainLag >= 250, `main-thread work blocks the loop (lag ${mainLag.toFixed(1)} ms)`);
  assert.ok(workerLag < mainLag / 2, `worker keeps the loop responsive (lag ${workerLag.toFixed(1)} vs ${mainLag.toFixed(1)} ms)`);
  assert.ok(m.hb.filter(([t]) => t > m.works.worker.t0 && t < m.works.worker.t1).length >= 5, 'heartbeats kept firing during worker work');
  assert.ok(m.steps.length > 10 && m.steps.every((s, i, a) => i === 0 || s.t >= a[i - 1].t), 'steps sorted by time');
  const en = textOf(m.steps);
  assert.match(en, /the main thread was blocked for/);
  assert.doesNotMatch(en, HINGLISH, 'no Hinglish words in the English explanations');
  assert.match(withLang('hi', () => textOf(m.steps)), /main thread .* tak block tha/);
});

test('workers: transfer detaches the buffer and is cheaper than clone; errors map to work.js', T, async () => {
  const r = await runWorkers({ exp: 'message', params: { payload: 'buffer', bytes: 4 * 1024 * 1024, count: 3 } });
  assert.equal(r.exitCode, 0, r.stderr);
  const clone = r.events.filter((e) => e.e === 'msg' && e.mode === 'clone');
  const tr = r.events.filter((e) => e.e === 'msg' && e.mode === 'transfer');
  assert.equal(clone.length, 3);
  assert.equal(tr.length, 3);
  assert.ok(tr.every((x) => x.detached === 1 && x.size === 4 * 1024 * 1024));
  const med = (a) => a.map((x) => x.t1 - x.t0).sort((p, q) => p - q)[1];
  assert.ok(med(tr) < med(clone), `transfer postMessage (${med(tr).toFixed(3)} ms) < clone (${med(clone).toFixed(3)} ms)`);

  const bad = await runWorkers({ exp: 'block', workCode: 'module.exports = function (n) {\n  return n.foo.bar;\n};\n', params: { n: 1, modes: ['worker'] } });
  const we = bad.events.find((e) => e.e === 'werr');
  assert.ok(we, 'worker error reported');
  assert.ok(we.frames.some((f) => f.f === 'work.js' && f.l === 2));
  // the same error on the MAIN thread: reported, and the harness still exits (no 15 s timeout)
  const badMain = await runWorkers({ exp: 'block', workCode: 'module.exports = function (n) {\n  return n.foo.bar;\n};\n', params: { n: 1, modes: ['main', 'worker'] } });
  assert.equal(badMain.timedOut, false, 'heartbeat stopped after the main-thread error');
  assert.ok(badMain.events.some((e) => e.e === 'werr' && e.frames.some((f) => f.f === 'work.js' && f.l === 2)));
  const se = await runWorkers({ exp: 'block', workCode: 'module.exports = (n) => {', params: {} });
  assert.equal(se.syntaxError.file, 'work.js');
});

test('workers: Atomics.add never loses updates; plain ++ never gains any', T, async () => {
  const r = await runWorkers({ exp: 'atomics', params: { workers: 4, iterations: 200000 } });
  assert.equal(r.exitCode, 0, r.stderr);
  const m = buildWorkerModel(r.events, 'atomics');
  assert.equal(m.counts.atomic.actual, 800000);
  assert.equal(m.counts.atomic.lost, 0);
  assert.ok(m.counts.plain.actual <= 800000 && m.counts.plain.actual > 0);
  assert.equal(m.workers.filter((w) => w.t0 != null).length, 8, '4 workers × 2 modes reported timings');
});

/* ------------------------------------------------------------------ language */
test('presets: English and Hinglish code differ only in comments (same lines → traces map to both)', () => {
  const strip = (code) => code.split('\n').map((l) => l.replace(/\/\/.*$/, '').trimEnd());
  const all = [
    ...STREAM_PRESETS.map((p) => [`stream ${p.id}`, p.code]),
    ...MODULE_PRESETS.flatMap((p) => Object.entries(p.files).map(([n, c]) => [`module ${p.id}/${n}`, c])),
    ...WORKER_PRESETS.filter((p) => p.work).map((p) => [`worker ${p.id}`, p.work]),
    ['PRIMES', PRIMES], ['MSG_CODE', MSG_CODE], ['ATOMIC_CODE', ATOMIC_CODE],
  ];
  for (const [name, v] of all) {
    if (typeof v === 'string') continue; // no comments to translate
    assert.equal(v.en.split('\n').length, v.hi.split('\n').length, `${name}: same line count`);
    assert.deepEqual(strip(v.en), strip(v.hi), `${name}: same code apart from comments`);
    assert.doesNotMatch(v.en, HINGLISH, `${name}: English version has no Hinglish`);
  }
  // titles resolve per language
  const loop = preset(STREAM_PRESETS, 'naive-loop');
  assert.match(tr(loop.title), /everything at once/);
  assert.match(withLang('hi', () => tr(loop.title)), /sab ek saath/);
  assert.equal(tr(preset(MODULE_PRESETS, 'cache').files['counter.js']), withLang('hi', () => tr(preset(MODULE_PRESETS, 'cache').files['counter.js'])));
});

test('workers model: step texts are English by default and Hinglish for hi (pure, no process)', () => {
  const events = [
    { e: 'cfg', exp: 'atomics', workers: 2, iterations: 10 },
    { e: 'wspawn', mode: 'plain', k: 0, tid: 1, t: 1 },
    { e: 'wready', mode: 'plain', k: 0, tid: 1, t: 2 },
    { e: 'go', mode: 'plain', t: 3 },
    { e: 'wdone', mode: 'plain', k: 0, tid: 1, t0: 3, t1: 4, t: 5 },
    { e: 'count', mode: 'plain', expected: 20, actual: 15, lost: 5, t: 6 },
  ];
  const m = buildWorkerModel(events, 'atomics');
  const en = textOf(m.steps);
  assert.match(en, /expected 20, got 15 → 5 updates LOST/);
  assert.match(en, /one update is lost/);
  assert.doesNotMatch(en, HINGLISH);
  const hi = withLang('hi', () => textOf(m.steps));
  assert.match(hi, /expected 20, mila 15/);
  assert.match(hi, /ek update kho jaata hai/);
});
