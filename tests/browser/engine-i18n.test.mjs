// English ⇄ Hinglish: the engine records bilingual { en, hi } step texts. English is the default;
// withLang('hi', …) must give the Hinglish version. No Hinglish may leak into English output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTrace, parseCode } from '../../public/modules/browser/engine/index.js';
import { T, withLang, isBi } from '../../public/shared/i18n.js';

// common Hinglish words (Roman Hindi) — none of them may appear in English texts
const HI = /\b(hai|hain|karo|nahi|mein|kyunki|matlab|abhi|yahan|wahan|wala|wali|raha|rahi|gaya|gayi|dekho|chalao|samjho|pehle|toh|aur|kya|kaise|jab|sirf|bhi|lekin|isliye|hota|hoti|kuch|sab|apna|tumhara|khaali|koi|ka|ki|ke|se|pe|ye|woh|hua|hui|karta|diya|bana|bani|chala|chali|wapas|baad|tak|agar|phir|mila|naya|khatam|seedha|uska|iska|badla|badli|roka)\b/i;

// programs that walk through as many explanation branches as possible
const CORPUS = {
  basics: `var a = 1; let b = 2; const c = 3; function f(x) { return x * 2; } class K { m() { return this; } }
if (a) { b++; } else { b--; }
switch (b) { case 3: a = 5; break; default: a = 0; }
for (let i = 0; i < 2; i++) { a += i; }
for (const k in { p: 1 }) {} for (const v of [1]) {}
let w = 0; while (w < 1) w++; do { w--; } while (w > 0);
for (;;) { break; }
;
try { throw new Error('x'); } catch (e) { a = 1; } finally { a = 2; }
try { null.x; } catch (e) {}
const o = Object.freeze({ z: 1 }); o.z = 2; delete o.z;
const q = { y: 1 }; delete q.y;
implicitGlobal = 1;
const bound = f.bind({});
new K().m(); f(2); (() => 1)();
debugger;
console.log('done');`,
  promises: `const p = new Promise((r) => r(1));
p.then((v) => v + 1).then(() => {}).catch(() => {});
Promise.resolve(p); Promise.resolve(2); Promise.reject(new Error('no')).then(() => {});
Promise.resolve().then(() => Promise.resolve(3)).then(console.log);
const t = { then(r) { r(4); } }; Promise.resolve(t);
queueMicrotask(() => {});
async function a() { await null; await p; return p; }
async function b() { throw new Error('boom'); }
a(); b().catch(() => {});
function* g() { yield 1; return 2; } const it = g(); it.next(); it.next(); it.next();
new WeakRef({});`,
  host: `const id = setTimeout(() => console.log('t'), 0); clearTimeout(id);
setTimeout(() => console.log('t2'), 5);
const iv = setInterval(() => { clearInterval(iv); }, 3);
requestAnimationFrame(() => {}); cancelAnimationFrame(requestAnimationFrame(() => {}));
heavyWork(60); alert('hi');
fetch('/api/posts', { latency: 5 }).then((r) => r.json()).then((d) => console.log(d.length));
fetch('/x', { fail: true, latency: 1 }).catch(() => {});
const el = document.createElement('div'); el.textContent = 'x';
const btn = document.getElementById('btn');
btn.addEventListener('click', () => {}); btn.click(); btn.removeEventListener('click', () => {});
document.body.appendChild(el); el.className = 'a'; el.classList.add('b'); el.innerHTML = '<b>x</b>';
el.hidden = true; el.hidden = false; el.setAttribute('data-x', '1'); el.removeAttribute('data-x');
el.style.width = '10px'; el.offsetWidth; el.offsetWidth; el.style.transform = 'scale(1)'; el.style.color = 'red';
el.style.cssText = 'width: 5px'; el.remove(); document.body.replaceChildren();
Promise.reject(new Error('unhandled'));
setTimeout(() => { throw new Error('in timer'); }, 1);`,
  click: { code: `document.getElementById('btn').addEventListener('click', () => Promise.resolve().then(() => {}));`, opts: { userEvents: [{ at: 5, selector: '#btn', type: 'click' }, { at: 6, selector: '#nope', type: 'click' }] } },
  uncaught: `console.log(x); let x = 1;`,
  starve: { code: `function again() { Promise.resolve().then(again); } again();`, opts: { maxSteps: 50000 } },
  stepCap: { code: `while (true) {}`, opts: { maxSteps: 400 } },
  unsupported: `try { eval('1'); } catch (e) { console.log(e.message); }`,
};

function runAll() {
  const out = {};
  for (const [name, c] of Object.entries(CORPUS)) {
    const { code, opts } = typeof c === 'string' ? { code: c, opts: {} } : c;
    out[name] = runTrace(code, { maxSteps: 5000, ...opts });
  }
  return out;
}

function texts(r) {
  const list = [];
  for (const s of r.steps) {
    list.push(T(s.title), T(s.text));
    for (const f of s.stack) list.push(T(f.thisReason));
  }
  for (const l of r.console) list.push(T(l.text));
  if (r.stop) list.push(T(r.stop.message));
  return list.filter((x) => x != null).map(String);
}

test('i18n: every recorded step text is English by default (no Hinglish leaks)', () => {
  const results = runAll();
  const leaks = [];
  for (const [name, r] of Object.entries(results)) {
    assert.ok(!r.internalError, `${name}: ${r.internalError}`);
    for (const t of texts(r)) if (HI.test(t.replace(/`[^`]*`/g, ''))) leaks.push(`${name}: ${t.slice(0, 120)}`);
  }
  assert.deepEqual(leaks, []);
  assert.equal(results.starve.stop.code, 'starve');
  assert.equal(results.stepCap.stop.code, 'steps');
});

test('i18n: the same trace resolves to Hinglish under withLang("hi")', () => {
  const r = runTrace("let a = 1;\nsetTimeout(() => console.log(a), 0);\nPromise.resolve().then(() => a++);");
  const first = r.steps[0];
  assert.ok(isBi(first.title) && isBi(first.text), 'creation step keeps both languages');
  assert.match(T(first.title), /Global Execution Context created/);
  assert.match(T(first.text), /Before\*\* the script runs/);
  withLang('hi', () => {
    assert.match(T(first.title), /Global Execution Context bana/);
    assert.match(T(first.text), /Script chalne se \*\*pehle\*\*/);
  });
  const timer = r.steps.find((s) => /setTimeout/.test(T(s.title)) && s.kind === 'stmt');
  assert.match(T(timer.text), /not part of the JS engine/);
  assert.match(withLang('hi', () => T(timer.text)), /JS engine ka part nahi hai/);
  const done = r.steps.at(-1);
  assert.equal(T(done.title), '✅ Event loop idle — all done');
  assert.equal(withLang('hi', () => T(done.title)), '✅ Event loop idle — sab khatam');
});

test('i18n: stop reasons and console warnings are bilingual', () => {
  const r = runTrace('while (true) {}', { maxSteps: 300 });
  assert.match(T(r.stop.message), /longer than 300 steps/);
  assert.match(withLang('hi', () => T(r.stop.message)), /300 steps se lamba ho gaya/);
  const warn = r.console.find((l) => l.kind === 'warn');
  assert.match(T(warn.text), /^⛔ The trace grew longer/);
  assert.match(withLang('hi', () => T(warn.text)), /^⛔ Trace 300 steps se lamba/);
  assert.equal(T(r.steps.at(-1).title), '⛔ Simulation stopped');
});

test('i18n: syntax hints and lab error messages follow the language', () => {
  const p = parseCode('await fetch("/x");');
  assert.match(T(p.syntaxError.hint), /only works in ES modules/);
  assert.match(withLang('hi', () => T(p.syntaxError.hint)), /sirf ES modules mein chalta hai/);
  // engine-thrown lab messages are plain JS strings, so they use the language active while recording
  const code = "try { eval('1'); } catch (e) { console.log(e.message); }";
  assert.deepEqual(runTrace(code).console.map((l) => T(l.text)), ['eval() is disabled in this lab']);
  assert.deepEqual(withLang('hi', () => runTrace(code)).console.map((l) => T(l.text)), ['eval() is lab mein disabled hai']);
  // real engine (V8-style) error messages stay English in both languages
  const tdz = withLang('hi', () => runTrace('console.log(x); let x = 1;'));
  assert.match(T(tdz.console.find((l) => l.kind === 'error').text), /Cannot access 'x' before initialization/);
});

test('i18n: notes merged into one step keep both languages', () => {
  const r = runTrace("const p = Promise.resolve(1);\np.then(() => {});");
  const s = r.steps.find((x) => /then\(\) → microtask queue/.test(T(x.title)));
  assert.ok(s, 'then() step');
  assert.match(T(s.text), /went \*\*straight to the microtask queue\*\*/);
  assert.match(withLang('hi', () => T(s.text)), /\*\*seedha microtask queue\*\* mein gaya/);
});
