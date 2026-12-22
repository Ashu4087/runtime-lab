// Child reconciliation: keys, moves (lastPlacedIndex), deletions, type changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';

const list = (keyExpr, order) => `
function App() {
  const [items, setItems] = useState(['a', 'b', 'c', 'd']);
  return <div>
    <button onClick={() => setItems(${order})}>go</button>
    <ul>{items.map((x, i) => <li key={${keyExpr}}>{x}</li>)}</ul>
  </div>;
}`;

function opsAfterClick(r) {
  return r.lab.tracer.domOps.filter((o) => o.commit === 2);
}

test('keyed: moving the last item to the front → 3 moves (React only moves items whose oldIndex < lastPlacedIndex)', async () => {
  const r = await run(list('x', "['d','a','b','c']"), { script: [{ type: 'click', target: 'button' }] });
  const ops = opsAfterClick(r);
  assert.deepEqual(ops.map((o) => o.op), ['move', 'move', 'move']);
  assert.deepEqual(ops.map((o) => o.name), ['li', 'li', 'li']);
  assert.equal(r.text(), 'godabc');
});

test('keyed: moving the first item to the end → exactly 1 move', async () => {
  const r = await run(list('x', "['b','c','d','a']"), { script: [{ type: 'click', target: 'button' }] });
  const ops = opsAfterClick(r);
  assert.deepEqual(ops.map((o) => o.op), ['move']);
  assert.equal(r.text(), 'gobcda');
});

test('key={index}: reverse → no moves, every <li> text is updated in place', async () => {
  const r = await run(list('i', "['d','c','b','a']"), { script: [{ type: 'click', target: 'button' }] });
  const ops = opsAfterClick(r);
  assert.equal(ops.filter((o) => o.op === 'move' || o.op === 'insert').length, 0);
  assert.equal(ops.filter((o) => o.op === 'update').length, 4);
  assert.equal(r.text(), 'godcba');
});

test('keyed: insert in the middle and delete', async () => {
  const r = await run(list('x', "['a','x','b','d']"), { script: [{ type: 'click', target: 'button' }] });
  const ops = opsAfterClick(r);
  assert.deepEqual(ops.map((o) => o.op).sort(), ['insert', 'remove']);
  assert.equal(r.text(), 'goaxbd');
});

test('missing keys → React warning (and behaves like index keys)', async () => {
  const r = await run(`
function App() {
  return <ul>{['a', 'b'].map((x) => <li>{x}</li>)}</ul>;
}`);
  assert.ok(r.errors().some((e) => e.includes('Each child in a list should have a unique "key" prop') && e.includes('App')));
});

test('duplicate keys → React warning', async () => {
  const r = await run(`
function App() {
  return <ul>{['a', 'a'].map((x) => <li key={x}>{x}</li>)}</ul>;
}`);
  assert.ok(r.errors().some((e) => e.includes('Encountered two children with the same key, `a`')));
});

test('uncontrolled input DOM state follows the key (index keys keep it at the position)', async () => {
  const code = (key) => `
function App() {
  const [items, setItems] = useState(['A', 'B']);
  return <div>
    <button onClick={() => setItems(['B', 'A'])}>swap</button>
    {items.map((x, i) => <label key={${key}}>{x}<input /></label>)}
  </div>;
}`;
  for (const [key, expectFirst] of [
    ['x', 'typed-in-A'],
    ['i', ''],
  ]) {
    const r = await run(code(key));
    // type into the input next to "A" (first label) — DOM state, not React state
    r.find('input').value = 'typed-in-A';
    await r.click('button');
    const labels = r.container.children[0].children.filter((n) => n.type === 'label');
    assert.equal(r.host.textContent(labels[0]), 'B');
    const inputB = labels[0].children.find((c) => c.type === 'input');
    // key=id: the A-row (with its typed text) moved to 2nd place, so first row's input is the B input (empty)
    // key=index: rows stay, only text swaps → the typed text is now next to "B"
    assert.equal(inputB.value ?? '', key === 'x' ? '' : 'typed-in-A');
    void expectFirst;
  }
});

test('element type change at same position → old subtree unmounted (state lost)', async () => {
  const r = await run(
    `
function Counter() {
  const [n, setN] = useState(0);
  useEffect(() => { console.log('mount'); return () => console.log('unmount'); }, []);
  return <button id="c" onClick={() => setN(n + 1)}>{n}</button>;
}
function App() {
  const [wrap, setWrap] = useState(false);
  return <div>
    <button id="t" onClick={() => setWrap(!wrap)}>toggle</button>
    {wrap ? <section><Counter /></section> : <div><Counter /></div>}
  </div>;
}`,
    { script: [{ type: 'click', target: 'button#c' }, { type: 'click', target: 'button#c', at: 50 }, { type: 'click', target: 'button#t', at: 100 }] }
  );
  assert.deepEqual(r.logs(), ['mount', 'unmount', 'mount']);
  assert.equal(r.find('button#c').text, '0');
});

test('same component type at same position keeps state even with different props', async () => {
  const r = await run(
    `
function Counter({ label }) {
  const [n, setN] = useState(0);
  return <button id="c" onClick={() => setN(n + 1)}>{label}:{n}</button>;
}
function App() {
  const [a, setA] = useState(true);
  return <div><button id="t" onClick={() => setA(!a)}>t</button>{a ? <Counter label="A" /> : <Counter label="B" />}</div>;
}`,
    { script: [{ type: 'click', target: 'button#c' }, { type: 'click', target: 'button#t', at: 50 }] }
  );
  assert.equal(r.host.textContent(r.find('button#c')), 'B:1');
});

test('mount inserts only the top-most host node once (subtree built off-screen in completeWork)', async () => {
  const r = await run(`
function App() {
  return <div><h1>t</h1><ul><li>1</li><li>2</li></ul></div>;
}`);
  const inserts = r.lab.tracer.domOps.filter((o) => o.op === 'insert');
  assert.equal(inserts.length, 1);
  assert.equal(r.lab.tracer.domOps.filter((o) => o.op === 'create').length, 5);
});

test('text children: single string child is a prop (no HostText fiber); mixed children create text fibers', async () => {
  const r = await run(
    `
function App() {
  const [n, setN] = useState(1);
  return <div><span id="a">{n}</span><span id="b">Count: {n}</span><button onClick={() => setN(2)}>x</button></div>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  const ops = r.lab.tracer.domOps.filter((o) => o.commit === 2);
  assert.deepEqual(ops.map((o) => o.op).sort(), ['text', 'update']);
  assert.equal(r.text(), '1'.replace('1', '2') + 'Count: 2x');
});
