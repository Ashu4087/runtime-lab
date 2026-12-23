import test from 'node:test';
import assert from 'node:assert/strict';
import { transformJSX } from '../../public/modules/react/engine/jsx.js';
import { T, withLang } from '../../public/shared/i18n.js';

// evaluate compiled `clean` output with a tiny createElement to inspect the structure
function evalClean(src, scope = {}) {
  const r = transformJSX(src);
  assert.ok(r.ok, r.error?.message);
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: 'FRAG',
  };
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  return new Function('React', ...names, `return (${r.clean.trim().replace(/;$/, '')});`)(React, ...names.map((n) => scope[n]));
}

test('simple element → createElement / __jsx with source line', () => {
  const r = transformJSX('const x = <div className="a">hi</div>;');
  assert.ok(r.ok);
  assert.match(r.clean, /React\.createElement\("div", \{className: "a"\}, "hi"\)/);
  assert.match(r.code, /__jsx\(1, "div", \{className: "a"\}, "hi"\)/);
});

test('lowercase → string tag, Capitalized → identifier, member tag, namespaced & dashed', () => {
  const Comp = () => null;
  const Ctx = { Provider: 'P' };
  assert.equal(evalClean('<span />').type, 'span');
  assert.equal(evalClean('<Comp />', { Comp }).type, Comp);
  assert.equal(evalClean('<Ctx.Provider value={1} />', { Ctx }).type, 'P');
  assert.equal(evalClean('<my-element />').type, 'my-element');
  assert.equal(evalClean('<svg:rect />').type, 'svg:rect');
});

test('props: expressions, boolean shorthand, spread, entities, dashed names, key/ref kept in config', () => {
  const rest = { a: 1, b: 2 };
  const el = evalClean('<input disabled value={1+1} {...rest} data-x="y" aria-label="&amp; ok" key="k1" />', { rest });
  assert.deepEqual(el.props, { disabled: true, value: 2, a: 1, b: 2, 'data-x': 'y', 'aria-label': '& ok', key: 'k1' });
});

test('fragments and nested JSX inside attributes and children', () => {
  const el = evalClean('<><b>x</b>{[1,2].map(n => <i key={n}>{n}</i>)}</>');
  assert.equal(el.type, 'FRAG');
  assert.equal(el.children[0].type, 'b');
  assert.equal(el.children[1][1].type, 'i');
  assert.equal(el.children[1][1].props.key, 2);
  const el2 = evalClean('<A icon={<svg />} />', { A: 'A' });
  assert.equal(el2.props.icon.type, 'svg');
});

test('JSX text whitespace trimming matches Babel', () => {
  const el = evalClean(`<p>
      Hello   world
      second line
    </p>`);
  assert.deepEqual(el.children, ['Hello   world second line']);
  assert.deepEqual(evalClean('<p>  a {1} b  </p>').children, ['  a ', 1, ' b  ']);
  assert.deepEqual(evalClean('<p>&lt;tag&gt; &copy;</p>').children, ['<tag> ©']);
  assert.deepEqual(evalClean('<p>{/* comment */}</p>').children, []);
});

test('line numbers are preserved (every statement stays on its line)', () => {
  const src = `function App() {
  const x = 1;
  return (
    <div
      id="a"
      onClick={() => {
        console.log(x);
      }}
    >
      <span>
        {x}
      </span>
    </div>
  );
}
const after = 42;`;
  const r = transformJSX(src);
  assert.ok(r.ok);
  assert.equal(r.code.split('\n').length, src.split('\n').length);
  assert.equal(r.clean.split('\n').length, src.split('\n').length);
  const lines = r.code.split('\n');
  assert.match(lines[6], /__L\(7\);console\.log\(x\)/);
  assert.match(lines[15], /__L\(16\);const after = 42/);
});

test('instrumentation: statement lines, concise arrow bodies, loop guards', () => {
  const r = transformJSX('const f = (a) => a + 1;\nwhile (true) x++;\nfor (;;) { y(); }');
  assert.match(r.code, /\(a\) => \(__L\(1\), a \+ 1\)/);
  assert.match(r.code, /while \(true\) \{__G\(\);x\+\+;\}/);
  assert.match(r.code, /for \(;;\) \{__G\(\); __L\(3\);y\(\); \}/);
  assert.doesNotMatch(r.clean, /__L|__G/);
});

test("imports from 'react' are stripped / aliased; other imports warn", () => {
  const r = transformJSX(`import React, { useState as useS, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import lodash from 'lodash';
function App() { return null; }`);
  assert.ok(r.ok);
  assert.match(r.code, /var useS = __React\.useState;/);
  assert.doesNotMatch(r.code, /import /);
  assert.equal(r.warnings.length, 1);
  assert.match(T(r.warnings[0].message), /^import from 'lodash' ignored — only 'react' \/ 'react-dom' are available/);
  assert.match(withLang('hi', () => T(r.warnings[0].message)), /ignore kiya — lab mein sirf/);
  assert.equal(r.code.split('\n').length, 5);
});

test('export default variants are detected', () => {
  assert.equal(transformJSX('export default function Main() { return null }').defaultExport, 'Main');
  assert.equal(transformJSX('function A(){}\nexport default A;').defaultExport, 'A');
  const anon = transformJSX('export default function () { return <b /> }');
  assert.equal(anon.defaultExport, 'App');
  assert.match(anon.code, /function App \(\)/);
  assert.equal(transformJSX('export default memo(A)').defaultExport, '__default');
  assert.match(transformJSX('export const X = 1;').code, /^const X = 1;/);
});

test('components are listed with their lines', () => {
  const r = transformJSX(`function App() {}\nconst Row = ({x}) => <li>{x}</li>;\nconst Memo = memo(function M() {});\nfunction helper() {}`);
  assert.deepEqual(
    r.components.map((c) => [c.name, c.line]),
    [['App', 1], ['Row', 2], ['Memo', 3]]
  );
});

test('syntax errors report line & column', () => {
  const r = transformJSX('function App() {\n  return <div>;\n}');
  assert.equal(r.ok, false);
  assert.equal(r.error.line, 3);
  assert.match(r.error.message, /SyntaxError/);
});
