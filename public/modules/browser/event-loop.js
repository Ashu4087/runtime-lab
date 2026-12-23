// Browser JS Runtime → Event Loop Core
import { h, s, mount, page, panel, lane, chip, renderKeyed, button, kvTable, rich, badge, legend, helpTip, L, T, bi } from '../../shared/ui.js';
import { createLabShell, cssReady, valueEl, hoverLinks, fmtMs, objectDetails, stat } from './common.js';

const PRESETS = [
  {
    id: 'classic',
    label: '1 · Classic: sync vs setTimeout vs Promise',
    note: bi('The most famous interview question. **Predict** first (🎯), then Run.', 'Sabse famous interview sawaal. Pehle **predict** karo (🎯), phir Run.'),
    code: `
console.log('1: script start');

setTimeout(() => {
  console.log('4: setTimeout callback');
}, 0);

Promise.resolve().then(() => {
  console.log('3: promise.then callback');
});

console.log('2: script end');
`,
  },
  {
    id: 'async-await',
    label: '2 · async/await ordering (a1/a2 classic)',
    note: bi('Code after `await` resumes in a **microtask**. The executor (`new Promise(fn)`) is synchronous!', '`await` ke baad ka code **microtask** se resume hota hai. Executor (`new Promise(fn)`) synchronous hai!'),
    code: `
async function a1() {
  console.log('a1 start');
  await a2();
  console.log('a1 end');
}
async function a2() {
  console.log('a2');
}

console.log('script start');
setTimeout(() => console.log('setTimeout'), 0);
a1();
new Promise((resolve) => {
  console.log('promise executor');
  resolve();
}).then(() => console.log('then 1'))
  .then(() => console.log('then 2'));
console.log('script end');
`,
  },
  {
    id: 'nested-micro',
    label: bi('3 · Nested microtasks (until the queue is empty)', '3 · Nested microtasks (queue khaali hone tak)'),
    note: bi('A new microtask queued inside a microtask runs in **the same checkpoint**, before the timer.', 'Microtask ke andar naya microtask → **isi checkpoint** mein chalega, timer se pehle.'),
    code: `
setTimeout(() => console.log('timeout'), 0);

Promise.resolve().then(() => {
  console.log('micro 1');
  Promise.resolve().then(() => {
    console.log('micro 1 → nested');
    queueMicrotask(() => console.log('nested → queueMicrotask'));
  });
}).then(() => console.log('micro 1 → chained then'));

queueMicrotask(() => console.log('micro 2 (queueMicrotask)'));
`,
  },
  {
    id: 'timeout-vs-promise',
    label: '4 · setTimeout(0) vs Promise vs queueMicrotask',
    note: bi('A 0ms timer is still a **task** — microtasks always go first. Microtasks are drained between two timers.', '0ms timer bhi **task** hai — microtasks hamesha pehle. Do timers ke beech microtasks drain hote hain.'),
    code: `
setTimeout(() => {
  console.log('timer A');
  Promise.resolve().then(() => console.log('micro inside timer A'));
}, 0);
setTimeout(() => console.log('timer B'), 0);

queueMicrotask(() => console.log('queueMicrotask'));
Promise.resolve().then(() => console.log('promise.then'));
console.log('sync');
`,
  },
  {
    id: 'fetch',
    label: '5 · fetch + then (network Web API)',
    note: bi('`fetch` is simulated: `fetch(url, { latency: ms })`. The response arrives via a **task**; `.then` runs as a **microtask**.', '`fetch` simulated hai: `fetch(url, { latency: ms })`. Response **task** se aata hai, `.then` **microtask** se chalta hai.'),
    code: bi(
      `
console.log('request sent');
fetch('/api/user', { latency: 120 })
  .then((res) => {
    console.log('response status', res.status);
    return res.json();          // the body is async too (a stream)
  })
  .then((user) => console.log('user:', user.name));

setTimeout(() => console.log('timer 50ms'), 50);
console.log('script end (fetch did not block JS)');
`,
      `
console.log('request bheji');
fetch('/api/user', { latency: 120 })
  .then((res) => {
    console.log('response status', res.status);
    return res.json();          // body bhi async (stream)
  })
  .then((user) => console.log('user:', user.name));

setTimeout(() => console.log('timer 50ms'), 50);
console.log('script end (fetch ne JS ko block nahi kiya)');
`
    ),
  },
  {
    id: 'click',
    label: '6 · Click handler: user click vs el.click()',
    note: bi(
      'With a user click (a browser task) microtasks run **after every listener**; with `el.click()` (from script) they do not. The preset simulates a user click at 30ms. Also try **🖱 Simulate click** in the toolbar.',
      'User click (browser task) mein **har listener ke baad** microtasks chalte hain; `el.click()` (script se) mein nahi. Preset 30ms pe ek user click simulate karta hai. Toolbar ka **🖱 Simulate click** bhi try karo.'
    ),
    userEvents: [{ at: 30, selector: '#btn', type: 'click' }],
    code: bi(
      `
const btn = document.getElementById('btn');

btn.addEventListener('click', () => {
  Promise.resolve().then(() => console.log('microtask 1'));
  console.log('listener 1');
});
btn.addEventListener('click', () => {
  Promise.resolve().then(() => console.log('microtask 2'));
  console.log('listener 2');
});

// Now a synthetic click from script (compare the order):
setTimeout(() => {
  console.log('--- btn.click() from script ---');
  btn.click();
  console.log('after btn.click()');
}, 60);
`,
      `
const btn = document.getElementById('btn');

btn.addEventListener('click', () => {
  Promise.resolve().then(() => console.log('microtask 1'));
  console.log('listener 1');
});
btn.addEventListener('click', () => {
  Promise.resolve().then(() => console.log('microtask 2'));
  console.log('listener 2');
});

// Ab script se synthetic click (compare karo order):
setTimeout(() => {
  console.log('--- btn.click() from script ---');
  btn.click();
  console.log('after btn.click()');
}, 60);
`
    ),
  },
  {
    id: 'interval',
    label: '7 · setInterval + clearInterval',
    note: bi('The interval re-schedules itself every time until `clearInterval` is called.', 'Interval har baar khud ko re-schedule karta hai jab tak `clearInterval` na ho.'),
    code: `
let count = 0;
const id = setInterval(() => {
  count++;
  console.log('tick', count, 'at', performance.now().toFixed(1) + 'ms');
  if (count === 3) {
    clearInterval(id);
    console.log('interval cleared');
  }
}, 20);

setTimeout(() => console.log('timeout 45ms'), 45);
`,
  },
  {
    id: 'starve',
    label: '8 · Microtask starvation (page freeze!)',
    note: bi(
      'If a microtask keeps queueing itself, the queue **never empties** → timers and rendering never run.',
      'Microtask khud ko hi queue karta rahe toh queue **kabhi khaali nahi hoti** → timer aur rendering kabhi nahi chalte.'
    ),
    code: bi(
      `
setTimeout(() => console.log('timer — will never run'), 0);

let n = 0;
function again() {
  n++;
  Promise.resolve().then(again);   // every microtask queues a new microtask
}
again();
`,
      `
setTimeout(() => console.log('timer — kabhi nahi chalega'), 0);

let n = 0;
function again() {
  n++;
  Promise.resolve().then(again);   // har microtask ek naya microtask
}
again();
`
    ),
  },
  {
    id: 'unhandled',
    label: '9 · Unhandled rejection',
    note: bi('A rejected promise without any `.catch` → **"Uncaught (in promise)"** after the microtask checkpoint.', 'Reject hua promise jiska koi `.catch` nahi → microtask checkpoint ke baad **"Uncaught (in promise)"**.'),
    code: bi(
      `
function loadData() {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error('Network down')), 20);
  });
}

loadData().then((d) => console.log('data', d)); // no catch!

const handled = Promise.reject(new Error('handled one'));
handled.catch((e) => console.log('caught:', e.message));

setTimeout(() => console.log('app still running'), 40);
`,
      `
function loadData() {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error('Network down')), 20);
  });
}

loadData().then((d) => console.log('data', d)); // koi catch nahi!

const handled = Promise.reject(new Error('handled one'));
handled.catch((e) => console.log('caught:', e.message));

setTimeout(() => console.log('app still running'), 40);
`
    ),
  },
  {
    id: 'all-race',
    label: '10 · Promise.all vs Promise.race',
    note: bi('`all` waits for everything (one rejection = the whole thing rejects); `race` is won by the first to settle.', '`all` sabka wait karta hai (ek reject = poora reject); `race` pehla settle hone wala jeetta hai.'),
    code: `
const wait = (ms, v) => new Promise((res) => setTimeout(() => res(v), ms));

Promise.all([wait(30, 'A'), wait(10, 'B'), 'C (plain value)'])
  .then((values) => console.log('all:', values.join(', ')));

Promise.race([wait(30, 'slow'), wait(10, 'fast')])
  .then((winner) => console.log('race winner:', winner));

Promise.allSettled([wait(5, 'ok'), Promise.reject(new Error('no'))])
  .then((rs) => console.log('allSettled:', rs.map((r) => r.status).join(', ')));
`,
  },
  {
    id: 'return-await',
    label: '11 · return promise vs return await (tick counting)',
    note: bi(
      '**Returning a promise** from an async function costs **2 extra microtask ticks** (PromiseResolveThenableJob). Count the ticks!',
      'Async function se **promise return** karna **2 extra microtask ticks** leta hai (PromiseResolveThenableJob). Ticks gin ke dekho!'
    ),
    code: `
async function returnsPromise() {
  return Promise.resolve('returnsPromise');
}
async function returnsAwait() {
  return await Promise.resolve('returnsAwait');
}

returnsPromise().then(console.log);
returnsAwait().then(console.log);

Promise.resolve()
  .then(() => console.log('tick 1'))
  .then(() => console.log('tick 2'))
  .then(() => console.log('tick 3'))
  .then(() => console.log('tick 4'));
`,
  },
  {
    id: 'long-task',
    label: '12 · Long task blocks timers',
    note: bi(
      '`heavyWork(ms)` = simulated CPU-heavy work (the clock jumps ahead in one step). The 10ms timer runs at **~200ms**.',
      '`heavyWork(ms)` = simulated CPU-heavy kaam (ek step mein clock aage). 10ms ka timer **~200ms** pe chalega.'
    ),
    code: bi(
      `
const t0 = performance.now();
setTimeout(() => {
  console.log('10ms timer actually ran at', Math.round(performance.now() - t0) + 'ms');
}, 10);

console.log('the main thread will now be busy for 200ms…');
heavyWork(200);   // like a big loop / JSON.parse / image processing
console.log('heavy work done');
`,
      `
const t0 = performance.now();
setTimeout(() => {
  console.log('10ms timer actually ran at', Math.round(performance.now() - t0) + 'ms');
}, 10);

console.log('ab main thread 200ms busy rahega…');
heavyWork(200);   // jaise bada loop / JSON.parse / image processing
console.log('heavy kaam khatam');
`
    ),
  },
];

const THEORY = bi(
  `
<h4>Engine vs Host — get this clear first</h4>
<p><b>V8 (the JS engine)</b> only has a <b>call stack</b> + <b>heap</b>, plus ECMAScript <b>jobs</b> (Promise jobs). <code>setTimeout</code>, <code>fetch</code>, DOM events, rendering — all of these come from the <b>browser (host)</b>. The event loop is also an <b>HTML spec</b> concept, not part of the JS language.</p>
<pre>
 ┌──────────── Browser (host) ────────────────────────────────┐
 │  JS engine (V8)           Web APIs (browser threads)        │
 │  ┌──────────┐   call    ┌──────────────────────────┐        │
 │  │Call Stack│ ───────▶  │ timers · fetch · DOM     │        │
 │  └──────────┘           │ events · rAF             │        │
 │       ▲                 └───────────┬──────────────┘        │
 │       │ event loop                  │ when work is done     │
 │       │                             ▼                       │
 │  Microtask queue  ◀── Promise jobs / queueMicrotask / await │
 │  Task queue(s)    ◀── timer, network, input, message …      │
 │  Rendering        ◀── rAF → style → layout → paint (~16.7ms)│
 └────────────────────────────────────────────────────────────┘
</pre>
<h4>One event-loop iteration (HTML spec, simplified)</h4>
<ol>
<li><b>Task</b>: take <b>only one</b> — the oldest runnable — task from the task queue(s) and run it (the whole <code>&lt;script&gt;</code> is a task too).</li>
<li><b>Microtask checkpoint</b>: once the call stack is empty, drain the microtask queue <b>completely</b>. Microtasks queued meanwhile also run in this same checkpoint.</li>
<li><b>Update the rendering</b> (if a frame is due, ~60Hz): <code>requestAnimationFrame</code> callbacks → style → layout → paint.</li>
<li>Back to step 1. If there is nothing to do, the event loop waits <b>idle</b>.</li>
</ol>
<h4>Task vs microtask — who creates what</h4>
<ul>
<li><b>Task (macrotask)</b>: <code>setTimeout/setInterval</code> callbacks, user input (click, key), network responses, <code>MessageChannel</code>, script load.</li>
<li><b>Microtask</b>: <code>promise.then/catch/finally</code> callbacks, code after <code>await</code>, <code>queueMicrotask</code>, MutationObserver.</li>
<li><b>Neither</b>: <code>requestAnimationFrame</code> — it is part of the rendering step.</li>
</ul>
<h4>Important details (exactly what interviews ask)</h4>
<ul>
<li>The executor of <code>new Promise(executor)</code> runs <b>synchronously</b>. Only the <code>then</code> callbacks are async.</li>
<li><code>await x</code> = the function <b>suspends</b> right there; the rest resumes in a microtask (1 tick for a native promise).</li>
<li><b>Returning a promise</b> from an async function costs 2 extra ticks (<i>NewPromiseResolveThenableJob</i> + then).</li>
<li><code>setTimeout(fn, 0)</code> is not "immediately" — it is "in a later task, once the stack and the microtasks are empty". Nested timers (level &gt; 5) are clamped to 4ms.</li>
<li>Microtasks block rendering too: an infinite microtask loop = a frozen page (<b>starvation</b>). The browser can render between tasks, but not between microtasks.</li>
<li>An uncaught error stops one task, not the event loop.</li>
</ul>
<p class="small"><b>How this lab works:</b> your code runs in a <i>step-able JS interpreter</i> (on top of the acorn AST) whose Promise/async/await behaviour matches the spec + V8 tick for tick (verified against real Node with 40+ ordering tests). Time is <b>virtual</b>: every JS step costs ~0.01ms, <code>heavyWork(ms)</code> moves the clock forward in one step, and <code>fetch(url, {latency})</code> is a simulated network. This is a <b>simplified model</b> — real browsers have several task queues with priorities (Chrome, for example, prioritises input).</p>
`,
  `
<h4>Engine vs Host — sabse pehle ye clear karo</h4>
<p><b>V8 (JS engine)</b> ke paas sirf <b>call stack</b> + <b>heap</b> hai, aur ECMAScript ke <b>jobs</b> (Promise jobs). <code>setTimeout</code>, <code>fetch</code>, DOM events, rendering — ye sab <b>browser (host)</b> deta hai. Event loop bhi <b>HTML spec</b> ka concept hai, JS language ka nahi.</p>
<pre>
 ┌──────────── Browser (host) ────────────────────────────────┐
 │  JS engine (V8)           Web APIs (browser threads)        │
 │  ┌──────────┐   call    ┌──────────────────────────┐        │
 │  │Call Stack│ ───────▶  │ timers · fetch · DOM     │        │
 │  └──────────┘           │ events · rAF             │        │
 │       ▲                 └───────────┬──────────────┘        │
 │       │ event loop                  │ jab kaam ho jaye      │
 │       │                             ▼                       │
 │  Microtask queue  ◀── Promise jobs / queueMicrotask / await │
 │  Task queue(s)    ◀── timer, network, input, message …      │
 │  Rendering        ◀── rAF → style → layout → paint (~16.7ms)│
 └────────────────────────────────────────────────────────────┘
</pre>
<h4>Ek event-loop iteration (HTML spec, simplified)</h4>
<ol>
<li><b>Task</b>: task queue(s) se <b>sirf ek</b> sabse purana runnable task uthao aur chalao (pura <code>&lt;script&gt;</code> bhi ek task hai).</li>
<li><b>Microtask checkpoint</b>: jab call stack khaali ho — microtask queue ko <b>poora khaali</b> karo. Beech mein naye microtasks aaye toh woh bhi isi checkpoint mein.</li>
<li><b>Update the rendering</b> (agar frame due hai, ~60Hz): <code>requestAnimationFrame</code> callbacks → style → layout → paint.</li>
<li>Wapas step 1. Kuch na ho toh event loop <b>idle</b> wait karta hai.</li>
</ol>
<h4>Task vs Microtask — kaun kya banata hai</h4>
<ul>
<li><b>Task (macrotask)</b>: <code>setTimeout/setInterval</code> callback, user input (click, key), network response, <code>MessageChannel</code>, script load.</li>
<li><b>Microtask</b>: <code>promise.then/catch/finally</code> callbacks, <code>await</code> ke baad ka code, <code>queueMicrotask</code>, MutationObserver.</li>
<li><b>Neither</b>: <code>requestAnimationFrame</code> — ye rendering step ka hissa hai.</li>
</ul>
<h4>Zaroori details (yahi interview mein poochhte hain)</h4>
<ul>
<li><code>new Promise(executor)</code> ka executor <b>synchronously</b> chalta hai. Sirf <code>then</code> callbacks async hain.</li>
<li><code>await x</code> = function yahin <b>suspend</b>; baaki code ek microtask mein resume hota hai (native promise ho toh 1 tick).</li>
<li>Async function se <b>promise return</b> karna 2 extra ticks leta hai (<i>NewPromiseResolveThenableJob</i> + then).</li>
<li><code>setTimeout(fn, 0)</code> "turant" nahi — "agle task mein, jab stack + microtasks khaali ho". Nested timers (level &gt; 5) 4ms clamp hote hain.</li>
<li>Microtasks render ko bhi block karte hain: microtask infinite loop = page freeze (<b>starvation</b>). Tasks ke beech browser render kar sakta hai, microtasks ke beech nahi.</li>
<li>Uncaught error ek task ko rokta hai, event loop ko nahi.</li>
</ul>
<p class="small"><b>Ye lab kaise kaam karta hai:</b> tumhara code ek <i>step-able JS interpreter</i> (acorn AST pe) mein chalta hai jiska Promise/async/await behaviour spec + V8 ke tick-for-tick barabar hai (real Node ke saath 40+ ordering tests se verify kiya gaya). Time <b>virtual</b> hai: har JS step ~0.01ms, <code>heavyWork(ms)</code> clock ko ek step mein aage badhata hai; <code>fetch(url, {latency})</code> simulated network hai. Ye <b>simplified model</b> hai — real browsers mein multiple task queues + priorities hoti hain (jaise Chrome input ko priority deta hai).</p>
`
);

export default {
  async mount(el, ctx = {}) {
    await cssReady;
    const restore = ctx.restore || null;
    const p = page({
      eyebrow: 'Browser JS Runtime',
      title: 'Event Loop Core',
      tagline: L(
        'Call stack, **Web APIs**, **task queue** and **microtask queue** — watch step by step what runs when, and test your mental model with **predict mode**.',
        'Call stack, **Web APIs**, **task queue** aur **microtask queue** — step-by-step dekho kaun kab chalta hai, aur apna mental model **predict mode** se test karo.'
      ),
      theory: THEORY,
    });
    el.append(p.root);

    // ---------------------------------------------------------------- state
    let predictOn = false;
    let skipPredictOnce = false; // language switch: show the restored trace instead of a new prediction round
    let restorePicked = null; // language switch in the middle of a prediction: console-line indexes already picked
    let extraEvents = [];
    let prediction = null; // {actual:[], picked:[], pool:[]}
    let predictPanel = null;

    const predictBtn = button('🎯 Predict', () => {
      predictOn = !predictOn;
      predictBtn.classList.toggle('on', predictOn);
      if (!predictOn) mount(predictPanel.body, predictIntro());
      else mount(predictPanel.body, predictIntro());
      predictPanel.root.classList.toggle('hidden', !predictOn && !prediction);
    }, { title: L('Predict the output order first, then check it', 'Pehle output order predict karo, phir check karo') });
    const clickBtn = button('🖱 Simulate click', () => simulateClick(), { title: L("Inject a user click (a task) at the current step's virtual time", 'Current step ke virtual time pe user click (task) inject karo') });

    const lab = createLabShell({
      key: 'browser:event-loop',
      presets: PRESETS,
      toolbar: [predictBtn, clickBtn],
      draw,
      runOptions: () => ({ userEvents: [...(lab?.preset?.userEvents || []), ...extraEvents] }),
      interceptRun: (result) => {
        if (skipPredictOnce) {
          skipPredictOnce = false;
          return false;
        }
        if (!predictOn || result.syntaxError) return false;
        startPrediction(result);
        return true;
      },
      onPreset: () => {
        extraEvents = [];
        prediction = null;
        if (predictPanel) {
          predictPanel.root.classList.toggle('hidden', !predictOn);
          mount(predictPanel.body, predictIntro());
        }
      },
      inspect: inspectItem,
      restore,
    });

    // ---------------------------------------------------------------- right side panels
    const ring = loopDiagram();
    const stackLane = lane({ empty: L('call stack empty', 'call stack khaali'), direction: 'stack' });
    const suspendedBox = h('div', { class: 'bx-suspended' });
    const stackPanel = panel({
      title: 'Call Stack',
      kind: 'stack',
      help: bi(
        '**Call stack** = which code is running right now (execution contexts). The top frame is executing. JS is single-threaded: one stack at a time. Async functions suspended at `await` leave the stack (shown below under "suspended").',
        '**Call stack** = abhi kaun sa code chal raha hai (execution contexts). Top wala frame abhi execute ho raha hai. JS single-threaded hai: ek waqt pe ek hi stack. `await` pe suspend hue async functions stack se hat jaate hain (neeche "suspended" mein).'
      ),
    });
    stackPanel.body.append(stackLane, suspendedBox);

    const webBody = h('div', { class: 'bx-webapis' });
    const webPanel = panel({
      title: 'Web APIs (browser)',
      kind: 'webapi',
      help: bi(
        "This work does **not happen on the JS thread**: the browser's timers, network stack and DOM event system. When the work is done they put the callback into the **task queue**. (The `requestAnimationFrame` list belongs to the rendering step.)",
        'Ye kaam **JS thread pe nahi** hota: browser ke timers, network stack, DOM event system. Kaam khatam hone pe ye callback ko **task queue** mein daalte hain. (`requestAnimationFrame` list rendering step ke liye hai.)'
      ),
    });
    webPanel.body.append(webBody);

    const taskLane = lane({ empty: L('task queue empty', 'task queue khaali') });
    const curTask = h('div', { class: 'bx-running' });
    const taskPanel = panel({
      title: 'Task Queue (macrotasks)',
      kind: 'macro',
      help: bi(
        'In every iteration the event loop takes **only one** task from here — and only when the call stack is empty. Timers, network responses and user input land here.',
        'Event loop har iteration mein yahan se **sirf ek** task uthata hai — tabhi jab call stack khaali ho. Timer, network response, user input yahan aate hain.'
      ),
    });
    taskPanel.body.append(curTask, taskLane);

    const microLane = lane({ empty: L('microtask queue empty', 'microtask queue khaali') });
    const microPanel = panel({
      title: 'Microtask Queue',
      kind: 'micro',
      help: bi(
        'Promise reactions (`then/catch/finally`), `await` continuations, `queueMicrotask`. After every task (and every callback), once the stack is empty, this queue is drained **completely** — including newly added microtasks.',
        'Promise reactions (`then/catch/finally`), `await` continuations, `queueMicrotask`. Har task (aur har callback) ke baad jab stack khaali hota hai, ye queue **poori** khaali ki jaati hai — naye microtasks bhi.'
      ),
    });
    microPanel.body.append(microLane);

    const consolePanel = panel({ title: 'Console', kind: 'stack' });
    consolePanel.body.append(lab.consoleV.root);

    const inspPanel = panel({ title: '🔍 Inspector', kind: 'heap' });
    inspPanel.body.append(lab.inspector.root);

    predictPanel = panel({ title: '🎯 Predict the output', kind: 'tick', className: 'hidden' });
    mount(predictPanel.body, predictIntro());

    const statsRow = h('div', { class: 'bx-stats' });
    const ringPanel = panel({
      title: 'Event loop',
      kind: 'macro',
      help: bi(
        'One iteration: **1 task → all microtasks → render (if a frame is due)**. The glowing station = where the event loop is right now. The virtual clock is in the middle.',
        'Ek iteration: **1 task → saare microtasks → (frame due ho toh) render**. Glow wala station = event loop abhi yahan hai. Beech mein virtual clock.'
      ),
    });
    ringPanel.body.append(ring.root, statsRow);

    const right = h(
      'div',
      { class: 'col gap-12 bx-right' },
      h('div', { class: 'bx-grid2' }, ringPanel.root, stackPanel.root),
      webPanel.root,
      taskPanel.root,
      microPanel.root,
      inspPanel.root
    );
    const leftCol = h('div', { class: 'col gap-12 bx-sticky' }, lab.left, predictPanel.root, consolePanel.root, legend([['Call stack', 'stack'], ['Web APIs', 'webapi'], ['Task', 'macro'], ['Microtask', 'micro'], ['Rendering', 'render']]));
    p.body.append(h('div', { class: 'lab bx-lab' }, leftCol, right));
    const unhover = hoverLinks(right, lab.onRef);
    lab.addCleanup(unhover);

    // ---------------------------------------------------------------- drawing
    function draw(step) {
      ring.update(step);
      mount(statsRow, stat('virtual time', fmtMs(step.time), 'webapi'), stat('phase', phaseLabel(step.phase), 'macro'), stat('tasks queued', String(step.tasks.length), 'macro'), stat('microtasks', String(step.microtasks.length), 'micro'));
      const frames = step.stack;
      renderKeyed(stackLane, frames, (f) => f.id, (f, i) =>
        chip(f.kind === 'global' ? '(global) script' : `${f.name}()`, f.kind === 'native' ? 'pending' : 'stack', {
          sub: f.kind === 'native' ? 'native built-in' : `${f.async ? 'async · ' : ''}line ${f.line ?? '?'}${f.reason === 'microtask' ? ' · from microtask' : f.reason === 'task' ? ' · from task' : f.reason === 'event' ? ' · event listener' : f.reason === 'raf' ? ' · rAF' : ''}`,
          active: i === frames.length - 1,
          onClick: () => lab.inspector.show({ type: 'frame', id: f.id }),
        })
      );
      mount(
        suspendedBox,
        step.suspended.length
          ? [h('div', { class: 'tiny faint' }, L('⏸ Suspended (saved on the heap, not on the stack):', '⏸ Suspended (heap mein saved, stack pe nahi):')), ...step.suspended.map((sf) => chip(`${sf.name}()`, 'micro', { dim: true, sub: `${sf.kind === 'async' ? `await @ line ${sf.line}` : 'generator paused'}${sf.promiseId ? ` · waiting on Promise #${sf.promiseId}` : ''}`, onClick: sf.promiseId ? () => lab.inspector.show({ type: 'obj', id: sf.promiseId }) : null }))]
          : null
      );
      drawWebApis(step);
      renderKeyed(taskLane, step.tasks, (t) => t.id, (t) => chip(t.label, 'macro', { sub: `${t.id} · ${t.source} · queued @${fmtMs(t.at)}`, onClick: () => lab.inspector.show({ type: 'task', id: t.id }) }));
      renderKeyed(microLane, step.microtasks, (m) => m.id, (m) => chip(m.label, 'micro', { sub: `${m.id} · ${m.kind === 'await' ? 'await continuation' : m.kind === 'thenable' ? 'PromiseResolveThenableJob' : m.kind === 'microtask' ? 'queueMicrotask' : 'promise reaction'}`, onClick: () => lab.inspector.show({ type: 'micro', id: m.id }) }));
      const cur = step.current;
      mount(
        curTask,
        cur.task || cur.micro
          ? h('div', { class: 'row gap-8 center wrap small' }, h('span', { class: 'faint' }, L('Running now:', 'Abhi chal raha:')), cur.task ? badge(`${cur.task.id} ${cur.task.label}`, 'macro') : null, cur.micro ? badge(`${cur.micro.id} ${cur.micro.label}`, 'micro') : null)
          : null
      );
      const canClick = step.listeners.some((l) => l.type === 'click');
      clickBtn.disabled = !canClick;
      clickBtn.title = canClick
        ? L(`Inject a user click (a new task) at virtual time ${fmtMs(step.time)} — the trace is recorded again`, `Virtual time ${fmtMs(step.time)} pe user click inject karo (naya task) — trace dobara record hoga`)
        : L('No click listener is registered at this step', 'Is step pe koi click listener registered nahi hai');
    }

    function drawWebApis(step) {
      const rows = [];
      for (const t of step.timers) {
        const pct = t.delay > 0 ? Math.min(100, Math.max(0, ((step.time - t.registeredAt) / t.delay) * 100)) : 100;
        rows.push({
          key: `t${t.id}`,
          node: h('div', { class: `bx-wa k-webapi${t.state === 'queued' ? ' is-done' : ''}`, onClick: () => lab.inspector.show({ type: 'timer', id: t.id }) },
            h('div', { class: 'bx-wa__head' }, h('span', null, `⏱ ${t.type === 'interval' ? 'setInterval' : 'setTimeout'} #${t.id}`), h('span', { class: 'faint' }, `${t.delay}ms${t.clamped ? ' (clamped)' : ''} → fires @${fmtMs(t.fireAt)}`)),
            h('div', { class: 'bx-wa__cb mono small' }, t.cb),
            h('div', { class: 'bx-bar' }, h('div', { class: 'bx-bar__fill', style: { width: `${pct}%` } })),
            t.state === 'queued' ? h('div', { class: 'tiny' }, L('✔ expired → callback is in the task queue', '✔ expired → callback task queue mein')) : null
          ),
        });
      }
      for (const f of step.fetches) {
        const pct = Math.min(100, Math.max(0, ((step.time - f.startAt) / Math.max(0.001, f.doneAt - f.startAt)) * 100));
        rows.push({ key: `f${f.id}`, node: h('div', { class: 'bx-wa k-io' }, h('div', { class: 'bx-wa__head' }, h('span', null, f.kind === 'body' ? `📄 body read` : `🌐 fetch #${f.id}`), h('span', { class: 'faint' }, `${f.state} · done @${fmtMs(f.doneAt)}`)), h('div', { class: 'bx-wa__cb mono small' }, f.url), h('div', { class: 'bx-bar' }, h('div', { class: 'bx-bar__fill', style: { width: `${pct}%` } }))) });
      }
      for (const l of step.listeners) rows.push({ key: `l${l.id}`, node: h('div', { class: 'bx-wa bx-wa--small k-webapi', onClick: l.cbId ? () => lab.inspector.show({ type: 'obj', id: l.cbId }) : null }, h('span', null, `👂 '${l.type}' on ${l.target}`), h('span', { class: 'mono small faint' }, ` → ${l.cb}`)) });
      for (const r of step.raf) rows.push({ key: `r${r.id}`, node: h('div', { class: 'bx-wa bx-wa--small k-render' }, h('span', null, `🎞 rAF #${r.id}`), h('span', { class: 'mono small faint' }, ` → ${r.cb} (next frame)`)) });
      if (!rows.length) {
        mount(webBody, h('div', { class: 'faint small bx-empty' }, L('No timer / request / listener pending', 'Koi timer / request / listener pending nahi')));
        return;
      }
      renderKeyed(webBody, rows, (r) => r.key, (r) => r.node);
    }

    function inspectItem(sel, step) {
      if (sel.type === 'frame') {
        const f = step.stack.find((x) => x.id === sel.id);
        if (!f) return h('div', { class: 'faint small' }, L('This frame is not on the stack at this step (it returned, or has not been called yet).', 'Ye frame is step pe stack pe nahi hai (return ho gaya ya abhi call nahi hua).'));
        const env = step.envs[f.envId];
        return h('div', { class: 'col gap-8' },
          h('b', null, `${f.name}() — execution context`),
          kvTable([['line', String(f.line ?? '-')], ['phase', f.ecPhase], ['this', f.thisV ? valueEl(f.thisV) : '—'], ['why this', rich(f.thisReason || '—')], ['called from', f.callLine ? `line ${f.callLine}` : f.reason || '—']]),
          env ? h('div', null, h('div', { class: 'tiny faint' }, `Scope: ${env.name}`), kvTable(env.vars.map(([n, b]) => [`${n} (${b.k})`, valueEl(b.v)]))) : null);
      }
      if (sel.type === 'task') {
        const t = step.tasks.find((x) => x.id === sel.id);
        if (!t) return h('div', { class: 'faint small' }, L('This task is no longer in the queue (it ran or was cancelled).', 'Ye task ab queue mein nahi hai (chal chuka ya cancel hua).'));
        return h('div', { class: 'col gap-8' }, kvTable([['task', t.id], ['source', t.source], ['label', t.label], ['queued at', fmtMs(t.at)]]), t.cbId ? objectDetails(step, t.cbId) : null);
      }
      if (sel.type === 'micro') {
        const m = step.microtasks.find((x) => x.id === sel.id);
        if (!m) return h('div', { class: 'faint small' }, L('This microtask is no longer in the queue (it already ran).', 'Ye microtask ab queue mein nahi hai (chal chuka).'));
        return h('div', { class: 'col gap-8' }, kvTable([['microtask', m.id], ['kind', m.kind], ['job', m.label], ['queued at', fmtMs(m.at)], ['derived promise', m.promiseId ? `#${m.promiseId}` : '—']]), m.handlerId ? objectDetails(step, m.handlerId) : null);
      }
      if (sel.type === 'timer') {
        const t = step.timers.find((x) => x.id === sel.id);
        if (!t) return h('div', { class: 'faint small' }, L('The timer is no longer in the Web APIs (it fired or was cleared).', 'Timer ab Web APIs mein nahi hai (fire ho gaya ya clear hua).'));
        return h('div', { class: 'col gap-8' }, kvTable([['timer', `#${t.id} (${t.type})`], ['delay', `${t.delay}ms${t.clamped ? ' (4ms clamp)' : ''}`], ['registered', fmtMs(t.registeredAt)], ['fires at', fmtMs(t.fireAt)], ['state', t.state], ['registered at line', String(t.line ?? '-')]]), t.cbId ? objectDetails(step, t.cbId) : null);
      }
      return null;
    }

    function simulateClick() {
      const step = lab.step;
      if (!step) return;
      const l = step.listeners.find((x) => x.type === 'click');
      if (!l) return;
      const selector = l.target.startsWith('#') ? l.target : l.target.replace(/[<>]/g, '');
      extraEvents.push({ at: step.time, selector, type: 'click' });
      lab.run({ startAt: lab.index });
    }

    // ---------------------------------------------------------------- predict mode
    function predictIntro() {
      return h(
        'div',
        { class: 'small muted' },
        rich(
          L(
            '**Predict mode ON**: press ▶ Run — the trace is recorded but not shown. You get the output lines shuffled; click them in the order you think they will be printed. Then **Check** — the step where your mental model differed opens up.',
            '**Predict mode ON**: ▶ Run dabao — trace record hoga par dikhaya nahi jayega. Output lines shuffled milengi; unhe us order mein click karo jis order mein tumhe lagta hai woh print hongi. Phir **Check** — jahan tumhara mental model alag hua, wahi step khulega.'
          )
        )
      );
    }
    function startPrediction(result) {
      const actual = result.console.filter((l) => ['log', 'info', 'warn', 'error'].includes(l.kind)).map((l, i) => ({ text: String(T(l.text)), kind: l.kind, step: l.step, idx: i }));
      if (!actual.length) {
        mount(predictPanel.body, h('div', { class: 'small' }, L('This code prints nothing to the console — nothing to predict. Look at it in normal mode.', 'Is code ka koi console output nahi hai — predict karne ko kuch nahi. Normal mode mein dekho.')));
        lab.player.load(result.steps);
        return;
      }
      const pool = [...actual].sort((a, b) => hash(a.text + a.idx) - hash(b.text + b.idx));
      prediction = { actual, pool, picked: [] };
      if (restorePicked) {
        // same program → same console lines (only their language may differ), so indexes map 1:1
        if (restorePicked.every((i) => actual[i])) prediction.picked = restorePicked.map((i) => actual[i]);
        restorePicked = null;
      }
      lab.player.load([]);
      lab.explain.set({
        title: L('🎯 Predict', '🎯 Predict karo'),
        text: L(
          'In the panel on the right/below, **click the lines in the order** you think they will be printed to the console.',
          'Right/neeche wale panel mein lines ko **us order mein click karo** jis order mein tumhe lagta hai console mein print hongi.'
        ),
        icon: '🎯',
        kind: 'tick',
      });
      lab.consoleV.render([{ kind: 'sys', text: '(hidden until you check your prediction)' }]);
      predictPanel.root.classList.remove('hidden');
      drawPrediction(result);
    }
    function drawPrediction(result) {
      const { pool, picked, actual } = prediction;
      const remaining = pool.filter((x) => !picked.includes(x));
      const pickedList = h('ol', { class: 'bx-pred-list' }, picked.map((x) => h('li', null, h('code', null, x.text))));
      const chips = h('div', { class: 'bx-pred-pool' }, remaining.map((x) => h('button', { class: 'bx-pred-chip', type: 'button', onClick: () => { picked.push(x); drawPrediction(result); } }, x.text)));
      const done = picked.length === actual.length;
      mount(predictPanel.body,
        h('div', { class: 'small muted' }, L(`Pick the order (${picked.length}/${actual.length}):`, `Order chuno (${picked.length}/${actual.length}):`)),
        remaining.length ? chips : null,
        pickedList,
        h('div', { class: 'row gap-8' },
          button('↶ Undo', () => { picked.pop(); drawPrediction(result); }, { small: true, disabled: !picked.length }),
          button('Reset', () => { picked.length = 0; drawPrediction(result); }, { small: true }),
          button('✔ Check', () => checkPrediction(result), { small: true, variant: 'primary', disabled: !done }),
          button('Skip → show trace', () => { prediction = null; mount(predictPanel.body, predictIntro()); lab.player.load(result.steps); }, { small: true, variant: 'ghost' })));
    }
    function checkPrediction(result) {
      const { picked, actual } = prediction;
      prediction.checked = true;
      let firstWrong = -1;
      const rows = actual.map((a, i) => {
        const ok = picked[i] && picked[i].text === a.text;
        if (!ok && firstWrong < 0) firstWrong = i;
        return h('tr', { class: ok ? 'bx-ok' : 'bx-bad' }, h('td', null, ok ? '✅' : '❌'), h('td', null, h('code', null, picked[i]?.text ?? '—')), h('td', null, h('code', null, a.text)));
      });
      const table = h('table', { class: 'data-table bx-pred-table' }, h('thead', null, h('tr', null, h('th', null, ''), h('th', null, L('Your guess', 'Tumhara guess')), h('th', null, 'Actual'))), h('tbody', null, rows));
      lab.player.load(result.steps);
      let msg;
      if (firstWrong < 0)
        msg = h(
          'div',
          { class: 'bx-banner bx-banner--ok' },
          rich(L('🎉 **Perfect!** Your mental model is exactly right. Now step through to see why the engine produced this order.', '🎉 **Perfect!** Tumhara mental model bilkul sahi hai. Ab step-by-step dekho ki engine ne ye order kyun banaya.'))
        );
      else {
        const a = actual[firstWrong];
        const stepIdx = Math.min(a.step, result.steps.length - 1);
        msg = h('div', { class: 'bx-banner bx-banner--warn' },
          rich(
            L(
              `Your model differed at position **${firstWrong + 1}**: you expected \`${picked[firstWrong]?.text}\`, but \`${a.text}\` was actually printed.`,
              `Position **${firstWrong + 1}** pe model alag hua: tumne \`${picked[firstWrong]?.text}\` socha, lekin actually \`${a.text}\` print hua.`
            )
          ),
          h('div', { class: 'row gap-8', style: 'margin-top:6px' }, button('⏩ Jump to that step', () => lab.player.goto(stepIdx), { small: true, variant: 'primary' })));
        lab.player.goto(stepIdx);
        const exp = picked[firstWrong];
        lab.explain.set({ title: L(`🎯 This is where your model differed (position ${firstWrong + 1})`, `🎯 Yahan tumhara model alag hua (position ${firstWrong + 1})`), text: whyDiverged(result, a, exp), icon: '🎯', kind: 'tick' });
      }
      mount(predictPanel.body, msg, table, h('div', { class: 'row gap-8' }, button('🔁 Try again', () => { prediction.picked = []; prediction.checked = false; drawPrediction(result); }, { small: true })));
    }

    // language switch: bring back predict mode, simulated clicks and the player step
    if (restore) {
      if (Array.isArray(restore.extraEvents)) extraEvents = restore.extraEvents.slice();
      if (restore.predictOn) {
        predictOn = true;
        predictBtn.classList.add('on');
        predictPanel.root.classList.remove('hidden');
        skipPredictOnce = !restore.predicting; // a running prediction round continues; otherwise show the trace
        if (restore.predicting && Array.isArray(restore.picked)) restorePicked = restore.picked;
      }
    }

    // initial run so the page isn't empty
    if (!predictOn || restore) lab.run(restore?.step > 0 ? { startAt: restore.step } : {});

    return {
      unmount() {
        lab.destroy();
      },
      getState() {
        const predicting = !!prediction && !prediction.checked;
        return { ...lab.state(), predictOn, predicting, picked: predicting ? prediction.picked.map((x) => x.idx) : null, extraEvents };
      },
      getContext() {
        const s = lab.step;
        let extra = '';
        if (prediction?.picked?.length) extra += `My prediction: ${prediction.picked.map((x) => x.text).join(' | ')}\nActual: ${prediction.actual.map((x) => x.text).join(' | ')}\n`;
        if (s) extra += `Event loop phase: ${phaseLabel(s.phase)}; suspended async fns: ${s.suspended.map((x) => x.name).join(', ') || 'none'}; listeners: ${s.listeners.map((l) => `${l.type}@${l.target}`).join(', ') || 'none'}`;
        return lab.context(extra);
      },
    };
  },
};

function phaseOf(result, entry) {
  const st = result.steps[Math.min(entry.step, result.steps.length - 1)];
  const ph = st?.phase || '';
  if (ph === 'script') return 'sync';
  if (ph === 'microtasks') return 'micro';
  if (ph.startsWith('render')) return 'raf';
  return 'task';
}
const PH_NAME = {
  sync: bi('synchronous script code', 'synchronous script code'),
  micro: bi('a **microtask** (Promise then / after await / queueMicrotask)', 'ek **microtask** (Promise then / await ke baad / queueMicrotask)'),
  task: bi('a **task** (timer / event / network callback)', 'ek **task** (timer / event / network callback)'),
  raf: bi('a **requestAnimationFrame** callback (rendering step)', 'ek **requestAnimationFrame** callback (rendering step)'),
};

/** explain why the actual line came before the predicted one */
function whyDiverged(result, actual, predicted) {
  const pa = phaseOf(result, actual);
  const pp = predicted ? phaseOf(result, predicted) : null;
  let why;
  if (pa === 'sync') why = L('Synchronous code (the current script/task) runs **to completion first** — no callback (microtask or task) can run until the call stack is empty.', 'Synchronous code (current script/task) **pehle poora** chalta hai — koi bhi callback (microtask ya task) tab tak nahi chal sakta jab tak call stack khaali na ho.');
  else if (pa === 'micro' && pp === 'task') why = L('Microtasks are drained completely **right after the current task** (as soon as the stack is empty) — **before** any new task (setTimeout, click…), even a 0ms timer.', 'Microtasks **current task ke turant baad** (stack khaali hote hi) poore drain hote hain — kisi bhi naye task (setTimeout, click…) se **pehle**, chahe timer 0ms ka ho.');
  else if (pa === 'micro' && pp === 'micro') why = L('Both are microtasks: the order is **FIFO** + how many ticks each took — every `.then` is one tick, `await` (native promise) is 1 tick, and **returning/resolving** with a promise costs 2 extra ticks (PromiseResolveThenableJob). Watch the queue in the steps.', 'Dono microtasks hain: order **FIFO** + kitne ticks lage — har `.then` ek tick, `await` (native promise) 1 tick, aur promise **return/resolve** karna 2 extra ticks (PromiseResolveThenableJob). Steps mein queue dekho.');
  else if (pa === 'micro' && pp === 'raf') why = L('Microtasks run right after the task; rAF runs only in the rendering step of the next **frame**.', 'Microtasks task ke turant baad chalte hain; rAF sirf agle **frame** ke rendering step mein.');
  else if (pa === 'task' && pp === 'task') why = L('Both are tasks: the timer that **expired first** (delay + registration time), or the task that entered the queue first, runs first — one task per iteration.', 'Dono tasks hain: jo timer **pehle expire** hua (delay + register time) ya jo task queue mein pehle aaya woh pehle — ek iteration mein ek task.');
  else if (pa === 'task' && pp === 'raf') why = L('No frame was due at that moment (vsync every ~16.7ms), so the event loop ran the ready **task** first; rAF waits for the next rendering opportunity.', 'Is waqt frame due nahi tha (vsync ~16.7ms pe), isliye event loop ne pehle ready **task** chala diya; rAF agle rendering opportunity pe.');
  else if (pa === 'raf') why = L('A frame was due, so the event loop ran the rendering step (rAF callbacks).', 'Frame due ho gaya tha, isliye event loop ne rendering step (rAF callbacks) chalaya.');
  else why = L(`The actual line was printed by ${T(PH_NAME[pa])}.`, `Actual line ${T(PH_NAME[pa])} mein print hui.`);
  return L(
    `You expected \`${predicted?.text ?? '—'}\` here (it is printed by ${pp ? T(PH_NAME[pp]) : '?'}), but \`${actual.text}\` came first — that is ${T(PH_NAME[pa])}.\n**Why?** ${why}\nNow use ◀ ▶ to look at the nearby steps.`,
    `Tumne socha \`${predicted?.text ?? '—'}\` yahan aayega (woh ${pp ? T(PH_NAME[pp]) : '?'} se print hota hai), lekin pehle \`${actual.text}\` aaya — ye ${T(PH_NAME[pa])} hai.\n**Kyun?** ${why}\nAb ◀ ▶ se aas-paas ke steps dekho.`
  );
}

function hash(str) {
  let x = 2166136261;
  for (let i = 0; i < str.length; i++) x = Math.imul(x ^ str.charCodeAt(i), 16777619);
  return x >>> 0;
}

export function phaseLabel(ph) {
  if (!ph) return '—';
  if (ph === 'script') return 'script task';
  if (ph === 'task') return 'task';
  if (ph === 'microtasks') return 'microtasks';
  if (ph === 'idle') return 'idle / next task';
  if (ph === 'done') return 'idle (all done)';
  if (ph === 'stopped') return 'stopped';
  if (ph.startsWith('render:')) return `rendering: ${ph.slice(7)}`;
  return ph;
}

/** circular event-loop diagram (SVG) */
export function loopDiagram() {
  const W = 260;
  const H = 210;
  const cx = 130;
  const cy = 104;
  const R = 74;
  const pt = (deg) => [cx + R * Math.cos((deg * Math.PI) / 180), cy + R * Math.sin((deg * Math.PI) / 180)];
  const stations = [
    { id: 'task', label: 'Task', sub: '1 task', deg: -90, kind: 'macro' },
    { id: 'micro', label: 'Microtasks', sub: 'drain all', deg: 30, kind: 'micro' },
    { id: 'render', label: 'Render', sub: 'if frame due', deg: 150, kind: 'render' },
  ];
  const arc = (a, b) => {
    const [x1, y1] = pt(a + 22);
    const [x2, y2] = pt(b - 22);
    return `M ${x1} ${y1} A ${R} ${R} 0 0 1 ${x2} ${y2}`;
  };
  const defs = s('defs', null, s('marker', { id: 'bx-arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, s('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'bx-ring__arrowhead' })));
  const track = s('circle', { cx, cy, r: R, class: 'bx-ring__track' });
  const arrows = [arc(-90, 30), arc(30, 150), arc(150, 270)].map((d) => s('path', { d, class: 'bx-ring__arc', 'marker-end': 'url(#bx-arrow)' }));
  const nodes = stations.map((st) => {
    const [x, y] = pt(st.deg);
    const g = s('g', { class: `bx-ring__st k-${st.kind}`, transform: `translate(${x} ${y})` },
      s('rect', { x: -46, y: -19, width: 92, height: 38, rx: 9 }),
      s('text', { y: -2, class: 'bx-ring__label' }, st.label),
      s('text', { y: 12, class: 'bx-ring__sub' }, st.sub));
    st.g = g;
    st.subEl = g.lastChild;
    return g;
  });
  const center1 = s('text', { x: cx, y: cy - 4, class: 'bx-ring__center' }, '0ms');
  const center2 = s('text', { x: cx, y: cy + 13, class: 'bx-ring__center2' }, '');
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'bx-ring', role: 'img', 'aria-label': 'Event loop cycle' }, defs, track, ...arrows, ...nodes, center1, center2);
  return {
    root: h('div', { class: 'bx-ring-wrap' }, svg),
    update(step) {
      const ph = step.phase || '';
      const active = ph === 'script' || ph === 'task' ? 'task' : ph === 'microtasks' ? 'micro' : ph.startsWith('render') ? 'render' : null;
      for (const st of stations) {
        st.g.classList.toggle('is-active', st.id === active);
        if (st.id === 'task') st.subEl.textContent = step.current?.task ? (step.current.task.source === 'script' ? '<script>' : step.current.task.source) : `${step.tasks.length} queued`;
        if (st.id === 'micro') st.subEl.textContent = `${step.microtasks.length} queued`;
        if (st.id === 'render') st.subEl.textContent = ph.startsWith('render:') ? ph.slice(7) : step.render?.needsRender ? 'needed' : 'not needed';
      }
      center1.textContent = fmtMs(step.time);
      center2.textContent = active ? '' : ph === 'done' ? 'idle ✓' : ph === 'stopped' ? 'stopped' : 'waiting…';
    },
  };
}
