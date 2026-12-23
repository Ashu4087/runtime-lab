// English ⇄ Hinglish: engine text is stored as bi(en, hi) and resolved at render time; live interactions can be
// recorded and replayed so a language switch (which re-runs the program) lands on the same state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';
import { T, withLang, isBi } from '../../public/shared/i18n.js';

const HINGLISH = /\b(hai|hain|karo|nahi|mein|kyunki|matlab|abhi|yahan|wahan|wala|wali|raha|rahi|gaya|gayi|dekho|chalao|samjho|pehle|toh|aur|kya|kaise|jab|sirf|bhi|lekin|isliye|hota|hoti|kuch|sab|apna|tumhara|ko|ka|ki|ke|se|pe|hua|hui|wapas|dobara|karta|karte|hoga|honge|diya|kiya|naya|nayi|purana|purani|wahi|liye|saath)\b/i;

const COUNTER = `
function Counter() {
  const [n, setN] = useState(0);
  useEffect(() => { console.log('n=' + n); }, [n]);
  useLayoutEffect(() => {}, [n]);
  return <div><button id="inc" onClick={() => { setN(n + 1); setN((x) => x + 1); }}>+</button><span>{n}</span></div>;
}
function App() {
  const [show, setShow] = useState(true);
  useEffect(() => { const t = setTimeout(() => setShow(true), 100); return () => clearTimeout(t); }, []);
  return <main><button id="toggle" onClick={() => setShow(!show)}>toggle</button>{show && <Counter />}<ul>{['a', 'b'].map((k) => <li key={k}>{k}</li>)}</ul></main>;
}`;

/** every bilingual value in the trace + console, resolved in one language */
function allText(r) {
  const out = [];
  for (const s of r.rawSteps()) out.push(T(s.title), T(s.text));
  for (const c of r.lab.tracer.console) out.push(T(c.text));
  return out.map((x) => String(x ?? ''));
}

test('trace text is English by default and Hinglish under withLang("hi")', async () => {
  const r = await run(COUNTER, { level: 3, script: [{ type: 'click', target: 'button#inc' }, { type: 'click', target: 'button#toggle', at: 200 }] });
  const bis = r.rawSteps().filter((s) => isBi(s.text));
  assert.ok(bis.length > 10, 'step explanations are stored as bi(en, hi)');
  const en = allText(r);
  for (const t of en) {
    assert.doesNotMatch(t, /\[object Object\]/);
    assert.doesNotMatch(t, HINGLISH, `Hinglish in English text: ${t.slice(0, 160)}`);
  }
  const hi = withLang('hi', () => allText(r));
  assert.ok(hi.some((t) => /Browser ne `click` event dispatch kiya/.test(t)), 'event explanation in Hinglish');
  assert.ok(en.some((t) => /The browser dispatched the `click` event/.test(t)), 'event explanation in English');
  assert.ok(hi.some((t) => /tumhara module evaluate ho raha hai/.test(t)));
  assert.ok(en.some((t) => /your module is being evaluated/.test(t)));
});

test('runtime / React error explanations are bilingual; React message text stays English in both', async () => {
  const r = await run(`
function Bad() { throw new Error('kaboom'); }
function App() { return <div><Bad /></div>; }`);
  const en = r.errors().join('\n');
  const hi = withLang('hi', () => r.errors().join('\n'));
  assert.match(en, /The above error occurred in the <Bad> component/);
  assert.match(hi, /The above error occurred in the <Bad> component/);
  assert.match(en, /React unmounted the whole root/);
  assert.match(hi, /React ne poora root unmount kar diya/);
});

test('no component → English error by default', async () => {
  const r = await run('const x = 1;');
  assert.ok(r.errors().some((e) => /No component found/.test(e)), r.errors().join('\n'));
});

test('live interactions recorded as paths replay deterministically (language switch restore)', async () => {
  const a = await run(COUNTER, { level: 2 });
  // what the shell records for a live click: { type, path, dispatched }
  const recs = [
    { type: 'click', path: a.lab.pathOf(a.find('button#inc')), dispatched: true, native: {} },
    { type: 'click', path: a.lab.pathOf(a.find('button#inc')), dispatched: true, native: {} },
    { type: 'click', path: a.lab.pathOf(a.find('button#toggle')), dispatched: true, native: {} },
  ];
  assert.deepEqual(recs[0].path, [0, 1, 0]);
  for (const rec of recs) assert.equal(await a.lab.replayLive(rec), true);
  const b = await run(COUNTER, { level: 2 });
  for (const rec of recs) await b.lab.replayLive(rec);
  assert.equal(a.text(), b.text());
  assert.equal(a.steps().length, b.steps().length);
  assert.deepEqual(
    a.steps().map((s) => s.title),
    b.steps().map((s) => s.title)
  );
  // fiber ids restart per lab → selections (by pair id) survive the re-run
  assert.deepEqual(
    a.steps().map((s) => s.pair),
    b.steps().map((s) => s.pair)
  );
  assert.equal(a.text(), 'toggleab'); // counter went to 4, then got unmounted by the toggle
  assert.equal(await a.lab.replayLive({ type: 'click', path: [9, 9], dispatched: true }), false, 'missing target → false');
});

test('uncontrolled input values are restored without dispatching', async () => {
  const r = await run(`function App() { return <ul><li><input id="a" /></li></ul>; }`);
  const before = r.steps().length;
  const path = r.lab.pathOf(r.find('input'));
  r.find('input').value = undefined;
  assert.equal(await r.lab.replayLive({ type: 'input', path, value: 'typed', dispatched: false }), true);
  assert.equal(r.find('input').value, 'typed');
  assert.equal(r.steps().length, before, 'no new steps');
});

test('reconciler explanations: rules of hooks, render-phase updates, eager bailout — EN default, HI under withLang', async () => {
  const hooksOrder = await run(`
function App() {
  const [on, setOn] = useState(false);
  if (on) useEffect(() => {});
  const [x] = useState(1);
  return <button id="b" onClick={() => setOn(true)}>{String(on)}</button>;
}`, { level: 2, script: [{ type: 'click', target: 'button#b' }] });
  const order = hooksOrder.rawSteps().find((s) => /Rules of Hooks/.test(T(s.title)));
  assert.ok(order, 'rules-of-hooks step');
  assert.match(T(order.title), /^Rules of Hooks broken: the hook order changed in App/);
  assert.match(withLang('hi', () => T(order.title)), /Rules of Hooks toota: App mein hooks ka order badal gaya/);
  assert.doesNotMatch(T(order.text), HINGLISH);
  // React's own warning stays English in both languages
  assert.match(withLang('hi', () => hooksOrder.errors().join('\n')), /React has detected a change in the order of Hooks called by App/);

  const loop = await run(`function App() { const [n, setN] = useState(0); setN(n + 1); return <p>{n}</p>; }`, { level: 2 });
  const rerender = loop.rawSteps().find((s) => /^Render-phase update/.test(T(s.title)));
  assert.ok(rerender);
  assert.match(T(rerender.text), /called again immediately/);
  assert.match(withLang('hi', () => T(rerender.text)), /turant dobara/);
  assert.ok(loop.errors().some((e) => e.includes('Too many re-renders. React limits the number of renders to prevent an infinite loop.')));
  assert.ok(withLang('hi', () => loop.errors().some((e) => e.includes('Too many re-renders. React limits the number of renders to prevent an infinite loop.'))));

  const eager = await run(`function App() { const [n, setN] = useState(0); return <button id="b" onClick={() => setN(0)}>{n}</button>; }`, { level: 2, script: [{ type: 'click', target: 'button#b' }] });
  const bail = eager.rawSteps().find((s) => s.kind === 'dispatch' && /eager bailout/.test(T(s.title)));
  assert.ok(bail);
  assert.match(T(bail.title), /eager bailout \(no render\)/);
  assert.match(withLang('hi', () => T(bail.title)), /eager bailout \(koi render nahi\)/);
});
