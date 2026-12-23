// Lab-specific behaviour: snapshots (hoisting/TDZ, closures, this), safety caps, HTML event loop,
// rendering pipeline, user input, GC marking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTrace, consoleOutput, parseCode } from '../../public/modules/browser/engine/index.js';
import { markFromRoots } from '../../public/modules/browser/engine/snapshot.js';
import { T } from '../../public/shared/i18n.js';

const logs = (r) => consoleOutput(r, ['log']);
const envByName = (step, name) => Object.values(step.envs).find((e) => e.name === name);
const binding = (env, n) => env?.vars.find(([k]) => k === n)?.[1];

test('creation phase: var → undefined, function hoisted, let/const in TDZ', () => {
  const r = runTrace('var a = 1;\nlet b = 2;\nconst c = 3;\nfunction f() {}\nclass K {}');
  const s0 = r.steps[0];
  assert.equal(s0.kind, 'create');
  assert.equal(s0.ecPhase, 'creation');
  const g = envByName(s0, 'Global');
  assert.equal(binding(g, 'a').v.t, 'undef');
  assert.equal(binding(g, 'b').v.t, 'tdz');
  assert.equal(binding(g, 'c').v.t, 'tdz');
  assert.equal(binding(g, 'K').v.t, 'tdz');
  assert.equal(binding(g, 'f').v.t, 'ref');
  assert.equal(binding(g, 'f').k, 'function');
  const last = r.steps.at(-2);
  assert.equal(binding(envByName(last, 'Global'), 'b').v.v, '2');
});

test('function call step shows creation phase of the new context', () => {
  const r = runTrace('function add(x, y) {\n  var t;\n  let z = x + y;\n  return z;\n}\nadd(2, 3);');
  const call = r.steps.find((s) => s.kind === 'call');
  assert.equal(call.line, 6);
  assert.equal(call.stack.at(-1).name, 'add');
  assert.equal(call.stack.at(-1).ecPhase, 'creation');
  const env = call.envs[call.stack.at(-1).envId];
  assert.equal(binding(env, 'x').v.v, '2');
  assert.equal(binding(env, 't').v.t, 'undef');
  assert.equal(binding(env, 'z').v.t, 'tdz');
  const ret = r.steps.find((s) => s.kind === 'return');
  assert.equal(ret.stack.at(-1).returning.v, '5');
});

test('closure keeps its [[Environment]] alive after the outer function returned', () => {
  const r = runTrace('function makeCounter() {\n  let count = 0;\n  return () => ++count;\n}\nconst inc = makeCounter();\ninc();');
  const last = r.steps.at(-2);
  const g = envByName(last, 'Global');
  const fnRef = binding(g, 'inc').v;
  const fnObj = last.heap.find((o) => o.id === fnRef.id);
  assert.equal(fnObj.kind, 'function');
  const captured = last.envs[fnObj.fn.envId];
  assert.equal(captured.name, 'makeCounter()');
  assert.equal(binding(captured, 'count').v.v, '1');
});

test('this binding is recorded on frames', () => {
  const r = runTrace("const obj = { name: 'o', m() { return this.name; } };\nobj.m();");
  const call = r.steps.find((s) => s.kind === 'call');
  const top = call.stack.at(-1);
  assert.equal(top.thisV.t, 'ref');
  assert.match(T(top.thisReason), /method call/);
});

test('TDZ access produces uncaught ReferenceError with V8 message', () => {
  const r = runTrace('console.log(x);\nlet x = 1;');
  const err = r.console.find((l) => l.kind === 'error');
  assert.match(err.text, /Cannot access 'x' before initialization/);
  assert.ok(r.steps.some((s) => s.kind === 'error'));
});

test('infinite loop hits the step cap with a friendly stop reason (no freeze)', () => {
  const t0 = Date.now();
  const r = runTrace('while (true) {}', { maxSteps: 3000 });
  assert.equal(r.stop.code, 'steps');
  assert.ok(r.steps.length <= 3001);
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(r.steps.at(-1).kind, 'limit');
});

test('deep recursion → RangeError: Maximum call stack size exceeded (catchable)', () => {
  const r = runTrace("function f(n) { return f(n + 1); }\ntry { f(0); } catch (e) { console.log(e.name, e.message); }");
  assert.deepEqual(logs(r), ['RangeError Maximum call stack size exceeded']);
});

test('microtask starvation is detected', () => {
  const r = runTrace('function loop() { Promise.resolve().then(loop); }\nloop();\nsetTimeout(() => console.log("never"), 0);', { maxSteps: 50_000, maxMicrotasks: 300 });
  assert.equal(r.stop.code, 'starve');
  assert.deepEqual(logs(r), []);
});

test('unhandled rejection is reported after the microtask checkpoint, before the next task', () => {
  const r = runTrace('Promise.reject(new Error("boom"));\nsetTimeout(() => console.log("timer"), 0);');
  const all = consoleOutput(r, ['log', 'error']);
  assert.match(all[0], /^Uncaught \(in promise\) Error: boom/);
  assert.equal(all[1], 'timer');
});

test('uncaught error in script: rest skipped, event loop continues', () => {
  const r = runTrace('setTimeout(() => console.log("still runs"), 0);\nnull.x;\nconsole.log("skipped");');
  assert.deepEqual(logs(r), ['still runs']);
});

test('rendering: DOM changes are invisible until paint (Loading… never shown)', () => {
  const r = runTrace("const s = document.getElementById('status');\ns.textContent = 'Loading…';\nheavyWork(2000);\ns.textContent = 'Done';");
  const texts = (tree) => JSON.stringify(tree);
  assert.ok(r.steps.every((s) => !texts(s.screen.tree).includes('Loading')));
  assert.ok(texts(r.steps.at(-1).screen.tree).includes('Done'));
  assert.equal(r.frames.length, 1);
  assert.ok(r.frames[0].dropped >= 100);
  assert.equal(r.stats.longTasks, 1);
});

test('forced synchronous layout is counted (layout thrashing)', () => {
  const r = runTrace("const box = document.getElementById('box');\nfor (let i = 0; i < 10; i++) {\n  box.style.width = (100 + i) + 'px';\n  box.offsetWidth;\n}");
  assert.equal(r.stats.forcedLayouts, 10);
  const r2 = runTrace("const box = document.getElementById('box');\nconst w = box.offsetWidth;\nfor (let i = 0; i < 10; i++) box.style.width = (w + i) + 'px';");
  assert.equal(r2.stats.forcedLayouts, 0);
});

test('transform change skips layout & paint (composite only)', () => {
  const r = runTrace("document.getElementById('box').style.transform = 'translateX(50px)';");
  const kinds = r.timeline.filter((t) => ['style', 'layout', 'paint', 'composite'].includes(t.type)).map((t) => t.type);
  assert.deepEqual(kinds, ['style', 'composite']);
});

test('setTimeout(0) runs before requestAnimationFrame when no frame is due', () => {
  const r = runTrace("requestAnimationFrame(() => console.log('raf'));\nsetTimeout(() => console.log('timeout'), 0);\nPromise.resolve().then(() => console.log('micro'));");
  assert.deepEqual(logs(r), ['micro', 'timeout', 'raf']);
});

test('rAF callbacks run inside a frame, microtasks drain between them', () => {
  const r = runTrace("requestAnimationFrame(() => { console.log('raf1'); Promise.resolve().then(() => console.log('m1')); });\nrequestAnimationFrame(() => console.log('raf2'));");
  assert.deepEqual(logs(r), ['raf1', 'm1', 'raf2']);
});

test('user click: microtasks run between listeners; el.click(): they do not', () => {
  const code = "const b = document.getElementById('btn');\nb.addEventListener('click', () => { Promise.resolve().then(() => console.log('M1')); console.log('L1'); });\nb.addEventListener('click', () => { Promise.resolve().then(() => console.log('M2')); console.log('L2'); });";
  const user = runTrace(code, { userEvents: [{ at: 5, selector: '#btn', type: 'click' }] });
  assert.deepEqual(logs(user), ['L1', 'M1', 'L2', 'M2']);
  const synthetic = runTrace(code + '\nb.click();\nconsole.log("after click()");');
  assert.deepEqual(logs(synthetic), ['L1', 'L2', 'after click()', 'M1', 'M2']);
});

test('long task delays timers and input', () => {
  const r = runTrace("setTimeout(() => console.log('timer at', Math.round(performance.now())), 10);\nheavyWork(100);");
  assert.match(logs(r)[0], /^timer at 10\d$/);
  const c = runTrace("document.getElementById('btn').addEventListener('click', () => console.log('click handled at', Math.round(performance.now())));\nheavyWork(300);", { userEvents: [{ at: 50, selector: '#btn', type: 'click' }] });
  assert.match(logs(c)[0], /^click handled at 30\d$/);
});

test('fetch resolves after virtual latency via a task, json() is async', () => {
  const r = runTrace("fetch('/api/user', { latency: 120 }).then(r => { console.log('status', r.status, Math.round(performance.now()) >= 120); return r.json(); }).then(u => console.log(u.name));\nconsole.log('sync');");
  assert.deepEqual(logs(r), ['sync', 'status 200 true', 'Asha']);
  const f = runTrace("fetch('/x', { fail: true, latency: 10 }).catch(e => console.log(e.name, e.message));");
  assert.deepEqual(logs(f), ['TypeError Failed to fetch']);
});

test('nested timers are clamped to >= 4ms after nesting level 5', () => {
  const r = runTrace('let n = 0; let last = 0;\nfunction tick() { const now = performance.now(); if (n > 0) console.log(n, (now - last) >= 4); last = now; if (++n < 8) setTimeout(tick, 0); }\nsetTimeout(tick, 0);');
  const flags = logs(r).map((l) => l.split(' ')[1]);
  assert.deepEqual(flags, ['false', 'false', 'false', 'false', 'false', 'true', 'true']); // HTML: clamp when nesting level > 5
});

test('Date.now/performance.now use the virtual clock', () => {
  const r = runTrace('const t0 = performance.now();\nheavyWork(250);\nconsole.log(Math.round(performance.now() - t0));');
  assert.deepEqual(logs(r), ['250']);
});

test('GC demo: unreachable objects are not marked', () => {
  const r = runTrace('let a = { name: "kept" };\nlet b = { name: "garbage" };\nb = null;\nconsole.log("x");');
  const s = r.steps.at(-2);
  const { marked } = markFromRoots(s);
  const objs = s.heap.filter((o) => o.kind === 'object');
  const kept = objs.find((o) => o.props.some(([k, v]) => k === 'name' && v.v === 'kept'));
  const garbage = objs.find((o) => o.props.some(([k, v]) => k === 'name' && v.v === 'garbage'));
  assert.ok(marked.has(kept.id));
  assert.ok(!marked.has(garbage.id));
  assert.equal(garbage.garbage, true);
});

test('suspended async functions are visible while awaiting', () => {
  const r = runTrace('async function f() {\n  await new Promise(r => setTimeout(r, 50));\n  console.log("resumed");\n}\nf();');
  const mid = r.steps.find((s) => s.kind === 'task-end');
  assert.equal(mid.suspended.length, 1);
  assert.equal(mid.suspended[0].name, 'f');
  assert.deepEqual(logs(r), ['resumed']);
});

test('queues are captured in snapshots', () => {
  const r = runTrace("setTimeout(() => {}, 100);\nPromise.resolve().then(() => {});\nconsole.log('x');");
  const s = r.steps.find((x) => x.kind === 'stmt' && x.line === 3);
  assert.equal(s.timers.length, 1);
  assert.equal(s.timers[0].fireAt >= 100, true);
  assert.equal(s.microtasks.length, 1);
});

test('debugger statement marks a step', () => {
  const r = runTrace('let a = 1;\ndebugger;\na++;');
  assert.ok(r.steps.some((s) => s.debugger && s.line === 2));
});

test('syntax errors report line & column', () => {
  const p = parseCode('let a = 1;\nlet b = ;\n');
  assert.equal(p.syntaxError.line, 2);
  assert.ok(p.syntaxError.message.length > 0);
  const r = runTrace('await x;');
  assert.ok(r.syntaxError);
});

test('steps are immutable snapshots', () => {
  const r = runTrace('const o = { n: 1 };\no.n = 2;\no.n = 3;');
  assert.ok(Object.isFrozen(r.steps[0]));
  const vals = r.steps.filter((s) => s.kind === 'stmt').map((s) => s.heap.find((h) => h.kind === 'object')?.props[0][1].v);
  assert.deepEqual(vals, ['1', '2', '3']);
});

const paintedTexts = (r) => {
  const seen = new Set();
  for (const s of r.steps) for (const m of JSON.stringify(s.screen.tree).matchAll(/"text":"([^"]+)"/g)) seen.add(m[1]);
  return seen;
};

test('setTimeout(0) does not give the browser a paint; rAF + setTimeout does', () => {
  const viaTimeout = runTrace("const s = document.getElementById('status');\ns.textContent = 'Loading…';\nsetTimeout(() => { heavyWork(500); s.textContent = 'Done'; }, 0);");
  assert.ok(!paintedTexts(viaTimeout).has('Loading…'));
  const viaRaf = runTrace("const s = document.getElementById('status');\ns.textContent = 'Loading…';\nrequestAnimationFrame(() => setTimeout(() => { heavyWork(500); s.textContent = 'Done'; }, 0));");
  const p = paintedTexts(viaRaf);
  assert.ok(p.has('Loading…') && p.has('Done'));
});

test('chunked work lets frames paint in between; one long task does not', () => {
  const chunked = runTrace("const s = document.getElementById('status');\nlet n = 0;\nfunction chunk() { heavyWork(40); n++; s.textContent = 'p' + n; if (n < 4) setTimeout(chunk, 0); }\nchunk();");
  assert.equal(chunked.frames.length, 4);
  assert.equal(chunked.stats.longTasks, 0);
  const single = runTrace("const s = document.getElementById('status');\nfor (let n = 1; n <= 4; n++) { heavyWork(40); s.textContent = 'p' + n; }");
  assert.equal(single.frames.length, 1);
  assert.equal(single.stats.longTasks, 1);
});

test('layout thrashing turns into a long task; batched version does not', () => {
  const thrash = runTrace("const box = document.getElementById('box');\nfor (let i = 0; i < 100; i++) { box.style.width = (100 + i) + 'px'; box.offsetWidth; }");
  assert.equal(thrash.stats.forcedLayouts, 100);
  assert.equal(thrash.stats.longTasks, 1);
  const batched = runTrace("const box = document.getElementById('box');\nconst w = box.offsetWidth;\nfor (let i = 0; i < 100; i++) box.style.width = (w + i) + 'px';");
  assert.equal(batched.stats.longTasks, 0);
});

test('WeakRef does not keep its target reachable (GC demo)', () => {
  const r = runTrace('let target = { big: 1 };\nconst ref = new WeakRef(target);\ntarget = null;\nconsole.log(ref.deref() !== undefined);');
  const s = r.steps.at(-2);
  const { marked } = markFromRoots(s);
  const t = s.heap.find((o) => o.kind === 'object' && o.props.some(([k]) => k === 'big'));
  assert.ok(!marked.has(t.id));
  assert.deepEqual(logs(r), ['true']);
});

test('unsupported async generators fail with a friendly SyntaxError (no crash)', () => {
  const r = runTrace('async function* g() { yield 1; }\ntry { g(); } catch (e) { console.log(e.name); }');
  assert.equal(r.internalError, null);
  assert.deepEqual(logs(r), ['SyntaxError']);
});

test('console formatting matches DevTools style', () => {
  const r = runTrace("console.log({a: 1, b: 'x', c: [1, 2, {d: 3}]}, [1, 2, 3], [7]);\nclass P { constructor() { this.n = 1; } }\nconsole.log(new P(), new Map([['k', 1]]), new Set([1]), Promise.resolve(5));");
  assert.deepEqual(logs(r), ["{a: 1, b: 'x', c: Array(3)} (3) [1, 2, 3] [7]", "P {n: 1} Map(1) {'k' => 1} Set(1) {1} Promise {<fulfilled>: 5}"]);
});
