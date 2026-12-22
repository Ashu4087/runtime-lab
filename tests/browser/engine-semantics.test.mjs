// Language semantics: each snippet runs natively (real V8) and in the lab interpreter — output must match.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runNative, runLab } from './helpers.mjs';

const CASES = {
  'var + function hoisting': `
    console.log(typeof f, String(x));
    var x = 5;
    function f() { return 1; }
    console.log(f(), x);`,
  'TDZ ReferenceError message': `
    try { console.log(y); } catch (e) { console.log(e.name + ': ' + e.message); }
    let y = 1;
    try { z = 2; const z = 3; } catch (e) { console.log(e.message); }`,
  'typeof undeclared & TDZ typeof': `
    console.log(typeof notDeclared);
    try { typeof tdz; let tdz; } catch (e) { console.log(e.constructor.name); }`,
  'closure counter': `
    function makeCounter() { let count = 0; return { inc: () => ++count, get: () => count }; }
    const c1 = makeCounter(), c2 = makeCounter();
    c1.inc(); c1.inc(); c2.inc();
    console.log(c1.get(), c2.get());`,
  'var vs let in loop with setTimeout': `
    for (var i = 0; i < 3; i++) setTimeout(() => console.log('var', i), 0);
    for (let j = 0; j < 3; j++) setTimeout(() => console.log('let', j), 0);`,
  'closures in loop capture per-iteration env': `
    const fns = [];
    for (let i = 0; i < 3; i++) { fns.push(() => i * 10); }
    console.log(fns.map(f => f()).join(','));`,
  'scope chain lookup and shadowing': `
    const a = 'global';
    function outer() { const a = 'outer'; function inner() { return a; } return inner(); }
    function other() { return a; }
    console.log(outer(), other());
    { const a = 'block'; console.log(a); }
    console.log(a);`,
  'this rules': `
    function sloppy() { return this === globalThis; }
    function strict() { 'use strict'; return this; }
    const obj = { name: 'obj', m() { return this.name; }, arrow: () => typeof this, nested() { return [1].map(() => this.name)[0]; } };
    console.log(sloppy(), String(strict()), obj.m(), obj.nested());
    const m = obj.m; console.log(String(m.call({ name: 'called' })));
    const b = obj.m.bind({ name: 'bound' }); console.log(b(), b.name);
    console.log(obj.m.apply({ name: 'applied' }, []));`,
  'new and constructor functions': `
    function Person(name) { this.name = name; }
    Person.prototype.greet = function () { return 'hi ' + this.name; };
    const p = new Person('Asha');
    console.log(p.greet(), p instanceof Person, Object.getPrototypeOf(p) === Person.prototype, p.constructor.name);
    function Weird() { this.a = 1; return { b: 2 }; }
    console.log(JSON.stringify(new Weird()));`,
  'classes, extends, super, static, private, getters': `
    class Animal {
      #secret = 'hidden';
      static count = 0;
      constructor(name) { this.name = name; Animal.count++; }
      speak() { return this.name + ' makes a sound'; }
      get secret() { return this.#secret; }
      static create(n) { return new this(n); }
    }
    class Dog extends Animal {
      constructor(name) { super(name); this.kind = 'dog'; }
      speak() { return super.speak() + ' (woof)'; }
    }
    class Puppy extends Dog {}
    const d = new Dog('Rex'); const p = Puppy.create('Bit');
    console.log(d.speak(), d.secret, Animal.count, p.speak(), p instanceof Animal, Object.keys(d).join('|'));
    try { Animal('x'); } catch (e) { console.log(e.message); }`,
  'class fields and arrow method this': `
    class Btn { label = 'ok'; handler = () => this.label; method() { return this?.label; } }
    const b = new Btn(); const h = b.handler; const m = b.method;
    console.log(h(), String(m()));`,
  'destructuring with defaults, rest, nested': `
    const { a, b: { c = 5 } = {}, ...rest } = { a: 1, x: 2, y: 3 };
    const [p, , q = 'dq', ...others] = [10, 20, undefined, 40, 50];
    console.log(a, c, JSON.stringify(rest), p, q, others.join(','));
    function f({ name = 'anon', tags: [first] = [] } = {}) { return name + ':' + first; }
    console.log(f(), f({ name: 'n', tags: ['t1', 't2'] }));
    let m = 1, n = 2; [m, n] = [n, m]; console.log(m, n);`,
  'destructuring errors': `
    try { const { x } = undefined; } catch (e) { console.log(e.message); }
    try { const [y] = 5; } catch (e) { console.log(e.message); }`,
  'spread and rest params': `
    function sum(...nums) { return nums.reduce((s, n) => s + n, 0); }
    const arr = [1, 2, 3];
    console.log(sum(...arr, 4), Math.max(...arr), [...'hey'].join('-'), JSON.stringify({ ...{ a: 1 }, b: 2 }));`,
  'default params use earlier params': `
    function f(a, b = a * 2, c = a + b) { return [a, b, c].join(','); }
    console.log(f(1), f(1, 5), f(1, undefined, 0));`,
  'arguments object': `
    function f() { return arguments.length + ':' + Array.from(arguments).join('|'); }
    console.log(f(1, 'a', true));`,
  'template literals & tagged templates': `
    const name = 'Lab', n = 3;
    console.log(\`Hello \${name}, \${n + 1} items\`);
    function tag(strings, ...vals) { return strings.raw.join('_') + vals.join('+'); }
    console.log(tag\`a\${1}b\${2}c\`);`,
  'labels, break, continue': `
    const out = [];
    outer: for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (j === 1) continue outer;
        if (i === 2) break outer;
        out.push(i + '' + j);
      }
    }
    let k = 0; do { k++; } while (k < 5);
    let w = 0; while (true) { if (++w > 3) break; }
    console.log(out.join(','), k, w);`,
  'switch fall-through and default': `
    function s(x) { const r = []; switch (x) { case 1: r.push('one'); case 2: r.push('two'); break; default: r.push('def'); case 3: r.push('three'); } return r.join('+'); }
    console.log(s(1), s(2), s(3), s(9));`,
  'try/catch/finally and return override': `
    function f() { try { return 'try'; } finally { console.log('finally runs'); } }
    function g() { try { throw new Error('x'); } catch (e) { return 'catch ' + e.message; } finally { } }
    function h() { try { return 'try'; } finally { return 'finally wins'; } }
    function k() { for (let i = 0; i < 3; i++) { try { if (i === 1) break; } finally { console.log('fin', i); } } return 'k'; }
    console.log(f(), g(), h(), k());`,
  'optional chaining and nullish': `
    const o = { a: { b: null, f() { return 'called'; } } };
    console.log(String(o?.a?.b?.c), String(o.x?.y.z), o.a.f?.(), String(o.a.g?.()), o.a.b ?? 'dflt', 0 ?? 'no', '' || 'or');
    let q = null; q ??= 'set'; let r = 1; r ||= 2; let s = 1; s &&= 3;
    console.log(q, r, s);`,
  'getters and setters in object literal': `
    const temp = { _c: 25, get f() { return this._c * 9 / 5 + 32; }, set f(v) { this._c = (v - 32) * 5 / 9; } };
    temp.f = 212; console.log(temp._c, temp.f);
    const o = Object.defineProperty({}, 'ro', { value: 1, enumerable: false });
    o.ro = 2; console.log(o.ro, Object.keys(o).length);`,
  'array methods with callbacks': `
    const a = [5, 1, 4, 2, 3];
    console.log(a.map(x => x * 2).join(','), a.filter(x => x % 2).join(','), a.reduce((s, x) => s + x, 0), a.find(x => x > 3), a.findIndex(x => x > 3));
    console.log(a.some(x => x > 4), a.every(x => x > 0), [...a].sort((x, y) => x - y).join(','), [10, 9, 1].sort().join(','), [[1, [2]], [3]].flat(2).join(','), [1, 2].flatMap(x => [x, x]).join(','));
    console.log(a.indexOf(4), a.includes(NaN), [NaN].includes(NaN), a.slice(-2).join(','), a.at(-1), Array.from({ length: 3 }, (_, i) => i * i).join(','));
    const s = [1, 2, 3, 4]; console.log(s.splice(1, 2, 'x').join(','), s.join(','));`,
  'array holes and length': `
    const a = [1, , 3]; a[5] = 6;
    console.log(a.length, 1 in a, a.map(x => x * 2).length, Object.keys(a).join(','));
    a.length = 2; console.log(a.length, String(a[2]));`,
  'string methods': `
    const s = '  Hello, World  ';
    console.log(s.trim().toUpperCase(), s.includes('World'), s.trim().split(', ').join('|'), 'abc'.padStart(5, '*'), 'x'.repeat(3), 'a-b-c'.replaceAll('-', '+'), 'Hello'.replace(/l/g, m => m.toUpperCase()));
    console.log('abc'.at(-1), 'abc'.charCodeAt(1), 'a,b'.split(',').length, 'Mississippi'.match(/ss/g).length, 'x1y2'.match(/\\d/).index);`,
  'object key order & for-in over prototype': `
    const o = { b: 1, 2: 'two', a: 2, 1: 'one' };
    console.log(Object.keys(o).join(','));
    const parent = { inherited: true }; const child = Object.create(parent); child.own = 1;
    const keys = []; for (const k in child) keys.push(k); console.log(keys.join(','), Object.keys(child).join(','));`,
  'Map / Set / WeakMap': `
    const m = new Map([['a', 1]]); m.set({}, 'obj').set('b', 2);
    const s = new Set([1, 2, 2, 3]);
    console.log(m.size, m.get('a'), [...m.keys()].filter(k => typeof k === 'string').join(','), s.size, [...s].join(','), s.has(2));
    const out = []; m.forEach((v, k) => out.push(typeof k)); console.log(out.join(','));
    const wm = new WeakMap(); const key = {}; wm.set(key, 'v'); console.log(wm.get(key), wm.has({}));`,
  'JSON stringify / parse': `
    const data = { n: 1, s: 'x', arr: [1, { d: true }], u: undefined, f() {}, nested: { toJSON() { return 'custom'; } } };
    console.log(JSON.stringify(data));
    console.log(JSON.stringify({ a: [1, 2], b: { c: 1 } }, null, 2));
    console.log(JSON.parse('{"x":[1,2,{"y":null}]}').x[2].y === null);
    const circ = {}; circ.self = circ; try { JSON.stringify(circ); } catch (e) { console.log(e.name); }`,
  'generators and iterators': `
    function* range(n) { for (let i = 0; i < n; i++) yield i; return 'end'; }
    console.log([...range(4)].join(','));
    function* outer() { yield 'a'; yield* range(2); yield 'z'; }
    console.log([...outer()].join(','));
    const it = range(3); it.next(); console.log(JSON.stringify(it.return('stop')), JSON.stringify(it.next()));
    const iterable = { *[Symbol.iterator]() { yield 1; yield 2; } };
    for (const v of iterable) console.log('iter', v);
    const [first, ...rest] = range(5); console.log(first, rest.join(''));`,
  'custom iterator protocol': `
    const counter = { from: 1, to: 3, [Symbol.iterator]() { let c = this.from, t = this.to; return { next: () => c <= t ? { value: c++, done: false } : { value: undefined, done: true } }; } };
    console.log(Array.from(counter).join(','), Math.max(...counter));`,
  'runtime error messages (V8 style)': `
    const msgs = [];
    try { null.x; } catch (e) { msgs.push(e.message); }
    try { undefined.foo(); } catch (e) { msgs.push(e.message); }
    try { const o = {}; o.method(); } catch (e) { msgs.push(e.message); }
    try { notDefined + 1; } catch (e) { msgs.push(e.message); }
    try { const c = 1; c = 2; } catch (e) { msgs.push(e.message); }
    try { new (() => {})(); } catch (e) { msgs.push(e.constructor.name); }
    try { for (const x of 5) {} } catch (e) { msgs.push(e.message); }
    try { let u; u.y = 1; } catch (e) { msgs.push(e.message); }
    try { null.length = 1; } catch (e) { msgs.push(e.message); }
    console.log(msgs.join(' | '));`,
  'error objects': `
    const e = new TypeError('bad type');
    console.log(e instanceof TypeError, e instanceof Error, e.name, e.message, String(e), Object.prototype.toString.call(e));
    class MyErr extends Error { constructor(m) { super(m); this.name = 'MyErr'; } }
    try { throw new MyErr('custom'); } catch (x) { console.log(x.name, x.message, x instanceof MyErr, x instanceof Error); }
    try { throw { code: 42 }; } catch (x) { console.log(x.code); }`,
  'instanceof, in, delete, typeof': `
    const o = { a: 1 }; delete o.a;
    console.log('a' in o, [] instanceof Array, [] instanceof Object, typeof null, typeof (() => {}), typeof class {}, typeof Symbol(), typeof 1n);`,
  'operators & coercion': `
    console.log(1 + '2', '3' * '4', true + 1, [] + {}, [1, 2] + '', null == undefined, null === undefined, NaN == NaN, '5' == 5, 0 == '', 2 ** 10, 7 % 3, -7 % 3, 5 / 0, ~5, 1 << 4, -16 >> 2, -16 >>> 28, 5 & 3, 5 | 3, 5 ^ 3);
    console.log(String({ valueOf() { return 42; } } + 1), \`\${{ toString() { return 'ts'; } }}\`, [10, 1, 2] < [2], 'b' > 'a');
    let i = 0; const r = [i++, ++i, i--, --i]; console.log(r.join(','));`,
  'BigInt & numbers': `
    console.log(String(2n ** 64n), (0.1 + 0.2).toFixed(2), (255).toString(16), Number.isInteger(5.0), parseInt('42px'), parseFloat('3.14abc'), Number('  12 '), Math.round(2.5), Math.max(), Number.MAX_SAFE_INTEGER);
    try { 1n + 1; } catch (e) { console.log(e.constructor.name); }`,
  'Object static helpers': `
    const o = Object.freeze({ a: 1, nested: { b: 2 } });
    o.a = 99; o.nested.b = 3;
    console.log(o.a, o.nested.b, Object.isFrozen(o), JSON.stringify(Object.entries({ x: 1, y: 2 })), JSON.stringify(Object.fromEntries([['k', 'v']])), JSON.stringify(Object.assign({}, { a: 1 }, { b: 2 })));
    'use strict';
    const proto = { hello() { return 'hi from proto'; } };
    const child = Object.create(proto, { own: { value: 1, enumerable: true } });
    console.log(child.hello(), Object.getPrototypeOf(child) === proto, child.hasOwnProperty('hello'), Object.hasOwn(child, 'own'));`,
  'strict mode frozen assignment throws': `
    'use strict';
    const o = Object.freeze({ a: 1 });
    try { o.a = 2; } catch (e) { console.log(e.constructor.name); }
    try { undeclaredVar = 1; } catch (e) { console.log(e.message); }`,
  'sloppy implicit global': `
    function f() { leaked = 'oops'; }
    f(); console.log(leaked, typeof globalThis.leaked);`,
  'recursion': `
    function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }
    function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
    console.log(fact(10), fib(12));`,
  'named function expression & name inference': `
    const f = function inner() { return typeof inner; };
    const g = () => {}; const o = { m() {}, n: function () {} };
    console.log(f(), typeof inner, g.name, o.m.name, o.n.name, (class {}).name === '', class Named {}.name);`,
  'closures share environment': `
    function make() { let v = 0; return [() => ++v, () => v]; }
    const [inc, get] = make(); inc(); inc();
    console.log(get());
    let shared = { count: 0 }; const alias = shared; alias.count++; console.log(shared.count, shared === alias);`,
  'Annex B block function in sloppy mode': `
    if (true) { function blockFn() { return 'block fn'; } }
    console.log(blockFn());`,
  'sort comparator stability & default': `
    const people = [{ n: 'a', age: 30 }, { n: 'b', age: 25 }, { n: 'c', age: 30 }, { n: 'd', age: 25 }];
    console.log(people.sort((x, y) => x.age - y.age).map(p => p.n).join(''), [3, undefined, 1, , 2].sort().length, ['b', 'a', 'C'].sort().join(''));`,
  'Symbol and well-known symbols': `
    const s = Symbol('desc'); const o = { [s]: 1, regular: 2 };
    console.log(s.toString(), s.description, Object.keys(o).length, o[s], Symbol.for('k') === Symbol.for('k'));`,
  'comma, void, ternary chains': `
    const x = (1, 2, 3); const y = void 0; const z = x > 2 ? 'big' : x > 1 ? 'mid' : 'small';
    console.log(x, String(y), z);`,
  'Math.random deterministic shape': `
    const r = Math.random(); console.log(r >= 0 && r < 1, typeof Math.PI, Math.floor(-1.5), Math.trunc(-1.5), Math.sign(-3), Math.hypot(3, 4));`,
  'getter on class prototype & static inheritance': `
    class A { static who() { return 'A'; } get kind() { return 'A-kind'; } }
    class B extends A { static who() { return 'B<' + super.who(); } }
    console.log(B.who(), new B().kind, Object.getOwnPropertyNames(A.prototype).join(','));`,
  'object spread vs mutation of shared reference': `
    const original = { a: 1, inner: { b: 2 } };
    const copy = { ...original }; copy.a = 100; copy.inner.b = 200;
    console.log(original.a, original.inner.b);`,
};

for (const [name, code] of Object.entries(CASES)) {
  test(`semantics: ${name}`, () => {
    const native = runNative(code);
    const { lines } = runLab(code);
    assert.deepEqual(lines, native);
  });
}
