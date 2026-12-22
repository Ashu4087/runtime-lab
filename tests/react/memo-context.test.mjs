// memo, useCallback, context propagation, "children as props".
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';

test('parent re-render re-renders children by default; memo child with same props bails out', async () => {
  const r = await run(
    `
function Plain({ v }) { console.log('Plain'); return <i>{v}</i>; }
const Memo = memo(function Memo({ v }) { console.log('Memo'); return <b>{v}</b>; });
function App() {
  const [n, setN] = useState(0);
  return <div><button onClick={() => setN(n + 1)}>{n}</button><Plain v={1} /><Memo v={1} /></div>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['Plain', 'Memo', 'Plain']);
  const why = r.renders('Plain')[1].reasons.map((x) => x.kind);
  assert.deepEqual(why, ['parent']);
  assert.ok(r.lab.tracer.renderLog.some((x) => x.skipped && x.name === 'Memo' && x.why === 'bailout-memo'));
});

test('memo is defeated by a new object/function prop; useMemo/useCallback restore it', async () => {
  const r = await run(
    `
const Child = memo(function Child({ style, onClick }) { console.log('Child'); return <i onClick={onClick} style={style}>c</i>; });
const Child2 = memo(function Child2({ style, onClick }) { console.log('Child2'); return <i onClick={onClick} style={style}>c</i>; });
function App() {
  const [n, setN] = useState(0);
  const style = useMemo(() => ({ color: 'red' }), []);
  const onClick = useCallback(() => {}, []);
  return <div>
    <button onClick={() => setN(n + 1)}>{n}</button>
    <Child style={{ color: 'red' }} onClick={() => {}} />
    <Child2 style={style} onClick={onClick} />
  </div>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['Child', 'Child2', 'Child']);
  const why = r.renders('Child')[1].reasons[0];
  assert.equal(why.kind, 'props');
  assert.deepEqual(why.changed.map((c) => [c.key, c.same]), [['style', true], ['onClick', true]]);
});

test('context change propagates to consumers even through a memo boundary', async () => {
  const r = await run(
    `
const Theme = createContext('light');
const Middle = memo(function Middle() { console.log('Middle'); return <Leaf />; });
function Leaf() { const t = useContext(Theme); console.log('Leaf ' + t); return <p>{t}</p>; }
function App() {
  const [t, setT] = useState('light');
  return <Theme.Provider value={t}><button onClick={() => setT('dark')}>x</button><Middle /></Theme.Provider>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['Middle', 'Leaf light', 'Leaf dark']);
  assert.equal(r.renders('Leaf')[1].reasons[0].kind, 'context');
});

test('provider value object recreated each render → every consumer re-renders; memoized value fixes it', async () => {
  const code = (value) => `
const Ctx = createContext(null);
const A = memo(function A() { useContext(Ctx); console.log('A'); return null; });
function App() {
  const [n, setN] = useState(0);
  const [user] = useState('ana');
  const value = ${value};
  return <Ctx.Provider value={value}><button onClick={() => setN(n + 1)}>{n}</button><A /></Ctx.Provider>;
}`;
  const bad = await run(code('{ user }'), { script: [{ type: 'click', target: 'button' }] });
  assert.deepEqual(bad.logs(), ['A', 'A']);
  const good = await run(code('useMemo(() => ({ user }), [user])'), { script: [{ type: 'click', target: 'button' }] });
  assert.deepEqual(good.logs(), ['A']);
});

test('children-as-props: wrapper state change does not re-render the children elements', async () => {
  const r = await run(
    `
function Expensive() { console.log('Expensive'); return <p>e</p>; }
function Hover({ children }) {
  const [on, setOn] = useState(false);
  console.log('Hover');
  return <div><button onClick={() => setOn(!on)}>{String(on)}</button>{children}</div>;
}
function App() { return <Hover><Expensive /></Hover>; }`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['Hover', 'Expensive', 'Hover']);
});

test('bailout skips an entire subtree when no childLanes are set', async () => {
  const r = await run(
    `
function Deep() { console.log('Deep'); return <i>d</i>; }
function Side() { console.log('Side'); return <Deep />; }
function Counter() { const [n, setN] = useState(0); console.log('Counter'); return <button onClick={() => setN(n + 1)}>{n}</button>; }
function App() { console.log('App'); return <div><Counter /><Side /></div>; }`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.deepEqual(r.logs(), ['App', 'Counter', 'Side', 'Deep', 'Counter']);
});

test('profiler: skipped subtrees keep treeBaseDuration from their last render; actualDuration only for rendered work', async () => {
  const r = await run(
    `
function Slow({ ms }) { slow(ms); return <i>s</i>; }
function Good({ children }) { const [o, setO] = useState(false); return <div><button id="g" onClick={() => setO(!o)}>g</button>{children}</div>; }
function Bad() { const [o, setO] = useState(false); return <div><button id="b" onClick={() => setO(!o)}>b</button><Slow ms={3} /></div>; }
function App() { return <div><Good><Slow ms={4} /></Good><Bad /></div>; }`,
    { script: [{ type: 'click', target: 'button#b' }] }
  );
  const c = r.lab.tracer.commits.at(-1);
  const app = c.flame[0];
  const [good, bad] = app.children;
  assert.equal(app.rendered, false);
  assert.equal(good.rendered, false);
  assert.ok(good.base >= 4, `Good keeps its last render time (${good.base})`);
  assert.equal(bad.rendered, true);
  assert.ok(bad.actual >= 3 && bad.actual < 3.5, `Bad actualDuration ${bad.actual}`);
  assert.ok(c.duration >= 3 && c.duration < 3.5);
});
