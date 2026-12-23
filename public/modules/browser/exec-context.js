// Browser JS Runtime → Execution Context & Memory
import { h, s, mount, page, panel, button, kvTable, rich, badge, legend, renderKeyed, L, T, bi } from '../../shared/ui.js';
import { createLabShell, cssReady, valueEl, hoverLinks, heapById, fmtMs } from './common.js';
import { markFromRoots } from './engine/snapshot.js';

const PRESETS = [
  {
    id: 'hoisting',
    label: '1 · Hoisting: var vs function vs let',
    note: bi(
      'Look at the **creation phase** at step 1: `var` = undefined, function = the whole object, `let/const` = ‹uninitialized› (TDZ).',
      'Step 1 pe **creation phase** dekho: `var` = undefined, function = poora object, `let/const` = ‹uninitialized› (TDZ).'
    ),
    code: bi(
      `
console.log(score);      // undefined (var hoisted)
console.log(greet('Asha'));  // the whole function is hoisted

var score = 10;
let level = 1;
const MAX = 3;

function greet(name) {
  var msg = 'Hi ' + name;
  return msg;
}

console.log(score, level, MAX);
`,
      `
console.log(score);      // undefined (var hoisted)
console.log(greet('Asha'));  // function poora hoisted

var score = 10;
let level = 1;
const MAX = 3;

function greet(name) {
  var msg = 'Hi ' + name;
  return msg;
}

console.log(score, level, MAX);
`
    ),
  },
  {
    id: 'tdz',
    label: '2 · TDZ error (let/const)',
    note: bi(
      '`let/const` are hoisted too, but **not initialized** — the area up to the declaration line = the Temporal Dead Zone.',
      '`let/const` bhi hoist hote hain, par **initialize nahi** — declaration line tak ka area = Temporal Dead Zone.'
    ),
    code: bi(
      `
function show() {
  console.log('inside show');
  console.log(total);   // ❌ TDZ
  let total = 100;
}

console.log(typeof notDeclared);   // 'undefined' (no error)
show();
console.log('this line never runs');
`,
      `
function show() {
  console.log('inside show');
  console.log(total);   // ❌ TDZ
  let total = 100;
}

console.log(typeof notDeclared);   // 'undefined' (koi error nahi)
show();
console.log('ye line nahi chalegi');
`
    ),
  },
  {
    id: 'closure-counter',
    label: '3 · Closure counter',
    note: bi(
      '`makeCounter` has returned, yet `count` is still alive — because the returned function\'s **[[Environment]]** points to that scope. See the 🔗 on the function card in the heap.',
      '`makeCounter` return ho gaya, phir bhi `count` zinda hai — kyunki returned function ka **[[Environment]]** usi scope ko point karta hai. Heap mein function card pe 🔗 dekho.'
    ),
    code: `
function makeCounter() {
  let count = 0;
  return function increment() {
    count++;
    return count;
  };
}

const counterA = makeCounter();
const counterB = makeCounter();

counterA();
counterA();
counterB();
console.log(counterA(), counterB());
`,
  },
  {
    id: 'loop-closures',
    label: '4 · var vs let in loops + setTimeout',
    note: bi(
      '`var` = **one** binding for the whole function → every callback sees 3. `let` = a **new** environment for **every iteration**.',
      '`var` = poore function ka **ek** binding → sab callbacks 3 dekhte hain. `let` = **har iteration ka naya** environment.'
    ),
    code: `
for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log('var i =', i), 0);
}

for (let j = 0; j < 3; j++) {
  setTimeout(() => console.log('let j =', j), 0);
}
`,
  },
  {
    id: 'scope-chain',
    label: '5 · Scope chain lookup',
    note: bi(
      'Variable lookup goes **from the inside out** (lexical scope — based on where the function is **written**), not from the call site.',
      'Variable lookup **andar se bahar** jata hai (lexical scope — jahan function **likha** gaya, wahan se), call site se nahi.'
    ),
    code: bi(
      `
const theme = 'dark';          // global
let user = 'global user';

function outer() {
  let user = 'outer user';     // shadowing
  function inner() {
    const local = 'inner local';
    console.log(local, '|', user, '|', theme);
  }
  inner();
}

function caller() {
  let user = 'caller user';    // inner never sees this one
  outer();
}
caller();
`,
      `
const theme = 'dark';          // global
let user = 'global user';

function outer() {
  let user = 'outer user';     // shadowing
  function inner() {
    const local = 'inner local';
    console.log(local, '|', user, '|', theme);
  }
  inner();
}

function caller() {
  let user = 'caller user';    // inner isko kabhi nahi dekhega
  outer();
}
caller();
`
    ),
  },
  {
    id: 'shared-ref',
    label: '6 · Stack vs heap: shared references',
    note: bi(
      'Primitive = **value copy**. Object = the variable holds only a **reference (address)** — after a copy both point to the same heap object.',
      'Primitive = **value copy**. Object = variable mein sirf **reference (address)** — copy karne pe dono same heap object ko point karte hain.'
    ),
    code: bi(
      `
let a = 10;
let b = a;        // value copy
b = 20;

const user = { name: 'Asha', skills: ['js'] };
const admin = user;          // reference copy (same object!)
admin.name = 'Ravi';
admin.skills.push('node');

const clone = { ...user };   // shallow copy
clone.name = 'Clone';
clone.skills.push('react');  // the nested array is still shared!

console.log(a, b, user.name, clone.name, user.skills.join(','));
`,
      `
let a = 10;
let b = a;        // value copy
b = 20;

const user = { name: 'Asha', skills: ['js'] };
const admin = user;          // reference copy (same object!)
admin.name = 'Ravi';
admin.skills.push('node');

const clone = { ...user };   // shallow copy
clone.name = 'Clone';
clone.skills.push('react');  // nested array abhi bhi shared!

console.log(a, b, user.name, clone.name, user.skills.join(','));
`
    ),
  },
  {
    id: 'leak',
    label: '7 · Closure memory leak (listener / timer)',
    note: bi(
      'Listener/timer → closure → big data. Until the listener is removed, **GC cannot free it**. At the end press **🧹 Run GC**.',
      'Listener/timer → closure → bada data. Jab tak listener remove nahi hota, **GC isse free nahi kar sakta**. End pe **🧹 Run GC** dabao.'
    ),
    code: bi(
      `
function setupWidget() {
  const hugeCache = new Array(6).fill('📦 1MB chunk');  // imagine it is huge
  const btn = document.getElementById('btn');

  function onClick() {
    console.log('cache size', hugeCache.length);
  }
  btn.addEventListener('click', onClick);

  const temp = { note: 'only needed during setup' };   // nobody holds on to this
  console.log(temp.note);
}

setupWidget();
// setupWidget has returned, but onClick (the listener) → hugeCache is still alive.
let leakingTimer = setInterval(() => {}, 1000);
clearInterval(leakingTimer);
`,
      `
function setupWidget() {
  const hugeCache = new Array(6).fill('📦 1MB chunk');  // imagine bahut bada
  const btn = document.getElementById('btn');

  function onClick() {
    console.log('cache size', hugeCache.length);
  }
  btn.addEventListener('click', onClick);

  const temp = { note: 'sirf setup ke liye' };   // isko koi pakad nahi raha
  console.log(temp.note);
}

setupWidget();
// setupWidget return ho gaya, par onClick (listener) → hugeCache zinda hai.
let leakingTimer = setInterval(() => {}, 1000);
clearInterval(leakingTimer);
`
    ),
  },
  {
    id: 'recursion',
    label: '8 · Recursion: factorial (stack grows)',
    note: bi(
      'Every call = a new execution context. The stack grows until the base case, then **unwinds** one frame at a time.',
      'Har call = naya execution context. Base case tak stack badhta hai, phir ek-ek karke **unwind** hota hai.'
    ),
    code: `
function factorial(n) {
  if (n <= 1) {
    return 1;
  }
  return n * factorial(n - 1);
}

const result = factorial(4);
console.log('4! =', result);
`,
  },
  {
    id: 'overflow',
    label: '9 · Stack overflow (RangeError)',
    note: bi(
      'No base case → the stack keeps filling up → **RangeError: Maximum call stack size exceeded**. (The lab limit is ~180 frames; real V8 allows ~10k, depending on frame size.)',
      'Base case nahi → stack bharta jata hai → **RangeError: Maximum call stack size exceeded**. (Lab ki limit ~180 frames; real V8 ~10k, frame size pe depend.)'
    ),
    code: bi(
      `
let depth = 0;
function dive() {
  depth++;
  dive();          // no base case!
}

try {
  dive();
} catch (e) {
  console.log(e.name + ':', e.message);
  console.log('max depth reached:', depth);
}
`,
      `
let depth = 0;
function dive() {
  depth++;
  dive();          // koi base case nahi!
}

try {
  dive();
} catch (e) {
  console.log(e.name + ':', e.message);
  console.log('max depth reached:', depth);
}
`
    ),
  },
  {
    id: 'this',
    label: bi('10 · The rules of this', '10 · this ke rules'),
    note: bi(
      '`this` depends on **how the function was called** (except arrows — those are lexical). At every call step, look at **this** and its reason in the frame.',
      '`this` function **kaise call hua** us pe depend karta hai (arrow ko chhod ke — woh lexical). Har call step pe frame mein **this** aur uska reason dekho.'
    ),
    code: bi(
      `
function whoAmI() {
  return this === window ? 'window' : this && this.name;
}

const user = { name: 'Asha', whoAmI, arrow: () => typeof this,
  later() { return [1].map(() => this.name)[0]; } };

console.log(whoAmI());               // plain call → window (sloppy)
console.log(user.whoAmI());          // method call → user
const loose = user.whoAmI;
console.log(loose());                // reference lost → window
console.log(whoAmI.call({ name: 'Ravi' }));  // explicit
const bound = whoAmI.bind({ name: 'Bound' });
console.log(bound());
console.log(user.later());           // arrow → outer this (user)
console.log(new (function () { this.name = 'new obj'; })().name);
`,
      `
function whoAmI() {
  return this === window ? 'window' : this && this.name;
}

const user = { name: 'Asha', whoAmI, arrow: () => typeof this,
  later() { return [1].map(() => this.name)[0]; } };

console.log(whoAmI());               // plain call → window (sloppy)
console.log(user.whoAmI());          // method call → user
const loose = user.whoAmI;
console.log(loose());                // reference khoya → window
console.log(whoAmI.call({ name: 'Ravi' }));  // explicit
const bound = whoAmI.bind({ name: 'Bound' });
console.log(bound());
console.log(user.later());           // arrow → outer this (user)
console.log(new (function () { this.name = 'new obj'; })().name);
`
    ),
  },
  {
    id: 'gc',
    label: '11 · Garbage collection basics',
    note: bi(
      'An object that is **not reachable** from the roots (global, stack, queues…) is garbage. Faded cards in the heap = unreachable. Watch mark & sweep with **🧹 Run GC**.',
      'Jo object roots (global, stack, queues…) se **reachable nahi**, woh garbage hai. Heap mein faded cards = unreachable. **🧹 Run GC** se mark & sweep dekho.'
    ),
    code: bi(
      `
let cart = { items: ['book', 'pen'] };
let session = { user: 'Asha', cart: cart };

let temp = { big: new Array(4).fill(0) };
temp = null;                 // the old object is now unreachable

session.cart = null;         // cart is still reachable via the 'cart' variable
cart = null;                 // now the cart object is garbage too

function build() {
  const local = { scratch: true };   // function ends → local is garbage
  return 'done';
}
build();
console.log('GC demo ready');
`,
      `
let cart = { items: ['book', 'pen'] };
let session = { user: 'Asha', cart: cart };

let temp = { big: new Array(4).fill(0) };
temp = null;                 // purana object ab unreachable

session.cart = null;         // cart abhi bhi 'cart' variable se reachable
cart = null;                 // ab cart object bhi garbage

function build() {
  const local = { scratch: true };   // function khatam → local garbage
  return 'done';
}
build();
console.log('GC demo ready');
`
    ),
  },
];

const THEORY = bi(
  `
<h4>What is an Execution Context (EC)?</h4>
<p>Whenever JS code runs, it runs inside an <b>execution context</b> — a "box" that holds: the <b>LexicalEnvironment</b> (bindings for let/const/functions + an <i>outer</i> link), the <b>VariableEnvironment</b> (var), and the <b>this</b> binding. First the <b>Global EC</b> is created, then every function call creates a new <b>Function EC</b> → pushed onto the <b>call stack</b>; popped on return.</p>
<pre>
 Call stack (EC stack)            Scope chain (environment records)
 ┌──────────────┐                ┌── inner() ─────────┐
 │ inner()  ◀top│ ─ LexEnv ────▶ │ local = 'x'        │
 ├──────────────┤                └──── outer ─────────┘
 │ outer()      │                          ▼
 ├──────────────┤                ┌── outer() ─────────┐
 │ (global)     │                │ user = 'outer'     │ ──outer──▶ Global
 └──────────────┘                └────────────────────┘
</pre>
<h4>Two phases: creation → execution</h4>
<ul>
<li><b>Creation (hoisting)</b>: the engine scans the body — <code>var</code> → <code>undefined</code>, <code>function</code> declarations → the whole function object, <code>let/const/class</code> → the binding exists but is <b>uninitialized</b> (TDZ). Parameters are bound and <code>this</code> is decided.</li>
<li><b>Execution</b>: runs line by line; the TDZ ends only when the <code>let x = …</code> line is reached.</li>
</ul>
<h4>Scope chain &amp; closures</h4>
<p>Every function object keeps, in its <b>[[Environment]]</b> internal slot, a reference to the scope where it was <i>created</i> (lexical scoping). When the function is called, the new environment's <i>outer</i> = that [[Environment]]. So if an inner function is still alive after the outer function returns, the outer variables stay alive too — that is a <b>closure</b>. (V8 optimization: only variables used by inner functions go into a "context" (heap); the rest stay on the stack. The lab shows the spec-level model: the whole environment record.)</p>
<h4>Rules of this (sloppy mode)</h4>
<ul>
<li><code>fn()</code> → <code>window</code> (<code>undefined</code> in strict mode)</li>
<li><code>obj.fn()</code> → <code>obj</code> · <code>fn.call/apply(x)</code>, <code>fn.bind(x)</code> → <code>x</code> · <code>new Fn()</code> → a new object</li>
<li>Arrow function → no own <code>this</code>; it uses the outer scope's (lexical).</li>
</ul>
<h4>Stack vs Heap</h4>
<p>Conceptually: primitives (number, string, boolean…) live in bindings as <b>values</b>; objects/arrays/functions live on the <b>heap</b>, and variables hold only a <b>reference</b>. That is why after <code>const b = a</code> (an object), doing <code>b.x = 1</code> also changes <code>a.x</code>. (Internally V8 also keeps strings on the heap and tags small integers (Smi) inside the pointer — that is an implementation detail; keep the mental model above.)</p>
<h4>Garbage Collection</h4>
<p><b>Reachability</b>: an object reachable from the roots (the global object, variables on the call stack, callbacks of queues/timers/listeners…) is <b>live</b>; everything else is garbage. <b>Mark &amp; sweep</b>: traverse the graph from the roots and mark, then free the unmarked. V8's <b>Orinoco</b> GC is <b>generational</b>: new objects go to the <i>young generation</i> (the fast <b>Scavenger</b>, "most objects die young"), survivors are promoted to the <i>old generation</i> (Mark-Compact) — and the work is <b>incremental + concurrent + parallel</b> so the main thread pauses less. Leaks = references kept by mistake: forgotten listeners, timers, global caches, detached DOM nodes.</p>
<p class="small"><b>Simplified model</b>: here the GC button <i>visualizes</i> mark &amp; sweep on the current snapshot; when real V8 runs GC depends on heuristics. The recursion limit is ~180 frames (real V8 ~10k).</p>
`,
  `
<h4>Execution Context (EC) kya hai?</h4>
<p>Jab bhi JS code chalta hai, woh ek <b>execution context</b> ke andar chalta hai — ek "dabba" jisme hota hai: <b>LexicalEnvironment</b> (let/const/functions ke bindings + <i>outer</i> link), <b>VariableEnvironment</b> (var), aur <b>this</b> binding. Pehle <b>Global EC</b> banta hai, phir har function call pe naya <b>Function EC</b> → <b>call stack</b> pe push; return pe pop.</p>
<pre>
 Call stack (EC stack)            Scope chain (environment records)
 ┌──────────────┐                ┌── inner() ─────────┐
 │ inner()  ◀top│ ─ LexEnv ────▶ │ local = 'x'        │
 ├──────────────┤                └──── outer ─────────┘
 │ outer()      │                          ▼
 ├──────────────┤                ┌── outer() ─────────┐
 │ (global)     │                │ user = 'outer'     │ ──outer──▶ Global
 └──────────────┘                └────────────────────┘
</pre>
<h4>Do phases: creation → execution</h4>
<ul>
<li><b>Creation (hoisting)</b>: engine body scan karta hai — <code>var</code> → <code>undefined</code>, <code>function</code> declarations → poora function object, <code>let/const/class</code> → binding bana par <b>uninitialized</b> (TDZ). Params bind hote hain, <code>this</code> decide hota hai.</li>
<li><b>Execution</b>: line-by-line chalna; <code>let x = …</code> line pe pahunch ke hi TDZ khatam hota hai.</li>
</ul>
<h4>Scope chain &amp; closures</h4>
<p>Har function object apne <b>[[Environment]]</b> internal slot mein us scope ka reference rakhta hai jahan woh <i>bana</i> tha (lexical scoping). Function call hone pe naye environment ka <i>outer</i> = wahi [[Environment]]. Isliye function return hone ke baad bhi agar inner function zinda hai, toh outer variables zinda rehte hain — yahi <b>closure</b> hai. (V8 optimization: sirf woh variables jo inner functions use karte hain "context" (heap) mein jaate hain; baaki stack pe. Lab spec-level model dikhata hai: poora environment record.)</p>
<h4>this ke rules (sloppy mode)</h4>
<ul>
<li><code>fn()</code> → <code>window</code> (strict mode mein <code>undefined</code>)</li>
<li><code>obj.fn()</code> → <code>obj</code> · <code>fn.call/apply(x)</code>, <code>fn.bind(x)</code> → <code>x</code> · <code>new Fn()</code> → naya object</li>
<li>Arrow function → apna <code>this</code> nahi; bahar wale scope ka (lexical).</li>
</ul>
<h4>Stack vs Heap</h4>
<p>Concept mein: primitives (number, string, boolean…) bindings mein <b>value</b> ki tarah; objects/arrays/functions <b>heap</b> mein, aur variables mein sirf <b>reference</b>. Isliye <code>const b = a</code> (object) ke baad <code>b.x = 1</code> karne se <code>a.x</code> bhi badalta hai. (V8 andar se strings bhi heap pe rakhta hai aur small integers (Smi) ko pointer mein tag karta hai — ye implementation detail hai; mental model upar wala hi rakho.)</p>
<h4>Garbage Collection</h4>
<p><b>Reachability</b>: roots (global object, call stack ke variables, queues/timers/listeners ke callbacks…) se jo object pahunch mein hai woh <b>live</b>; baaki garbage. <b>Mark &amp; sweep</b>: roots se graph traverse karke mark, unmarked ko free. V8 ka <b>Orinoco</b> GC <b>generational</b> hai: naye objects <i>young generation</i> mein (tez <b>Scavenger</b>, "most objects die young"), bache hue <i>old generation</i> mein promote (Mark-Compact) — aur kaam <b>incremental + concurrent + parallel</b> hota hai taaki main thread kam ruke. Leaks = galti se rakhe gaye references: bhule hue listeners, timers, global caches, detached DOM nodes.</p>
<p class="small"><b>Simplified model</b>: yahan GC button current snapshot pe mark &amp; sweep <i>dikhata</i> hai (visualization); real V8 GC kab chalega ye heuristics pe depend karta hai. Recursion limit ~180 frames rakhi hai (real V8 ~10k).</p>
`
);

const KIND_LABEL = { global: 'Global', function: 'Function', block: 'Block', catch: 'Catch', class: 'Class' };

export default {
  async mount(el, ctx = {}) {
    await cssReady;
    const restore = ctx.restore || null;
    const p = page({
      eyebrow: 'Browser JS Runtime',
      title: 'Execution Context & Memory',
      tagline: L(
        '**Hoisting**, scope chain, **closures**, `this`, **stack vs heap** and **garbage collection** — see the real state of execution contexts and memory at every step.',
        '**Hoisting**, scope chain, **closures**, `this`, **stack vs heap** aur **garbage collection** — har step pe execution contexts aur memory ki asli halat dekho.'
      ),
      theory: THEORY,
    });
    el.append(p.root);

    let selFrame = null; // selected frame id (null = top)
    let prevStep = null;
    let gcTimers = [];

    const gcBtn = button('🧹 Run GC', () => runGC(), { title: L('Visualize mark & sweep on the current snapshot', 'Current snapshot pe mark & sweep visualize karo') });
    const lab = createLabShell({ key: 'browser:exec', presets: PRESETS, draw, toolbar: [gcBtn], inspect: inspectItem, onPreset: () => (selFrame = null), restore });

    // ---------------------------------------------------------------- panels
    const framesBox = h('div', { class: 'bx-frames' });
    const ecPanel = panel({
      title: 'Execution Context Stack',
      kind: 'stack',
      help: bi(
        'Every function call = a new **execution context** (the top one = running now). Click a frame → its scope chain shows below. The badge says whether the context is in the **creation** phase (hoisting) or in **execution**.',
        'Har function call = ek naya **execution context** (top pe = abhi chal raha). Frame pe click karo → uska scope chain neeche dikhega. Badge batata hai context **creation** phase mein hai (hoisting) ya **execution** mein.'
      ),
    });
    ecPanel.body.append(framesBox);
    const scopesBox = h('div', { class: 'bx-scopes' });
    const scopePanel = panel({
      title: 'Scope chain (environments)',
      kind: 'stack',
      help: bi(
        "The selected context's **LexicalEnvironment** is at the top, then outward via `outer` links — all the way to Global. Variable lookup follows this order. Dashed boxes = **closure scopes** kept alive only by some function's [[Environment]] (on the heap).",
        'Selected context ka **LexicalEnvironment** sabse upar, phir `outer` links se bahar ki taraf — Global tak. Variable lookup isi order mein hota hai. Dashed boxes = **closure scopes** jo sirf kisi function ke [[Environment]] se zinda hain (heap mein).'
      ),
    });
    scopePanel.body.append(scopesBox);
    const closureBox = h('div', { class: 'col gap-8' });
    const heapBox = h('div', { class: 'bx-heap' });
    const gcInfo = h('div', { class: 'bx-gc-legend small muted' });
    const heapPanel = panel({
      title: 'Heap',
      kind: 'heap',
      help: bi(
        'Objects, arrays, functions and promises live here. Variables hold only a **reference** (#id) — follow the arrows. A faded dashed card = **unreachable** (garbage, waiting for GC). Hover → all references are highlighted.',
        'Objects, arrays, functions, promises yahan rehte hain. Variables mein sirf **reference** (#id) hota hai — arrows dekho. Faded dashed card = **unreachable** (garbage, GC ka wait). Hover karo → saare references highlight.'
      ),
    });
    heapPanel.body.append(gcInfo, heapBox);
    const arrows = s('svg', { class: 'bx-arrows' });
    const left = h('div', { class: 'bx-ec__col' }, ecPanel.root, scopePanel.root, closureBox);
    const rightCol = h('div', { class: 'bx-ec__col' }, heapPanel.root);
    const ecGrid = h('div', { class: 'bx-ec' }, left, rightCol, arrows);

    const consolePanel = panel({ title: 'Console', kind: 'stack' });
    consolePanel.body.append(lab.consoleV.root);
    const inspPanel = panel({ title: '🔍 Inspector', kind: 'heap' });
    inspPanel.body.append(lab.inspector.root);

    const leftCol = h('div', { class: 'col gap-12 bx-sticky' }, lab.left, consolePanel.root, inspPanel.root,
      legend([['Execution context / scope', 'stack'], ['Heap object', 'heap'], ['Promise', 'micro']]));
    const right = h('div', { class: 'col gap-12 bx-right' }, ecGrid);
    p.body.append(h('div', { class: 'lab bx-lab' }, leftCol, right));
    lab.addCleanup(hoverLinks(right, lab.onRef));
    const ro = new ResizeObserver(() => drawArrows());
    ro.observe(ecGrid);
    lab.addCleanup(() => ro.disconnect());
    lab.addCleanup(() => gcTimers.forEach(clearTimeout));

    // ---------------------------------------------------------------- draw
    function draw(step) {
      gcTimers.forEach(clearTimeout);
      gcTimers = [];
      mount(gcInfo);
      const frames = step.stack;
      if (selFrame != null && !frames.some((f) => f.id === selFrame)) selFrame = null;
      const sel = frames.find((f) => f.id === selFrame) || frames[frames.length - 1] || null;
      drawFrames(step, frames, sel);
      const chainIds = drawScopes(step, sel);
      drawClosureScopes(step, chainIds);
      drawHeap(step);
      prevStep = step;
      requestAnimationFrame(drawArrows);
    }

    function drawFrames(step, frames, sel) {
      let list = frames.map((f, i) => ({ f, i }));
      if (list.length > 12) list = [...list.slice(0, 3), { gap: list.length - 9 }, ...list.slice(-6)];
      if (!frames.length) {
        mount(
          framesBox,
          h(
            'div',
            { class: 'bx-empty faint small' },
            step.phase === 'done'
              ? L('Stack empty — the script finished, the event loop is idle.', 'Stack khaali — script khatam, event loop idle.')
              : L('Stack empty (the event loop is waiting for the next task / microtask).', 'Stack khaali (event loop next task / microtask ka wait kar raha hai).')
          )
        );
        return;
      }
      renderKeyed(framesBox, list, (x) => (x.gap ? 'gap' : x.f.id), (x) => {
        if (x.gap) return h('div', { class: 'bx-outer' }, L(`⋮ ${x.gap} more frames ⋮`, `⋮ ${x.gap} aur frames ⋮`));
        const f = x.f;
        const top = x.i === frames.length - 1;
        const native = f.kind === 'native';
        return h('div', { class: `bx-frame${top ? ' is-top' : ''}${sel && sel.id === f.id ? ' is-sel' : ''}${native ? ' bx-frame--native' : ''}`, onClick: () => { selFrame = f.id; draw(step); lab.inspector.show({ type: 'frame', id: f.id }); } },
          h('div', { class: 'bx-frame__head' },
            h('span', null, f.kind === 'global' ? 'Global EC' : native ? `${f.name} (native)` : `${f.async ? 'async ' : ''}${f.name}()`),
            native ? null : badge(f.ecPhase === 'creation' ? 'creation phase' : 'execution', f.ecPhase === 'creation' ? 'tick' : 'stack'),
            f.returning ? h('span', { class: 'small' }, '↩ ', valueEl(f.returning)) : null),
          native
            ? h('div', { class: 'bx-frame__meta' }, L('built-in function (the callback was called from inside it)', 'built-in function (callback isi ke andar se call hua)'))
            : h('div', { class: 'bx-frame__meta' }, `line ${f.line ?? '?'} · this = `, f.thisV ? valueEl(f.thisV) : '—', f.thisReason ? h('span', { class: 'faint', title: String(T(f.thisReason)).replace(/\*\*|`/g, '') }, ' ⓘ') : null));
      });
    }

    function envBox(step, e, { captured = false } = {}) {
      const prev = prevStep?.envs?.[e.id];
      const rows = [];
      for (const [name, b] of e.vars) {
        const changed = prev && prev !== e && !prev.vars.some(([n, pb]) => n === name && pb === b);
        const isTdz = b.v.t === 'tdz';
        rows.push(h('span', { class: `bx-bname${changed ? ' bx-changed' : ''}` }, name, h('span', { class: `bx-kind${isTdz ? ' k-tdz' : ''}` }, kindShort(b.k))));
        rows.push(h('span', { class: `bx-bval${changed ? ' bx-changed' : ''}` }, valueEl(b.v)));
      }
      if (e.thisV) {
        rows.push(h('span', { class: 'bx-bname' }, 'this', h('span', { class: 'bx-kind' }, 'this')));
        rows.push(h('span', { class: 'bx-bval' }, valueEl(e.thisV)));
      }
      return h('div', { class: `bx-env ${captured ? 'k-heap' : 'k-stack'}`, 'data-env': e.id, 'data-ref': `e${e.id}` },
        h('div', { class: 'bx-env__head', onClick: () => lab.inspector.show({ type: 'env', id: e.id }) },
          h('span', { class: 'grow' }, e.name + (e.iteration ? ` · iteration #${e.iteration}` : '')),
          badge(captured ? 'closure (heap)' : KIND_LABEL[e.kind] || e.kind, captured ? 'heap' : 'stack')),
        rows.length ? h('div', { class: 'bx-env__rows' }, rows) : h('div', { class: 'bx-env__empty' }, e.kind === 'global' ? L('no user-declared globals', 'koi user-declared global nahi') : L('no bindings', 'koi binding nahi')));
    }

    function drawScopes(step, sel) {
      const ids = new Set();
      if (!sel || sel.kind === 'native') {
        const g = Object.values(step.envs).find((e) => e.kind === 'global');
        if (g) ids.add(g.id);
        mount(
          scopesBox,
          g ? envBox(step, g) : null,
          h('div', { class: 'tiny faint', style: 'margin-top:6px' }, sel ? L('A native frame has no JS scope of its own.', 'Native frame ka apna JS scope nahi hota.') : L('No context is active — only the Global environment.', 'Koi context active nahi — sirf Global environment.'))
        );
        return ids;
      }
      const nodes = [];
      for (let e = step.envs[sel.envId]; e; e = step.envs[e.outer]) {
        ids.add(e.id);
        if (e.nameScope) continue;
        if (nodes.length) nodes.push(h('div', { class: 'bx-outer', title: L('If a variable is not found in the scope above, the lookup continues in the outer scope', 'Variable upar wale scope mein na mile toh lookup outer scope mein jata hai') }, '↓ outer'));
        nodes.push(envBox(step, e));
      }
      mount(scopesBox, nodes.length ? nodes : h('div', { class: 'faint small' }, '—'));
      return ids;
    }

    function drawClosureScopes(step, chainIds) {
      // environments alive only because a function (closure) or suspended fn references them
      const active = new Set(chainIds);
      for (const f of step.stack) for (let e = step.envs[f.envId]; e; e = step.envs[e.outer]) active.add(e.id);
      const extra = Object.values(step.envs).filter((e) => !active.has(e.id) && e.kind !== 'global' && !e.nameScope && e.vars.length);
      if (!extra.length) {
        mount(closureBox);
        return;
      }
      const pnl = panel({
        title: L('Closure scopes (live environments)', 'Closure scopes (zinda environments)'),
        kind: 'heap',
        help: bi(
          'These environments belong to no active call, yet they are **alive** because some function object (closure) holds them in its **[[Environment]]** — or a suspended async function does. This is the closure\'s "backpack".',
          'Ye environments kisi active call ke nahi hain, phir bhi **zinda** hain kyunki koi function object (closure) inhe apne **[[Environment]]** mein pakde hue hai — ya koi suspended async function. Yahi closure ka "backpack" hai.'
        ),
      });
      pnl.body.append(h('div', { class: 'col gap-8' }, extra.slice(0, 12).map((e) => envBox(step, e, { captured: true }))));
      mount(closureBox, pnl.root);
    }

    function drawHeap(step) {
      const objs = step.heap.filter((o) => !o.internal || o.kind === 'function').sort((a, b) => a.id - b.id);
      if (!objs.length) {
        mount(heapBox, h('div', { class: 'bx-heap-empty' }, L('No user objects on the heap yet (only built-ins). Create an object/array/function!', 'Heap mein abhi koi user object nahi (sirf built-ins). Object/array/function banao!')));
        return;
      }
      const shown = objs.slice(-60);
      renderKeyed(heapBox, shown, (o) => o.id, (o) => heapCard(step, o));
      if (objs.length > shown.length) heapBox.prepend(h('div', { class: 'bx-heap-empty' }, L(`(${objs.length - shown.length} older objects hidden)`, `(${objs.length - shown.length} purane objects chhupaye gaye)`)));
    }

    function heapCard(step, o) {
      const props = o.props.slice(0, 14);
      const cls = `bx-heapcard${o.kind === 'function' ? ' is-fn' : ''}${o.kind === 'promise' ? ' is-promise' : ''}${o.garbage ? ' garbage' : ''}`;
      return h('div', { class: cls, 'data-heap': o.id, 'data-ref': `o${o.id}`, onClick: (e) => { e.stopPropagation(); lab.inspector.show({ type: 'obj', id: o.id }); } },
        h('div', { class: 'bx-heapcard__head' }, h('span', { class: 'bx-ref__id' }, `#${o.id}`), h('span', null, headLabel(o)), o.garbage ? badge('unreachable', 'err') : null, o.frozen ? badge(o.frozen, 'pending') : null),
        o.fn ? h('div', { class: 'bx-heapcard__fn', title: o.fn.src }, o.fn.sig) : null,
        o.fn && o.fn.envId != null && !o.fn.native ? h('div', { class: 'small', 'data-envref': o.fn.envId }, h('span', { class: 'faint' }, '[[Environment]] → '), h('span', { class: 'bx-envlink', 'data-ref': `e${o.fn.envId}` }, `🔗 ${o.fn.envName}`)) : null,
        o.promise ? h('div', { class: 'small' }, '[[PromiseState]]: ', h('span', { class: `bx-pstate ${o.promise.state}` }, o.promise.state), o.promise.state !== 'pending' ? [' · ', valueEl(o.promise.result)] : o.promise.reactions.length ? ` · ${o.promise.reactions.length} reaction(s)` : '') : null,
        props.length ? h('div', { class: 'bx-heapcard__props' }, props.flatMap(([k, v]) => [h('span', null, k), h('span', null, valueEl(v))])) : null,
        o.props.length > props.length ? h('div', { class: 'tiny faint' }, `+${o.props.length - props.length} more`) : null,
        o.entries ? h('div', { class: 'tiny' }, `${o.size} entries`) : null);
    }

    // ---------------------------------------------------------------- arrows (bindings → heap)
    function drawArrows() {
      if (!ecGrid.isConnected) return;
      const box = ecGrid.getBoundingClientRect();
      arrows.setAttribute('width', box.width);
      arrows.setAttribute('height', box.height);
      const paths = [];
      const cards = new Map([...heapBox.querySelectorAll('[data-heap]')].map((c) => [c.dataset.heap, c]));
      for (const pill of right.querySelectorAll('.bx-ref[data-ref]')) {
        const id = pill.dataset.ref.slice(1);
        const card = cards.get(id);
        if (!card || card.contains(pill)) continue;
        const a = pill.getBoundingClientRect();
        const b = card.getBoundingClientRect();
        if (!a.width || !b.width) continue;
        const inHeap = !!pill.closest('.bx-heapcard');
        let d;
        if (inHeap) {
          const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top;
          const x2 = b.right - box.left, y2 = b.top + 12 - box.top;
          const bend = 28 + Math.min(60, Math.abs(y2 - y1) / 4);
          d = `M ${x1} ${y1} C ${Math.max(x1, x2) + bend} ${y1}, ${Math.max(x1, x2) + bend} ${y2}, ${x2} ${y2}`;
        } else {
          const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top;
          const x2 = b.left - box.left, y2 = b.top + 12 - box.top;
          if (x2 < x1 + 20) continue; // single-column layout: heap is below, skip long crossing arrows
          const dx = Math.max(30, (x2 - x1) / 2);
          d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        }
        paths.push(s('path', { d, 'data-ref': pill.dataset.ref }));
        paths.push(s('circle', { cx: a.right - box.left, cy: a.top + a.height / 2 - box.top, r: 2.5 }));
      }
      // function → [[Environment]] links (dashed)
      const envs = new Map([...right.querySelectorAll('.bx-env[data-env]')].map((e) => [e.dataset.env, e]));
      for (const link of heapBox.querySelectorAll('[data-envref]')) {
        const env = envs.get(link.dataset.envref);
        if (!env) continue;
        const a = link.getBoundingClientRect();
        const b = env.getBoundingClientRect();
        if (!a.width || !b.width) continue;
        const x1 = a.left - box.left, y1 = a.top + a.height / 2 - box.top;
        const x2 = b.right - box.left, y2 = b.top + 14 - box.top;
        if (x2 > x1) continue; // single-column layout: skip
        const dx = Math.max(24, (x1 - x2) / 2);
        paths.push(s('path', { d: `M ${x1} ${y1} C ${x1 - dx} ${y1}, ${x2 + dx} ${y2}, ${x2} ${y2}`, class: 'env', 'data-ref': `e${link.dataset.envref}` }));
      }
      arrows.replaceChildren(...paths);
    }

    // ---------------------------------------------------------------- GC demo
    function runGC() {
      const step = lab.step;
      if (!step) return;
      gcTimers.forEach(clearTimeout);
      gcTimers = [];
      const { marked, envMarked, order } = markFromRoots(step);
      const cards = [...heapBox.querySelectorAll('.bx-heapcard')];
      cards.forEach((c) => c.classList.remove('gc-marked', 'gc-white', 'gc-swept'));
      const roots = step.roots;
      const rootNames = [...new Set(roots.map((r) => r.label.replace(/ #\d+.*/, '')))].slice(0, 6).join(', ');
      mount(gcInfo, rich(L(`**Mark phase**: start from the roots — ${rootNames}… and mark ✅ every reachable object.`, `**Mark phase**: roots se shuru — ${rootNames}… Har reachable object ko ✅ mark karte jao.`)));
      let t = 0;
      // 90ms per item feels right for small programs; deep recursion can have ~100+ envs,
      // so cap the whole mark animation at ~2s.
      const stepMs = Math.min(90, 2000 / Math.max(1, order.length));
      for (const item of order) {
        t += stepMs;
        gcTimers.push(setTimeout(() => {
          const sel = item.type === 'obj' ? `.bx-heapcard[data-heap="${item.id}"]` : `.bx-env[data-env="${item.id}"]`;
          right.querySelectorAll(sel).forEach((n) => n.classList.add('gc-marked'));
        }, t));
      }
      const garbage = cards.filter((c) => !marked.has(Number(c.dataset.heap)));
      t += 400;
      gcTimers.push(setTimeout(() => {
        garbage.forEach((c) => c.classList.add('gc-white'));
        mount(gcInfo, rich(`**Mark done**: ${marked.size} object(s) + ${envMarked.size} environment(s) reachable. ${garbage.length} object(s) **unmarked (white)** = garbage.`));
      }, t));
      t += 1100;
      gcTimers.push(setTimeout(() => {
        garbage.forEach((c) => c.classList.add('gc-swept'));
        mount(
          gcInfo,
          rich(
            garbage.length
              ? L(
                  `🧹 **Sweep**: ${garbage.length} unreachable object(s) were freed (memory reclaimed). In V8, surviving objects may later be promoted to the **old generation**.`,
                  `🧹 **Sweep**: ${garbage.length} unreachable object(s) free kiye gaye (memory wapas). Bache hue objects V8 mein survive karke aage chal ke **old generation** mein promote ho sakte hain.`
                )
              : L('✅ No garbage found — everything is reachable from the roots. (If that is unexpected, that is your **memory leak**!)', '✅ Koi garbage nahi mila — sab kuch roots se reachable hai. (Agar ye unexpected hai, toh yahi **memory leak** hai!)')
          )
        );
      }, t));
    }

    function inspectItem(sel, step) {
      if (sel.type === 'frame') {
        const f = step.stack.find((x) => x.id === sel.id);
        if (!f) return h('div', { class: 'faint small' }, L('This context is not on the stack at this step.', 'Ye context is step pe stack pe nahi hai.'));
        const chain = [];
        for (let e = step.envs[f.envId]; e; e = step.envs[e.outer]) chain.push(e.name);
        return h('div', { class: 'col gap-8' }, h('b', null, f.kind === 'global' ? 'Global Execution Context' : `${f.name}() execution context`),
          kvTable([['phase', f.ecPhase], ['current line', String(f.line ?? '-')], ['this', f.thisV ? valueEl(f.thisV) : '—'], [L('why this?', 'this kyun?'), rich(f.thisReason || '—')], ['called from line', String(f.callLine ?? '-')], ['scope chain', chain.join(' → ')]]));
      }
      return null;
    }

    lab.run(restore?.step > 0 ? { startAt: restore.step } : {});
    return {
      unmount() {
        lab.destroy();
      },
      getState() {
        return lab.state();
      },
      getContext() {
        const st = lab.step;
        let extra = '';
        if (st) {
          const envs = Object.values(st.envs).map((e) => `${e.name}: { ${e.vars.map(([n, b]) => `${n}(${b.k})=${b.v.v}`).join(', ')} }`).join('\n');
          extra = `Environments:\n${envs}\nHeap: ${st.heap.filter((o) => !o.internal).map((o) => `#${o.id} ${o.label}${o.garbage ? ' (garbage)' : ''}`).join(', ')}`;
        }
        return lab.context(extra);
      },
    };
  },
};

function kindShort(k) {
  return { var: 'var', let: 'let', const: 'const', param: 'param', function: 'fn', class: 'class', 'class-inner': 'class', implicit: 'implicit!', arguments: 'args', 'const-fn': 'fn-name' }[k] || k;
}

function headLabel(o) {
  if (o.kind === 'function') return o.fn?.cls ? `class ${o.fn.name}` : o.fn?.resolver ? `ƒ ${o.fn.resolver}` : `ƒ ${o.fn?.name || '(anonymous)'}`;
  if (o.kind === 'array') return `Array(${o.props.length})`;
  if (o.kind === 'promise') return 'Promise';
  if (o.kind === 'map' || o.kind === 'set') return `${o.cls}(${o.size ?? '?'})`;
  if (o.kind === 'error') return o.error || o.cls;
  if (o.kind === 'dom') return o.dom;
  return o.cls === 'Object' ? 'Object' : o.cls;
}
