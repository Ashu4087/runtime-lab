// Module 4 — Concurrent & Scheduler: Scheduler task queue, 5ms time slices vs frames & input events,
// sync vs transition rendering, interruption + restart, isPending, useDeferredValue, Suspense, lanes.
import { h, panel, rich, tabs, select } from '../../shared/ui.js';
import { createShell } from './ui/shell.js';
import { fiberTreeView, treeLegend } from './ui/fibertree.js';
import { inspectorView, timelineView, schedulerView, lanesView } from './ui/views.js';

const THEORY = `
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
`;

const SLOW_LIST = `function SlowItem({ text, i }) {
  slow(1.2);                       // har item ≈1.2ms (virtual) — 40 items ≈ 50ms
  return <li>{text || '…'} #{i}</li>;
}

// memo zaroori: urgent render (sirf input badla) mein list skip ho
const SlowList = memo(function SlowList({ text }) {
  const items = [];
  for (let i = 0; i < 40; i++) items.push(<SlowItem key={i} text={text} i={i} />);
  return <ul className="list">{items}</ul>;
});`;

const P = {
  sync: `// ❌ SYNC: har keystroke pe 40 slow items (~50ms) EK SAATH render.
// "⌨ Type" se 'react' 40ms gaps pe type hota hai — timeline mein laal = input delay
// (event aaya, lekin main thread render mein busy tha).
${SLOW_LIST}

function App() {
  const [text, setText] = useState('');
  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type…" />
      <SlowList text={text} />
    </div>
  );
}`,
  transition: `// ✅ useTransition: input SyncLane pe turant, list TransitionLane pe time-sliced.
// Naya keystroke aate hi chal raha list render INTERRUPT + restart.
${SLOW_LIST}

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
  deferred: `// ✅ useDeferredValue: urgent render purani value use karta hai,
// phir TransitionLane pe nayi value ke saath background render.
${SLOW_LIST}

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
}`,
  interrupt: `// INTERRUPTION anatomy: ek transition render (60 items) chal raha hai,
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
}`,
  suspense: `// SUSPENSE: data ready nahi → promise THROW → nearest <Suspense> fallback dikhata hai.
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
}`,
  suspenseTransition: `// SUSPENSE + TRANSITION: already-visible content ko fallback se replace NAHI kiya jaata.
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
}`,
  lanes: `// LANES & PRIORITY: ek click mein 3 updates, 3 alag lanes.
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
}`,
  lazy: `// React.lazy = Suspense for code: component ka "module" load hone tak suspend.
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
};

const TYPE = [{ type: 'type', text: 'react', target: 'input', every: 40 }];
const PRESETS = [
  { id: 'sync', title: '1 · Sync render blocks typing ❌', code: P.sync, level: 1, autoScript: true, script: TYPE, desc: '5 keystrokes (40ms gaps) — har ek pe ~50ms blocking render. Timeline mein laal **input delay** aur stats dekho.', actions: [{ label: '⌨ Type "react" (40ms gaps)', script: TYPE }] },
  { id: 'transition', title: '2 · useTransition keeps input responsive ✅', code: P.transition, level: 1, autoScript: true, script: TYPE, desc: 'Input turant (SyncLane); list render 5ms slices mein, har naye keystroke pe **interrupt + restart**.', actions: [{ label: '⌨ Type "react" (40ms gaps)', script: TYPE }] },
  { id: 'deferred', title: '3 · useDeferredValue ✅', code: P.deferred, level: 1, autoScript: true, script: TYPE, desc: 'Urgent render purani value ke saath, background TransitionLane render nayi value ke saath.', actions: [{ label: '⌨ Type "react" (40ms gaps)', script: TYPE }] },
  { id: 'interrupt', title: '4 · Interruption anatomy', code: P.interrupt, level: 1, desc: 'Transition render (60ms) ke beech ek urgent click → transition **phenka** aur restart.', actions: [{ label: '▶ Start transition + click at 20ms', script: [{ type: 'click', target: { selector: 'button', index: 0 } }, { type: 'click', target: { selector: 'button', index: 1 }, at: 20 }] }, { label: '🖱 switch tab only', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }] },
  { id: 'suspense', title: '5 · Suspense: throw promise → fallback → retry', code: P.suspense, level: 1, desc: 'Mount pe suspend → fallback commit → 600ms baad retry. "Next user" (urgent) visible content ko fallback se hide karta hai.', actions: [{ label: '🖱 Next user', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'suspense-transition', title: '6 · Suspense + transition: no fallback flash', code: P.suspenseTransition, level: 1, desc: 'Transition mein suspend → React commit hi nahi karta; purana user + `isPending` dikhta hai.', actions: [{ label: '🖱 Next user (transition)', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'lanes', title: '7 · Lanes: Sync vs Default vs Transition', code: P.lanes, level: 1, desc: 'Ek click → 3 lanes → 3 alag renders, priority order mein.', actions: [{ label: '🖱 Fire 3 updates', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'lazy', title: '8 · React.lazy (code splitting)', code: P.lazy, level: 1, desc: 'Lazy component ka module load hone tak suspend.', actions: [{ label: '🖱 Show chart', script: [{ type: 'click', target: 'button' }] }] },
];

const PREVIEW_CSS = `.list { columns: 4; font-size: 12px; } .list li { margin: 0; }`;

export default {
  async mount(el) {
    let t;
    let zoom = 4;
    let tlBox;
    let statsBox;
    let schedBox;
    let lanesBox;
    let treeBox;
    let inspBox;

    const shell = createShell(el, {
      id: 'concurrent',
      title: 'Concurrent & Scheduler',
      tagline: 'Scheduler ki **priority queue**, **5ms time slices**, frames & input events ki timeline, `useTransition`/`useDeferredValue` se interruptible rendering, **Suspense**, aur **lanes**.',
      theory: THEORY,
      presets: PRESETS,
      defaultLevel: 1,
      previewCss: PREVIEW_CSS,
      buildPanels(ctx) {
        tlBox = h('div');
        statsBox = h('div', { class: 'rx-stats' });
        schedBox = h('div');
        lanesBox = h('div');
        treeBox = h('div');
        inspBox = h('div');
        const zoomSel = select(
          [
            { value: 1.5, label: 'zoom 1.5 px/ms' },
            { value: 3, label: 'zoom 3 px/ms' },
            { value: 4, label: 'zoom 4 px/ms' },
            { value: 8, label: 'zoom 8 px/ms' },
            { value: 16, label: 'zoom 16 px/ms' },
          ],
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
                  h('div', { class: 'rx-tl-tools' }, zoomSel, h('span', null, rich('▼ input event aaya · line = **input delay** (laal > 1 frame) · dashed = 16.7ms frames · peeli line = abhi'))),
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
        const pnl = panel({ title: 'Main thread & Scheduler', kind: 'react', help: 'Timeline virtual time pe hai: **Main thread** row = browser macrotasks (events, Scheduler ke MessageChannel messages, timers). **React work** row = render time slices (react) aur commits. **Paint** row = browser paint.' });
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
    return { unmount: shell.unmount, getContext: shell.getContext };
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
