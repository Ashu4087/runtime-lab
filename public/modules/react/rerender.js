// Module 3 — Re-render Debugging: render counters, "why did this render?" per commit, bailouts,
// profiler-style flamegraph, memo/useMemo/useCallback, context value identity, children-as-props.
import { h, panel, rich, tabs, badge } from '../../shared/ui.js';
import { L, bi } from '../../shared/i18n.js';
import { createShell } from './ui/shell.js';
import { fiberTreeView, treeLegend } from './ui/fibertree.js';
import { inspectorView, whyView, renderCountTree, commitBars, flameView, commitsOf, reasonChip } from './ui/views.js';

const THEORY = bi(
  `
<h4>1. When does a component re-render? Only 3 reasons (+ mount)</h4>
<ul>
<li><b>Its own state</b> changed (a <code>useState</code>/<code>useReducer</code> update landed in this fiber's queue).</li>
<li><b>The parent re-rendered</b> → the parent created new JSX elements → the child got a <b>new props object</b>
(<code>oldProps !== newProps</code>) → the child renders too. Even when the prop <i>values</i> are the same! This is the default behaviour.</li>
<li>A <b>context</b> the component reads (<code>useContext</code>) changed its value (compared with <code>Object.is</code>).</li>
</ul>
<p>"It rendered because its props changed" is a half-truth. Without <code>memo</code>, all children render as soon as the parent renders.</p>

<h4>2. Bailout: when does React skip?</h4>
<pre>
beginWork(fiber):
  oldProps === newProps (same object)  &&  no update/context change
        → bailoutOnAlreadyFinishedWork  (the component is not even called)
        → childLanes empty as well?  → the whole subtree is skipped ✂️

memo(Component):  shallowEqual(prevProps, nextProps)  → bailout
                  (every prop compared with Object.is: a new {} / [] / () => {} = different!)
</pre>
<p>That is why the "children as props" pattern works: in <code>&lt;Wrapper&gt;&lt;Expensive/&gt;&lt;/Wrapper&gt;</code> the
<code>&lt;Expensive/&gt;</code> element was created by <b>App</b>. When Wrapper's own state changes, Wrapper returns the same old element object
→ <code>oldProps === newProps</code> → Expensive is skipped.</p>

<h4>3. Referential equality: useMemo / useCallback</h4>
<pre>
function Parent() {
  const style   = { color: 'red' };              // a NEW object every render
  const onClick = () => {};                       // a NEW function every render
  const style2  = useMemo(() => ({ color: 'red' }), []);   // same reference
  const onClick2 = useCallback(() => {}, []);              // same reference
  return &lt;MemoChild style={style2} onClick={onClick2} /&gt;;  // ✅ now memo works
}
</pre>
<p>useMemo/useCallback <b>on their own</b> do not prevent renders — they help when the receiving child is wrapped in <code>memo</code>, or when the value
is in the deps of an effect/useMemo.</p>

<h4>4. The context trap</h4>
<p><code>&lt;Ctx.Provider value={{ user, setUser }}&gt;</code> — this object is new on every Provider render → <code>propagateContextChange</code>
marks all consumers (<b>memo does not save them either</b>, because context lanes are set directly on the consumer fiber).
Fix: wrap the value in <code>useMemo</code>, or split the contexts (state separate from dispatch/setters), or move the state down.</p>

<h4>5. Profiler / flamegraph</h4>
<p>The React DevTools Profiler shows every fiber's <code>actualDuration</code> (itself + rendered children) for each <b>commit</b>.
Here the durations are <b>simulated</b>: each component ≈0.08ms + whatever you add with <code>slow(ms)</code>. Grey bars = did not render
in that commit.</p>
<p><i>Simplified:</i> like DevTools' "Why did this render?", the reason is derived here from React's internal fields: fiber.lanes (state),
context dependencies, a shallow props diff. For the hook-level "which hook changed", the pending queue is inspected.</p>
`,
  `
<h4>1. Component kab re-render hota hai? Sirf 3 wajah (+ mount)</h4>
<ul>
<li><b>Apna state</b> badla (<code>useState</code>/<code>useReducer</code> ka update is fiber ki queue mein aaya).</li>
<li><b>Parent re-render</b> hua → parent ne naye JSX elements banaye → child ko <b>naya props object</b> mila
(<code>oldProps !== newProps</code>) → child bhi render. Props ki <i>values</i> same hon tab bhi! Ye default behaviour hai.</li>
<li><b>Context</b> jo component padhta hai (<code>useContext</code>) uski value <code>Object.is</code> se badli.</li>
</ul>
<p>"Props badle isliye render hua" — ye half-truth hai. Bina <code>memo</code> ke, parent render hote hi saare children render hote hain.</p>

<h4>2. Bailout: React kab skip karta hai?</h4>
<pre>
beginWork(fiber):
  oldProps === newProps (same object)  &&  koi update/context nahi
        → bailoutOnAlreadyFinishedWork  (component call hi nahi hota)
        → childLanes bhi khaali?  → poora subtree skip ✂️

memo(Component):  shallowEqual(prevProps, nextProps)  → bailout
                  (har prop Object.is se compare: naya {} / [] / () => {} = alag!)
</pre>
<p>Isliye "children as props" pattern kaam karta hai: <code>&lt;Wrapper&gt;&lt;Expensive/&gt;&lt;/Wrapper&gt;</code> mein
<code>&lt;Expensive/&gt;</code> element <b>App</b> ne banaya tha. Wrapper ka apna state badalne pe Wrapper wahi purana element object
return karta hai → <code>oldProps === newProps</code> → Expensive skip.</p>

<h4>3. Referential equality: useMemo / useCallback</h4>
<pre>
function Parent() {
  const style   = { color: 'red' };              // har render NAYA object
  const onClick = () => {};                       // har render NAYA function
  const style2  = useMemo(() => ({ color: 'red' }), []);   // same reference
  const onClick2 = useCallback(() => {}, []);              // same reference
  return &lt;MemoChild style={style2} onClick={onClick2} /&gt;;  // ✅ memo ab kaam karega
}
</pre>
<p>useMemo/useCallback <b>akele</b> render nahi rokte — woh tab kaam aate hain jab receiving child <code>memo</code> ho, ya value kisi
effect/useMemo ki deps mein ho.</p>

<h4>4. Context ka trap</h4>
<p><code>&lt;Ctx.Provider value={{ user, setUser }}&gt;</code> — ye object har Provider render pe naya hai → <code>propagateContextChange</code>
saare consumers ko mark karta hai (<b>memo bhi nahi bachata</b>, kyunki context lanes seedhe consumer fiber pe lagti hain).
Fix: value ko <code>useMemo</code> karo, ya contexts split karo (state alag, dispatch/setters alag), ya state ko neeche le jao.</p>

<h4>5. Profiler / flamegraph</h4>
<p>React DevTools Profiler har <b>commit</b> ke liye har fiber ka <code>actualDuration</code> (khud + rendered children) dikhata hai.
Yahan durations <b>simulated</b> hain: har component ≈0.08ms + jo tum <code>slow(ms)</code> se add karo. Grey bars = us commit
mein render nahi hue.</p>
<p><i>Simplified:</i> DevTools ke "Why did this render?" jaisa reason React yahan internal fields se nikalta hai: fiber.lanes (state),
context dependency, props shallow diff. Hook-level "which hook changed" ke liye pending queue dekhi jaati hai.</p>
`
);

// Preset code: en and hi versions have the SAME number of lines and the same JSX structure
// (only comments / visible text differ) so a language switch keeps steps and live clicks aligned.
const P = {
  cascade: bi(
    `// PARENT RE-RENDER → all children re-render (even when the props are the same!)
// Press +1: only App's state changed, but Header, Sidebar and Footer rendered too.
// "Why" tab: reason = "parent re-rendered (props same values)".
function Header({ title }) { slow(0.5); return <h3>{title}</h3>; }
function Sidebar() { slow(1); return <aside>sidebar</aside>; }
function Footer({ year }) { slow(0.3); return <footer>© {year}</footer>; }

function App() {
  const [count, setCount] = useState(0);
  return (
    <div>
      <Header title="Dashboard" />
      <button onClick={() => setCount(count + 1)}>+1 ({count})</button>
      <Sidebar />
      <Footer year={2025} />
    </div>
  );
}`,
    `// PARENT RE-RENDER → saare children re-render (props same hon tab bhi!)
// +1 dabao: sirf App ka state badla, lekin Header, Sidebar, Footer bhi render hue.
// "Why" tab: reason = "parent re-rendered (props same values)".
function Header({ title }) { slow(0.5); return <h3>{title}</h3>; }
function Sidebar() { slow(1); return <aside>sidebar</aside>; }
function Footer({ year }) { slow(0.3); return <footer>© {year}</footer>; }

function App() {
  const [count, setCount] = useState(0);
  return (
    <div>
      <Header title="Dashboard" />
      <button onClick={() => setCount(count + 1)}>+1 ({count})</button>
      <Sidebar />
      <Footer year={2025} />
    </div>
  );
}`
  ),
  memo: bi(
    `// React.memo: props shallow-equal → render skipped
// Header & Sidebar are memo → skipped. Footer is memo too, but its style prop is a
// NEW object on every render → memo fails ("same content, new reference").
const Header = memo(function Header({ title }) { slow(0.5); return <h3>{title}</h3>; });
const Sidebar = memo(function Sidebar() { slow(1); return <aside>sidebar</aside>; });
const Footer = memo(function Footer({ style }) { slow(0.3); return <footer style={style}>footer</footer>; });

function App() {
  const [count, setCount] = useState(0);
  return (
    <div>
      <Header title="Dashboard" />
      <button onClick={() => setCount(count + 1)}>+1 ({count})</button>
      <Sidebar />
      <Footer style={{ color: 'gray' }} />
    </div>
  );
}`,
    `// React.memo: props shallow-equal → render skip
// Header & Sidebar memo hain → skip. Footer memo hai par style prop har render
// NAYA object hai → memo fail ("same content, naya reference").
const Header = memo(function Header({ title }) { slow(0.5); return <h3>{title}</h3>; });
const Sidebar = memo(function Sidebar() { slow(1); return <aside>sidebar</aside>; });
const Footer = memo(function Footer({ style }) { slow(0.3); return <footer style={style}>footer</footer>; });

function App() {
  const [count, setCount] = useState(0);
  return (
    <div>
      <Header title="Dashboard" />
      <button onClick={() => setCount(count + 1)}>+1 ({count})</button>
      <Sidebar />
      <Footer style={{ color: 'gray' }} />
    </div>
  );
}`
  ),
  callback: bi(
    `// useCallback / useMemo: stable references for a memo child
// Typing → App renders. ItemA gets a new onSelect function on every render → it renders.
// ItemB gets the same function from useCallback → memo bailout.
const Item = memo(function Item({ label, onSelect, config }) {
  slow(1);
  console.log('render', label);
  return <li onClick={onSelect}>{label} ({config.size})</li>;
});

function App() {
  const [text, setText] = useState('');
  const [selected, setSelected] = useState(null);

  const onSelectA = () => setSelected('A');                       // ❌ new every render
  const onSelectB = useCallback(() => setSelected('B'), []);      // ✅ same
  const configA = { size: 'lg' };                                 // ❌ new object
  const configB = useMemo(() => ({ size: 'lg' }), []);            // ✅ same

  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type here" />
      <p>selected: {selected ?? '—'}</p>
      <ul>
        <Item label="ItemA" onSelect={onSelectA} config={configA} />
        <Item label="ItemB" onSelect={onSelectB} config={configB} />
      </ul>
    </div>
  );
}`,
    `// useCallback / useMemo: memo child ke liye stable references
// Typing → App render. ItemA ko har render naya onSelect function milta hai → render.
// ItemB ko useCallback wala same function → memo bailout.
const Item = memo(function Item({ label, onSelect, config }) {
  slow(1);
  console.log('render', label);
  return <li onClick={onSelect}>{label} ({config.size})</li>;
});

function App() {
  const [text, setText] = useState('');
  const [selected, setSelected] = useState(null);

  const onSelectA = () => setSelected('A');                       // ❌ naya har render
  const onSelectB = useCallback(() => setSelected('B'), []);      // ✅ same
  const configA = { size: 'lg' };                                 // ❌ naya object
  const configB = useMemo(() => ({ size: 'lg' }), []);            // ✅ same

  return (
    <div>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="type here" />
      <p>selected: {selected ?? '—'}</p>
      <ul>
        <Item label="ItemA" onSelect={onSelectA} config={configA} />
        <Item label="ItemB" onSelect={onSelectB} config={configB} />
      </ul>
    </div>
  );
}`
  ),
  context: bi(
    `// CONTEXT: the Provider value is a NEW object on every render → all consumers re-render
// (even memo does not save them!). The "Tick" button only changes unrelated App state.
const UserCtx = createContext(null);

const Avatar = memo(function Avatar() {
  const { user } = useContext(UserCtx);
  slow(0.5);
  return <b>[{user}]</b>;
});
const Greeting = memo(function Greeting() {
  const { user } = useContext(UserCtx);
  return <p>Hello {user}</p>;
});
const Static = memo(function Static() { return <i>static (no context)</i>; });

function App() {
  const [user, setUser] = useState('ana');
  const [tick, setTick] = useState(0);
  const value = { user, setUser };           // ❌ new every render
  return (
    <UserCtx.Provider value={value}>
      <button onClick={() => setTick(tick + 1)}>Tick {tick} (unrelated)</button>
      <button onClick={() => setUser(user === 'ana' ? 'bo' : 'ana')}>Switch user</button>
      <Avatar />
      <Greeting />
      <Static />
    </UserCtx.Provider>
  );
}`,
    `// CONTEXT: Provider value har render NAYA object → saare consumers re-render
// (memo bhi nahi bachata!). "Tick" button sirf App ka unrelated state badalta hai.
const UserCtx = createContext(null);

const Avatar = memo(function Avatar() {
  const { user } = useContext(UserCtx);
  slow(0.5);
  return <b>[{user}]</b>;
});
const Greeting = memo(function Greeting() {
  const { user } = useContext(UserCtx);
  return <p>Hello {user}</p>;
});
const Static = memo(function Static() { return <i>static (no context)</i>; });

function App() {
  const [user, setUser] = useState('ana');
  const [tick, setTick] = useState(0);
  const value = { user, setUser };           // ❌ har render naya
  return (
    <UserCtx.Provider value={value}>
      <button onClick={() => setTick(tick + 1)}>Tick {tick} (unrelated)</button>
      <button onClick={() => setUser(user === 'ana' ? 'bo' : 'ana')}>Switch user</button>
      <Avatar />
      <Greeting />
      <Static />
    </UserCtx.Provider>
  );
}`
  ),
  contextFix: bi(
    `// CONTEXT FIXES:  (1) a stable / primitive value  (2) separate contexts for state & actions
// Now "Tick" renders no consumer; "Switch user" renders only the components that read user.
// ActionsOnly only reads setUser → it does not render even when user changes.
const UserCtx = createContext(null);
const UserActionsCtx = createContext(null);

const Avatar = memo(function Avatar() {
  const user = useContext(UserCtx);
  slow(0.5);
  return <b>[{user}]</b>;
});
const ActionsOnly = memo(function ActionsOnly() {
  const setUser = useContext(UserActionsCtx);
  return <button onClick={() => setUser('zed')}>set zed</button>;
});

function App() {
  const [user, setUser] = useState('ana');
  const [tick, setTick] = useState(0);
  return (
    // setUser = stable reference; user = primitive (Object.is compare)
    <UserActionsCtx.Provider value={setUser}>
      <UserCtx.Provider value={user}>
        <button onClick={() => setTick(tick + 1)}>Tick {tick}</button>
        <button onClick={() => setUser(user === 'ana' ? 'bo' : 'ana')}>Switch user</button>
        <Avatar />
        <ActionsOnly />
      </UserCtx.Provider>
    </UserActionsCtx.Provider>
  );
}`,
    `// CONTEXT FIXES:  (1) value ko useMemo  (2) state & actions alag contexts
// Ab "Tick" pe koi consumer render nahi hota; "Switch user" pe sirf user padhne wale.
// ActionsOnly sirf setUser padhta hai → user badalne pe bhi render nahi.
const UserCtx = createContext(null);
const UserActionsCtx = createContext(null);

const Avatar = memo(function Avatar() {
  const user = useContext(UserCtx);
  slow(0.5);
  return <b>[{user}]</b>;
});
const ActionsOnly = memo(function ActionsOnly() {
  const setUser = useContext(UserActionsCtx);
  return <button onClick={() => setUser('zed')}>set zed</button>;
});

function App() {
  const [user, setUser] = useState('ana');
  const [tick, setTick] = useState(0);
  return (
    // setUser = stable reference; user = primitive (Object.is compare)
    <UserActionsCtx.Provider value={setUser}>
      <UserCtx.Provider value={user}>
        <button onClick={() => setTick(tick + 1)}>Tick {tick}</button>
        <button onClick={() => setUser(user === 'ana' ? 'bo' : 'ana')}>Switch user</button>
        <Avatar />
        <ActionsOnly />
      </UserCtx.Provider>
    </UserActionsCtx.Provider>
  );
}`
  ),
  children: bi(
    `// "LIFT CONTENT UP" / children as props
// HoverCard has its own state. The <SlowChart/> element was created by App and passed as
// children → even when HoverCard re-renders it is the SAME element object → SlowChart is skipped!
// BadCard renders SlowChart itself → SlowChart renders again on every toggle.
function SlowChart({ name }) { slow(4); return <div className="card">📈 chart {name}</div>; }

function HoverCard({ children }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button onClick={() => setOpen(!open)}>good toggle ({String(open)})</button>
      {children}
    </section>
  );
}

function BadCard() {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button onClick={() => setOpen(!open)}>bad toggle ({String(open)})</button>
      <SlowChart name="B" />
    </section>
  );
}

function App() {
  return (
    <div>
      <HoverCard><SlowChart name="A" /></HoverCard>
      <BadCard />
    </div>
  );
}`,
    `// "LIFT CONTENT UP" / children as props
// HoverCard ka apna state hai. <SlowChart/> element App ne banaya aur children
// ki tarah diya → HoverCard re-render hone pe bhi SAME element object → SlowChart skip!
// BadCard SlowChart ko khud render karta hai → har toggle pe SlowChart dobara.
function SlowChart({ name }) { slow(4); return <div className="card">📈 chart {name}</div>; }

function HoverCard({ children }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button onClick={() => setOpen(!open)}>good toggle ({String(open)})</button>
      {children}
    </section>
  );
}

function BadCard() {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button onClick={() => setOpen(!open)}>bad toggle ({String(open)})</button>
      <SlowChart name="B" />
    </section>
  );
}

function App() {
  return (
    <div>
      <HoverCard><SlowChart name="A" /></HoverCard>
      <BadCard />
    </div>
  );
}`
  ),
  sameState: bi(
    `// SAME STATE → bailout
// "Set same (0)": eager bailout → no render is scheduled at all (no commit).
// "1 then 0": the first update (1) cannot bail out eagerly → App() IS CALLED, the state ends up the same
// → the children (Child) do not render ("state same → children skip").
function Child() { console.log('Child render'); return <i>child</i>; }

function App() {
  const [n, setN] = useState(0);
  console.log('App render n =', n);
  return (
    <div>
      <p>n = {n}</p>
      <button onClick={() => setN(0)}>Set same (0)</button>
      <button onClick={() => { setN(1); setN(0); }}>1 then 0</button>
      <button onClick={() => setN(n + 1)}>+1</button>
      <Child />
    </div>
  );
}`,
    `// SAME STATE → bailout
// "Set same (0)": eager bailout → render schedule hi nahi (koi commit nahi).
// "1 then 0": pehla update eager nahi bacha → App() CALL hota hai, state same nikla
// → children (Child) render nahi hote ("state same → children skip").
function Child() { console.log('Child render'); return <i>child</i>; }

function App() {
  const [n, setN] = useState(0);
  console.log('App render n =', n);
  return (
    <div>
      <p>n = {n}</p>
      <button onClick={() => setN(0)}>Set same (0)</button>
      <button onClick={() => { setN(1); setN(0); }}>1 then 0</button>
      <button onClick={() => setN(n + 1)}>+1</button>
      <Child />
    </div>
  );
}`
  ),
  stateDown: bi(
    `// STATE COLOCATION: the input state lives up in App → the whole list renders on every keystroke.
// Look at the flamegraph: BigList's bars appear in every commit. The fixed version is in the comment below.
function Row({ i }) { slow(0.4); return <li>row {i}</li>; }
function BigList() {
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(<Row key={i} i={i} />);
  return <ul>{rows}</ul>;
}

function App() {
  const [q, setQ] = useState('');
  return (
    <div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="search…" />
      <BigList />
    </div>
  );
}

// ✅ Fix: create a SearchBox component that owns the q state:
// function SearchBox() { const [q, setQ] = useState(''); return <input value={q} … /> }
// App → <SearchBox /><BigList />  → typing renders only SearchBox.`,
    `// STATE COLOCATION: input ka state upar (App) mein → har keystroke pe poori list render.
// Flamegraph dekho: BigList ki bars har commit mein. Fix version neeche comment mein.
function Row({ i }) { slow(0.4); return <li>row {i}</li>; }
function BigList() {
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(<Row key={i} i={i} />);
  return <ul>{rows}</ul>;
}

function App() {
  const [q, setQ] = useState('');
  return (
    <div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="search…" />
      <BigList />
    </div>
  );
}

// ✅ Fix: SearchBox component banao jiske andar q ka state ho:
// function SearchBox() { const [q, setQ] = useState(''); return <input value={q} … /> }
// App → <SearchBox /><BigList />  → typing sirf SearchBox ko render karega.`
  ),
};

const PRESETS = [
  { id: 'cascade', title: '1 · Parent render → children render', code: P.cascade, level: 2, desc: bi("Only App's state changed, but every child rendered — reason: **parent re-rendered**.", 'Sirf App ka state badla, lekin saare children render hue — reason: **parent re-rendered**.'), actions: [{ label: '🖱 +1', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'memo', title: '2 · React.memo (and how it breaks)', code: P.memo, level: 2, desc: bi('`memo` children are skipped — except the one that gets a **new object** prop on every render.', '`memo` children skip hote hain — sivaay us ke jise har render **naya object** prop milta hai.'), actions: [{ label: '🖱 +1', script: [{ type: 'click', target: 'button' }] }] },
  { id: 'callback', title: '3 · useCallback / useMemo + memo', code: P.callback, level: 2, desc: bi('While typing, ItemA (new function/object props) renders, ItemB (stable refs) is skipped.', 'Typing pe ItemA (naye function/object props) render hota hai, ItemB (stable refs) skip.'), actions: [{ label: '⌨ Type "ab"', script: [{ type: 'type', text: 'ab', target: 'input' }] }] },
  { id: 'context', title: '4 · Context: value object trap', code: P.context, level: 2, desc: bi('`value={{ user, setUser }}` is new on every render → even **Tick** renders all consumers (despite memo).', '`value={{ user, setUser }}` har render naya → **Tick** pe bhi saare consumers (memo ke bawajood) render.'), actions: [{ label: '🖱 Tick', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }, { label: '🖱 Switch user', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }] },
  { id: 'context-fix', title: '5 · Context fixes: primitive value + split', code: P.contextFix, level: 2, desc: bi('Tick renders zero consumers, Switch user renders only `Avatar`; `ActionsOnly` never renders.', 'Tick pe zero consumers, Switch user pe sirf `Avatar`; `ActionsOnly` kabhi nahi.'), actions: [{ label: '🖱 Tick', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }, { label: '🖱 Switch user', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }] },
  { id: 'children', title: '6 · Lift content up: children as props', code: P.children, level: 2, desc: bi('Good toggle: SlowChart A is **skipped** (same element). Bad toggle: SlowChart B renders every time (4ms). Compare the flamegraphs.', 'Good toggle: SlowChart A **skip** (same element). Bad toggle: SlowChart B har baar render (4ms). Flamegraph compare karo.'), actions: [{ label: '🖱 good toggle', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }, { label: '🖱 bad toggle', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }] },
  { id: 'same-state', title: '7 · Same state → bailout', code: P.sameState, level: 2, desc: bi('Eager bailout (no render at all) vs "rendered, but the children were skipped".', 'Eager bailout (koi render nahi) vs "render hua par children skip".'), actions: [{ label: '🖱 Set same', script: [{ type: 'click', target: { selector: 'button', index: 0 } }] }, { label: '🖱 1 then 0', script: [{ type: 'click', target: { selector: 'button', index: 1 } }] }] },
  { id: 'state-down', title: '8 · State colocation (flamegraph)', code: P.stateDown, level: 1, desc: bi('12 Rows render on every keystroke. See the cost in the flamegraph, then try the fix.', 'Har keystroke pe 12 Rows render. Flamegraph mein cost dekho, phir fix try karo.'), actions: [{ label: '⌨ Type "abc"', script: [{ type: 'type', text: 'abc', target: 'input' }] }] },
];

export default {
  async mount(el, mctx) {
    let t;
    let pickedCommit = null;
    let restoredCommit = null; // commit picked before a language switch (applied once the trace exists)
    let barsBox;
    let whyBox;
    let countBox;
    let flameBox;
    let inspBox;
    let treeBox;

    const shell = createShell(el, {
      id: 'rerender',
      title: 'Re-render Debugging',
      tagline: bi(
        'Who rendered **why** — own state, parent, props (value vs reference), or context? The real effect of `memo`, `useMemo`, `useCallback`, context and "children as props", with a profiler-style flamegraph.',
        'Kaun **kyun** render hua — own state, parent, props (value vs reference), ya context? `memo`, `useMemo`, `useCallback`, context aur "children as props" ka asli asar, profiler-style flamegraph ke saath.'
      ),
      theory: THEORY,
      presets: PRESETS,
      defaultLevel: 2,
      restore: mctx?.restore,
      saveState: () => ({ tab: t?.current, commit: pickedCommit }),
      loadState: (s) => {
        if (s?.tab) t.open(s.tab);
        restoredCommit = s?.commit ?? null;
        pickedCommit = restoredCommit;
      },
      buildPanels(ctx) {
        barsBox = h('div');
        whyBox = h('div');
        countBox = h('div');
        flameBox = h('div');
        inspBox = h('div');
        treeBox = h('div');
        t = tabs(
          [
            { id: 'why', label: '❓ Why did this render?', render: () => h('div', { class: 'rx-split' }, h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, L('In this commit', 'Is commit mein')), whyBox), h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'Component tree · render count'), countBox)) },
            { id: 'flame', label: '🔥 Flamegraph', render: () => flameBox },
            { id: 'tree', label: '🌳 Fibers', render: () => h('div', { class: 'col gap-8' }, treeBox, treeLegend()) },
            { id: 'inspect', label: '🔍 Inspect', render: () => inspBox },
          ],
          { onChange: () => ctx.redraw() }
        );
        t.root.classList.add('rx-tabs');
        const pnl = panel({
          title: 'Profiler',
          kind: 'react',
          help: bi(
            "The bars at the top = commits (like the React DevTools Profiler). Pick a bar → that commit's renders, reasons and flamegraph. Default: the latest commit at the current step.",
            'Upar ke bars = commits (React DevTools Profiler jaisa). Ek bar chuno → us commit ke renders, reasons aur flamegraph. Default: current step ka latest commit.'
          ),
        });
        pnl.body.append(h('div', { class: 'rx-sub' }, 'Commits (click to pick, height = render time)'), barsBox, t.root);
        return { root: pnl.root };
      },
      onStep(st, ctx) {
        const commits = commitsOf(ctx, st);
        const latest = commits[commits.length - 1]?.index ?? null;
        const sel = pickedCommit != null && commits.some((c) => c.index === pickedCommit) ? pickedCommit : latest;
        barsBox.replaceChildren(
          commitBars(ctx, st, sel, (i) => {
            pickedCommit = i === latest ? null : i;
            ctx.redraw();
          })
        );
        // render in progress (not committed yet)
        const live = st.trees?.wipRoot && ctx.lab ? ctx.lab.tracer.renderLog.slice(0, st.renderLen).filter((r) => r.pass === st.trees.root.renderPass && !r.skipped) : [];
        switch (t.current) {
          case 'why':
            whyBox.replaceChildren(
              ...[
              live.length
                ? h(
                    'div',
                    { class: 'col gap-4', style: 'margin-bottom:10px' },
                    h('div', { class: 'small' }, badge('render in progress', 'react'), L(' so far (uncommitted):', ' abhi tak (uncommitted):')),
                    live.map((r) => h('div', { class: 'rx-why-row is-new' }, h('div', { class: 'rx-why-name' }, '⚛ ', r.name), h('div', { class: 'rx-why-reasons' }, r.reasons.map(reasonChip))))
                  )
                : null,
              whyView(ctx, st, sel),
              ].filter(Boolean)
            );
            countBox.replaceChildren(renderCountTree(ctx, st, sel));
            break;
          case 'flame':
            flameBox.replaceChildren(flameView(ctx, st, sel));
            break;
          case 'tree':
            treeBox.replaceChildren(
              h(
                'div',
                { class: 'rx-split rx-split--trees' },
                h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'current'), fiberTreeView(st, 'current', { selectedPair: ctx.sel.pair, onSelect: (p) => ctx.select(p) })),
                h('div', { class: 'rx-pane' }, h('div', { class: 'rx-pane__title' }, 'workInProgress'), fiberTreeView(st, 'wip', { selectedPair: ctx.sel.pair, onSelect: (p) => ctx.select(p) }))
              )
            );
            break;
          case 'inspect':
            inspBox.replaceChildren(inspectorView(ctx, st));
            break;
        }
      },
      onRun() {
        // a fresh run forgets the picked commit — except right after a language switch
        pickedCommit = restoredCommit;
        restoredCommit = null;
      },
      contextExtra(ctx) {
        const st = ctx.step;
        if (!st || !ctx.lab) return '';
        const c = commitsOf(ctx, st).at(-1);
        if (!c) return '';
        const rs = ctx.lab.tracer.renderLog.filter((r) => r.commit === c.index);
        return `Commit #${c.index} renders: ` + rs.map((r) => (r.skipped ? `${r.name}(skipped:${r.why})` : `${r.name}(${r.reasons.map((x) => x.kind + (x.changed ? ':' + x.changed.map((y) => y.key).join('/') : '')).join('+')})`)).join(', ');
      },
    });
    return { unmount: shell.unmount, getContext: shell.getContext, getState: shell.getState };
  },
};
