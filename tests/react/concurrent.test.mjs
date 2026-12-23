// Lanes, time slicing, interruption, useTransition / useDeferredValue, Suspense, lazy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';
import { T, withLang } from '../../public/shared/i18n.js';

const SLOW_LIST = (wrapTransition) => `
function Item({ q, i }) { slow(1); return <li>{q}-{i}</li>; }
// memo: the urgent render (new text, old query) must skip the slow list — exactly like React's docs demo
const List = memo(function List({ q }) { const items = []; for (let i = 0; i < 40; i++) items.push(<Item key={i} q={q} i={i} />); return <ul>{items}</ul>; });
function App() {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [isPending, startTransition] = useTransition();
  return <div>
    <input value={text} onChange={(e) => { setText(e.target.value); ${wrapTransition ? 'startTransition(() => setQuery(e.target.value));' : 'setQuery(e.target.value);'} }} />
    <p id="p">{isPending ? 'pending' : 'idle'}</p>
    <List q={query} />
  </div>;
}`;

test('DefaultLane renders are NOT time-sliced (blocking) even when slow', async () => {
  const r = await run(SLOW_LIST(false));
  assert.equal(r.kinds().filter((k) => k === 'yield').length, 0);
  assert.ok(r.lab.vm.now > 40, 'render took ~40ms of virtual time');
});

test('transition render is time-sliced in ~5ms chunks and yields to the browser', async () => {
  const r = await run(SLOW_LIST(true), { script: [{ type: 'type', text: 'a', target: 'input' }] });
  const yields = r.steps().filter((s) => s.kind === 'yield');
  assert.ok(yields.length >= 6, `expected many yields, got ${yields.length}`);
  for (const sl of r.lab.tracer.slices.filter((s) => s.yielded)) assert.ok(sl.end - sl.start >= 5 && sl.end - sl.start < 7.5, `slice ${sl.end - sl.start}`);
  assert.equal(r.text().slice(0, 1), 'i');
});

test('useTransition: urgent render shows isPending=true, transition render commits isPending=false + new list', async () => {
  const r = await run(SLOW_LIST(true), { script: [{ type: 'type', text: 'a', target: 'input' }] });
  const pTexts = r.lab.tracer.domOps.filter((o) => o.op === 'text' || o.op === 'update').map((o) => o.desc);
  assert.ok(pTexts.some((d) => d.includes('pending')), 'isPending=true was committed');
  assert.equal(r.host.textContent(r.find('p#p')), 'idle');
  // sync render for the keystroke happened before the transition finished
  const lanes = r.lab.tracer.commits.map((c) => c.lanesNames.join('|'));
  assert.deepEqual(lanes.slice(1), ['SyncLane', 'TransitionLane1']);
});

test('an urgent update interrupts an in-progress transition render, which then restarts from scratch', async () => {
  const r = await run(SLOW_LIST(true), { script: [{ type: 'type', text: 'ab', target: 'input', every: 15 }] });
  const steps = r.steps();
  const discarded = r.lab.tracer.renderLog.filter((x) => x.discarded);
  assert.ok(discarded.length > 0, 'some renders were thrown away');
  assert.ok(steps.some((s) => s.kind === 'render-start' && /thrown away/.test(s.text)), 'restart message');
  assert.ok(withLang('hi', () => r.rawSteps().some((s) => s.kind === 'render-start' && /phenk diya/.test(T(s.text)))), 'restart message (Hinglish)');
  // final UI reflects "ab"
  assert.equal(r.host.textContent(r.find('input')) ?? '', '');
  assert.equal(r.find('input').value, 'ab');
  assert.ok(r.text().includes('ab-0'));
  // the urgent keystroke was handled quickly: input delay < 7ms (one slice) instead of ~40ms
  const inputs = r.lab.vm.timeline.filter((t) => t.kind === 'task' && t.taskKind === 'event');
  for (const t of inputs) assert.ok(t.start - t.inputAt < 7.5, `input delay ${t.start - t.inputAt}`);
});

test('without a transition, typing is blocked by the slow render (big input delay)', async () => {
  const r = await run(SLOW_LIST(false), { script: [{ type: 'type', text: 'ab', target: 'input', every: 15 }] });
  const inputs = r.lab.vm.timeline.filter((t) => t.kind === 'task' && t.taskKind === 'event');
  assert.ok(inputs.some((t) => t.start - t.inputAt > 20), 'second keystroke waited for the blocking render');
});

test('useDeferredValue: urgent render keeps the old value, a transition-lane render catches up', async () => {
  const r = await run(
    `
function App() {
  const [text, setText] = useState('');
  const deferred = useDeferredValue(text);
  console.log('render text=' + text + ' deferred=' + deferred);
  return <input value={text} onChange={(e) => setText(e.target.value)} />;
}`,
    { script: [{ type: 'type', text: 'x', target: 'input' }] }
  );
  assert.deepEqual(r.logs(), ['render text= deferred=', 'render text=x deferred=', 'render text=x deferred=x']);
  assert.ok(r.lab.tracer.commits.at(-1).lanesNames[0].startsWith('Transition'));
});

test('Default updates do not interrupt an in-progress transition (React 18 getNextLanes rule)', async () => {
  const r = await run(`
function Item({ i }) { slow(1); return <li>{i}</li>; }
function App() {
  const [n, setN] = useState(0);
  const [t, setT] = useState(0);
  useEffect(() => {
    startTransition(() => setT(1));
    setTimeout(() => setN(1), 3);
  }, []);
  const items = [];
  for (let i = 0; i < (t ? 30 : 1); i++) items.push(<Item key={i} i={i} />);
  return <div><b>{n}</b><ul>{items}</ul></div>;
}`);
  assert.equal(r.lab.tracer.renderLog.filter((x) => x.discarded).length, 0, 'transition was not restarted by DefaultLane');
});

test('Suspense: thrown promise → fallback committed → resolve → retry shows content', async () => {
  const r = await run(`
let data = null;
let promise = null;
function load() {
  if (data) return data;
  if (!promise) promise = fakeFetch('Ada', 500).then((d) => { data = d; });
  throw promise;
}
function User() { const name = load(); return <p>{name}</p>; }
function App() { return <Suspense fallback={<i>loading…</i>}><User /></Suspense>; }`);
  const k = r.kinds();
  assert.ok(k.includes('suspend'));
  assert.ok(k.includes('retry'));
  const texts = r.lab.tracer.domOps.map((o) => o.op);
  assert.ok(texts.includes('remove'), 'fallback deleted');
  assert.equal(r.text(), 'Ada');
  const commits = r.lab.tracer.commits.map((c) => c.lanesNames[0]);
  assert.deepEqual(commits, ['DefaultLane', 'RetryLane1']);
});

test('Suspense + startTransition: already-visible content is NOT replaced by the fallback', async () => {
  const r = await run(
    `
const cache = new Map();
function read(id) {
  if (cache.has(id) && cache.get(id).done) return cache.get(id).value;
  if (!cache.has(id)) { const e = { done: false }; e.p = fakeFetch('user' + id, 400).then((v) => { e.done = true; e.value = v; }); cache.set(id, e); }
  throw cache.get(id).p;
}
cache.set(1, { done: true, value: 'user1' });
function Profile({ id }) { return <p>{read(id)}</p>; }
function App() {
  const [id, setId] = useState(1);
  const [isPending, startTransition] = useTransition();
  return <div>
    <button onClick={() => startTransition(() => setId(2))}>next</button>
    <span id="s">{isPending ? 'pending' : 'ready'}</span>
    <Suspense fallback={<i>loading…</i>}><Profile id={id} /></Suspense>
  </div>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  const allText = r.lab.tracer.domOps.map((o) => o.desc).join('\n');
  assert.doesNotMatch(allText, /loading/, 'fallback never committed');
  assert.ok(r.steps().some((s) => s.kind === 'suspend' && /NOT committed/.test(s.title)));
  assert.ok(withLang('hi', () => r.steps().some((s) => s.kind === 'suspend' && /commit NAHI/.test(s.title))));
  assert.equal(r.text(), 'nextreadyuser2');
});

test('Suspense without transition on visible content → fallback replaces it (content hidden, state kept)', async () => {
  const r = await run(
    `
const cache = new Map([[1, { done: true, value: 'u1' }]]);
function read(id) {
  if (cache.has(id) && cache.get(id).done) return cache.get(id).value;
  if (!cache.has(id)) { const e = { done: false }; e.p = fakeFetch('u' + id, 300).then((v) => { e.done = true; e.value = v; }); cache.set(id, e); }
  throw cache.get(id).p;
}
function Profile({ id }) { return <p>{read(id)}</p>; }
function App() {
  const [id, setId] = useState(1);
  return <div><button onClick={() => setId(2)}>next</button><Suspense fallback={<i>loading</i>}><Profile id={id} /></Suspense></div>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  const ops = r.lab.tracer.domOps.map((o) => o.op);
  assert.ok(ops.includes('hide') && ops.includes('unhide'));
  assert.equal(r.text(), 'nextu2');
});

test('React.lazy suspends until the component "module" resolves', async () => {
  const r = await run(`
const Heavy = lazy(() => fakeFetch({ default: function Heavy() { return <b>heavy!</b>; } }, 200));
function App() { return <Suspense fallback={<i>…</i>}><Heavy /></Suspense>; }`);
  assert.equal(r.text(), 'heavy!');
});

test('scheduler: tasks carry React priorities and transitions run at NormalPriority', async () => {
  const r = await run(SLOW_LIST(true), { script: [{ type: 'type', text: 'a', target: 'input' }] });
  const ensure = r.steps().filter((s) => s.kind === 'ensure').map((s) => s.title);
  assert.ok(ensure.some((t) => /SyncLane: microtask/.test(t)));
  assert.ok(ensure.some((t) => /NormalPriority/.test(t)));
});

test('update dispatched to a not-yet-visited fiber while a render is paused is not lost (interleaved queue)', async () => {
  const r = await run(
    `
function Item({ i }) { slow(1); return <li>{i}</li>; }
const List = memo(function List({ n }) { const xs = []; for (let i = 0; i < 30; i++) xs.push(<Item key={i} i={n * 100 + i} />); return <ul>{xs}</ul>; });
let bump = null;
function Later() {
  const [m, setM] = useState(0);
  bump = () => startTransition(() => setM((x) => x + 1));
  return <p id="m">m={m}</p>;
}
function App() {
  const [n, setN] = useState(0);
  return <div>
    <button id="a" onClick={() => startTransition(() => setN(n + 1))}>a</button>
    <button id="b" onClick={() => bump()}>b</button>
    <List n={n} />
    <Later />
  </div>;
}`,
    { script: [{ type: 'click', target: 'button#a' }, { type: 'click', target: 'button#b', at: 12 }] }
  );
  assert.equal(r.host.textContent(r.find('p#m')), 'm=1');
});
