// Error paths: render loops, nested update limit, rules of hooks, invalid children.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './_util.mjs';

test('setState during render (unconditional) → "Too many re-renders" and the root unmounts', async () => {
  const r = await run(`
function App() {
  const [n, setN] = useState(0);
  setN(n + 1);
  return <p>{n}</p>;
}`);
  assert.ok(r.errors().some((e) => e.includes('Too many re-renders. React limits the number of renders to prevent an infinite loop.')));
  assert.equal(r.text(), '');
});

test('setState in useLayoutEffect without deps → "Maximum update depth exceeded"', async () => {
  const r = await run(`
function App() {
  const [n, setN] = useState(0);
  useLayoutEffect(() => { setN(n + 1); });
  return <p>{n}</p>;
}`);
  assert.ok(r.errors().some((e) => e.includes('Maximum update depth exceeded')));
});

test('setState in useEffect without deps → warning and the lab stops the loop (no hang)', async () => {
  const t0 = Date.now();
  const r = await run(`
function App() {
  const [n, setN] = useState(0);
  useEffect(() => { setN(n + 1); });
  return <p>{n}</p>;
}`);
  assert.ok(Date.now() - t0 < 8000);
  assert.ok(r.errors().some((e) => e.includes("useEffect either doesn't have a dependency array")));
  assert.ok(r.lab.vm.aborted);
});

test('conditional hook (early return) → "Rendered fewer hooks than expected"', async () => {
  const r = await run(
    `
function App() {
  const [show, setShow] = useState(true);
  if (!show) return <button>hidden</button>;
  const [x] = useState(1);
  return <button onClick={() => setShow(false)}>hide</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.ok(r.errors().some((e) => e.includes('Rendered fewer hooks than expected')));
});

test('hook inside a condition that becomes true → order warning + "Rendered more hooks" error', async () => {
  const r = await run(
    `
function App() {
  const [on, setOn] = useState(false);
  if (on) { useEffect(() => {}); }
  const [y] = useState(0);
  return <button onClick={() => setOn(true)}>x</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  const errs = r.errors().join('\n');
  assert.match(errs, /React has detected a change in the order of Hooks called by App/);
  assert.match(errs, /2\. useState\s+useEffect/);
  assert.ok(r.steps().some((s) => s.kind === 'hook-order'));
});

test('hook called in an event handler → "Invalid hook call"', async () => {
  const r = await run(
    `
function App() {
  return <button onClick={() => { useState(0); }}>x</button>;
}`,
    { script: [{ type: 'click', target: 'button' }] }
  );
  assert.ok(r.errors().some((e) => e.includes('Invalid hook call')));
});

test('rendering a plain object → "Objects are not valid as a React child"', async () => {
  const r = await run(`
function App() { return <p>{{ a: 1, b: 2 }}</p>; }`);
  assert.ok(r.errors().some((e) => e.includes('Objects are not valid as a React child (found: object with keys {a, b})')));
});

test('undefined component type → "Element type is invalid"', async () => {
  const r = await run(`
const Missing = undefined;
function App() { return <Missing />; }`);
  assert.ok(r.errors().some((e) => e.includes('Element type is invalid')));
});

test('error inside an event handler is reported but the app keeps working', async () => {
  const r = await run(
    `
function App() {
  const [n, setN] = useState(0);
  return <div><button id="bad" onClick={() => { throw new Error('boom'); }}>bad</button><button id="ok" onClick={() => setN(n + 1)}>{n}</button></div>;
}`,
    { script: [{ type: 'click', target: 'button#bad' }, { type: 'click', target: 'button#ok', at: 50 }] }
  );
  assert.ok(r.errors().some((e) => e.includes('Error: boom')));
  assert.equal(r.text(), 'bad1');
});

test('setState on another component during render → warning', async () => {
  const r = await run(`
function Child({ onRender }) { onRender(); return null; }
function App() {
  const [n, setN] = useState(0);
  return <Child onRender={() => { if (n === 0) setN(1); }} />;
}`);
  assert.ok(r.errors().some((e) => e.includes('Cannot update a component (`App`) while rendering a different component (`Child`)')));
});
