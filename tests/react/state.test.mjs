// Hook update queues, batching, functional updates, bailouts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';

test('three setCount(count + 1) in one click → one render, count = 1', async () => {
  const r = await run(
    `
function App() {
  const [count, setCount] = useState(0);
  console.log('render ' + count);
  return <button onClick={() => { setCount(count + 1); setCount(count + 1); setCount(count + 1); }}>{count}</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['render 0', 'render 1']);
  assert.equal(r.text(), '1');
});

test('three setCount(c => c + 1) in one click → one render, count = 3', async () => {
  const r = await run(
    `
function App() {
  const [count, setCount] = useState(0);
  console.log('render ' + count);
  return <button onClick={() => { setCount(c => c + 1); setCount(c => c + 1); setCount(c => c + 1); }}>{count}</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['render 0', 'render 3']);
  // the queue held 3 updates processed in one updateReducer pass
  const hookStep = r.lab.tracer.renderLog.filter((x) => x.name === 'App')[1];
  assert.equal(hookStep.hooks[0].processed, 3);
});

test('automatic batching: updates inside setTimeout are batched into one render (React 18)', async () => {
  const r = await run(`
function App() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  console.log('render ' + a + b);
  useEffect(() => { setTimeout(() => { setA(1); setB(1); }, 50); }, []);
  return <p>{a}{b}</p>;
}`);
  assert.deepEqual(r.logs(), ['render 00', 'render 11']);
});

test('updates after await run in a new batch at DefaultLane', async () => {
  const r = await run(
    `
function App() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  const [c, setC] = useState(0);
  console.log('render ' + a + b + c);
  return <button onClick={async () => { setA(1); await null; setB(1); setC(1); }}>x</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['render 000', 'render 100', 'render 111']);
  const lanes = r.steps().filter((s) => s.kind === 'dispatch' && /setState/.test(s.title)).map((s) => s.title.match(/\((\w+Lane)\)/)?.[1]);
  assert.deepEqual(lanes, ['SyncLane', 'DefaultLane', 'DefaultLane']);
});

test('eager bailout: setState(sameValue) on an idle fiber schedules nothing', async () => {
  const r = await run(
    `
function App() {
  const [v, setV] = useState(0);
  console.log('render');
  return <button onClick={() => setV(0)}>{v}</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['render']);
  assert.ok(r.steps().some((s) => s.kind === 'dispatch' && /eager bailout/.test(s.title)));
  assert.equal(r.kinds().filter((k) => k === 'render-start').length, 1);
});

test('state ends equal after processing → component runs but children bail out', async () => {
  const r = await run(
    `
function Child() { console.log('Child'); return <i>c</i>; }
function App() {
  const [v, setV] = useState(0);
  console.log('App ' + v);
  return <div><button onClick={() => { setV(1); setV(0); }}>x</button><Child /></div>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  // App is called again (second update had no eager state), but state is the same → bailout, Child not rendered
  assert.deepEqual(r.logs(), ['App 0', 'Child', 'App 0']);
  assert.ok(r.steps().some((s) => s.kind === 'bailout' || /bailout/.test(s.title)) || r.lab.tracer.renderLog.some((x) => x.bailedOut));
});

test('useReducer processes actions in order', async () => {
  const r = await run(
    `
function reducer(s, a) { return a.type === 'add' ? s + a.n : s * 2; }
function App() {
  const [s, dispatch] = useReducer(reducer, 1);
  console.log('s=' + s);
  return <button onClick={() => { dispatch({type:'add', n: 2}); dispatch({type:'double'}); }}>go</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['s=1', 's=6']);
});

test('stale closure: setInterval reading count logs 0 forever; functional update fixes the state', async () => {
  const r = await run(
    `
function App() {
  const [count, setCount] = useState(0);
  const [fixed, setFixed] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      console.log('tick sees ' + count);
      setCount(count + 1);
      setFixed(f => f + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return <p>{count}/{fixed}</p>;
}`,
    { horizon: 3500 }
  );
  assert.deepEqual(r.logs(), ['tick sees 0', 'tick sees 0', 'tick sees 0']);
  assert.equal(r.text(), '1/3');
});

test('useRef changes do not re-render; useMemo recomputes only when deps change', async () => {
  const r = await run(
    `
function App() {
  const [n, setN] = useState(0);
  const [other, setOther] = useState(0);
  const ref = useRef(0);
  const doubled = useMemo(() => { console.log('compute'); return n * 2; }, [n]);
  console.log('render ' + doubled + ' ref ' + ref.current);
  return <div>
    <button id="ref" onClick={() => { ref.current++; }}>ref</button>
    <button id="other" onClick={() => setOther(o => o + 1)}>o</button>
    <button id="n" onClick={() => setN(n + 1)}>n</button>
  </div>;
}`,
    { script: [{ type: 'click', target: 'button#ref' }, { type: 'click', target: 'button#other', at: 50 }, { type: 'click', target: 'button#n', at: 100 }] }
  );
  assert.deepEqual(r.logs(), ['compute', 'render 0 ref 0', 'render 0 ref 1', 'compute', 'render 2 ref 1']);
});

test('update queue lanes: urgent render skips the transition update and keeps it in baseQueue', async () => {
  const r = await run(
    `
function App() {
  const [n, setN] = useState(0);
  console.log('render ' + n);
  return <button onClick={() => { setN(c => c + 1); startTransition(() => setN(c => c * 10)); setN(c => c + 1); }}>go</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  // urgent (Sync) render: 0+1 → skip ×10 → +1 = 2 (rebased later); transition render replays all: ((0+1)*10)+1 = 11
  assert.deepEqual(r.logs(), ['render 0', 'render 2', 'render 11']);
});
