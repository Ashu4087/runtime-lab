// Runtime Lab — V8 module presets. Every preset runs in BOTH modes:
//   Real V8 (local Node child process)  and  Explained model (simplified simulator).
// `fn` = function whose REAL Ignition bytecode is shown by default (--print-bytecode-filter).
// Expected real results noted below were verified on Node 22.13 (V8 12.4) with --no-concurrent-recompilation.

export const PRESETS = [
  {
    id: 'mono',
    title: '1 · Monomorphic add (Smi fast path)',
    fn: 'add',
    note: 'Ek hi type (Smi) → feedback stable → ~3000 calls pe TurboFan "hot and stable".',
    code: `// Ek hi tarah ke arguments (small integers = Smi) ke saath baar-baar call.
function add(a, b) {
  return a + b;
}

let sum = 0;
for (let i = 0; i < 4000; i++) {
  sum = add(i, 1);
}
console.log('last sum =', sum);
`,
  },
  {
    id: 'poly',
    title: '2 · Polymorphic shapes (same props, different order)',
    fn: 'getX',
    note: '{x,y} aur {y,x} alag Maps hain → p.x IC polymorphic. Baad mein naya shape → "wrong map" deopt.',
    code: `function getX(p) {
  return p.x;
}

const a = { x: 1, y: 2 };
const b = { y: 2, x: 1 };       // same props, DIFFERENT order → alag Map
const c = { x: 1, y: 2, z: 3 }; // extra property → alag Map
const shapes = [a, b, c];

let total = 0;
for (let i = 0; i < 4000; i++) {
  total += getX(shapes[i % 3]);
}
console.log('total =', total);

// optimized code ne sirf 3 maps dekhe the — ab ek 4th shape:
getX({ x: 5 });
`,
  },
  {
    id: 'mega',
    title: '3 · Megamorphic (5+ shapes)',
    fn: 'getX',
    note: '6 alag shapes → IC megamorphic (generic stub cache). Naya shape aane pe deopt NAHI hota.',
    code: `function getX(o) {
  return o.x;
}

// 6 alag hidden classes (har ek mein x hai, par baaki shape alag)
const objs = [
  { x: 1 },
  { x: 2, a: 1 },
  { x: 3, b: 1 },
  { x: 4, c: 1 },
  { x: 5, d: 1 },
  { x: 6, e: 1 },
];

let t = 0;
for (let i = 0; i < 6000; i++) {
  t += getX(objs[i % 6]);
}
console.log('t =', t);
getX({ q: 1, x: 9 }); // megamorphic site: koi deopt nahi
`,
  },
  {
    id: 'transitions',
    title: '4 · Hidden-class transitions (constructor + late props)',
    fn: 'Point',
    note: 'Same constructor → same Map. Late property → naya transition; doosra object usi transition ko reuse karta hai.',
    code: `function Point(x, y) {
  this.x = x;
  this.y = y;
}

const p1 = new Point(1, 2);
const p2 = new Point(3, 4);   // same transitions → p1 jaisa Map
p2.z = 5;                     // naya transition (+z) → p2 ka Map alag
const p3 = new Point(5, 6);
p3.z = 7;                     // +z transition pehle se hai → p3 shares p2's Map

const q = {};                 // empty literal: root Map (4 in-object slots)
q.a = 1;
q.b = 2;
q.c = 3;
q.d = 4;
q.e = 5;                      // 5th property → out-of-object backing store

console.log(p1.x + p2.z + p3.z + q.e);
`,
  },
  {
    id: 'dict',
    title: '5 · delete → dictionary (slow) mode',
    fn: 'getY',
    note: 'delete ke baad object dictionary mode mein (V8 12+: last property delete pe bhi). `= undefined` se Map same rehta hai.',
    code: `function getY(o) {
  return o.y;
}

const fast = { x: 1, y: 2, z: 3 };
const slow = { x: 1, y: 2, z: 3 };
delete slow.z;              // → dictionary mode (slow properties)

const better = { x: 1, y: 2, z: 3 };
better.z = undefined;       // delete ki jagah: Map same rehta hai

let s = 0;
for (let i = 0; i < 4000; i++) {
  s += getY(i % 2 ? fast : better); // dono same Map → monomorphic
}
console.log(s, getY(slow));         // slow: dictionary map → "wrong map"
`,
  },
  {
    id: 'deopt',
    title: '6 · Smi → double → string deopts',
    fn: 'add',
    note: 'Real V8: TurboFan(SignedSmall) → "not a Smi" deopt → re-opt (Number) → "not a Number or Oddball" deopt.',
    code: `function add(a, b) {
  return a + b;
}

for (let i = 0; i < 4000; i++) add(i, 1);        // Smi feedback
console.log('Smi phase done');

add(1.5, 2);                                     // double → deopt: not a Smi

for (let i = 0; i < 4000; i++) add(i + 0.5, 1);  // Number feedback → re-optimize
console.log('double phase done');

add('a', 'b');                                   // string → deopt again
console.log('done');
`,
  },
  {
    id: 'elements',
    title: '7 · Array elements kinds (PACKED → DOUBLE → ELEMENTS / HOLEY)',
    fn: 'first',
    note: 'Elements kind transitions one-way hain. Keyed load IC 2 array maps pe polymorphic; teesra kind → "wrong map".',
    code: `const smi = [1, 2, 3];   // PACKED_SMI_ELEMENTS
const dbl = [1, 2, 3];
dbl.push(4.5);           // → PACKED_DOUBLE_ELEMENTS
const mixed = [1, 2, 3];
mixed.push('x');         // → PACKED_ELEMENTS
const holey = [1, 2, 3];
holey[5] = 6;            // gap → HOLEY_SMI_ELEMENTS
const empty = new Array(3); // holes se shuru → HOLEY_SMI_ELEMENTS

function first(a) {
  return a[0];
}

for (let i = 0; i < 4000; i++) first(i % 2 ? smi : dbl);
console.log(first(smi), first(dbl), first(mixed), first(holey));
`,
  },
  {
    id: 'trycatch',
    title: '8 · try/catch + arguments (bytecode handler table)',
    fn: 'safeDiv',
    note: 'Real bytecode: Handler Table (try range → catch handler), Throw / SetPendingMessage. sumAll → CreateMappedArguments.',
    code: `function safeDiv(a, b) {
  try {
    if (b === 0) throw new Error('zero');
    return a / b;
  } catch (e) {
    return 0;
  }
}

function sumAll() {
  let s = 0;
  for (let i = 0; i < arguments.length; i++) s += arguments[i];
  return s;
}

let r = 0;
for (let i = 0; i < 6000; i++) r += safeDiv(i, (i % 5) + 1);
console.log(sumAll(1, 2, 3), safeDiv(1, 0), r > 0);
`,
  },
  {
    id: 'lazy',
    title: '9 · Lazy parsing (never-called function)',
    fn: 'neverCalled',
    note: 'neverCalled: sirf pre-parse → Real tab mein bytecode print hi nahi hota. alsoNeverCalled `(function …)` mein hai → PIFE heuristic → eager compile → bytecode print hota hai (function dropdown se choose karo).',
    code: `function used(x) {
  return x * 2;
}

function neverCalled(list) {
  // kabhi call nahi hota → V8 sirf PRE-PARSE karta hai, bytecode nahi banta
  return list.map((v) => v * 3);
}

// "(function" = PIFE heuristic: V8 maanta hai ki ye turant call hoga → EAGER compile
const maybeLater = (function alsoNeverCalled(n) {
  return n + 1;
});

console.log(used(21));
`,
  },
  {
    id: 'natives',
    title: '10 · %Natives: manual optimize + status',
    fn: 'square',
    note: 'V8 test intrinsics (sirf --allow-natives-syntax ke saath). Model bhi inhe emulate karta hai.',
    code: `function square(n) {
  return n * n;
}

%PrepareFunctionForOptimization(square);
square(2);
square(3);
console.log('before:', %GetOptimizationStatus(square));

%OptimizeFunctionOnNextCall(square);
square(4);
console.log('after :', %GetOptimizationStatus(square));

square(1.5);  // double → deopt (not a Smi)
console.log('after deopt:', %GetOptimizationStatus(square));

const a = { x: 1 };
const b = { x: 2 };
console.log('same map?', %HaveSameMap(a, b));
`,
  },
];
