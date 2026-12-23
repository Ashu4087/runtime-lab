// Module 2 — Hooks Internals: hooks linked list (fiber.memoizedState), update queues (circular, lanes),
// batching, state snapshots per render, effect timing, deps (Object.is), stale closures, refs, rules of hooks.
import { h, panel, rich, tabs, jsonTree } from '../../shared/ui.js';
import { L, bi } from '../../shared/i18n.js';
import { createShell } from './ui/shell.js';
import { fiberTreeView, treeLegend, fiberKind } from './ui/fibertree.js';
import { inspectorView, hooksList, effectsFlowView, renderSnapshotsView, componentFibers } from './ui/views.js';

const THEORY_EN = `
<h4>1. Hooks are identified by their ORDER, not by a "name"</h4>
<p>A function component's fiber keeps its hooks in <code>fiber.memoizedState</code> as a <b>linked list</b>.
Every hook call reads the next node of that list:</p>
<pre>
fiber.memoizedState ──▶ [ #1 useState  ] ──next──▶ [ #2 useEffect ] ──next──▶ [ #3 useRef ] ──▶ null
                          memoizedState: 3           memoizedState: effect{…}    memoizedState: {current}
                          queue: { pending ⟲ }
</pre>
<p>On mount, <code>mountWorkInProgressHook()</code> appends new nodes; on update, <code>updateWorkInProgressHook()</code> walks forward
<b>cloning the current fiber's list</b> — without looking at any names. That is why hooks never go inside an <code>if</code>, a loop or after an
early return: if the order changes, hook #2 gets hook #3's state ("Rules of Hooks").</p>

<h4>2. <code>setState</code> doesn't change state immediately — it adds an update to a queue</h4>
<pre>
setCount(c => c + 1)
  → dispatchSetState(fiber, queue, action)
      lane   = requestUpdateLane()        // click → SyncLane, setTimeout → DefaultLane, startTransition → TransitionLane
      update = { lane, action, next }      // queue.pending is a CIRCULAR list (pending = last, last.next = first)
      markUpdateLaneFromFiberToRoot()      // fiber.lanes + childLanes of the parents
      ensureRootIsScheduled()              // schedule a render (SyncLane → microtask, others → Scheduler task)
</pre>
<p>All setState calls inside one event are batched into <b>one render</b> (React 18: also inside setTimeout/promises — automatic batching).
During the render, <code>updateReducer</code> starts from <code>baseState</code> and applies the queued updates one by one:</p>
<pre>
setCount(count + 1) ×3   (count = 0)  →  queue: [1, 1, 1]          → 0 → 1 → 1 → 1   = 1
setCount(c => c + 1) ×3               →  queue: [c+1, c+1, c+1]    → 0 → 1 → 2 → 3   = 3
</pre>
<p>An update whose lane is not part of this render's lanes (e.g. a transition) is <b>skipped</b> and stays in <code>baseQueue</code>;
the updates after it are cloned too, so that in the next render they are all applied again <b>in the same order</b> (rebasing).</p>
<p><b>Eager bailout</b>: if the fiber has no pending work and the new state equals the old one by <code>Object.is</code>, React doesn't even schedule a render.</p>

<h4>3. Every render has its own snapshot (closures!)</h4>
<p><code>count</code> is a normal <code>const</code>, fixed for that render's function call. An event handler / effect / timeout created in that
render sees <b>that same value</b> — a "stale closure". That is why <code>count</code> inside a <code>setInterval</code> can stay 0 forever.
Fix: a functional update <code>setCount(c =&gt; c + 1)</code>, correct deps, or keep the latest value in a <code>useRef</code>.</p>

<h4>4. Effect timing</h4>
<pre>
render (component call) → commit:
   mutation : DOM update  +  cleanups of old useLayoutEffects  (child → parent)
   layout   : useLayoutEffect setups + refs                   (child → parent)   ← BEFORE paint
 paint 🖌
 passive    : ALL useEffect cleanups, then ALL setups         (child → parent)
</pre>
<ul>
<li>Every item of the deps array is compared with <code>Object.is</code>. A new object/array/function is a different reference on every render → the effect runs every time.</li>
<li>No deps array → after every render. <code>[]</code> → only on mount (cleanup on unmount).</li>
<li>For a render caused by a <b>discrete event</b> like a click (SyncLane), React 18+ runs the useEffects <b>right away</b> at the end of the commit (before paint);
the effects of a render caused by setTimeout/fetch (DefaultLane) run after paint, in a separate task.</li>
</ul>

<h4>5. useRef vs useState, useMemo/useCallback</h4>
<p><code>useRef</code> = a mutable box <code>{ current }</code> that lives in the hook node — changing it does <b>not</b> schedule a render.
<code>useMemo</code>/<code>useCallback</code> keep <code>[value, deps]</code> in the hook node; same deps → the same old reference.</p>
<p><i>Simplified:</i> no StrictMode double render/effects, no <code>useSyncExternalStore</code>/<code>useImperativeHandle</code>/<code>useInsertionEffect</code>.
Lane bit values are the ones from React 18.2.</p>
`;

const THEORY_HI = `
<h4>1. Hooks "naam" se nahi, ORDER se pehchane jaate hain</h4>
<p>Function component ka fiber apne hooks ko <code>fiber.memoizedState</code> mein ek <b>linked list</b> ki tarah rakhta hai.
Har hook call list ka agla node padhta hai:</p>
<pre>
fiber.memoizedState ──▶ [ #1 useState  ] ──next──▶ [ #2 useEffect ] ──next──▶ [ #3 useRef ] ──▶ null
                          memoizedState: 3           memoizedState: effect{…}    memoizedState: {current}
                          queue: { pending ⟲ }
</pre>
<p>Mount pe <code>mountWorkInProgressHook()</code> naye nodes jodta hai; update pe <code>updateWorkInProgressHook()</code>
<b>current fiber ki list ko clone</b> karte hue aage badhta hai — bina naam dekhe. Isliye hooks ko <code>if</code>/loop/early-return ke
andar nahi rakhte: order badla to hook #2 ko hook #3 ka state mil jaayega ("Rules of Hooks").</p>

<h4>2. <code>setState</code> turant state nahi badalta — update queue mein daalta hai</h4>
<pre>
setCount(c => c + 1)
  → dispatchSetState(fiber, queue, action)
      lane   = requestUpdateLane()        // click → SyncLane, setTimeout → DefaultLane, startTransition → TransitionLane
      update = { lane, action, next }      // queue.pending ek CIRCULAR list hai (pending = last, last.next = first)
      markUpdateLaneFromFiberToRoot()      // fiber.lanes + parents ke childLanes
      ensureRootIsScheduled()              // render schedule (SyncLane → microtask, baaki → Scheduler task)
</pre>
<p>Ek event ke andar ke saare setState <b>ek render</b> mein batch hote hain (React 18: setTimeout/promise ke andar bhi — automatic batching).
Render mein <code>updateReducer</code> queue ko <code>baseState</code> se shuru karke ek-ek update lagata hai:</p>
<pre>
setCount(count + 1) ×3   (count = 0)  →  queue: [1, 1, 1]          → 0 → 1 → 1 → 1   = 1
setCount(c => c + 1) ×3               →  queue: [c+1, c+1, c+1]    → 0 → 1 → 2 → 3   = 3
</pre>
<p>Jis update ki lane is render ki lanes mein nahi (jaise transition), woh <b>skip</b> hota hai aur <code>baseQueue</code> mein rehta hai;
baad wale updates bhi clone hote hain taaki agle render mein sab <b>usi order</b> mein dobara lagein (rebasing).</p>
<p><b>Eager bailout</b>: agar fiber pe koi pending kaam nahi aur naya state <code>Object.is</code> se purane ke barabar hai, React render schedule hi nahi karta.</p>

<h4>3. Har render ka apna snapshot (closures!)</h4>
<p><code>count</code> ek normal <code>const</code> hai jo us render ke function call mein fix hai. Event handler / effect / timeout jo us render
mein bana, woh <b>wahi value</b> dekhega — "stale closure". Isliye <code>setInterval</code> ke andar <code>count</code> hamesha 0 dikh sakta hai.
Fix: functional update <code>setCount(c =&gt; c + 1)</code>, sahi deps, ya latest value <code>useRef</code> mein.</p>

<h4>4. Effects ka timing</h4>
<pre>
render (component call) → commit:
   mutation : DOM update  +  purane useLayoutEffect cleanups   (child → parent)
   layout   : useLayoutEffect setups + refs                   (child → parent)   ← paint se PEHLE
 paint 🖌
 passive    : SAARE useEffect cleanups, phir SAARE setups     (child → parent)
</pre>
<ul>
<li>Deps array ka har item <code>Object.is</code> se compare hota hai. Naya object/array/function har render pe alag reference → effect har baar chalega.</li>
<li>Deps nahi diya → har render ke baad. <code>[]</code> → sirf mount (cleanup unmount pe).</li>
<li>Click jaise <b>discrete event</b> (SyncLane) se aaye render ke useEffect React 18+ commit ke end mein <b>turant</b> chala deta hai (paint se pehle);
setTimeout/fetch (DefaultLane) wale render ke effects paint ke baad alag task mein.</li>
</ul>

<h4>5. useRef vs useState, useMemo/useCallback</h4>
<p><code>useRef</code> = ek mutable box <code>{ current }</code> jo hook node mein rehta hai — badalne se render schedule <b>nahi</b> hota.
<code>useMemo</code>/<code>useCallback</code> hook node mein <code>[value, deps]</code> rakhte hain; deps same → wahi purana reference.</p>
<p><i>Simplified:</i> StrictMode double-render/effects nahi, <code>useSyncExternalStore</code>/<code>useImperativeHandle</code>/<code>useInsertionEffect</code> nahi.
Lane bit values React 18.2 ke hain.</p>
`;
const THEORY = bi(THEORY_EN, THEORY_HI);

// Preset code in English. Must stay line-for-line aligned with P_HI (same lines, same JSX structure):
// only comments and visible strings differ, so a language switch keeps the step / live clicks.
const P_EN = {
  batching: `// BATCHING: value update vs functional update
// Both buttons call setState 3 times in a single click.
// Step through and watch the circular queue.pending list in the "Hooks + queues" tab.
function Counter() {
  const [count, setCount] = useState(0);
  console.log('render, count =', count);

  return (
    <div>
      <h2>{count}</h2>
      <button onClick={() => {
        setCount(count + 1);   // queue: action = 1
        setCount(count + 1);   // queue: action = 1  (count is still 0!)
        setCount(count + 1);   // queue: action = 1
      }}>+3 (value) → actually +1</button>

      <button onClick={() => {
        setCount(c => c + 1);  // queue: c => c + 1
        setCount(c => c + 1);
        setCount(c => c + 1);
      }}>+3 (functional) ✓</button>
    </div>
  );
}

export default Counter;`,
  snapshot: `// STATE SNAPSHOT: every render is "frozen" with its own values.
// Click → even after setCount, count inside this handler is still the old value,
// and the timeout that fires 1s later also prints the old count.
function App() {
  const [count, setCount] = useState(0);

  function handleClick() {
    setCount(count + 5);
    console.log('count in the handler =', count, '(still the old one!)');
    setTimeout(() => {
      console.log('count in the timeout 1s later =', count, '(snapshot of that render)');
    }, 1000);
  }

  return (
    <div>
      <h2>count: {count}</h2>
      <button onClick={handleClick}>+5 and log</button>
    </div>
  );
}`,
  timing: `// EFFECT TIMING: render → commit (layout) → paint → passive
// Watch the Console + the "Effect order" tab. Click = SyncLane (effects flush before paint),
// "Update later" = setTimeout → DefaultLane (effects run after paint).
function Child({ n }) {
  console.log('  render Child', n);
  useLayoutEffect(() => {
    console.log('  Child layout effect', n);
    return () => console.log('  Child layout cleanup', n);
  }, [n]);
  useEffect(() => {
    console.log('  Child effect', n);
    return () => console.log('  Child cleanup', n);
  }, [n]);
  return <li>child sees {n}</li>;
}

function Parent() {
  const [n, setN] = useState(0);
  const [show, setShow] = useState(true);
  console.log('render Parent', n);
  useLayoutEffect(() => {
    console.log('Parent layout effect', n);
    return () => console.log('Parent layout cleanup', n);
  }, [n]);
  useEffect(() => {
    console.log('Parent effect', n);
    return () => console.log('Parent cleanup', n);
  }, [n]);
  return (
    <div>
      <button onClick={() => setN(n + 1)}>Update (click → SyncLane)</button>
      <button onClick={() => setTimeout(() => setN(n + 1), 0)}>Update later (timeout → DefaultLane)</button>
      <button onClick={() => setShow(!show)}>{show ? 'Unmount' : 'Mount'} child</button>
      <ul>{show && <Child n={n} />}</ul>
    </div>
  );
}

export default Parent;`,
  deps: `// DEPS COMPARISON = Object.is
// The options object is created NEW on every render → its effect runs on every render.
// fixedOptions keeps the same reference thanks to useMemo → its effect runs only when 'room' changes.
function Chat() {
  const [room, setRoom] = useState('general');
  const [text, setText] = useState('');

  const options = { room, serverUrl: 'wss://chat' };              // ❌ new object
  const fixedOptions = useMemo(() => ({ room, serverUrl: 'wss://chat' }), [room]); // ✅

  useEffect(() => {
    console.log('❌ connect (options)', options.room);
    return () => console.log('❌ disconnect', options.room);
  }, [options]);

  useEffect(() => {
    console.log('✅ connect (fixedOptions)', fixedOptions.room);
    return () => console.log('✅ disconnect', fixedOptions.room);
  }, [fixedOptions]);

  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type → re-render" />
      <button onClick={() => setRoom(room === 'general' ? 'random' : 'general')}>
        switch room ({room})
      </button>
    </div>
  );
}`,
  stale: `// STALE CLOSURE: an old count inside setInterval
// The effect ran only on mount ([]); its callback is still "holding on" to the first render's count (0).
// Keep pressing ⏱ +1s: Buggy always sets 0 + 1 = 1; Fixed keeps growing via a functional update.
function Buggy() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      console.log('buggy tick sees count =', count);
      setCount(count + 1);          // ❌ count is always 0
    }, 1000);
    return () => clearInterval(id);
  }, []);                            // (lint: count missing from deps)
  return <p>Buggy: {count}</p>;
}

function Fixed() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      setCount(c => c + 1);         // ✅ the latest state comes from the queue
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return <p>Fixed: {count}</p>;
}

function App() {
  return <div><Buggy /><Fixed /></div>;
}`,
  ref: `// useRef vs useState
// Changing ref.current does NOT re-render (it is just a mutable box in the hook node).
// Changing state schedules a render. Watch the render count in the console.
function App() {
  const [stateClicks, setStateClicks] = useState(0);
  const refClicks = useRef(0);
  const renders = useRef(0);
  renders.current++;
  console.log('render #' + renders.current);

  return (
    <div>
      <p>state clicks: {stateClicks}</p>
      <p>ref clicks (stale on screen!): {refClicks.current}</p>
      <button onClick={() => { refClicks.current++; console.log('ref now', refClicks.current); }}>
        ref++ (no render)
      </button>
      <button onClick={() => setStateClicks(stateClicks + 1)}>state++ (render)</button>
    </div>
  );
}`,
  rules: `// RULES OF HOOKS: never put a hook inside a condition!
// Click "Show extra" → in this render a new useEffect becomes hook #2,
// but in the previous list #2 was a useState → React detects the order mismatch
// and crashes because a hook gets the wrong state ("Rendered more hooks…" / "Should have a queue").
function Profile() {
  const [showExtra, setShowExtra] = useState(false);

  if (showExtra) {
    useEffect(() => {            // ❌ conditional hook
      console.log('extra effect');
    });
  }

  const [name, setName] = useState('Ada');
  return (
    <div>
      <p>name: {name}</p>
      <button onClick={() => setShowExtra(true)}>Show extra</button>
    </div>
  );
}`,
  reducer: `// useReducer: dispatch(action) → queue → reducer(state, action) runs during render
function reducer(state, action) {
  switch (action.type) {
    case 'add': return { ...state, items: [...state.items, 'item ' + (state.items.length + 1)] };
    case 'clear': return { ...state, items: [] };
    case 'toggle': return { ...state, open: !state.open };
    default: return state;
  }
}

function App() {
  const [state, dispatch] = useReducer(reducer, { items: [], open: true });
  console.log('render with', state.items.length, 'items');
  return (
    <div>
      <button onClick={() => { dispatch({ type: 'add' }); dispatch({ type: 'add' }); }}>add ×2</button>
      <button onClick={() => dispatch({ type: 'clear' })}>clear</button>
      <button onClick={() => dispatch({ type: 'toggle' })}>toggle</button>
      {state.open && <ul>{state.items.map((x) => <li key={x}>{x}</li>)}</ul>}
    </div>
  );
}`,
  lanes: `// UPDATE QUEUE + LANES (rebasing)
// In one click: +1 (SyncLane), ×10 (TransitionLane), +1 (SyncLane)
// Urgent render: skips ×10 → 0+1+1 = 2 (shown first)
// Transition render: replays everything from the base → (0+1)×10+1 = 11
function App() {
  const [n, setN] = useState(0);
  console.log('render n =', n);
  return (
    <div>
      <h2>{n}</h2>
      <button onClick={() => {
        setN(c => c + 1);
        startTransition(() => setN(c => c * 10));
        setN(c => c + 1);
      }}>+1, ×10 (transition), +1</button>
    </div>
  );
}`,
  layout: `// useLayoutEffect vs useEffect: flicker
// The tooltip position has to be set by measuring the DOM.
// useLayoutEffect: setState on SyncLane → re-render BEFORE paint → no flicker.
// (Try useEffect on line 8: first the wrong position is painted, then the right one.)
function Tooltip() {
  const ref = useRef(null);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const measured = 42;            // in a real app: ref.current.getBoundingClientRect()
    console.log('measured, setTop(' + measured + ')');
    setTop(measured);
  }, []);
  console.log('render top =', top);
  return <div ref={ref} style={{ position: 'relative', top: top }}>tooltip @ {top}px</div>;
}`,
};

const P_HI = {
  batching: `// BATCHING: value update vs functional update
// Dono buttons ek click mein 3 baar setState karte hain.
// Step karo aur "Hooks + queues" tab mein queue.pending ki circular list dekho.
function Counter() {
  const [count, setCount] = useState(0);
  console.log('render, count =', count);

  return (
    <div>
      <h2>{count}</h2>
      <button onClick={() => {
        setCount(count + 1);   // queue: action = 1
        setCount(count + 1);   // queue: action = 1  (count abhi bhi 0 hai!)
        setCount(count + 1);   // queue: action = 1
      }}>+3 (value) → actually +1</button>

      <button onClick={() => {
        setCount(c => c + 1);  // queue: c => c + 1
        setCount(c => c + 1);
        setCount(c => c + 1);
      }}>+3 (functional) ✓</button>
    </div>
  );
}

export default Counter;`,
  snapshot: `// STATE SNAPSHOT: har render apni values ke saath "freeze" hota hai.
// Click karo → setCount ke baad bhi is handler mein count purana hi rehta hai,
// aur 1s baad wala timeout bhi purana count print karega.
function App() {
  const [count, setCount] = useState(0);

  function handleClick() {
    setCount(count + 5);
    console.log('handler mein count =', count, '(abhi bhi purana!)');
    setTimeout(() => {
      console.log('1s baad timeout mein count =', count, '(us render ka snapshot)');
    }, 1000);
  }

  return (
    <div>
      <h2>count: {count}</h2>
      <button onClick={handleClick}>+5 and log</button>
    </div>
  );
}`,
  timing: `// EFFECT TIMING: render → commit (layout) → paint → passive
// Console + "Effect order" tab dekho. Click = SyncLane (effects paint se pehle flush),
// "Update later" = setTimeout → DefaultLane (effects paint ke baad).
function Child({ n }) {
  console.log('  render Child', n);
  useLayoutEffect(() => {
    console.log('  Child layout effect', n);
    return () => console.log('  Child layout cleanup', n);
  }, [n]);
  useEffect(() => {
    console.log('  Child effect', n);
    return () => console.log('  Child cleanup', n);
  }, [n]);
  return <li>child sees {n}</li>;
}

function Parent() {
  const [n, setN] = useState(0);
  const [show, setShow] = useState(true);
  console.log('render Parent', n);
  useLayoutEffect(() => {
    console.log('Parent layout effect', n);
    return () => console.log('Parent layout cleanup', n);
  }, [n]);
  useEffect(() => {
    console.log('Parent effect', n);
    return () => console.log('Parent cleanup', n);
  }, [n]);
  return (
    <div>
      <button onClick={() => setN(n + 1)}>Update (click → SyncLane)</button>
      <button onClick={() => setTimeout(() => setN(n + 1), 0)}>Update later (timeout → DefaultLane)</button>
      <button onClick={() => setShow(!show)}>{show ? 'Unmount' : 'Mount'} child</button>
      <ul>{show && <Child n={n} />}</ul>
    </div>
  );
}

export default Parent;`,
  deps: `// DEPS COMPARISON = Object.is
// options object har render pe NAYA banta hai → effect har render chalta hai.
// fixedOptions useMemo se same reference rakhta hai → effect sirf 'room' badalne pe.
function Chat() {
  const [room, setRoom] = useState('general');
  const [text, setText] = useState('');

  const options = { room, serverUrl: 'wss://chat' };              // ❌ naya object
  const fixedOptions = useMemo(() => ({ room, serverUrl: 'wss://chat' }), [room]); // ✅

  useEffect(() => {
    console.log('❌ connect (options)', options.room);
    return () => console.log('❌ disconnect', options.room);
  }, [options]);

  useEffect(() => {
    console.log('✅ connect (fixedOptions)', fixedOptions.room);
    return () => console.log('✅ disconnect', fixedOptions.room);
  }, [fixedOptions]);

  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type → re-render" />
      <button onClick={() => setRoom(room === 'general' ? 'random' : 'general')}>
        switch room ({room})
      </button>
    </div>
  );
}`,
  stale: `// STALE CLOSURE: setInterval ke andar purana count
// Effect sirf mount pe chala ([]), uska callback pehle render ke count (0) ko "pakde" baitha hai.
// ⏱ +1s dabate jao: Buggy hamesha 0 + 1 = 1 set karta hai; Fixed functional update se badhta hai.
function Buggy() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      console.log('buggy tick sees count =', count);
      setCount(count + 1);          // ❌ count hamesha 0
    }, 1000);
    return () => clearInterval(id);
  }, []);                            // (lint: count missing from deps)
  return <p>Buggy: {count}</p>;
}

function Fixed() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      setCount(c => c + 1);         // ✅ latest state queue se milta hai
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return <p>Fixed: {count}</p>;
}

function App() {
  return <div><Buggy /><Fixed /></div>;
}`,
  ref: `// useRef vs useState
// ref.current badalne se re-render NAHI hota (hook node mein bas ek mutable box hai).
// State badalne se render schedule hota hai. Console mein render count dekho.
function App() {
  const [stateClicks, setStateClicks] = useState(0);
  const refClicks = useRef(0);
  const renders = useRef(0);
  renders.current++;
  console.log('render #' + renders.current);

  return (
    <div>
      <p>state clicks: {stateClicks}</p>
      <p>ref clicks (screen pe stale!): {refClicks.current}</p>
      <button onClick={() => { refClicks.current++; console.log('ref now', refClicks.current); }}>
        ref++ (no render)
      </button>
      <button onClick={() => setStateClicks(stateClicks + 1)}>state++ (render)</button>
    </div>
  );
}`,
  rules: `// RULES OF HOOKS: hook ko condition ke andar mat rakho!
// "Show extra" dabao → is render mein ek naya useEffect hook #2 ban jaata hai,
// lekin pichli list mein #2 useState tha → React order mismatch detect karta hai
// aur galat hook ka state milne se crash ("Rendered more hooks…" / "Should have a queue").
function Profile() {
  const [showExtra, setShowExtra] = useState(false);

  if (showExtra) {
    useEffect(() => {            // ❌ conditional hook
      console.log('extra effect');
    });
  }

  const [name, setName] = useState('Ada');
  return (
    <div>
      <p>name: {name}</p>
      <button onClick={() => setShowExtra(true)}>Show extra</button>
    </div>
  );
}`,
  reducer: `// useReducer: dispatch(action) → queue → reducer(state, action) render ke dauraan
function reducer(state, action) {
  switch (action.type) {
    case 'add': return { ...state, items: [...state.items, 'item ' + (state.items.length + 1)] };
    case 'clear': return { ...state, items: [] };
    case 'toggle': return { ...state, open: !state.open };
    default: return state;
  }
}

function App() {
  const [state, dispatch] = useReducer(reducer, { items: [], open: true });
  console.log('render with', state.items.length, 'items');
  return (
    <div>
      <button onClick={() => { dispatch({ type: 'add' }); dispatch({ type: 'add' }); }}>add ×2</button>
      <button onClick={() => dispatch({ type: 'clear' })}>clear</button>
      <button onClick={() => dispatch({ type: 'toggle' })}>toggle</button>
      {state.open && <ul>{state.items.map((x) => <li key={x}>{x}</li>)}</ul>}
    </div>
  );
}`,
  lanes: `// UPDATE QUEUE + LANES (rebasing)
// Ek click mein: +1 (SyncLane), ×10 (TransitionLane), +1 (SyncLane)
// Urgent render: ×10 skip → 0+1+1 = 2 (pehle dikhega)
// Transition render: base se sab replay → (0+1)×10+1 = 11
function App() {
  const [n, setN] = useState(0);
  console.log('render n =', n);
  return (
    <div>
      <h2>{n}</h2>
      <button onClick={() => {
        setN(c => c + 1);
        startTransition(() => setN(c => c * 10));
        setN(c => c + 1);
      }}>+1, ×10 (transition), +1</button>
    </div>
  );
}`,
  layout: `// useLayoutEffect vs useEffect: flicker
// Tooltip ki position DOM measure karke set karni hai.
// useLayoutEffect: setState SyncLane pe → paint se PEHLE dobara render → koi flicker nahi.
// (Line 8 pe useEffect karke dekho: pehle galat position paint hogi, phir sahi.)
function Tooltip() {
  const ref = useRef(null);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const measured = 42;            // asli app mein ref.current.getBoundingClientRect()
    console.log('measured, setTop(' + measured + ')');
    setTop(measured);
  }, []);
  console.log('render top =', top);
  return <div ref={ref} style={{ position: 'relative', top: top }}>tooltip @ {top}px</div>;
}`,
};

/** P.x = bi(englishCode, hinglishCode) */
const P = Object.fromEntries(Object.keys(P_HI).map((k) => [k, bi(P_EN[k], P_HI[k])]));

const PRESETS = [
  { id: 'batching', title: '1 · Batching: value vs functional update', code: P.batching, level: 2, desc: bi('Three setState calls in one click → **one** render. `count + 1` ×3 = 1, `c => c + 1` ×3 = 3. Watch the circular queue list step by step.', 'Ek click mein 3 setState → **ek** render. `count + 1` ×3 = 1, `c => c + 1` ×3 = 3. Queue ki circular list step-by-step dekho.'), actions: [{ label: '🖱 +3 (value)', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }, { label: '🖱 +3 (functional)', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }] },
  { id: 'snapshot', title: '2 · State snapshot per render', code: P.snapshot, level: 2, desc: bi('Even after setState, the handler and the timeout see the `count` of **that render**.', 'setState ke baad bhi handler aur timeout **us render** ka `count` dekhte hain.'), actions: [{ label: '🖱 Click +5', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'timing', title: '3 · Effect timing: layout → paint → passive', code: P.timing, level: 1, desc: bi('The order of every effect/cleanup on mount, update (click vs timeout) and unmount. Watch the **Effect order** tab.', 'Mount, update (click vs timeout) aur unmount mein har effect/cleanup ka order. **Effect order** tab dekho.'), actions: [{ label: '🖱 Update (click)', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }, { label: '🖱 Update later', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }, { label: '🖱 Unmount child', script: [{ type: 'click', target: { selector: 'button', index: 2 } }] }] },
  { id: 'deps', title: '4 · Deps: Object.is (object deps trap)', code: P.deps, level: 2, desc: bi('Type into the input: the ❌ effect reconnects on every keystroke, the ✅ one doesn\'t. See the deps diff in the Hooks tab.', 'Input mein type karo: ❌ effect har keystroke pe reconnect, ✅ wala nahi. Hooks tab mein deps diff.'), actions: [{ label: '⌨ Type "hi"', script: [{ type: 'type', text: 'hi', target: 'input' }] }, { label: '🖱 Switch room', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'stale', title: '5 · Stale closure: setInterval', code: P.stale, level: 1, horizon: 2500, desc: bi('The buggy interval always sees `count = 0`. Run more ticks with **⏱ +1s**.', 'Buggy interval hamesha `count = 0` dekhta hai. **⏱ +1s** se aur ticks chalao.') },
  { id: 'ref', title: '6 · useRef vs useState', code: P.ref, level: 2, desc: bi('ref++ causes no render (the screen is stale), state++ renders — and then the latest ref value shows up too.', 'ref++ se koi render nahi (screen stale), state++ se render — aur tab ref ki latest value bhi dikh jaati hai.'), actions: [{ label: '🖱 ref++ ×2', script: [{ type: 'click', target: { selector: 'button', index: 0 } }, { type: 'click', target: { selector: 'button', index: 0 }, at: 30 }] }, { label: '🖱 state++', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }] },
  { id: 'rules', title: '7 · Rules of Hooks: conditional hook ❌', code: P.rules, level: 2, desc: bi('As soon as the condition is true the hook order changes → React\'s order warning + a crash. The error message is explained.', 'Condition true hote hi hook order badalta hai → React ka order warning + crash. Error message ka matlab explain hota hai.'), actions: [{ label: '🖱 Show extra', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'reducer', title: '8 · useReducer queue', code: P.reducer, level: 2, desc: bi('`dispatch` uses the same update queue; the reducer runs during render.', '`dispatch` bhi wahi update queue use karta hai; reducer render ke dauraan chalta hai.'), actions: [{ label: '🖱 add ×2', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }] },
  { id: 'lanes', title: '9 · Queue + lanes: rebasing', code: P.lanes, level: 2, desc: bi('The urgent render skips the transition update and shows **2**; the transition render replays from the base and gets **11**.', 'Urgent render transition update ko skip karke **2** dikhata hai; transition render base se replay karke **11**.'), actions: [{ label: '🖱 Click', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'layout', title: '10 · useLayoutEffect: no flicker', code: P.layout, level: 1, desc: bi('The layout effect\'s setState re-renders on SyncLane before paint — only **one** paint.', 'Layout effect ka setState SyncLane pe paint se pehle re-render karta hai — sirf **ek** paint.') },
];

function hookDetail(ctx, st, f) {
  const hk = f.hooks?.find((x) => x.i === ctx.sel.hook);
  if (!hk) return h('div', { class: 'tiny faint' }, L('Tip: click a hook card → the full inspector for its value appears here.', 'Tip: kisi hook card pe click karo → uski value ka poora inspector yahan.'));
  const lab = ctx.lab;
  const ups = lab ? lab.tracer.updates.slice(0, st.updatesLen).filter((u) => u.pair === f.pair).slice(-8) : [];
  return h(
    'div',
    { class: 'col gap-4 rx-hookdetail' },
    h('div', { class: 'rx-sub' }, `Hook #${hk.i} ${hk.kind} — detail`),
    hk.valueTree !== undefined ? jsonTree(hk.valueTree, { name: 'memoizedState', open: 2 }) : h('code', null, hk.value),
    ups.length && hk.queue !== undefined
      ? h(
          'table',
          { class: 'data-table' },
          h('thead', null, h('tr', null, h('th', null, 'update'), h('th', null, 'action'), h('th', null, 'lane'), h('th', null, 'mode'), h('th', null, 't'))),
          h('tbody', null, ups.map((u) => h('tr', { onClick: () => ctx.gotoStep(Math.min(u.step, ctx.steps.length - 1)), style: 'cursor:pointer' }, h('td', null, `#${u.id}${u.line ? ` (L${u.line})` : ''}`), h('td', null, h('code', null, u.action)), h('td', null, u.lane), h('td', null, u.mode), h('td', null, `${u.t.toFixed(1)}ms`))))
        )
      : null
  );
}

export default {
  async mount(el, mctx) {
    let t;
    let compSel;
    let hooksBox;
    let flowBox;
    let snapBox;
    let treeBox;
    let inspBox;
    let pinned = null; // user-picked component pair (null = follow the step)
    let keepPinned = false; // language switch: keep the restored pick through the first (restoring) run
    let pendingPinIdx = null; // restored pick, as an index into the step's component list (fiber ids differ per run)
    let shellCtx = null;
    const compsOf = (st) => componentFibers(st, { which: st?.trees?.wipRoot ? 'wip' : 'current' });

    const shell = createShell(el, {
      id: 'hooks',
      title: 'Hooks Internals',
      tagline: bi(
        'The **hooks linked list** in `fiber.memoizedState`, the **update queue** of `setState` (circular, with lanes), batching, a snapshot per render, and the exact timing of effects.',
        '`fiber.memoizedState` ki **hooks linked list**, `setState` ki **update queue** (circular, lanes ke saath), batching, har render ka snapshot, aur effects ka exact timing.'
      ),
      theory: THEORY,
      presets: PRESETS,
      defaultLevel: 2,
      followFiber: false,
      restore: mctx?.restore,
      saveState: () => {
        const idx = pinned == null || !shellCtx?.step ? -1 : compsOf(shellCtx.step).findIndex((c) => c.f.pair === pinned);
        return { tab: t?.current, pinnedIdx: idx >= 0 ? idx : null };
      },
      loadState(s) {
        if (s?.tab) t.open(s.tab);
        if (s?.pinnedIdx != null) {
          pendingPinIdx = s.pinnedIdx;
          keepPinned = true;
        }
      },
      buildPanels(ctx) {
        shellCtx = ctx;
        compSel = h('select', { title: L('Pick a component (default: the one active in the current step)', 'Component chuno (default: jo step pe active hai)') });
        compSel.addEventListener('change', () => {
          pinned = compSel.value === '' ? null : Number(compSel.value);
          ctx.redraw();
        });
        hooksBox = h('div');
        flowBox = h('div');
        snapBox = h('div');
        treeBox = h('div');
        inspBox = h('div');
        t = tabs(
          [
            { id: 'hooks', label: '🔗 Hooks + queues', render: () => hooksBox },
            { id: 'flow', label: '⏱ Effect order', render: () => flowBox },
            { id: 'snap', label: '📸 Snapshots', render: () => snapBox },
            { id: 'tree', label: '🌳 Tree', render: () => h('div', { class: 'col gap-8' }, treeBox, treeLegend()) },
            { id: 'inspect', label: '🔍 Inspect', render: () => inspBox },
          ],
          { onChange: () => ctx.redraw() }
        );
        t.root.classList.add('rx-tabs');
        const pnl = panel({
          title: 'Hooks internals',
          kind: 'react',
          help: bi(
            'The component\'s fiber → `memoizedState` → the linked list of hooks. Updates dispatched to a useState hook sit in its circular `queue.pending` list (colored by lane). Effect hooks show their `effect` object (tag, deps, destroy).',
            'Component ka fiber → `memoizedState` → hooks ki linked list. useState hook ki `queue.pending` circular list mein dispatch kiye updates (lane ke rang mein). Effect hooks ka `effect` object (tag, deps, destroy).'
          ),
          actions: [h('span', { class: 'tiny faint' }, 'component:'), compSel],
        });
        pnl.body.append(t.root);
        return { root: pnl.root };
      },
      onStep(st, ctx) {
        // which component? pinned → else the step's fiber if it is a component → else keep → else first with hooks
        const comps = compsOf(st);
        if (pendingPinIdx != null) {
          pinned = comps[pendingPinIdx]?.f.pair ?? null;
          pendingPinIdx = null;
        }
        const stepIsComp = st.pair != null && comps.some((c) => c.f.pair === st.pair);
        if (pinned != null) ctx.sel.pair = pinned;
        else if (stepIsComp) ctx.sel.pair = st.pair;
        else if (ctx.sel.pair == null || !comps.some((c) => c.f.pair === ctx.sel.pair)) ctx.sel.pair = (comps.find((c) => c.f.hooks?.length) || comps[0])?.f.pair ?? null;
        compSel.replaceChildren(h('option', { value: '' }, 'follow step'), ...comps.map(({ f, depth }) => h('option', { value: f.pair }, `${'· '.repeat(depth)}${f.name}${f.hooks?.length ? ` (${f.hooks.length} hooks)` : ''}`)));
        compSel.value = pinned == null ? '' : String(pinned);
        const f = ctx.fiberByPair(st, ctx.sel.pair);
        switch (t.current) {
          case 'hooks':
            hooksBox.replaceChildren(
              f && fiberKind(f) === 'comp'
                ? h(
                    'div',
                    { class: 'col gap-8' },
                    h('div', { class: 'small muted' }, rich(st.trees?.wipRoot && st.trees.passStatus?.[f.pair] ? L('Showing the **workInProgress** fiber (a render is in progress — this hooks list is being built/cloned right now).', '**workInProgress** fiber dikh raha hai (render chal raha hai — ye hooks list abhi ban/clone ho rahi hai).') : L('The **current** fiber (what is committed on screen).', '**current** fiber (screen pe jo committed hai).'))),
                    hooksList(ctx, st, f),
                    hookDetail(ctx, st, f)
                  )
                : h('div', { class: 'rx-empty' }, L('No component selected.', 'Koi component select nahi.'))
            );
            break;
          case 'flow':
            flowBox.replaceChildren(
              h('div', { class: 'small muted', style: 'margin-bottom:8px' }, rich(L('What React did after each event, and **in which order** — click an item to jump to that step. Notice: cleanups always run before setups, a child always before its parent, and where the 🖌 paint happens.', 'Har event ke baad React ne **kis order** mein kya kiya — click karke us step pe jao. Dhyan do: cleanups hamesha setups se pehle, child hamesha parent se pehle, aur 🖌 paint kahan aata hai.'))),
              effectsFlowView(ctx, st)
            );
            break;
          case 'snap':
            snapBox.replaceChildren(
              h('div', { class: 'small muted', style: 'margin-bottom:8px' }, rich(L(`The hook values in every render of **${f?.name ?? '—'}**. Each render is a separate function call — its handlers/effects/timeouts see the values **of that row** (closure).`, `**${f?.name ?? '—'}** ke har render mein hooks ki values. Har render ek alag function call hai — uske handlers/effects/timeouts **isi row** ki values dekhte hain (closure).`))),
              renderSnapshotsView(ctx, st, ctx.sel.pair)
            );
            break;
          case 'tree':
            treeBox.replaceChildren(
              h(
                'div',
                { class: 'rx-split rx-split--trees' },
                h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'current'), fiberTreeView(st, 'current', { selectedPair: ctx.sel.pair, onSelect: (p) => { pinned = p; ctx.select(p); } })),
                h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'workInProgress'), fiberTreeView(st, 'wip', { selectedPair: ctx.sel.pair, onSelect: (p) => { pinned = p; ctx.select(p); } }))
              )
            );
            break;
          case 'inspect':
            inspBox.replaceChildren(inspectorView(ctx, st));
            break;
        }
      },
      onRun() {
        if (keepPinned) keepPinned = false;
        else pinned = null;
      },
      contextExtra(ctx) {
        const st = ctx.step;
        if (!st || !ctx.lab) return '';
        const effects = ctx.lab.tracer.effectRuns.slice(0, st.effectsLen).slice(-10);
        return effects.length ? 'Recent effect runs: ' + effects.map((e) => `${e.name}:${e.kind}`).join(', ') : '';
      },
    });
    return { unmount: shell.unmount, getContext: shell.getContext, getState: shell.getState };
  },
};
