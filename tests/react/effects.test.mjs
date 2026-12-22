// Render / commit / effect ORDER vs React 18's documented behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';

const TREE = `
function Child({ n }) {
  console.log('render Child');
  useLayoutEffect(() => { console.log('Child layout ' + n); return () => console.log('Child layout cleanup ' + n); }, [n]);
  useEffect(() => { console.log('Child effect ' + n); return () => console.log('Child cleanup ' + n); }, [n]);
  return <span>{n}</span>;
}
function Parent({ n }) {
  console.log('render Parent');
  useLayoutEffect(() => { console.log('Parent layout ' + n); return () => console.log('Parent layout cleanup ' + n); }, [n]);
  useEffect(() => { console.log('Parent effect ' + n); return () => console.log('Parent cleanup ' + n); }, [n]);
  return <div><Child n={n} /></div>;
}
function App() {
  const [n, setN] = useState(0);
  const [show, setShow] = useState(true);
  return <main>
    <button id="inc" onClick={() => setN(n + 1)}>inc</button>
    <button id="hide" onClick={() => setShow(false)}>hide</button>
    {show && <Parent n={n} />}
  </main>;
}`;

test('mount: render parent→child, layout child→parent, then passive child→parent (after paint)', async () => {
  const r = await run(TREE);
  assert.deepEqual(r.logs(), ['render Parent', 'render Child', 'Child layout 0', 'Parent layout 0', 'Child effect 0', 'Parent effect 0']);
  // initial render is DefaultLane → passive effects are a separate Scheduler task AFTER paint
  const k = r.kinds();
  const paint = k.indexOf('paint');
  const firstEffect = r.steps().findIndex((s) => s.kind === 'effect' && s.title.startsWith('useEffect'));
  const layoutEffect = r.steps().findIndex((s) => s.kind === 'effect' && s.title.startsWith('useLayoutEffect'));
  assert.ok(layoutEffect < paint, 'layout effect before paint');
  assert.ok(paint < firstEffect, 'passive effect after paint');
});

test('update: ALL cleanups run before ANY setup (layout cleanups in mutation phase, child first)', async () => {
  const r = await run(TREE, { script: [{ type: 'click', target: 'button#inc' }] });
  const after = r.logs().slice(6);
  assert.deepEqual(after, [
    'render Parent',
    'render Child',
    'Child layout cleanup 0',
    'Parent layout cleanup 0',
    'Child layout 1',
    'Parent layout 1',
    'Child cleanup 0',
    'Parent cleanup 0',
    'Child effect 1',
    'Parent effect 1',
  ]);
});

test('discrete event (click) → SyncLane → useEffect flushed synchronously at end of commit, BEFORE paint', async () => {
  const r = await run(TREE, { script: [{ type: 'click', target: 'button#inc' }] });
  const steps = r.steps();
  const click = steps.findIndex((s) => s.kind === 'event');
  const sync = steps.findIndex((s, i) => i > click && s.kind === 'passive-sync');
  const effect = steps.findIndex((s, i) => i > click && s.kind === 'effect' && s.title.startsWith('useEffect —'));
  const paint = steps.findIndex((s, i) => i > click && s.kind === 'paint');
  assert.ok(sync > click && effect > sync && paint > effect, `sync=${sync} effect=${effect} paint=${paint}`);
});

test('update from setTimeout → DefaultLane → passive effects after paint', async () => {
  const r = await run(`
function App() {
  const [n, setN] = useState(0);
  useEffect(() => { console.log('effect ' + n); }, [n]);
  useEffect(() => { const id = setTimeout(() => setN(1), 100); return () => clearTimeout(id); }, []);
  return <p>{n}</p>;
}`);
  assert.deepEqual(r.logs(), ['effect 0', 'effect 1']);
  const steps = r.steps();
  const timer = steps.findIndex((s) => s.kind === 'timer');
  const dispatch = steps.find((s, i) => i > timer && s.kind === 'dispatch');
  assert.match(dispatch.title, /DefaultLane/);
  const paint = steps.findIndex((s, i) => i > timer && s.kind === 'paint');
  const effect = steps.findIndex((s, i) => i > timer && s.kind === 'effect');
  assert.ok(paint < effect, 'paint before passive effect for default-lane updates');
});

test('unmount: layout cleanups (parent first) in mutation, then passive cleanups (parent first)', async () => {
  const r = await run(TREE, { script: [{ type: 'click', target: 'button#hide' }] });
  assert.deepEqual(r.logs().slice(6), ['Parent layout cleanup 0', 'Child layout cleanup 0', 'Parent cleanup 0', 'Child cleanup 0']);
  assert.equal(r.text(), 'inchide');
});

test('effect deps: same deps → effect skipped; no deps → every render', async () => {
  const r = await run(
    `
function App() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  useEffect(() => { console.log('a-effect'); }, [a]);
  useEffect(() => { console.log('every'); });
  return <div><button id="b" onClick={() => setB(b + 1)}>b</button><button id="a" onClick={() => setA(a + 1)}>a</button></div>;
}`,
    { script: [{ type: 'click', target: 'button#b' }, { type: 'click', target: 'button#a', at: 100 }] }
  );
  assert.deepEqual(r.logs(), ['a-effect', 'every', 'every', 'a-effect', 'every']);
});

test('setState inside useLayoutEffect re-renders synchronously before paint (no flicker)', async () => {
  const r = await run(`
function App() {
  const [w, setW] = useState(0);
  console.log('render ' + w);
  useLayoutEffect(() => { if (w === 0) setW(100); }, [w]);
  return <div>{w}</div>;
}`);
  assert.deepEqual(r.logs(), ['render 0', 'render 100']);
  const k = r.kinds();
  assert.equal(k.filter((x) => x === 'paint').length, 1, 'only one paint — the 0 state never reached the screen');
  const secondCommit = k.lastIndexOf('commit-start');
  assert.ok(secondCommit < k.indexOf('paint'));
});

test('async effect returning a Promise produces React\'s warning', async () => {
  const r = await run(`
function App() {
  useEffect(async () => { await null; });
  return <p>x</p>;
}`);
  assert.ok(r.errors().some((e) => e.includes('useEffect must not return anything besides a function')));
});

test('refs are attached in the layout phase (available in useLayoutEffect, null during render)', async () => {
  const r = await run(`
function App() {
  const ref = useRef(null);
  console.log('render ref=' + (ref.current ? 'node' : 'null'));
  useLayoutEffect(() => { console.log('layout ref=' + (ref.current ? ref.current.type : 'null')); }, []);
  return <input ref={ref} />;
}`);
  assert.deepEqual(r.logs(), ['render ref=null', 'layout ref=input']);
});
