// Module 1 — Render & Reconciliation: JSX → elements → Fiber tree (current vs workInProgress),
// beginWork/completeWork traversal, keyed diffing (lastPlacedIndex), commit mutations.
import { h, panel, rich } from '../../shared/ui.js';
import { tabs } from '../../shared/ui.js';
import { L, bi } from '../../shared/i18n.js';
import { createShell } from './ui/shell.js';
import { fiberTreeView, treeLegend } from './ui/fibertree.js';
import { inspectorView, domView, mutationsView, elementsView, compiledView, componentFibers } from './ui/views.js';

const THEORY_EN = `
<h4>1. JSX is just syntax → <code>React.createElement</code> → plain objects</h4>
<p>Browsers don't understand JSX. A compiler (Babel / TS / esbuild) turns <code>&lt;li key="a"&gt;Hi&lt;/li&gt;</code> into
<code>React.createElement('li', { key: 'a' }, 'Hi')</code>. That call returns a <b>React element</b> —
a small, immutable JS object: <code>{ $$typeof, type: 'li', key: 'a', props: { children: 'Hi' } }</code>.
An element is only a "description" of what should be on screen. New elements are created on every render (that's cheap).</p>

<h4>2. Fiber = a component's "unit of work" + memory</h4>
<p>For every element React keeps a <b>Fiber</b> node that <b>stays alive</b> between renders. It holds:
<code>tag</code> (FunctionComponent / HostComponent / HostText …), <code>type</code>, <code>key</code>, <code>pendingProps</code>/<code>memoizedProps</code>,
<code>memoizedState</code> (for function components = the linked list of hooks), <code>stateNode</code> (DOM node),
<code>flags</code> (what to do in commit), <code>lanes</code> (which priority of work is pending), and pointers:</p>
<pre>
        App ──child──▶ div ──child──▶ h1 ──sibling──▶ Counter ──sibling──▶ ul
         ▲              ▲  ◀──return──┘                  │                │
         └──return──────┘  ◀──────────return─────────────┴────────return──┘
</pre>
<p>The tree is a <b>linked list</b> (child → first child, sibling → next sibling, return → parent). This lets React walk the tree
<b>without recursion</b> (with a single loop) — and pause in the middle and later continue from the same spot.</p>

<h4>3. Two trees: <code>current</code> vs <code>workInProgress</code> (double buffering)</h4>
<p><code>current</code> = what is on screen right now. When an update arrives, React makes a <b>workInProgress</b> copy with
<code>createWorkInProgress(current)</code> (each fiber's <code>alternate</code> is its partner). All the work happens on the WIP; at the
end of commit it is just one pointer swap: <code>root.current = finishedWork</code>. The old tree is reused as the WIP in the next render.
For a subtree with no work (<code>childLanes</code> empty) React doesn't even clone it — it reuses the current fibers (hatched in the tree view).</p>

<h4>4. Render phase: work loop = <code>beginWork</code> ↓ + <code>completeWork</code> ↑</h4>
<pre>
workLoop:  while (workInProgress !== null) performUnitOfWork(workInProgress)

performUnitOfWork(fiber):
   next = beginWork(fiber)        // component call / props diff / children reconcile
   if (next) workInProgress = next          ← go down (child)
   else completeUnitOfWork(fiber)           ← complete it, then the sibling, else the parent

completeWork(fiber):  host fiber → create the DOM node (in memory) or diff props (updatePayload)
                      flags → parent.subtreeFlags, lanes → parent.childLanes  (bubbleProperties)
</pre>
<p>The render phase is <b>pure</b>: it doesn't touch the DOM. That is why React 18 can pause it midway, throw it away and run it again.</p>

<h4>5. Reconciliation (diffing) rules</h4>
<ul>
<li><b>Different type</b> (<code>div</code> → <code>section</code>, or <code>Counter</code> → <code>Timer</code>) → the old subtree is <b>unmounted</b> (state is lost, effects clean up) and the new one mounts.</li>
<li><b>Same type</b> → the fiber is reused (<code>useFiber</code>), only props are updated. State survives — even when props change.</li>
<li><b>Lists</b>: identity comes from <code>key</code>. <code>reconcileChildrenArray</code> first matches left to right as long as keys match; on a mismatch it
puts the remaining old children into a <code>Map(key → fiber)</code> and looks them up there.</li>
<li><b>Moves</b> (<code>lastPlacedIndex</code>): walking the new order, if a reused fiber has <code>oldIndex &lt; lastPlacedIndex</code> → it gets
<b>Placement</b> (a move); otherwise it stays put and <code>lastPlacedIndex = oldIndex</code>. That is why <code>[a,b,c,d] → [d,a,b,c]</code> needs 3 moves
(a, b, c), but <code>[a,b,c,d] → [b,c,d,a]</code> needs only 1 (a).</li>
<li><code>key={index}</code>: on a reorder the keys stick to positions → React thinks "nothing moved, only the text changed".
DOM state (text typed into an input, focus) stays with the <b>wrong item</b>.</li>
</ul>

<h4>6. Commit phase (synchronous, cannot pause)</h4>
<pre>
commitRoot
 ├─ ① before mutation : getSnapshotBeforeUpdate (class)
 ├─ ② mutation        : deletions → children → Placement (insert/move) → Update (props/text)
 │                      + cleanups of old useLayoutEffects
 ├─    root.current = finishedWork            ← trees swap
 ├─ ③ layout          : useLayoutEffect setups, refs attach   (no paint yet)
 └─ requestPaint() → browser paint → later useEffect (passive)
</pre>
<p><i>Simplified mini-React:</i> no class components / error boundaries, portals, hydration or StrictMode double render.
updatePayload is built in completeWork as in React 18 (React 19 does the diff in commit). Render cost is virtual
(each component ≈0.08ms + your <code>slow(ms)</code>), so the trace stays deterministic.</p>
`;

const THEORY_HI = `
<h4>1. JSX sirf syntax hai → <code>React.createElement</code> → plain objects</h4>
<p>Browser JSX nahi samajhta. Compiler (Babel / TS / esbuild) <code>&lt;li key="a"&gt;Hi&lt;/li&gt;</code> ko
<code>React.createElement('li', { key: 'a' }, 'Hi')</code> bana deta hai. Ye call ek <b>React element</b> return karta hai —
ek chhota, immutable JS object: <code>{ $$typeof, type: 'li', key: 'a', props: { children: 'Hi' } }</code>.
Element sirf "description" hai ki screen pe kya chahiye. Har render pe naye elements bante hain (sasta hai).</p>

<h4>2. Fiber = component ka "kaam ka unit" + memory</h4>
<p>React har element ke liye ek <b>Fiber</b> node rakhta hai jo renders ke beech <b>zinda rehta hai</b>. Isme hota hai:
<code>tag</code> (FunctionComponent / HostComponent / HostText …), <code>type</code>, <code>key</code>, <code>pendingProps</code>/<code>memoizedProps</code>,
<code>memoizedState</code> (function components ke liye = hooks ki linked list), <code>stateNode</code> (DOM node),
<code>flags</code> (commit mein kya karna hai), <code>lanes</code> (kaunse priority ka kaam pending hai), aur pointers:</p>
<pre>
        App ──child──▶ div ──child──▶ h1 ──sibling──▶ Counter ──sibling──▶ ul
         ▲              ▲  ◀──return──┘                  │                │
         └──return──────┘  ◀──────────return─────────────┴────────return──┘
</pre>
<p>Tree ek <b>linked list</b> hai (child → pehla bachcha, sibling → agla bhai, return → parent). Isse React tree ko
<b>bina recursion ke</b> (ek loop se) walk kar sakta hai — aur beech mein ruk ke baad mein wahin se continue kar sakta hai.</p>

<h4>3. Do trees: <code>current</code> vs <code>workInProgress</code> (double buffering)</h4>
<p><code>current</code> = jo abhi screen pe hai. Update aane pe React <code>createWorkInProgress(current)</code> se ek
<b>workInProgress</b> copy banata hai (har fiber ka <code>alternate</code> uska jodidaar hai). Saara kaam WIP pe hota hai; commit ke
end mein bas ek pointer swap: <code>root.current = finishedWork</code>. Purana tree agle render mein WIP ban ke reuse hota hai.
Jis subtree pe koi kaam nahi (<code>childLanes</code> khaali), React use clone bhi nahi karta — current fibers hi reuse (tree view mein hatched).</p>

<h4>4. Render phase: work loop = <code>beginWork</code> ↓ + <code>completeWork</code> ↑</h4>
<pre>
workLoop:  while (workInProgress !== null) performUnitOfWork(workInProgress)

performUnitOfWork(fiber):
   next = beginWork(fiber)        // component call / props diff / children reconcile
   if (next) workInProgress = next          ← neeche (child) jao
   else completeUnitOfWork(fiber)           ← complete karo, phir sibling, warna parent

completeWork(fiber):  host fiber → DOM node banao (memory mein) ya props diff (updatePayload)
                      flags → parent.subtreeFlags, lanes → parent.childLanes  (bubbleProperties)
</pre>
<p>Render phase <b>pure</b> hai: DOM ko touch nahi karta. Isliye React 18 ise beech mein rok sakta hai, phenk sakta hai, dobara chala sakta hai.</p>

<h4>5. Reconciliation (diffing) ke rules</h4>
<ul>
<li><b>Type alag</b> (<code>div</code> → <code>section</code>, ya <code>Counter</code> → <code>Timer</code>) → purana subtree <b>unmount</b> (state gaya, effects cleanup), naya mount.</li>
<li><b>Type same</b> → fiber reuse (<code>useFiber</code>), sirf props update. State bachi rehti hai — chahe props badal jaayein.</li>
<li><b>Lists</b>: <code>key</code> se pehchaan. <code>reconcileChildrenArray</code> pehle left-to-right match karta hai jab tak key match ho; mismatch pe
baaki purane children ko <code>Map(key → fiber)</code> mein daal ke lookup karta hai.</li>
<li><b>Moves</b> (<code>lastPlacedIndex</code>): naye order mein chalte hue, agar reuse hue fiber ka <code>oldIndex &lt; lastPlacedIndex</code> → use
<b>Placement</b> (move); warna wahi rehta hai aur <code>lastPlacedIndex = oldIndex</code>. Isliye <code>[a,b,c,d] → [d,a,b,c]</code> mein 3 moves hote
hain (a, b, c), lekin <code>[a,b,c,d] → [b,c,d,a]</code> mein sirf 1 (a).</li>
<li><code>key={index}</code>: reorder pe keys position ke saath chipki rehti hain → React ko lagta hai "kuch move nahi hua, bas text badla".
DOM state (input mein typed text, focus) <b>galat item</b> ke saath reh jaata hai.</li>
</ul>

<h4>6. Commit phase (synchronous, ruk nahi sakta)</h4>
<pre>
commitRoot
 ├─ ① before mutation : getSnapshotBeforeUpdate (class)
 ├─ ② mutation        : deletions → children → Placement (insert/move) → Update (props/text)
 │                      + purane useLayoutEffect ke cleanups
 ├─    root.current = finishedWork            ← trees swap
 ├─ ③ layout          : useLayoutEffect setups, refs attach   (paint abhi nahi hua)
 └─ requestPaint() → browser paint → baad mein useEffect (passive)
</pre>
<p><i>Simplified mini-React:</i> class components / error boundaries, portals, hydration aur StrictMode double-render nahi hain.
updatePayload React 18 ki tarah completeWork mein banta hai (React 19 diff ko commit mein karta hai). Render cost virtual hai
(har component ≈0.08ms + tumhara <code>slow(ms)</code>), taaki trace deterministic rahe.</p>
`;
const THEORY = bi(THEORY_EN, THEORY_HI);

// Preset code in English. Must stay line-for-line aligned with P_HI (same lines, same JSX structure):
// only comments and visible strings differ, so a language switch keeps the step / live clicks.
const P_EN = {
  mount: `// Mount: see how the Fiber tree is built from JSX.
// With Detail = "every fiber" you get every beginWork ↓ / completeWork ↑ step.
function Counter({ start }) {
  const [n, setN] = useState(start);
  return <button onClick={() => setN(n + 1)}>Clicked {n} times</button>;
}

function App() {
  return (
    <div className="app">
      <h1>Fiber demo</h1>
      <Counter start={0} />
      <ul>
        <li>alpha</li>
        <li>beta</li>
      </ul>
    </div>
  );
}`,
  update: `// Update: button click → setState → only what changed is updated in the DOM.
// Step through: look at the flags in the WIP tree (U = Update). In the Mutation phase
// only the text node changes — <h1> and <p> are reused as they are.
function App() {
  const [count, setCount] = useState(0);
  const [theme, setTheme] = useState('light');
  return (
    <div className={theme}>
      <h1>Static title</h1>
      <p>Count: {count}</p>
      <button onClick={() => setCount(count + 1)}>+1</button>
      <button onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
        theme: {theme}
      </button>
    </div>
  );
}`,
  keyId: `// LIST with key={item.id}  ✅
// 1) Type something into each input in the Preview (that is DOM state)
// 2) Click "Reverse" → the DOM nodes MOVE, the typed text goes with the right item.
const initial = [
  { id: 'a', name: 'Apple' },
  { id: 'b', name: 'Banana' },
  { id: 'c', name: 'Cherry' },
];

function App() {
  const [items, setItems] = useState(initial);
  return (
    <div>
      <button onClick={() => setItems([...items].reverse())}>Reverse</button>
      <button onClick={() => setItems([{ id: 'n' + items.length, name: 'New ' + items.length }, ...items])}>
        Add at top
      </button>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            {item.name} <input placeholder={'note for ' + item.name} />
          </li>
        ))}
      </ul>
    </div>
  );
}`,
  keyIndex: `// LIST with key={index}  ⚠️
// Same app, only the key changed. Type into the inputs, then Reverse.
// React thinks: the item at position 0 is the same one, only its text changed →
// the DOM nodes do NOT move, and the typed text stays with the wrong fruit!
const initial = [
  { id: 'a', name: 'Apple' },
  { id: 'b', name: 'Banana' },
  { id: 'c', name: 'Cherry' },
];

function App() {
  const [items, setItems] = useState(initial);
  return (
    <div>
      <button onClick={() => setItems([...items].reverse())}>Reverse</button>
      <button onClick={() => setItems([{ id: 'n' + items.length, name: 'New ' + items.length }, ...items])}>
        Add at top
      </button>
      <ul>
        {items.map((item, index) => (
          <li key={index}>
            {item.name} <input placeholder={'note for ' + item.name} />
          </li>
        ))}
      </ul>
    </div>
  );
}`,
  noKey: `// LIST without key  ⚠️  → React logs a warning in the console,
// and the behaviour is the same as key={index} (React uses the index as an implicit key).
function App() {
  const [items, setItems] = useState(['Apple', 'Banana', 'Cherry']);
  return (
    <div>
      <button onClick={() => setItems(['Mango', ...items])}>Add at top</button>
      <ul>
        {items.map((name) => (
          <li>{name} <input /></li>
        ))}
      </ul>
    </div>
  );
}`,
  moves: `// lastPlacedIndex algorithm: how many DOM moves?
// "Last → first": [a,b,c,d] → [d,a,b,c]  = 3 moves  (a, b, c)
// "First → last": [a,b,c,d] → [b,c,d,a]  = 1 move   (a)
// Check the count in the "DOM & mutations" tab.
function App() {
  const [items, setItems] = useState(['a', 'b', 'c', 'd']);
  return (
    <div>
      <button onClick={() => setItems([items[3], items[0], items[1], items[2]])}>
        Last → first
      </button>
      <button onClick={() => setItems([items[1], items[2], items[3], items[0]])}>
        First → last
      </button>
      <ol>
        {items.map((x) => <li key={x}>item {x}</li>)}
      </ol>
    </div>
  );
}`,
  typeChange: `// Element TYPE changed → the whole subtree unmounts + remounts (state lost!)
// 1) Click Counter 3-4 times   2) Click "Wrap toggle"
// As soon as <div> → <section>, Counter's state goes back to 0 and the effect cleanup runs.
// With the "Same type" toggle Counter stays as it is (only its props change).
function Counter({ label }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    console.log(label + ' mounted');
    return () => console.log(label + ' unmounted (cleanup)');
  }, []);
  return <button onClick={() => setN(n + 1)}>{label}: {n}</button>;
}

function App() {
  const [section, setSection] = useState(false);
  const [blue, setBlue] = useState(false);
  return (
    <div>
      <button onClick={() => setSection(!section)}>Wrap toggle (type change)</button>
      <button onClick={() => setBlue(!blue)}>Label toggle (same type)</button>
      {section
        ? <section><Counter label={blue ? 'Blue' : 'Red'} /></section>
        : <div><Counter label={blue ? 'Blue' : 'Red'} /></div>}
    </div>
  );
}`,
  conditional: `// Conditional rendering: deletion vs insertion, and Fragment.
// "Hide" deletes the whole <Details> subtree (ChildDeletion flag on the parent),
// "Show" builds a new subtree in memory that reaches the page with a single INSERT.
function Details() {
  return (
    <>
      <h3>Details</h3>
      <p>A Fragment has no DOM node</p>
      <p>— its children go straight into the parent.</p>
    </>
  );
}

function App() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      {open && <Details />}
      <footer>footer (position stable)</footer>
    </div>
  );
}`,
};

const P_HI = {
  mount: `// Mount: dekho JSX se Fiber tree kaise banta hai.
// Detail = "every fiber" pe har beginWork ↓ / completeWork ↑ step dikhega.
function Counter({ start }) {
  const [n, setN] = useState(start);
  return <button onClick={() => setN(n + 1)}>Clicked {n} times</button>;
}

function App() {
  return (
    <div className="app">
      <h1>Fiber demo</h1>
      <Counter start={0} />
      <ul>
        <li>alpha</li>
        <li>beta</li>
      </ul>
    </div>
  );
}`,
  update: `// Update: button click → setState → sirf jo badla wahi DOM update.
// Step karo: WIP tree mein flags (U = Update) dekho, aur Mutation phase mein
// sirf text node badalta hai — <h1>, <p> waise hi reuse.
function App() {
  const [count, setCount] = useState(0);
  const [theme, setTheme] = useState('light');
  return (
    <div className={theme}>
      <h1>Static title</h1>
      <p>Count: {count}</p>
      <button onClick={() => setCount(count + 1)}>+1</button>
      <button onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
        theme: {theme}
      </button>
    </div>
  );
}`,
  keyId: `// LIST with key={item.id}  ✅
// 1) Preview mein har input mein kuch type karo (ye DOM state hai)
// 2) "Reverse" dabao → DOM nodes MOVE hote hain, typed text sahi item ke saath jaata hai.
const initial = [
  { id: 'a', name: 'Apple' },
  { id: 'b', name: 'Banana' },
  { id: 'c', name: 'Cherry' },
];

function App() {
  const [items, setItems] = useState(initial);
  return (
    <div>
      <button onClick={() => setItems([...items].reverse())}>Reverse</button>
      <button onClick={() => setItems([{ id: 'n' + items.length, name: 'New ' + items.length }, ...items])}>
        Add at top
      </button>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            {item.name} <input placeholder={'note for ' + item.name} />
          </li>
        ))}
      </ul>
    </div>
  );
}`,
  keyIndex: `// LIST with key={index}  ⚠️
// Same app, sirf key badli. Inputs mein type karo, phir Reverse.
// React ko lagta hai: position 0 ka item wahi hai, bas text badla →
// DOM nodes move NAHI hote, typed text galat fruit ke saath reh jaata hai!
const initial = [
  { id: 'a', name: 'Apple' },
  { id: 'b', name: 'Banana' },
  { id: 'c', name: 'Cherry' },
];

function App() {
  const [items, setItems] = useState(initial);
  return (
    <div>
      <button onClick={() => setItems([...items].reverse())}>Reverse</button>
      <button onClick={() => setItems([{ id: 'n' + items.length, name: 'New ' + items.length }, ...items])}>
        Add at top
      </button>
      <ul>
        {items.map((item, index) => (
          <li key={index}>
            {item.name} <input placeholder={'note for ' + item.name} />
          </li>
        ))}
      </ul>
    </div>
  );
}`,
  noKey: `// LIST without key  ⚠️  → console mein React ka warning aayega,
// aur behaviour key={index} jaisa hi hoga (React index ko implicit key maanta hai).
function App() {
  const [items, setItems] = useState(['Apple', 'Banana', 'Cherry']);
  return (
    <div>
      <button onClick={() => setItems(['Mango', ...items])}>Add at top</button>
      <ul>
        {items.map((name) => (
          <li>{name} <input /></li>
        ))}
      </ul>
    </div>
  );
}`,
  moves: `// lastPlacedIndex algorithm: kitne DOM moves?
// "Last → first": [a,b,c,d] → [d,a,b,c]  = 3 moves  (a, b, c)
// "First → last": [a,b,c,d] → [b,c,d,a]  = 1 move   (a)
// "DOM & mutations" tab mein count dekho.
function App() {
  const [items, setItems] = useState(['a', 'b', 'c', 'd']);
  return (
    <div>
      <button onClick={() => setItems([items[3], items[0], items[1], items[2]])}>
        Last → first
      </button>
      <button onClick={() => setItems([items[1], items[2], items[3], items[0]])}>
        First → last
      </button>
      <ol>
        {items.map((x) => <li key={x}>item {x}</li>)}
      </ol>
    </div>
  );
}`,
  typeChange: `// Element TYPE badla → poora subtree unmount + remount (state lost!)
// 1) Counter ko 3-4 baar click karo   2) "Wrap toggle" dabao
// <div> → <section> hote hi Counter ki state 0 ho jaati hai, effect cleanup chalta hai.
// "Same type" toggle mein Counter waisa hi rehta hai (sirf props badle).
function Counter({ label }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    console.log(label + ' mounted');
    return () => console.log(label + ' unmounted (cleanup)');
  }, []);
  return <button onClick={() => setN(n + 1)}>{label}: {n}</button>;
}

function App() {
  const [section, setSection] = useState(false);
  const [blue, setBlue] = useState(false);
  return (
    <div>
      <button onClick={() => setSection(!section)}>Wrap toggle (type change)</button>
      <button onClick={() => setBlue(!blue)}>Label toggle (same type)</button>
      {section
        ? <section><Counter label={blue ? 'Blue' : 'Red'} /></section>
        : <div><Counter label={blue ? 'Blue' : 'Red'} /></div>}
    </div>
  );
}`,
  conditional: `// Conditional rendering: deletion vs insertion, aur Fragment.
// "Hide" pe <Details> ka poora subtree delete hota hai (parent pe ChildDeletion flag),
// "Show" pe naya subtree memory mein banta hai aur ek hi INSERT se page pe aata hai.
function Details() {
  return (
    <>
      <h3>Details</h3>
      <p>Fragment ka koi DOM node nahi hota</p>
      <p>— uske children seedhe parent mein jaate hain.</p>
    </>
  );
}

function App() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      {open && <Details />}
      <footer>footer (position stable)</footer>
    </div>
  );
}`,
};

/** P.x = bi(englishCode, hinglishCode) */
const P = Object.fromEntries(Object.keys(P_HI).map((k) => [k, bi(P_EN[k], P_HI[k])]));

const PRESETS = [
  { id: 'mount', title: '1 · Mount: JSX → Fiber tree', code: P.mount, level: 3, desc: bi('First render: starting at HostRoot, **beginWork ↓ / completeWork ↑** on every fiber. DOM nodes are built in memory; commit inserts them in one go.', 'Pehla render: HostRoot se shuru karke har fiber pe **beginWork ↓ / completeWork ↑**. DOM nodes memory mein bante hain, commit mein ek hi insert.'), actions: [{ label: '🖱 Click Counter (scripted)', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'update', title: '2 · Update: setState → diff → minimal DOM', code: P.update, level: 3, desc: bi('Click → work happens only on the fibers that changed; watch the bailouts and the `updatePayload`.', 'Click → sirf badle hue fibers pe kaam; bailouts aur `updatePayload` dekho.'), actions: [{ label: '🖱 Click +1', script: [{ type: 'click', target: { selector: 'button', text: '+1' } }] }] },
  { id: 'key-id', title: '3 · List: key={id} ✅', code: P.keyId, level: 2, desc: bi('Type into the inputs, then **Reverse** — the DOM nodes **move** (Placement) and the typed text stays with the right item.', 'Inputs mein type karo, phir **Reverse** — DOM nodes **move** hote hain (Placement), typed text sahi item ke saath.'), actions: [{ label: '🖱 Reverse', script: [{ type: 'click', target: { selector: 'button', text: 'Reverse' } }] }] },
  { id: 'key-index', title: '4 · List: key={index} ⚠️', code: P.keyIndex, level: 2, desc: bi('Same app with `key={index}` — Reverse moves nothing, only the texts update; the typed text sticks to the **position**.', 'Same app, `key={index}` — Reverse pe koi move nahi, sirf text updates; typed text **position** ke saath chipka rehta hai.'), actions: [{ label: '🖱 Reverse', script: [{ type: 'click', target: { selector: 'button', text: 'Reverse' } }] }] },
  { id: 'no-key', title: '5 · List without key', code: P.noKey, level: 2, desc: bi('React\'s "unique key" warning in the console; add-at-top updates the text of every `<li>` and inserts a new last item.', 'Console mein React ka "unique key" warning, aur add-at-top pe har `<li>` ka text update + naya last item insert.'), actions: [{ label: '🖱 Add at top', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'moves', title: '6 · Moves: lastPlacedIndex (3 vs 1)', code: P.moves, level: 2, desc: bi('React\'s list algorithm "scans from the front": last→first needs **3 moves**, first→last only **1**.', 'React ka list algorithm "aage se scan" karta hai: last→first mein **3 moves**, first→last mein sirf **1**.'), actions: [{ label: '🖱 Last → first', script: [{ type: 'click', target: { selector: 'button', text: 'Last' } }] }, { label: '🖱 First → last', script: [{ type: 'click', target: { selector: 'button', text: 'First' } }] }] },
  { id: 'type-change', title: '7 · Type change → remount', code: P.typeChange, level: 2, desc: bi('`<div>` → `<section>`: the subtree unmounts + remounts and the Counter state resets. Same type → state is preserved.', '`<div>` → `<section>`: subtree unmount + remount, Counter state reset. Same type → state preserve.'), actions: [{ label: '🖱 Counter ×2', script: [{ type: 'click', target: { selector: 'button', index: 2 } }, { type: 'click', target: { selector: 'button', index: 2 }, at: 40 }] }, { label: '🖱 Wrap toggle', script: [{ type: 'click', target: { selector: 'button', text: 'Wrap' } }] }] },
  { id: 'conditional', title: '8 · Conditional render, Fragment, deletion', code: P.conditional, level: 2, desc: bi('`{open && <Details/>}` — hide means a deletion (parent.deletions), show inserts a new subtree.', '`{open && <Details/>}` — hide pe deletion (parent.deletions), show pe naya subtree insert.'), actions: [{ label: '🖱 Toggle', script: [{ type: 'click', target: 'button' }] }] },
];

export default {
  async mount(el, mctx) {
    let hoverPair = null;
    let treesBox;
    let elemBox;
    let compBox;
    let domBox;
    let opsBox;
    let inspBox;
    let elemSel;
    let elemPair = null;
    let pendingElemIdx = null; // restored pick, as an index into the step's component list (fiber ids differ per run)
    let shellCtx = null;
    let t;

    const shell = createShell(el, {
      id: 'reconciliation',
      title: 'Render & Reconciliation',
      tagline: bi(
        'JSX → React elements → **Fiber tree** (current vs workInProgress) → `beginWork`/`completeWork` → keyed diff → **commit** mutations. See what React decided at every step.',
        'JSX → React elements → **Fiber tree** (current vs workInProgress) → `beginWork`/`completeWork` → keyed diff → **commit** mutations. Har step pe dekho React ne kya socha.'
      ),
      theory: THEORY,
      presets: PRESETS,
      defaultLevel: 3,
      restore: mctx?.restore,
      saveState: () => {
        const idx = elemPair == null || !shellCtx?.step ? -1 : componentFibers(shellCtx.step).findIndex((c) => c.f.pair === elemPair);
        return { tab: t?.current, elemIdx: idx >= 0 ? idx : null };
      },
      loadState(s) {
        if (s?.tab) t.open(s.tab);
        if (s?.elemIdx != null) pendingElemIdx = s.elemIdx;
      },
      buildPanels(ctx) {
        shellCtx = ctx;
        treesBox = h('div');
        elemBox = h('div');
        compBox = h('div');
        domBox = h('div');
        opsBox = h('div');
        inspBox = h('div');
        elemSel = h('select', { title: L('Which component\'s output to show', 'Kis component ka output dekhna hai') });
        elemSel.addEventListener('change', () => {
          elemPair = elemSel.value === '' ? null : Number(elemSel.value);
          ctx.redraw();
        });
        t = tabs(
          [
            {
              id: 'trees',
              label: '🌳 Fiber trees',
              render: () =>
                h(
                  'div',
                  { class: 'col gap-8' },
                  h('div', { class: 'small muted' }, rich(L('Left: **current** (what is on screen). Right: **workInProgress** (what the render phase is building). Hover a row → its `alternate` in the other tree is highlighted + the `.return` pointer. Click → Inspector.', 'Left: **current** (screen pe jo hai). Right: **workInProgress** (jo render phase bana raha hai). Row pe hover → uska `alternate` dusre tree mein highlight + `.return` pointer. Click → Inspector.'))),
                  treesBox,
                  treeLegend()
                ),
            },
            { id: 'elements', label: '📦 Elements (JSX → objects)', render: () => h('div', { class: 'col gap-8' }, h('div', { class: 'rx-select-row' }, h('span', { class: 'small muted' }, 'Component:'), elemSel), elemBox, h('div', { class: 'rx-sub' }, L('Compiled JS (your JSX → createElement)', 'Compiled JS (tumhara JSX → createElement)')), compBox) },
            { id: 'dom', label: '🧱 DOM & mutations', render: () => h('div', { class: 'col gap-8' }, h('div', { class: 'rx-sub' }, L('DOM operations of this commit', 'Is commit ke DOM operations')), opsBox, h('div', { class: 'rx-sub' }, L('DOM — at this step (changed nodes flash)', 'DOM — is step pe (badle nodes flash)')), domBox) },
            { id: 'inspect', label: '🔍 Inspector', render: () => inspBox },
          ],
          { onChange: () => ctx.redraw() }
        );
        t.root.classList.add('rx-tabs');
        const pnl = panel({ title: 'React internals', kind: 'react', help: bi('All of this comes from an **instrumented mini-React** that follows React 18\'s real functions (beginWork, completeWork, reconcileChildFibers, commitRoot…).', 'Ye sab ek **instrumented mini-React** se aata hai jo React 18 ke asli functions (beginWork, completeWork, reconcileChildFibers, commitRoot…) follow karta hai.') });
        pnl.body.append(t.root);
        return { root: pnl.root };
      },
      onStep(st, ctx) {
        if (pendingElemIdx != null) {
          elemPair = componentFibers(st)[pendingElemIdx]?.f.pair ?? null;
          pendingElemIdx = null;
        }
        const draw = () => {
          switch (t.current) {
            case 'trees': {
              const opts = {
                selectedPair: ctx.sel.pair,
                hoverPair,
                onSelect: (pair) => {
                  ctx.sel.pair = pair;
                  ctx.redraw();
                },
                onHover: (pair) => {
                  if (pair === hoverPair) return;
                  hoverPair = pair;
                  drawTrees();
                },
              };
              const drawTrees = () =>
                treesBox.replaceChildren(
                  h(
                    'div',
                    { class: 'rx-split rx-split--trees' },
                    h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'current ', h('b', null, L('(on screen)', '(screen pe)'))), fiberTreeView(st, 'current', { ...opts, hoverPair })),
                    h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'workInProgress ', h('b', null, st.trees?.wipRoot ? L('(being built)', '(ban raha hai)') : '—')), fiberTreeView(st, 'wip', { ...opts, hoverPair }))
                  )
                );
              drawTrees();
              const sf = ctx.fiberByPair(st, ctx.sel.pair);
              if (sf)
                treesBox.append(
                  h(
                    'div',
                    { class: 'rx-selstrip' },
                    h('b', null, sf.tag === 5 ? `<${sf.name}>` : sf.name),
                    h('span', { class: 'faint' }, `${sf.tagName} #${sf.id}${sf.alt ? ` ↔ alternate #${sf.alt}` : ''}`),
                    sf.flagNames.length ? h('span', null, `flags: ${sf.flagNames.join(' | ')}`) : null,
                    sf.props ? h('span', { class: 'muted' }, `props: ${sf.props.slice(0, 80)}`) : null,
                    h('button', { class: 'btn btn--sm', type: 'button', onClick: () => t.open('inspect') }, '🔍 details')
                  )
                );
              break;
            }
            case 'elements': {
              const comps = componentFibers(st);
              const keep = elemPair == null ? '' : String(elemPair);
              elemSel.replaceChildren(h('option', { value: '' }, 'latest rendered component'), ...comps.map(({ f, depth }) => h('option', { value: f.pair }, `${'  '.repeat(depth)}${f.name}`)));
              elemSel.value = keep;
              elemBox.replaceChildren(elementsView(ctx, st, elemPair));
              if (!compBox.firstChild) compBox.replaceChildren(compiledView(ctx));
              break;
            }
            case 'dom':
              opsBox.replaceChildren(mutationsView(ctx, st));
              domBox.replaceChildren(domView(ctx, st));
              break;
            case 'inspect':
              inspBox.replaceChildren(inspectorView(ctx, st));
              break;
          }
        };
        draw();
      },
      onRun() {
        compBox?.replaceChildren();
      },
      contextExtra(ctx) {
        const st = ctx.step;
        if (!st || !ctx.lab) return '';
        const c = ctx.lab.tracer.commits.slice(0, st.commitsLen).at(-1);
        return c ? `Last commit #${c.index}: DOM ops = ${JSON.stringify(c.opCounts || {})}` : '';
      },
    });
    return { unmount: shell.unmount, getContext: shell.getContext, getState: shell.getState };
  },
};
