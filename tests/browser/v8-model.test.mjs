// Runtime Lab — V8 "Explained model" (simplified) tests: hidden classes, ICs, feedback, tiering, deopts.
// The expectations mirror what REAL V8 12.4 (Node 22) printed for the same snippets (see v8-route tests).
// Run: node --test tests/browser/v8*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, T, isSmi, hintName, icState } from '../../public/modules/browser/v8/model.js';
import { PRESETS as RAW_PRESETS } from '../../public/modules/browser/v8/presets.js';
import { T as tr, withLang } from '../../public/shared/i18n.js';

// preset code/notes may be bi(en, hi): tests run the English variant (the code part is identical in both)
const PRESETS = RAW_PRESETS.map((p) => ({ ...p, code: tr(p.code), note: tr(p.note) }));

const last = (r) => r.steps[r.steps.length - 1];
const fn = (r, name) => last(r).functions.find((f) => f.name === name);
const objMap = (r, name) => last(r).objects.find((o) => o.name === name).map;
const site = (r, fname, label) => fn(r, fname).sites.find((s) => s.label === label);
const events = (r, ev) => r.events.filter((e) => e.ev === ev);

test('every preset runs in the model without errors and with a sane number of steps', () => {
  for (const p of PRESETS) {
    for (const maglev of [true, false]) {
      const r = simulate(p.code, { maglev });
      assert.equal(r.ok, true, `${p.id}: ${JSON.stringify(r.error)}`);
      assert.ok(r.steps.length > 3 && r.steps.length < 200, `${p.id}: ${r.steps.length} steps`);
      assert.equal(r.capped, false);
    }
  }
});

test('hidden classes: same literal shape shares a Map, different order does not', () => {
  const r = simulate('const a = { x: 1, y: 2 };\nconst b = { x: 3, y: 4 };\nconst c = { y: 5, x: 6 };\n');
  assert.equal(objMap(r, 'a'), objMap(r, 'b'));
  assert.notEqual(objMap(r, 'a'), objMap(r, 'c'));
  assert.equal(events(r, 'map-new').length, 2);
  assert.equal(events(r, 'map-reuse').length, 1);
  const m = last(r).maps.find((x) => x.id === objMap(r, 'a'));
  assert.deepEqual(m.props.map((p) => `${p.name}:${p.field}:${p.location}`), ['x:0:in-object', 'y:1:in-object']);
  assert.match(m.rootLabel, /Literal root \(2/);
});

test('hidden classes: {} + adds ≠ literal, transitions are reused, 5th prop goes to backing store', () => {
  const r = simulate('const lit = { x: 1, y: 2 };\nconst e1 = {}; e1.x = 1; e1.y = 2;\nconst e2 = {}; e2.x = 5; e2.y = 6;\nconst q = {}; q.a = 1; q.b = 2; q.c = 3; q.d = 4; q.e = 5;\n');
  assert.equal(objMap(r, 'e1'), objMap(r, 'e2'), 'same transition path from the {} root');
  assert.notEqual(objMap(r, 'e1'), objMap(r, 'lit'), 'different root map (verified with %HaveSameMap)');
  assert.ok(events(r, 'transition-reuse').length >= 1);
  const qm = last(r).maps.find((x) => x.id === objMap(r, 'q'));
  assert.equal(qm.props.find((p) => p.name === 'e').location, 'properties[0]');
  assert.equal(qm.props.find((p) => p.name === 'd').location, 'in-object');
});

test('constructors: same initial map + slack tracking shrinks after 7 constructions (matches %DebugPrint)', () => {
  const r = simulate('function P(x) { this.x = x; }\nconst ps = [];\nfor (let i = 0; i < 9; i++) ps.push(new P(i));\nconst a = new P(1); a.y = 2; a.z = 3;\nfunction Q(x) { this.x = x; }\nconst b = new Q(1); b.y = 2;\n');
  assert.equal(events(r, 'slack').length, 1);
  const am = last(r).maps.find((x) => x.id === objMap(r, 'a'));
  assert.deepEqual(am.props.map((p) => p.location), ['in-object', 'properties[0]', 'properties[1]']);
  const bm = last(r).maps.find((x) => x.id === objMap(r, 'b'));
  assert.deepEqual(bm.props.map((p) => p.location), ['in-object', 'in-object'], 'Q still has slack (1 + 8 in-object slots)');
  assert.equal(bm.inobject, 9);
});

test('delete → dictionary mode; `= undefined` keeps the Map', () => {
  const r = simulate('const a = { x: 1, y: 2, z: 3 };\nconst b = { x: 1, y: 2, z: 3 };\nconst c = { x: 1, y: 2, z: 3 };\ndelete b.z;\nc.z = undefined;\n');
  const o = Object.fromEntries(last(r).objects.map((x) => [x.name, x]));
  assert.equal(o.b.dict, true);
  assert.equal(o.a.map, o.c.map);
  assert.notEqual(o.a.map, o.b.map);
  assert.equal(events(r, 'dict').length, 1);
  assert.equal(last(r).maps.find((m) => m.id === o.b.map).dict, true);
});

test('ICs: lazy feedback allocation, then uninitialized → monomorphic → polymorphic → megamorphic', () => {
  const code = `function getX(o) { return o.x; }
const shapes = [{ x: 1 }, { x: 1, a: 1 }, { x: 1, b: 1 }, { x: 1, c: 1 }, { x: 1, d: 1 }];
for (let i = 0; i < 7; i++) getX(shapes[0]);
for (let i = 0; i < 4; i++) getX(shapes[i]);
getX(shapes[4]);
`;
  const r = simulate(code, { maglev: false });
  const s = site(r, 'getX', 'o.x');
  assert.equal(s.state, 'megamorphic');
  assert.equal(s.noFeedback, 7, 'first 7 calls ran before the feedback vector existed');
  const transitions = r.events.filter((e) => e.ev === 'ic' && e.fn === 'getX').map((e) => e.title.replace(/`[^`]*`: /, ''));
  assert.deepEqual(transitions, [
    'IC : uninitialized → monomorphic',
    'IC : monomorphic → polymorphic (2 maps)',
    'IC : polymorphic → polymorphic (3 maps)',
    'IC : polymorphic → polymorphic (4 maps)',
    'IC : polymorphic → megamorphic',
  ].map((t) => t.replace('IC : ', 'IC ')));
  assert.equal(icState({ maps: [1], mega: false }), 'monomorphic');
});

test('binary-op feedback lattice only goes up', () => {
  assert.equal(hintName(0), 'None');
  assert.equal(hintName(1), 'SignedSmall');
  assert.equal(hintName(1 | 7), 'Number');
  assert.equal(hintName(16), 'String');
  assert.equal(hintName(1 | 16), 'Any');
  assert.ok(isSmi(2 ** 30 - 1) && !isSmi(2 ** 30) && !isSmi(1.5) && !isSmi(-0));
  const r = simulate('function add(a, b) { return a + b; }\n%PrepareFunctionForOptimization(add);\nadd(1, 2);\nadd(1.5, 2);\nadd(1, 2);\nadd("a", 1);\n');
  assert.deepEqual(events(r, 'binop').map((e) => e.title.split(': ')[1]), ['None → SignedSmall', 'SignedSmall → Number', 'Number → Any']);
});

test('tiering: feedback at 8 calls, Sparkplug, Maglev ≈400, TurboFan ≈3000 (V8 12 defaults)', () => {
  const code = 'function add(a, b) { return a + b; }\nfor (let i = 0; i < 3500; i++) add(i, 1);\n';
  const on = simulate(code, { maglev: true });
  const tiers = on.events.filter((e) => ['compile', 'feedback', 'sparkplug', 'maglev', 'turbofan'].includes(e.ev) && e.fn === 'add').map((e) => e.ev);
  assert.deepEqual(tiers, ['compile', 'feedback', 'sparkplug', 'maglev', 'turbofan']);
  const off = simulate(code, { maglev: false });
  assert.equal(events(off, 'maglev').length, 0);
  assert.equal(fn(off, 'add').tier, 'TURBOFAN');
  assert.equal(fn(off, 'add').optimized.atCall, T.TURBOFAN, 'real trace: marked between 3000 and 3100 calls');
  const short = simulate('function add(a, b) { return a + b; }\nfor (let i = 0; i < 100; i++) add(i, 1);\n', { maglev: false });
  assert.equal(fn(short, 'add').tier, 'SPARKPLUG');
});

test('deopts use the same reasons real V8 printed: not a Smi → not a Number or Oddball', () => {
  const p = PRESETS.find((x) => x.id === 'deopt');
  const r = simulate(p.code, { maglev: false });
  assert.deepEqual(events(r, 'deopt').map((e) => e.title.split(' — ')[1]), ['not a Smi', 'not a Number or Oddball']);
  assert.equal(events(r, 'turbofan').length, 2, 're-optimized with Number feedback in between');
  assert.equal(fn(r, 'add').tier, 'SPARKPLUG', 'after deopt: back to unoptimized code');
});

test('deopts: wrong map (polymorphic), none for megamorphic, Insufficient type feedback for construct', () => {
  const poly = simulate(PRESETS.find((x) => x.id === 'poly').code, { maglev: false });
  assert.deepEqual(fn(poly, 'getX').deopts.map((d) => d.reason), ['wrong map']);
  const mega = simulate(PRESETS.find((x) => x.id === 'mega').code, { maglev: false });
  assert.equal(fn(mega, 'getX').deopts.length, 0);
  assert.equal(fn(mega, 'getX').tier, 'TURBOFAN');
  const tc = simulate(PRESETS.find((x) => x.id === 'trycatch').code, { maglev: false });
  assert.deepEqual(fn(tc, 'safeDiv').deopts.map((d) => d.reason), ['Insufficient type feedback for construct']);
  const el = simulate(PRESETS.find((x) => x.id === 'elements').code, { maglev: false });
  assert.deepEqual(fn(el, 'first').deopts.map((d) => d.reason), ['wrong map']);
});

test('elements kinds: one-way transitions and holes', () => {
  const r = simulate('const a = [1, 2, 3];\na.push(4.5);\na.push("x");\nconst h = [1, 2, 3];\nh[5] = 6;\nconst n = new Array(3);\nconst d = [1.5];\nd[0] = 1;\n');
  const o = Object.fromEntries(last(r).objects.map((x) => [x.name, x]));
  assert.equal(o.a.elementsKind, 'PACKED_ELEMENTS');
  assert.equal(o.h.elementsKind, 'HOLEY_SMI_ELEMENTS');
  assert.equal(o.n.elementsKind, 'HOLEY_SMI_ELEMENTS');
  assert.equal(o.d.elementsKind, 'PACKED_DOUBLE_ELEMENTS', 'storing a Smi back never returns to SMI');
  assert.deepEqual(events(r, 'elements').map((e) => e.title).filter((t) => t.includes('→')).slice(0, 3), [
    'Array literal → PACKED_SMI_ELEMENTS',
    'Elements kind: PACKED_SMI_ELEMENTS → PACKED_DOUBLE_ELEMENTS',
    'Elements kind: PACKED_DOUBLE_ELEMENTS → PACKED_ELEMENTS',
  ]);
});

test('%natives are emulated: status values equal what real V8 printed (129 / 81 / 129)', () => {
  const r = simulate(PRESETS.find((x) => x.id === 'natives').code);
  assert.deepEqual(r.console.map((c) => c.text), ['before: 129', 'after : 81', 'after deopt: 129', 'same map? true']);
});

test('lazy parsing + PIFE eager compile', () => {
  const r = simulate(PRESETS.find((x) => x.id === 'lazy').code);
  assert.equal(fn(r, 'neverCalled').compiled, false);
  assert.equal(fn(r, 'alsoNeverCalled').compiled, true);
  assert.equal(fn(r, 'alsoNeverCalled').pife, true);
  assert.equal(fn(r, 'used').calls, 1);
  const cb = simulate('[1, 2].map(function cb(x) { return x; });\nfunction later() {}\n');
  assert.equal(fn(cb, 'cb').pife, false, 'a call argument is not a PIFE');
});

test('snapshots are per-step (time travel safe) and JS semantics of the subset are right', () => {
  const r = simulate('const o = {};\no.a = 1;\no.b = 2;\nconsole.log(o.a + o.b, `${o.a}-x`, [1, , 3], typeof o, 7 % 3, 2 ** 10);\n');
  const counts = r.steps.map((s) => s.maps.filter((m) => !m.hidden && !m.isArray).length);
  assert.ok(counts[0] < counts[counts.length - 1], 'early steps keep their own (smaller) map list');
  assert.ok(Object.isFrozen(r.steps[0].maps));
  assert.deepEqual(r.console.map((c) => c.text), ["3 1-x [ 1, <1 empty item>, 3 ] object 1 1024"]);
  const closures = simulate('const fs = [];\nfor (let i = 0; i < 3; i++) fs.push(() => i);\nconsole.log(fs.map((f) => f()).join(","));\nclass A { constructor(x) { this.x = x; } get2() { return this.x * 2; } }\nconsole.log(new A(21).get2());\ntry { null.x; } catch (e) { console.log(e.message); }\n');
  assert.equal(closures.ok, true, JSON.stringify(closures.error));
  assert.deepEqual(closures.console.map((c) => c.text), ['0,1,2', '42', "Cannot read properties of null (reading 'x')"]);
});

test('robustness: syntax error, unsupported syntax, infinite loop budget, uncaught error', () => {
  const syn = simulate('function (');
  assert.equal(syn.ok, false);
  assert.equal(syn.error.kind, 'syntax');
  const uns = simulate('const r = /a+/;');
  assert.equal(uns.error.kind, 'unsupported');
  assert.equal(uns.error.line, 1);
  const t0 = Date.now();
  const inf = simulate('let x = 0;\nwhile (true) { x++; }', { maxOps: 200_000 });
  assert.equal(inf.error.kind, 'limit');
  assert.ok(Date.now() - t0 < 3000);
  const thrown = simulate('function f() { throw new TypeError("boom"); }\nf();');
  assert.equal(thrown.error.kind, 'runtime');
  assert.match(thrown.error.message, /TypeError: boom/);
  assert.equal(thrown.error.line, 1);
});

test('language: step texts are bi(en, hi) — English by default, Hinglish under withLang("hi")', () => {
  const r = simulate(PRESETS.find((x) => x.id === 'deopt').code, { maglev: false });
  const first = r.steps[0];
  assert.match(tr(first.text), /V8 \*\*scanned \+ parsed\*\* the whole script/);
  assert.match(withLang('hi', () => tr(first.text)), /V8 ne poora script \*\*scan \+ parse\*\* kiya/);
  const de = r.steps.find((s) => s.ev === 'deopt');
  assert.match(tr(de.text), /assumption at `a \+ b` \(line 2\) \*\*broke\*\*: \*\*not a Smi\*\*/);
  assert.match(tr(de.text), /The feedback was \*\*SignedSmall\*\*/);
  assert.match(withLang('hi', () => tr(de.text)), /assumption \*\*tooti\*\*/);
  assert.match(withLang('hi', () => tr(de.text)), /Feedback \*\*SignedSmall\*\* tha/);
  const tf = r.events.find((e) => e.ev === 'turbofan');
  assert.equal(tr(tf.title), 'TurboFan optimized `add` (hot and stable)');
  assert.equal(withLang('hi', () => tr(tf.title)), 'TurboFan ne `add` optimize kiya (hot and stable)');
  assert.equal(tr(r.steps.at(-1).title), 'Program finished ✓');
  assert.equal(withLang('hi', () => tr(r.steps.at(-1).title)), 'Program khatam ✓');
  // IC texts and the final summary are built for both languages up front
  const poly = simulate(PRESETS.find((x) => x.id === 'poly').code, { maglev: false });
  const ic = poly.steps.find((s) => s.ev === 'ic');
  assert.match(tr(ic.text), /saw its first shape/);
  assert.match(withLang('hi', () => tr(ic.text)), /ne pehla shape dekha/);
});

test('language: model errors and runtime-like messages', () => {
  const uns = simulate('const r = /a+/;');
  assert.equal(tr(uns.error.message), 'RegExp literals are not supported by the model.');
  assert.equal(withLang('hi', () => tr(uns.error.message)), 'RegExp literals model mein supported nahi.');
  assert.equal(tr(uns.steps.at(-1).title), 'Not supported by the model');
  const inf = simulate('let x = 0;\nwhile (true) { x++; }', { maxOps: 100_000 });
  assert.match(tr(inf.error.message), /Simulation stopped after .* operations — infinite loop\?/);
  assert.match(withLang('hi', () => tr(inf.error.message)), /operations ke baad roki/);
  // JS errors that mimic the engine stay English in both languages
  const thrown = withLang('hi', () => simulate('null.x;'));
  assert.match(thrown.error.message, /^Uncaught TypeError: Cannot read properties of null/);
});

test('language: preset code comments are translated, the code part is identical', () => {
  for (const p of RAW_PRESETS) {
    if (typeof p.code === 'string') continue;
    const strip = (c) => c.split('\n').map((l) => l.replace(/\/\/.*$/, '').replace(/\s+$/, ''));
    assert.deepEqual(strip(p.code.en), strip(p.code.hi), p.id);
    const re = /\b(hai|nahi|mein|karta|sirf|alag|jaisa|pehle|kabhi|banta)\b/;
    assert.doesNotMatch(p.code.en, re, `${p.id}: English code has Hinglish comments`);
    if (typeof p.note !== 'string') assert.doesNotMatch(p.note.en, re, `${p.id}: English note`);
  }
});
