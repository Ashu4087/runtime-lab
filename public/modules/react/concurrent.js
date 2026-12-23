// Module 4 — Concurrent & Scheduler: Scheduler task queue, 5ms time slices vs frames & input events,
// sync vs transition rendering, interruption + restart, isPending, useDeferredValue, Suspense, lanes.
import { h, panel, rich, tabs, select } from '../../shared/ui.js';
import { L, bi } from '../../shared/i18n.js';
import { createShell } from './ui/shell.js';
import { fiberTreeView, treeLegend } from './ui/fibertree.js';
import { inspectorView, timelineView, schedulerView, lanesView } from './ui/views.js';

const THEORY = bi(
  `
<h4>1. The problem: JS is single-threaded</h4>
<p>If one render takes 50ms, the browser can neither handle input nor paint during that time (16.7ms frame budget).
Typing "stutters". React 18's <b>concurrent rendering</b> splits rendering into small chunks and lets the browser
breathe in between.</p>

<h4>2. Scheduler: priority queue + 5ms time slices</h4>
<pre>
scheduleCallback(priority, cb)       // ImmediatePriority / UserBlocking(250ms) / Normal(5000ms) / Low / Idle
   task = { callback, expirationTime = now + timeout }  → taskQueue (min-heap by expirationTime)
   MessageChannel.postMessage()      ← a new macrotask (without the 4ms clamp of setTimeout(0))

performWorkUntilDeadline():          // one macrotask
   while (task && !shouldYield())    // shouldYield = have 5ms passed? or is a paint needed?
       task.callback()  → returned a continuation? then continue in the next message
</pre>

<h4>3. Lanes: the priority of every update (31-bit bitmask)</h4>
<pre>
click / keydown / input   → SyncLane          (discrete event)   → in a microtask, NOT time-sliced
mousemove / scroll        → InputContinuousLane
setTimeout / fetch / init → DefaultLane        → Scheduler task, but "blocking" (all in one go)
startTransition(...)      → TransitionLane1..16 → time-sliced + interruptible ✂️
Suspense retry            → RetryLane
</pre>
<p><code>getNextLanes</code> always picks the most urgent pending lanes. If a transition render is running and a SyncLane update arrives →
<code>ensureRootIsScheduled</code> cancels the old task → sync render → afterwards the transition <b>restarts from scratch</b>
(<code>prepareFreshStack</code>, the old WIP tree is thrown away). DefaultLane does not interrupt a transition.</p>

<h4>4. useTransition / useDeferredValue</h4>
<ul>
<li><code>startTransition(() =&gt; setQuery(q))</code>: the input's <code>setText</code> is SyncLane (immediate), the list update is TransitionLane (background).
<code>isPending</code> = <code>true</code> in the urgent render, <code>false</code> when the transition commits — both updates sit in the same hook queue on different lanes.</li>
<li><code>useDeferredValue(value)</code>: returns the <b>old value</b> in the urgent render and schedules a TransitionLane render
that receives the new value.</li>
<li>The slow child must be wrapped in <code>memo</code> — otherwise the urgent render renders it again too.</li>
</ul>

<h4>5. Suspense</h4>
<pre>
a component reads data → not ready → throw promise
  → throwException: ShouldCapture on the nearest &lt;Suspense&gt;, ping/retry listener on the promise
  → unwind → Suspense beginWork again (DidCapture) → render the fallback → commit
promise resolves → retry (RetryLane) → render the primary content → delete the fallback
</pre>
<p>Inside a transition, React does <b>not replace</b> already-visible content with a fallback — it leaves the render suspended
(old UI + <code>isPending</code>) until the data arrives.</p>

<h4>The lab's virtual time (important)</h4>
<p>Time here is <b>virtual</b>: <code>slow(ms)</code> does not burn CPU, it only moves the virtual clock forward (each component ≈0.08ms extra).
This keeps the trace deterministic and the tab never freezes. Scripted typing (⌨ buttons) queues events at exact virtual times —
so "the event arrived but the main thread was busy" (input delay, red in the timeline) is clearly visible. <i>Simplified:</i> paint is assumed
to happen right after React's <code>requestPaint()</code> (a real browser paints at the next ~16.7ms vsync); Offscreen pre-rendering, the 300ms fallback
throttling and hydration lanes are not modelled.</p>
`,
  `
<h4>1. Problem: JS single-threaded hai</h4>
<p>Agar ek render 50ms leta hai to us dauraan browser na input handle kar sakta hai na paint (16.7ms frame budget).
Typing "atak" jaati hai. React 18 ka <b>concurrent rendering</b> render ko chhote tukdon mein todta hai aur beech mein
browser ko saans lene deta hai.</p>

<h4>2. Scheduler: priority queue + 5ms time slices</h4>
<pre>
scheduleCallback(priority, cb)       // ImmediatePriority / UserBlocking(250ms) / Normal(5000ms) / Low / Idle
   task = { callback, expirationTime = now + timeout }  → taskQueue (min-heap by expirationTime)
   MessageChannel.postMessage()      ← naya macrotask (setTimeout(0) ke 4ms clamp ke bina)

performWorkUntilDeadline():          // ek macrotask
   while (task && !shouldYield())    // shouldYield = 5ms ho gaye? ya paint chahiye?
       task.callback()  → continuation return kiya? to agle message mein continue
</pre>

<h4>3. Lanes: har update ki priority (31-bit bitmask)</h4>
<pre>
click / keydown / input   → SyncLane          (discrete event)   → microtask mein, NOT time-sliced
mousemove / scroll        → InputContinuousLane
setTimeout / fetch / init → DefaultLane        → Scheduler task, lekin "blocking" (ek baar mein poora)
startTransition(...)      → TransitionLane1..16 → time-sliced + interruptible ✂️
Suspense retry            → RetryLane
</pre>
<p><code>getNextLanes</code> hamesha sabse urgent pending lanes chunta hai. Transition render chal raha ho aur SyncLane update aaye →
<code>ensureRootIsScheduled</code> purana task cancel karta hai → sync render → baad mein transition <b>scratch se restart</b>
(<code>prepareFreshStack</code>, purana WIP tree phenk diya). DefaultLane transition ko interrupt nahi karta.</p>

<h4>4. useTransition / useDeferredValue</h4>
<ul>
<li><code>startTransition(() =&gt; setQuery(q))</code>: input ka <code>setText</code> SyncLane (turant), list ka update TransitionLane (background).
<code>isPending</code> = urgent render mein <code>true</code>, transition commit pe <code>false</code> — dono updates ek hi hook queue mein alag lanes pe.</li>
<li><code>useDeferredValue(value)</code>: urgent render mein <b>purani value</b> return karta hai aur ek TransitionLane render schedule karta hai
jisme nayi value aati hai.</li>
<li>Slow child ko <code>memo</code> karna zaroori hai — warna urgent render bhi use dobara render karega.</li>
</ul>

<h4>5. Suspense</h4>
<pre>
component data padhta hai → ready nahi → throw promise
  → throwException: nearest &lt;Suspense&gt; pe ShouldCapture, promise pe ping/retry listener
  → unwind → Suspense dobara beginWork (DidCapture) → fallback render → commit
promise resolve → retry (RetryLane) → primary content render → fallback delete
</pre>
<p>Transition ke andar, already-visible content ko React fallback se <b>replace nahi karta</b> — render ko suspended chhod deta hai
(purana UI + <code>isPending</code>) jab tak data na aa jaaye.</p>

<h4>Lab ka virtual time (important)</h4>
<p>Yahan time <b>virtual</b> hai: <code>slow(ms)</code> CPU nahi jalata, bas virtual clock aage badhata hai (har component ≈0.08ms extra).
Isse trace deterministic hai aur tab freeze nahi hota. Scripted typing (⌨ buttons) events ko exact virtual times pe queue karta hai —
isse "event aaya lekin main thread busy tha" (input delay, timeline mein laal) saaf dikhta hai. <i>Simplified:</i> paint React ke
<code>requestPaint()</code> ke turant baad maana gaya hai (asli browser ~16.7ms vsync pe); Offscreen pre-rendering, 300ms fallback
throttling aur hydration lanes nahi hain.</p>
`
);

// Shared slow list used by the first three presets (en / hi differ only in comments, same line count).
const SLOW_LIST = bi(
  `function SlowItem({ text, i }) {
  slow(1.2);                       // each item ≈1.2ms (virtual) — 40 items ≈ 50ms
  return <li>{text || '…'} #{i}</li>;
}

// memo is required: the urgent render (only the input changed) must skip the list
const SlowList = memo(function SlowList({ text }) {
  const items = [];
  for (let i = 0; i < 40; i++) items.push(<SlowItem key={i} text={text} i={i} />);
  return <ul className="list">{items}</ul>;
});`,
  `function SlowItem({ text, i }) {
  slow(1.2);                       // har item ≈1.2ms (virtual) — 40 items ≈ 50ms
  return <li>{text || '…'} #{i}</li>;
}

// memo zaroori: urgent render (sirf input badla) mein list skip ho
const SlowList = memo(function SlowList({ text }) {
  const items = [];
  for (let i = 0; i < 40; i++) items.push(<SlowItem key={i} text={text} i={i} />);
  return <ul className="list">{items}</ul>;
});`
);

// Preset code: en and hi versions have the SAME number of lines and the same JSX structure
// (only comments / visible text differ) so a language switch keeps steps and live clicks aligned.
const P = {
  sync: bi(
    `// ❌ SYNC: on every keystroke 40 slow items (~50ms) render IN ONE GO.
// "⌨ Type" types 'react' with 40ms gaps — red in the timeline = input delay
// (the event arrived, but the main thread was busy rendering).
${SLOW_LIST.en}

function App() {
  const [text, setText] = useState('');
  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type…" />
      <SlowList text={text} />
    </div>
  );
}`,
    `// ❌ SYNC: har keystroke pe 40 slow items (~50ms) EK SAATH render.
// "⌨ Type" se 'react' 40ms gaps pe type hota hai — timeline mein laal = input delay
// (event aaya, lekin main thread render mein busy tha).
${SLOW_LIST.hi}

function App() {
  const [text, setText] = useState('');
  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type…" />
      <SlowList text={text} />
    </div>
  );
}`
  ),
  transition: bi(
    `// ✅ useTransition: the input updates immediately on SyncLane, the list time-sliced on TransitionLane.
// As soon as a new keystroke arrives, the running list render is INTERRUPTED + restarted.
${SLOW_LIST.en}

function App() {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [isPending, startTransition] = useTransition();
  return (
    <div>
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value);                         // urgent
          startTransition(() => setQuery(e.target.value)); // non-urgent
        }}
        placeholder="type…"
      />
      <p style={{ opacity: isPending ? 0.5 : 1 }}>{isPending ? '⏳ updating list…' : '✓ up to date'}</p>
      <SlowList text={query} />
    </div>
  );
}`,
    `// ✅ useTransition: input SyncLane pe turant, list TransitionLane pe time-sliced.
// Naya keystroke aate hi chal raha list render INTERRUPT + restart.
${SLOW_LIST.hi}

function App() {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [isPending, startTransition] = useTransition();
  return (
    <div>
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value);                         // urgent
          startTransition(() => setQuery(e.target.value)); // non-urgent
        }}
        placeholder="type…"
      />
      <p style={{ opacity: isPending ? 0.5 : 1 }}>{isPending ? '⏳ updating list…' : '✓ up to date'}</p>
      <SlowList text={query} />
    </div>
  );
}`
  ),
  deferred: bi(
    `// ✅ useDeferredValue: the urgent render uses the old value,
// then a background render with the new value on TransitionLane.
${SLOW_LIST.en}

function App() {
  const [text, setText] = useState('');
  const deferredText = useDeferredValue(text);
  const stale = text !== deferredText;
  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type…" />
      <p>{stale ? '⏳ the list still shows the old value: "' + deferredText + '"' : '✓ fresh'}</p>
      <div style={{ opacity: stale ? 0.5 : 1 }}>
        <SlowList text={deferredText} />
      </div>
    </div>
  );
}`,
    `// ✅ useDeferredValue: urgent render purani value use karta hai,
// phir TransitionLane pe nayi value ke saath background render.
${SLOW_LIST.hi}

function App() {
  const [text, setText] = useState('');
  const deferredText = useDeferredValue(text);
  const stale = text !== deferredText;
  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type…" />
      <p>{stale ? '⏳ list purani value dikha rahi hai: "' + deferredText + '"' : '✓ fresh'}</p>
      <div style={{ opacity: stale ? 0.5 : 1 }}>
        <SlowList text={deferredText} />
      </div>
    </div>
  );
}`
  ),
  interrupt: bi(
    `// INTERRUPTION anatomy: a transition render (60 items) is running,
// a click (SyncLane) arrives in the middle → the transition is thrown away,
// the click's render commits, then the transition restarts from SCRATCH.
// Press the "▶ Start + click" action, then step through (yield → event → render thrown away).
function Item({ i, tab }) { slow(1); return <li>{tab} item {i}</li>; }
const Tab = memo(function Tab({ tab }) {
  const items = [];
  for (let i = 0; i < 60; i++) items.push(<Item key={i} i={i} tab={tab} />);
  return <ul>{items}</ul>;
});

function App() {
  const [tab, setTab] = useState('home');
  const [clicks, setClicks] = useState(0);
  return (
    <div>
      <button onClick={() => startTransition(() => setTab(tab === 'home' ? 'posts' : 'home'))}>
        switch tab (transition)
      </button>
      <button onClick={() => setClicks(clicks + 1)}>urgent click ({clicks})</button>
      <Tab tab={tab} />
    </div>
  );
}`,
    `// INTERRUPTION anatomy: ek transition render (60 items) chal raha hai,
// beech mein ek click (SyncLane) aata hai → transition phenka jaata hai,
// click ka render commit, phir transition SCRATCH se restart.
// "▶ Start + click" action dabao, phir step karo (yield → event → "phenk diya").
function Item({ i, tab }) { slow(1); return <li>{tab} item {i}</li>; }
const Tab = memo(function Tab({ tab }) {
  const items = [];
  for (let i = 0; i < 60; i++) items.push(<Item key={i} i={i} tab={tab} />);
  return <ul>{items}</ul>;
});

function App() {
  const [tab, setTab] = useState('home');
  const [clicks, setClicks] = useState(0);
  return (
    <div>
      <button onClick={() => startTransition(() => setTab(tab === 'home' ? 'posts' : 'home'))}>
        switch tab (transition)
      </button>
      <button onClick={() => setClicks(clicks + 1)}>urgent click ({clicks})</button>
      <Tab tab={tab} />
    </div>
  );
}`
  ),
  suspense: bi(
    `// SUSPENSE: data not ready → THROW a promise → the nearest <Suspense> shows its fallback.
// Promise resolves → retry (RetryLane) → the real content.
const cache = new Map();
function fetchUser(id) {
  if (!cache.has(id)) {
    const entry = { status: 'pending' };
    entry.promise = fakeFetch({ id, name: ['Ada', 'Linus', 'Grace', 'Alan'][id % 4] }, 600)
      .then((v) => { entry.status = 'done'; entry.value = v; });
    cache.set(id, entry);
  }
  const e = cache.get(id);
  if (e.status === 'pending') throw e.promise;    // ← "not ready yet" signal
  return e.value;
}

function User({ id }) {
  const user = fetchUser(id);
  return <p>👤 {user.name} (#{user.id})</p>;
}

function App() {
  const [id, setId] = useState(1);
  return (
    <div>
      <button onClick={() => setId(id + 1)}>Next user (urgent → fallback)</button>
      <Suspense fallback={<p>⏳ loading user…</p>}>
        <User id={id} />
      </Suspense>
    </div>
  );
}`,
    `// SUSPENSE: data ready nahi → promise THROW → nearest <Suspense> fallback dikhata hai.
// Promise resolve → retry (RetryLane) → asli content.
const cache = new Map();
function fetchUser(id) {
  if (!cache.has(id)) {
    const entry = { status: 'pending' };
    entry.promise = fakeFetch({ id, name: ['Ada', 'Linus', 'Grace', 'Alan'][id % 4] }, 600)
      .then((v) => { entry.status = 'done'; entry.value = v; });
    cache.set(id, entry);
  }
  const e = cache.get(id);
  if (e.status === 'pending') throw e.promise;    // ← "abhi ready nahi" signal
  return e.value;
}

function User({ id }) {
  const user = fetchUser(id);
  return <p>👤 {user.name} (#{user.id})</p>;
}

function App() {
  const [id, setId] = useState(1);
  return (
    <div>
      <button onClick={() => setId(id + 1)}>Next user (urgent → fallback)</button>
      <Suspense fallback={<p>⏳ loading user…</p>}>
        <User id={id} />
      </Suspense>
    </div>
  );
}`
  ),
  suspenseTransition: bi(
    `// SUSPENSE + TRANSITION: already-visible content is NOT replaced by the fallback.
// The old user stays visible + isPending, until the new data arrives.
// (React 19 style: use(promise))
const cache = new Map();
function userPromise(id) {
  if (!cache.has(id)) cache.set(id, fakeFetch({ id, name: ['Ada', 'Linus', 'Grace', 'Alan'][id % 4] }, 600));
  return cache.get(id);
}

function User({ id }) {
  const user = use(userPromise(id));   // pending → suspend
  return <p>👤 {user.name} (#{user.id})</p>;
}

function App() {
  const [id, setId] = useState(1);
  const [isPending, startTransition] = useTransition();
  return (
    <div>
      <button onClick={() => startTransition(() => setId(id + 1))}>
        Next user (transition) {isPending ? '⏳' : ''}
      </button>
      <div style={{ opacity: isPending ? 0.5 : 1 }}>
        <Suspense fallback={<p>⏳ loading user…</p>}>
          <User id={id} />
        </Suspense>
      </div>
    </div>
  );
}`,
    `// SUSPENSE + TRANSITION: already-visible content ko fallback se replace NAHI kiya jaata.
// Purana user dikhta rehta hai + isPending, jab tak naya data na aa jaaye.
// (React 19 style: use(promise))
const cache = new Map();
function userPromise(id) {
  if (!cache.has(id)) cache.set(id, fakeFetch({ id, name: ['Ada', 'Linus', 'Grace', 'Alan'][id % 4] }, 600));
  return cache.get(id);
}

function User({ id }) {
  const user = use(userPromise(id));   // pending → suspend
  return <p>👤 {user.name} (#{user.id})</p>;
}

function App() {
  const [id, setId] = useState(1);
  const [isPending, startTransition] = useTransition();
  return (
    <div>
      <button onClick={() => startTransition(() => setId(id + 1))}>
        Next user (transition) {isPending ? '⏳' : ''}
      </button>
      <div style={{ opacity: isPending ? 0.5 : 1 }}>
        <Suspense fallback={<p>⏳ loading user…</p>}>
          <User id={id} />
        </Suspense>
      </div>
    </div>
  );
}`
  ),
  lanes: bi(
    `// LANES & PRIORITY: 3 updates in one click, 3 different lanes.
// Watch the order: SyncLane (a) first → then DefaultLane (b, timer) → then TransitionLane (c).
// In the "Lanes" tab, watch the bits of root.pendingLanes turn on and off.
function App() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  const [c, setC] = useState(0);
  console.log('render a/b/c =', a, b, c);
  return (
    <div>
      <button onClick={() => {
        setA(a + 1);                              // click → SyncLane
        setTimeout(() => setB(b + 1), 0);         // timer → DefaultLane
        startTransition(() => setC(c + 1));       // → TransitionLane
      }}>Fire 3 updates</button>
      <p>a={a} (sync) · b={b} (default) · c={c} (transition)</p>
    </div>
  );
}`,
    `// LANES & PRIORITY: ek click mein 3 updates, 3 alag lanes.
// Order dekho: SyncLane (a) pehle → phir DefaultLane (b, timer) → phir TransitionLane (c).
// "Lanes" tab mein root.pendingLanes ke bits on/off hote dekho.
function App() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  const [c, setC] = useState(0);
  console.log('render a/b/c =', a, b, c);
  return (
    <div>
      <button onClick={() => {
        setA(a + 1);                              // click → SyncLane
        setTimeout(() => setB(b + 1), 0);         // timer → DefaultLane
        startTransition(() => setC(c + 1));       // → TransitionLane
      }}>Fire 3 updates</button>
      <p>a={a} (sync) · b={b} (default) · c={c} (transition)</p>
    </div>
  );
}`
  ),
  lazy: bi(
    `// React.lazy = Suspense for code: suspends until the component's "module" has loaded.
const Chart = lazy(() => fakeFetch({ default: function Chart() { return <p>📊 heavy chart loaded!</p>; } }, 800));

function App() {
  const [show, setShow] = useState(false);
  return (
    <div>
      <button onClick={() => startTransition(() => setShow(true))}>Show chart</button>
      {show && (
        <Suspense fallback={<p>⏳ loading chart code…</p>}>
          <Chart />
        </Suspense>
      )}
    </div>
  );
}`,
    `// React.lazy = Suspense for code: component ka "module" load hone tak suspend.
const Chart = lazy(() => fakeFetch({ default: function Chart() { return <p>📊 heavy chart loaded!</p>; } }, 800));

function App() {
  const [show, setShow] = useState(false);
  return (
    <div>
      <button onClick={() => startTransition(() => setShow(true))}>Show chart</button>
      {show && (
        <Suspense fallback={<p>⏳ loading chart code…</p>}>
          <Chart />
        </Suspense>
      )}
    </div>
  );
}`
  ),
};

const TYPE = [{ type: 'type', text: 'react', target: 'input', every: 40 }];
const PRESETS = [
  { id: 'sync', title: '1 · Sync render blocks typing ❌', code: P.sync, level: 1, autoScript: true, script: TYPE, desc: bi('5 keystrokes (40ms gaps) — each one triggers a ~50ms blocking render. Look at the red **input delay** in the timeline and the stats.', '5 keystrokes (40ms gaps) — har ek pe ~50ms blocking render. Timeline mein laal **input delay** aur stats dekho.'), actions: [{ label: '⌨ Type "react" (40ms gaps)', script: TYPE }] },
  { id: 'transition', title: '2 · useTransition keeps input responsive ✅', code: P.transition, level: 1, autoScript: true, script: TYPE, desc: bi('The input updates immediately (SyncLane); the list renders in 5ms slices, with an **interrupt + restart** on every new keystroke.', 'Input turant (SyncLane); list render 5ms slices mein, har naye keystroke pe **interrupt + restart**.'), actions: [{ label: '⌨ Type "react" (40ms gaps)', script: TYPE }] },
  { id: 'deferred', title: '3 · useDeferredValue ✅', code: P.deferred, level: 1, autoScript: true, script: TYPE, desc: bi('The urgent render uses the old value, a background TransitionLane render uses the new value.', 'Urgent render purani value ke saath, background TransitionLane render nayi value ke saath.'), actions: [{ label: '⌨ Type "react" (40ms gaps)', script: TYPE }] },
  { id: 'interrupt', title: '4 · Interruption anatomy', code: P.interrupt, level: 1, desc: bi('An urgent click in the middle of a transition render (60ms) → the transition is **thrown away** and restarted.', 'Transition render (60ms) ke beech ek urgent click → transition **phenka** aur restart.'), actions: [{ label: '▶ Start transition + click at 20ms', script: [{ type: 'click', target: { selector: 'button', index: 0 } }, { type: 'click', target: { selector: 'button', index: 1 }, at: 20 }] }, { label: '🖱 switch tab only', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }] },
  { id: 'suspense', title: '5 · Suspense: throw promise → fallback → retry', code: P.suspense, level: 1, desc: bi('Suspends on mount → fallback commit → retry after 600ms. "Next user" (urgent) hides the visible content behind the fallback.', 'Mount pe suspend → fallback commit → 600ms baad retry. "Next user" (urgent) visible content ko fallback se hide karta hai.'), actions: [{ label: '🖱 Next user', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'suspense-transition', title: '6 · Suspense + transition: no fallback flash', code: P.suspenseTransition, level: 1, desc: bi('Suspending inside a transition → React does not commit at all; the old user + `isPending` stay visible.', 'Transition mein suspend → React commit hi nahi karta; purana user + `isPending` dikhta hai.'), actions: [{ label: '🖱 Next user (transition)', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'lanes', title: '7 · Lanes: Sync vs Default vs Transition', code: P.lanes, level: 1, desc: bi('One click → 3 lanes → 3 separate renders, in priority order.', 'Ek click → 3 lanes → 3 alag renders, priority order mein.'), actions: [{ label: '🖱 Fire 3 updates', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'lazy', title: '8 · React.lazy (code splitting)', code: P.lazy, level: 1, desc: bi("Suspends until the lazy component's module has loaded.", 'Lazy component ka module load hone tak suspend.'), actions: [{ label: '🖱 Show chart', script: [{ type: 'click', target: 'button' }] }] },
];

const PREVIEW_CSS = `.list { columns: 4; font-size: 12px; } .list li { margin: 0; }`;
const ZOOMS = [1.5, 3, 4, 8, 16];

export default {
  async mount(el, mctx) {
    let t;
    let zoom = 4;
    let zoomSel;
    let tlBox;
    let statsBox;
    let schedBox;
    let lanesBox;
    let treeBox;
    let inspBox;

    const shell = createShell(el, {
      id: 'concurrent',
      title: 'Concurrent & Scheduler',
      tagline: bi(
        "The Scheduler's **priority queue**, **5ms time slices**, a timeline of frames & input events, interruptible rendering with `useTransition`/`useDeferredValue`, **Suspense**, and **lanes**.",
        'Scheduler ki **priority queue**, **5ms time slices**, frames & input events ki timeline, `useTransition`/`useDeferredValue` se interruptible rendering, **Suspense**, aur **lanes**.'
      ),
      theory: THEORY,
      presets: PRESETS,
      defaultLevel: 1,
      previewCss: PREVIEW_CSS,
      restore: mctx?.restore,
      saveState: () => ({ tab: t?.current, zoom }),
      loadState: (s) => {
        if (ZOOMS.includes(Number(s?.zoom))) {
          zoom = Number(s.zoom);
          if (zoomSel) zoomSel.value = String(zoom);
        }
        if (s?.tab) t.open(s.tab);
      },
      buildPanels(ctx) {
        tlBox = h('div');
        statsBox = h('div', { class: 'rx-stats' });
        schedBox = h('div');
        lanesBox = h('div');
        treeBox = h('div');
        inspBox = h('div');
        zoomSel = select(
          ZOOMS.map((z) => ({ value: z, label: `zoom ${z} px/ms` })),
          zoom,
          (v) => {
            zoom = Number(v);
            ctx.redraw();
          }
        );
        t = tabs(
          [
            {
              id: 'timeline',
              label: '📈 Timeline',
              render: () =>
                h(
                  'div',
                  { class: 'col gap-8' },
                  h(
                    'div',
                    { class: 'rx-tl-tools' },
                    zoomSel,
                    h('span', null, rich(L('▼ input event arrived · line = **input delay** (red > 1 frame) · dashed = 16.7ms frames · yellow line = now', '▼ input event aaya · line = **input delay** (laal > 1 frame) · dashed = 16.7ms frames · peeli line = abhi')))
                  ),
                  tlBox,
                  statsBox
                ),
            },
            { id: 'sched', label: '🗂 Scheduler', render: () => schedBox },
            { id: 'lanes', label: '🎛 Lanes', render: () => lanesBox },
            { id: 'tree', label: '🌳 Fibers', render: () => h('div', { class: 'col gap-8' }, treeBox, treeLegend()) },
            { id: 'inspect', label: '🔍 Inspect', render: () => inspBox },
          ],
          { onChange: () => ctx.redraw() }
        );
        t.root.classList.add('rx-tabs');
        const pnl = panel({
          title: 'Main thread & Scheduler',
          kind: 'react',
          help: bi(
            "The timeline runs on virtual time: the **Main thread** row = browser macrotasks (events, the Scheduler's MessageChannel messages, timers). The **React work** row = render time slices (react) and commits. The **Paint** row = browser paint.",
            'Timeline virtual time pe hai: **Main thread** row = browser macrotasks (events, Scheduler ke MessageChannel messages, timers). **React work** row = render time slices (react) aur commits. **Paint** row = browser paint.'
          ),
        });
        pnl.body.append(t.root);
        return { root: pnl.root };
      },
      onStep(st, ctx) {
        switch (t.current) {
          case 'timeline':
            tlBox.replaceChildren(timelineView(ctx, st, { pxPerMs: zoom }));
            statsBox.replaceChildren(...stats(ctx, st));
            break;
          case 'sched':
            schedBox.replaceChildren(schedulerView(ctx, st));
            break;
          case 'lanes':
            lanesBox.replaceChildren(lanesView(st));
            break;
          case 'tree':
            treeBox.replaceChildren(
              h(
                'div',
                { class: 'rx-split rx-split--trees' },
                h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'current'), fiberTreeView(st, 'current', { selectedPair: ctx.sel.pair, onSelect: (p) => ctx.select(p), maxKids: 6 })),
                h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'workInProgress'), fiberTreeView(st, 'wip', { selectedPair: ctx.sel.pair, onSelect: (p) => ctx.select(p), maxKids: 6 }))
              )
            );
            break;
          case 'inspect':
            inspBox.replaceChildren(inspectorView(ctx, st));
            break;
        }
      },
      contextExtra(ctx) {
        const st = ctx.step;
        if (!st || !ctx.lab) return '';
        const s = statValues(ctx, st);
        return `Stats so far: max input delay ${s.maxDelay.toFixed(1)}ms, avg ${s.avgDelay.toFixed(1)}ms, ${s.slices} time slices, ${s.discarded} render(s) thrown away, ${s.commits} commits.`;
      },
    });
    return { unmount: shell.unmount, getContext: shell.getContext, getState: shell.getState };
  },
};

function statValues(ctx, st) {
  const tr = ctx.lab.tracer;
  const tl = ctx.lab.vm.timeline.slice(0, st.timelineLen);
  const delays = tl.filter((x) => x.kind === 'task' && x.inputAt !== undefined).map((x) => x.start - x.inputAt);
  const passes = tr.passes.filter((p) => p.step <= ctx.player.index);
  return {
    maxDelay: delays.length ? Math.max(...delays) : 0,
    avgDelay: delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : 0,
    inputs: delays.length,
    slices: tl.filter((x) => x.kind === 'slice' && !x.sync).length,
    discarded: passes.filter((p) => p.discarded).length,
    passes: passes.length,
    commits: st.commitsLen,
    paints: tl.filter((x) => x.kind === 'paint').length,
  };
}
function stats(ctx, st) {
  if (!ctx.lab) return [];
  const s = statValues(ctx, st);
  const stat = (label, value, cls) => h('div', { class: `rx-stat ${cls || ''}` }, h('b', null, value), label);
  return [
    stat('max input delay', `${s.maxDelay.toFixed(1)}ms`, s.inputs ? (s.maxDelay > 16.7 ? 'is-bad' : 'is-good') : ''),
    stat('avg input delay', `${s.avgDelay.toFixed(1)}ms`, s.inputs ? (s.avgDelay > 16.7 ? 'is-bad' : 'is-good') : ''),
    stat('time slices', String(s.slices)),
    stat('renders started', String(s.passes)),
    stat('renders thrown away', String(s.discarded), s.discarded ? 'is-bad' : ''),
    stat('commits', String(s.commits)),
    stat('paints', String(s.paints)),
  ];
}
