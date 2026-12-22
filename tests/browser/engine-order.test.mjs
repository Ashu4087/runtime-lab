// Event-loop ordering: every snippet runs natively in Node (real V8) and in the lab interpreter;
// the console.log order must be identical. (Browser & Node agree for these — no setImmediate/nextTick.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { runNative, runLab } from './helpers.mjs';

const CASES = {
  'classic sync / timeout / promise': `
    console.log('A');
    setTimeout(() => console.log('timeout'), 0);
    Promise.resolve().then(() => console.log('micro'));
    console.log('B');`,

  'async/await interview classic': `
    async function a1(){ console.log('a1 start'); await a2(); console.log('a1 end'); }
    async function a2(){ console.log('a2'); }
    console.log('script start');
    setTimeout(()=>console.log('setTimeout'),0);
    a1();
    new Promise(r=>{ console.log('p1'); r(); }).then(()=>console.log('p2')).then(()=>console.log('p3'));
    console.log('script end');`,

  'nested microtasks': `
    Promise.resolve().then(() => {
      console.log('t1');
      Promise.resolve().then(() => console.log('t1-inner'));
      queueMicrotask(() => console.log('qm-inner'));
    }).then(() => console.log('t2'));
    queueMicrotask(() => console.log('qm1'));
    Promise.resolve().then(() => console.log('t3'));`,

  'queueMicrotask vs then interleave': `
    queueMicrotask(() => console.log(1));
    Promise.resolve().then(() => console.log(2)).then(() => console.log(4));
    queueMicrotask(() => console.log(3));`,

  'return await vs return promise (tick counting)': `
    async function plain() { return Promise.resolve('plain'); }
    async function awaited() { return await Promise.resolve('awaited'); }
    async function value() { return 'value'; }
    plain().then(v => console.log(v));
    awaited().then(v => console.log(v));
    value().then(v => console.log(v));
    Promise.resolve().then(() => console.log('tick1')).then(() => console.log('tick2')).then(() => console.log('tick3')).then(() => console.log('tick4'));`,

  'resolve(promise) costs 2 extra ticks': `
    const inner = Promise.resolve('inner');
    new Promise(res => res(inner)).then(v => console.log('outer got', v));
    Promise.resolve().then(() => console.log('a')).then(() => console.log('b')).then(() => console.log('c'));`,

  'Promise.resolve(p) returns same promise': `
    const p = Promise.resolve(1);
    console.log(String(Promise.resolve(p) === p));
    console.log(String(new Promise(r => r(p)) === p));`,

  'thenable object resolution': `
    const thenable = { then(res) { console.log('then called'); res('thenable value'); } };
    Promise.resolve(thenable).then(v => console.log(v));
    Promise.resolve().then(() => console.log('x')).then(() => console.log('y')).then(() => console.log('z'));
    console.log('sync');`,

  'await thenable': `
    (async () => {
      const v = await { then(r) { console.log('thenable.then'); r(42); } };
      console.log('got', v);
    })();
    Promise.resolve().then(() => console.log('m1')).then(() => console.log('m2')).then(() => console.log('m3'));`,

  'await non-promise takes one tick': `
    (async () => { console.log('before'); await null; console.log('after await null'); })();
    Promise.resolve().then(() => console.log('then 1')).then(() => console.log('then 2'));
    console.log('sync end');`,

  'multiple thens on same promise': `
    const p = new Promise(r => setTimeout(() => r('done'), 10));
    p.then(v => console.log('first', v));
    p.then(v => console.log('second', v));
    p.then(v => { console.log('third', v); return 'chained'; }).then(v => console.log(v));`,

  'then returning a promise (adoption ticks)': `
    Promise.resolve()
      .then(() => { console.log('A1'); return Promise.resolve('A-ret'); })
      .then(v => console.log('A2', v));
    Promise.resolve()
      .then(() => console.log('B1'))
      .then(() => console.log('B2'))
      .then(() => console.log('B3'))
      .then(() => console.log('B4'))
      .then(() => console.log('B5'));`,

  'errors: throw in then → catch → finally': `
    Promise.resolve(1)
      .then(v => { throw new Error('boom ' + v); })
      .then(() => console.log('skipped'))
      .catch(e => { console.log('caught', e.message); return 'recovered'; })
      .finally(() => console.log('finally'))
      .then(v => console.log('after finally', v));
    Promise.resolve().then(() => console.log('t1')).then(() => console.log('t2')).then(() => console.log('t3')).then(() => console.log('t4')).then(() => console.log('t5')).then(() => console.log('t6'));`,

  'finally pass-through ticks': `
    Promise.resolve('v').finally(() => console.log('fin')).then(v => console.log('then', v));
    Promise.reject(new Error('e')).finally(() => console.log('fin2')).catch(e => console.log('catch', e.message));
    Promise.resolve().then(() => console.log('1')).then(() => console.log('2')).then(() => console.log('3')).then(() => console.log('4')).then(() => console.log('5'));`,

  'setInterval with clearInterval': `
    let n = 0;
    const id = setInterval(() => {
      n++;
      console.log('tick', n);
      Promise.resolve().then(() => console.log('micro after tick', n));
      if (n === 3) { clearInterval(id); console.log('cleared'); }
    }, 10);
    setTimeout(() => console.log('timeout 25'), 25);`,

  'timers with different delays': `
    setTimeout(() => console.log('t100'), 100);
    setTimeout(() => console.log('t20'), 20);
    setTimeout(() => console.log('t50'), 50);
    setTimeout(() => console.log('t20-b'), 20);`,

  'microtasks drain between timer tasks': `
    setTimeout(() => { console.log('timer 1'); Promise.resolve().then(() => console.log('micro from timer 1')); }, 0);
    setTimeout(() => { console.log('timer 2'); Promise.resolve().then(() => console.log('micro from timer 2')); }, 0);`,

  'nested setTimeout inside promise inside timeout': `
    setTimeout(() => {
      console.log('outer timeout');
      Promise.resolve().then(() => {
        console.log('promise in timeout');
        setTimeout(() => console.log('inner timeout'), 0);
      });
    }, 0);
    setTimeout(() => console.log('second timeout'), 0);`,

  'async function throwing → catch': `
    async function f() { console.log('f start'); throw new Error('bad'); }
    f().catch(e => console.log('caught:', e.message));
    console.log('after f()');`,

  'try/catch around await': `
    async function g() {
      try { await Promise.reject(new Error('nope')); console.log('unreached'); }
      catch (e) { console.log('caught', e.message); }
      finally { console.log('finally'); }
      return 'g done';
    }
    g().then(console.log);
    Promise.resolve().then(() => console.log('m1')).then(() => console.log('m2')).then(() => console.log('m3'));`,

  'await in a loop': `
    async function loop() { for (let i = 0; i < 3; i++) { await null; console.log('loop', i); } }
    loop();
    Promise.resolve().then(() => console.log('a')).then(() => console.log('b')).then(() => console.log('c'));`,

  'async forEach does not wait': `
    [1, 2, 3].forEach(async (x) => { await null; console.log('item', x); });
    console.log('forEach returned');`,

  'Promise.all ordering': `
    Promise.all([1, Promise.resolve(2), new Promise(r => setTimeout(() => r(3), 5))]).then(v => console.log('all', v.join(',')));
    Promise.resolve().then(() => console.log('x1')).then(() => console.log('x2'));`,

  'Promise.all resolved inputs tick count': `
    Promise.all([Promise.resolve('a'), Promise.resolve('b')]).then(v => console.log('all', v.join('')));
    Promise.resolve().then(() => console.log('1')).then(() => console.log('2')).then(() => console.log('3'));`,

  'Promise.race with timers': `
    const slow = new Promise(r => setTimeout(() => r('slow'), 30));
    const fast = new Promise(r => setTimeout(() => r('fast'), 10));
    Promise.race([slow, fast]).then(v => console.log('race', v));
    Promise.allSettled([slow, Promise.reject(new Error('x'))]).then(rs => console.log(rs.map(r => r.status).join(',')));`,

  'Promise.any all rejected': `
    Promise.any([Promise.reject(new Error('a')), Promise.reject(new Error('b'))])
      .catch(e => console.log(e.constructor.name, e.message, e.errors.length));
    Promise.any([Promise.reject(1), Promise.resolve(2)]).then(v => console.log('any', v));`,

  'executor runs synchronously, resolve once': `
    const p = new Promise((res, rej) => {
      console.log('executor');
      res('first');
      res('second');
      rej(new Error('ignored'));
      console.log('after resolve');
    });
    p.then(v => console.log(v));
    console.log('sync after');`,

  'executor throw rejects': `
    new Promise(() => { throw new Error('in executor'); }).catch(e => console.log('caught', e.message));
    console.log('continues');`,

  'pass-through rejection skips thens': `
    Promise.reject(new Error('x'))
      .then(() => console.log('no 1'))
      .then(() => console.log('no 2'))
      .catch(e => console.log('caught after 2 pass-throughs', e.message));
    Promise.resolve().then(() => console.log('1')).then(() => console.log('2')).then(() => console.log('3')).then(() => console.log('4'));`,

  'async returning value vs chain': `
    async function one() { return 1; }
    async function two() { const a = await one(); return a + 1; }
    two().then(v => console.log('two', v));
    one().then(v => console.log('one', v));
    Promise.resolve().then(() => console.log('p1')).then(() => console.log('p2')).then(() => console.log('p3'));`,

  'deep async call chain': `
    async function c() { console.log('c'); await null; console.log('c after'); return 'C'; }
    async function b() { console.log('b'); const v = await c(); console.log('b after', v); return 'B'; }
    async function a() { console.log('a'); const v = await b(); console.log('a after', v); }
    a();
    Promise.resolve().then(() => console.log('m1')).then(() => console.log('m2')).then(() => console.log('m3')).then(() => console.log('m4')).then(() => console.log('m5'));
    console.log('end');`,

  'Promise.withResolvers': `
    const { promise, resolve } = Promise.withResolvers();
    promise.then(v => console.log('resolved', v));
    setTimeout(() => resolve('later'), 5);
    console.log('waiting');`,

  'setTimeout args and clearTimeout': `
    const id = setTimeout(() => console.log('never'), 10);
    setTimeout((a, b) => console.log('args', a, b), 5, 'x', 'y');
    clearTimeout(id);`,

  'await rejected promise in async arrow with catch chain': `
    const f = async () => { await Promise.reject(new Error('r')); };
    f().then(() => console.log('no'), e => console.log('onRejected', e.message));
    console.log('sync');`,

  'microtask scheduled from microtask before timer': `
    setTimeout(() => console.log('timeout'), 0);
    function loop(n) { if (n === 0) return; Promise.resolve().then(() => { console.log('micro', n); loop(n - 1); }); }
    loop(4);`,

  'catch on already-rejected promise later (handled)': `
    const p = Promise.reject(new Error('late'));
    Promise.resolve().then(() => { p.catch(e => console.log('caught later', e.message)); });
    Promise.resolve().then(() => console.log('m'));`,

  'async generator-free iteration with promises in sequence': `
    const delays = [30, 10, 20];
    (async () => {
      for (const d of delays) {
        const v = await new Promise(r => setTimeout(() => r(d), d));
        console.log('waited', v);
      }
      console.log('all done');
    })();`,

  'Promise.all parallel timers': `
    const wait = (ms, v) => new Promise(r => setTimeout(() => { console.log('timer', v); r(v); }, ms));
    (async () => {
      const [a, b] = await Promise.all([wait(30, 'A'), wait(10, 'B')]);
      console.log('both', a, b);
    })();`,

  'then with non-function args': `
    Promise.resolve('v').then(null).then(undefined, null).then(v => console.log('passed through', v));
    Promise.resolve().then(() => console.log('1')).then(() => console.log('2')).then(() => console.log('3')).then(() => console.log('4'));`,

  'async method on class + this': `
    class Svc { constructor() { this.name = 'svc'; } async load() { await null; return this.name + ' loaded'; } }
    new Svc().load().then(v => console.log(v));
    console.log('sync');`,

  'generator driven ordering': `
    function* gen() { console.log('g start'); const x = yield 1; console.log('got', x); yield x * 2; console.log('g end'); }
    const it = gen();
    console.log('created');
    console.log(it.next().value);
    console.log(it.next(5).value);
    console.log(String(it.next().done));`,
};

for (const [name, code] of Object.entries(CASES)) {
  test(`order: ${name}`, () => {
    const native = runNative(code);
    const { lines } = runLab(code);
    assert.deepEqual(lines, native);
  });
}
