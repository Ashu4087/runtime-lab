// Browser JS Runtime → Rendering Pipeline
import { h, s, mount, page, panel, lane, chip, renderKeyed, button, kvTable, rich, badge, tabs, legend, select, helpTip, L, T, bi } from '../../shared/ui.js';
import { createLabShell, cssReady, fmtMs, hoverLinks, stat } from './common.js';
import { FRAME_MS } from './engine/index.js';
import { phaseLabel } from './event-loop.js';

const PRESETS = [
  {
    id: 'loading',
    label: bi('1 · "Loading…" never shows up', '1 · "Loading…" kabhi dikhta hi nahi'),
    note: bi(
      'The DOM changed twice, but **paint** happened only after the task finished → the screen goes straight to "Done". Look at the dropped frames in the timeline.',
      'DOM 2 baar badla, lekin **paint** sirf task khatam hone ke baad hua → screen pe seedha "Done". Timeline mein dropped frames dekho.'
    ),
    code: bi(
      `
const status = document.getElementById('status');

status.textContent = 'Loading…';   // DOM changed (in memory)
heavyWork(1000);                   // main thread busy for 1s (long task)
status.textContent = 'Done ✅';     // changed again

// Screen panel: was "Loading…" ever painted?
`,
      `
const status = document.getElementById('status');

status.textContent = 'Loading…';   // DOM badla (memory mein)
heavyWork(1000);                   // main thread 1s busy (long task)
status.textContent = 'Done ✅';     // phir badla

// Screen panel: kya "Loading…" kabhi paint hua?
`
    ),
  },
  {
    id: 'loading-timeout',
    label: bi('2 · Not even with setTimeout(0)?!', '2 · setTimeout(0) se bhi nahi dikha?!'),
    note: bi(
      'The timer task is ready at ~0ms, the frame at 16.7ms — the event loop runs **the timer first**. Paint never got a chance.',
      'Timer task ~0ms pe ready hai, frame 16.7ms pe — event loop **pehle timer** chala deta hai. Paint ka mauka hi nahi mila.'
    ),
    code: `
const status = document.getElementById('status');
status.textContent = 'Loading…';

setTimeout(() => {
  heavyWork(1000);
  status.textContent = 'Done ✅';
}, 0);
`,
  },
  {
    id: 'loading-raf',
    label: bi('3 · Fix: rAF + setTimeout (give paint a chance)', '3 · Fix: rAF + setTimeout (paint ka mauka do)'),
    note: bi(
      '`requestAnimationFrame` runs **before** paint; a `setTimeout` inside it → the heavy work lands in a task **after the frame is painted**. Now "Loading…" shows up.',
      '`requestAnimationFrame` paint se **pehle** chalta hai; uske andar `setTimeout` → heavy kaam **frame paint hone ke baad** wale task mein. Ab "Loading…" dikhega.'
    ),
    code: bi(
      `
const status = document.getElementById('status');
status.textContent = 'Loading…';

requestAnimationFrame(() => {
  // this frame is about to be painted (with "Loading…")
  setTimeout(() => {
    heavyWork(1000);
    status.textContent = 'Done ✅';
  }, 0);
});
`,
      `
const status = document.getElementById('status');
status.textContent = 'Loading…';

requestAnimationFrame(() => {
  // ye frame abhi paint hone wala hai ("Loading…" ke saath)
  setTimeout(() => {
    heavyWork(1000);
    status.textContent = 'Done ✅';
  }, 0);
});
`
    ),
  },
  {
    id: 'thrash',
    label: '4 · Layout thrashing (write → read loop)',
    note: bi(
      'Every iteration **writes** a style and then **reads** `offsetWidth` → a **forced synchronous layout** every time (100 times!). Red blocks in the timeline, and the task becomes a **long task** → dropped frames.',
      'Har iteration mein style **write** phir `offsetWidth` **read** → har baar **forced synchronous layout** (100 baar!). Timeline mein laal blocks, aur task **long task** ban jata hai → frame drop.'
    ),
    code: `
const box = document.getElementById('box');

for (let i = 0; i < 100; i++) {
  box.style.width = (100 + i) + 'px';   // write → layout dirty
  const w = box.offsetWidth;             // read → FORCED layout
}
console.log('done');
`,
  },
  {
    id: 'batched',
    label: bi('5 · Fix: reads first, then writes', '5 · Fix: pehle reads, phir writes'),
    note: bi(
      'All reads together, all writes together → only **one** layout (in the frame). Compare the forced layout count with preset 4.',
      'Reads ek saath, writes ek saath → sirf **ek** layout (frame mein). Preset 4 se forced layout count compare karo.'
    ),
    code: bi(
      `
const box = document.getElementById('box');

const start = box.offsetWidth;          // 1 read (layout is clean → cheap)
for (let i = 0; i < 100; i++) {
  box.style.width = (start + i) + 'px';  // only writes
}
console.log('done');
`,
      `
const box = document.getElementById('box');

const start = box.offsetWidth;          // 1 read (layout clean hai → sasta)
for (let i = 0; i < 100; i++) {
  box.style.width = (start + i) + 'px';  // sirf writes
}
console.log('done');
`
    ),
  },
  {
    id: 'raf-vs-timeout',
    label: '6 · Animation: rAF vs setTimeout',
    note: bi(
      'rAF runs right before every frame (1 update/frame). `setTimeout(10)` is not aligned with frames → some frames get 2 updates (wasted), some get 0 (stutter).',
      'rAF har frame se theek pehle chalta hai (1 update/frame). `setTimeout(10)` frames se align nahi → kuch frames mein 2 updates (wasted), kuch mein 0 (stutter).'
    ),
    code: `
const box = document.getElementById('box');
let x = 0, frames = 0;

function animateRAF() {
  x += 5;
  box.style.transform = 'translateX(' + x + 'px)';
  if (++frames < 6) requestAnimationFrame(animateRAF);
}
requestAnimationFrame(animateRAF);

let y = 0, ticks = 0;
const title = document.getElementById('title');
function animateTimeout() {
  y += 1;
  title.style.marginLeft = y + 'px';
  if (++ticks < 10) setTimeout(animateTimeout, 10);
}
setTimeout(animateTimeout, 10);
`,
  },
  {
    id: 'chunks',
    label: bi('7 · Break a long task into chunks', '7 · Long task ko chunks mein todo'),
    note: bi(
      '240ms of work in one go = one **long task** + jank. 6 × 40ms chunks with `setTimeout` → every chunk < 50ms (not a long task), and the browser can **render** in between (progress is visible).',
      '240ms ka kaam ek saath = ek **long task** + jank. 6 × 40ms chunks with `setTimeout` → har chunk < 50ms (long task nahi), aur beech mein browser **render** kar sakta hai (progress dikhta hai).'
    ),
    code: bi(
      `
const status = document.getElementById('status');
let done = 0;

function processChunk() {
  heavyWork(40);                 // a 40ms chunk (< 50ms long-task limit)
  done++;
  status.textContent = 'Progress: ' + done * 40 + '/240 ms';
  if (done < 6) setTimeout(processChunk, 0);   // let the browser breathe
}
processChunk();
`,
      `
const status = document.getElementById('status');
let done = 0;

function processChunk() {
  heavyWork(40);                 // 40ms ka chunk (< 50ms long-task limit)
  done++;
  status.textContent = 'Progress: ' + done * 40 + '/240 ms';
  if (done < 6) setTimeout(processChunk, 0);   // browser ko saans lene do
}
processChunk();
`
    ),
  },
  {
    id: 'transform',
    label: '8 · transform vs width (composite-only)',
    note: bi(
      'Changing `width` → style + **layout** + paint. `transform`/`opacity` → only **composite** (GPU). Watch the pipeline chips.',
      '`width` badalna → style + **layout** + paint. `transform`/`opacity` → sirf **composite** (GPU). Pipeline chips dekho.'
    ),
    code: `
const box = document.getElementById('box');

requestAnimationFrame(() => {
  box.style.width = '200px';            // geometry → layout + paint
  requestAnimationFrame(() => {
    box.style.transform = 'translateX(60px)';  // composite only
    requestAnimationFrame(() => {
      box.style.background = '#ff5c8a';  // paint (no layout)
    });
  });
});
`,
  },
  {
    id: 'raf-order',
    label: bi('9 · Order of rAF, microtasks and timers', '9 · rAF, microtasks aur timers ka order'),
    note: bi(
      'Microtasks are drained between rAF callbacks too. setTimeout(0) usually runs before rAF (the frame is due at 16.7ms).',
      'rAF callbacks ke beech bhi microtasks drain hote hain. setTimeout(0) aam taur pe rAF se pehle (frame 16.7ms pe due hai).'
    ),
    code: `
requestAnimationFrame(() => {
  console.log('rAF 1');
  Promise.resolve().then(() => console.log('microtask from rAF 1'));
});
requestAnimationFrame(() => console.log('rAF 2'));

setTimeout(() => console.log('setTimeout 0'), 0);
Promise.resolve().then(() => console.log('microtask from script'));
console.log('script');
`,
  },
  {
    id: 'click-jank',
    label: bi('10 · Input delay: a click during a long task', '10 · Input delay: long task ke dauraan click'),
    note: bi(
      'The user clicked at 20ms, but the main thread was busy for 400ms → the handler ran **late** (poor INP). Inject more clicks from the toolbar.',
      'User ne 20ms pe click kiya, lekin main thread 400ms busy tha → handler **late** chala (poor INP). Toolbar se aur clicks inject karo.'
    ),
    userEvents: [{ at: 20, selector: '#btn', type: 'click' }],
    code: bi(
      `
const btn = document.getElementById('btn');
const status = document.getElementById('status');

btn.addEventListener('click', () => {
  status.textContent = 'Clicked at ' + Math.round(performance.now()) + 'ms';
  console.log('click handled at', Math.round(performance.now()), 'ms');
});

heavyWork(400);   // heavy work during page load
`,
      `
const btn = document.getElementById('btn');
const status = document.getElementById('status');

btn.addEventListener('click', () => {
  status.textContent = 'Clicked at ' + Math.round(performance.now()) + 'ms';
  console.log('click handled at', Math.round(performance.now()), 'ms');
});

heavyWork(400);   // page load pe bhaari kaam
`
    ),
  },
];

const THEORY = bi(
  `
<h4>The pixel pipeline — from the DOM to the screen</h4>
<pre>
 JS (task)  →  rAF callbacks  →  Style  →  Layout  →  Paint  →  Composite  → 🖥
 change DOM     animation logic   CSS match  geometry    pixels     layers (GPU)
</pre>
<p>This "update the rendering" step happens <b>inside</b> the event loop — <b>between tasks</b>, whenever there is a rendering opportunity (every <b>16.7ms</b> at ~60Hz, 8.3ms at 120Hz). While JS is running (a task or microtasks) the browser <b>cannot paint</b> — so no matter how often you change the DOM, the user only sees the final state at frame time.</p>
<h4>Frame budget and jank</h4>
<ul>
<li>60fps = ~16.7ms per frame — for JS + style + layout + paint together. A task &gt; <b>50ms</b> = a <b>long task</b> (Chrome reports it); during it frames are <b>dropped</b> and input (clicks) is handled late (bad INP).</li>
<li><b>Fix</b>: break the work into chunks (<code>setTimeout</code>, <code>scheduler.yield()</code>), move it to a Web Worker, or animate with <code>transform/opacity</code>, which run on the compositor thread.</li>
</ul>
<h4>Forced synchronous layout / layout thrashing</h4>
<p>After a DOM write (style/size/text) the layout becomes "dirty". If the script then immediately <b>reads</b> geometry such as <code>offsetWidth</code>, <code>getBoundingClientRect()</code> or <code>getComputedStyle</code>, the browser has to stop waiting for the frame and do layout <b>right now</b>. write→read→write→read in a loop = <b>thrashing</b>. Do all reads first, then all writes (or put the writes in rAF).</p>
<h4>requestAnimationFrame</h4>
<p>A rAF callback is neither a task nor a microtask — it runs at the <b>start</b> of the next frame's rendering step (right before style/layout), at most once per frame per callback. For animation it beats <code>setTimeout(16)</code>: it is aligned with frames, and it pauses in background tabs.</p>
<h4>Which CSS property triggers what</h4>
<ul>
<li><code>width, height, top, margin, font-size, text</code> → Layout + Paint + Composite</li>
<li><code>color, background, box-shadow</code> → Paint + Composite</li>
<li><code>transform, opacity</code> → Composite only (the cheapest)</li>
</ul>
<p class="small"><b>Simplified model</b>: in the simulated tab time is virtual; the cost of style/layout/paint is estimated from the DOM size, layout is a simple block model, and raster/compositor threads are shown on the main-thread timeline. The <b>Real browser experiment</b> tab measures real frames in your actual browser.</p>
`,
  `
<h4>Pixel pipeline — DOM se screen tak</h4>
<pre>
 JS (task)  →  rAF callbacks  →  Style  →  Layout  →  Paint  →  Composite  → 🖥
 DOM badlo      animation logic   CSS match  geometry    pixels     layers (GPU)
</pre>
<p>Ye "update the rendering" step event loop ke <b>andar</b> hota hai — <b>tasks ke beech</b>, jab rendering opportunity ho (~60Hz par har <b>16.7ms</b>, 120Hz par 8.3ms). Jab tak JS chal raha hai (task ya microtasks), browser <b>paint nahi kar sakta</b> — isliye DOM kitni bhi baar badlo, user ko sirf frame ke time wali final state dikhti hai.</p>
<h4>Frame budget aur jank</h4>
<ul>
<li>60fps = har frame ke liye ~16.7ms — usme JS + style + layout + paint sab. Ek task &gt; <b>50ms</b> = <b>long task</b> (Chrome isse report karta hai); is dauraan frames <b>drop</b> hote hain aur input (click) late handle hota hai (INP kharab).</li>
<li><b>Fix</b>: kaam ko chunks mein todo (<code>setTimeout</code>, <code>scheduler.yield()</code>), Web Worker mein bhejo, ya animation ke liye <code>transform/opacity</code> use karo jo compositor thread pe chalti hai.</li>
</ul>
<h4>Forced synchronous layout / layout thrashing</h4>
<p>DOM write (style/size/text) ke baad layout "dirty" ho jata hai. Agar script turant <code>offsetWidth</code>, <code>getBoundingClientRect()</code>, <code>getComputedStyle</code> jaisi geometry <b>padhe</b>, toh browser ko frame ka wait chhod ke <b>abhi</b> layout karna padta hai. Loop mein write→read→write→read = <b>thrashing</b>. Pehle saare reads, phir saare writes (ya writes rAF mein).</p>
<h4>requestAnimationFrame</h4>
<p>rAF callback na task hai na microtask — woh agle frame ke rendering step ki <b>shuruaat</b> mein chalta hai (style/layout se theek pehle), har frame max ek baar per callback. Animation ke liye <code>setTimeout(16)</code> se behtar: frames ke saath aligned, aur background tab mein pause.</p>
<h4>Kaunsa CSS property kya trigger karta hai</h4>
<ul>
<li><code>width, height, top, margin, font-size, text</code> → Layout + Paint + Composite</li>
<li><code>color, background, box-shadow</code> → Paint + Composite</li>
<li><code>transform, opacity</code> → sirf Composite (sabse sasta)</li>
</ul>
<p class="small"><b>Simplified model</b>: simulated tab mein time virtual hai; style/layout/paint ka cost DOM size se estimate hota hai, layout ek simple block model hai, aur raster/compositor threads ko main-thread timeline pe hi dikhaya gaya hai. <b>Real browser experiment</b> tab tumhare actual browser mein real frames measure karta hai.</p>
`
);

const EV_COLOR = { script: 'var(--c-macro)', task: 'var(--c-macro)', micro: 'var(--c-micro)', raf: 'color-mix(in srgb, var(--c-render) 60%, var(--panel))', style: 'color-mix(in srgb, var(--c-render) 45%, var(--c-webapi))', layout: 'color-mix(in srgb, var(--c-render) 75%, var(--c-webapi))', paint: 'var(--c-render)', composite: 'color-mix(in srgb, var(--c-render) 50%, var(--c-io))', forced: 'var(--err)', heavy: 'color-mix(in srgb, var(--c-macro) 70%, #000)' };

export default {
  async mount(el, ctx = {}) {
    await cssReady;
    const restore = ctx.restore || null;
    const p = page({
      eyebrow: 'Browser JS Runtime',
      title: 'Rendering Pipeline',
      tagline: L(
        '**rAF → style → layout → paint → composite**, frame budget (16.7ms), dropped frames, layout thrashing — step by step on a simulated timeline, plus a **real browser experiment**.',
        '**rAF → style → layout → paint → composite**, frame budget (16.7ms), dropped frames, layout thrashing — simulated timeline pe step-by-step, aur ek **real browser experiment** bhi.'
      ),
      theory: THEORY,
    });
    el.append(p.root);
    let extraEvents = [];
    let realCleanup = null;
    let realApi = null; // { state() } of the real experiment (once its tab was opened)

    const clickBtn = button('🖱 Simulate click', () => {
      const st = lab.step;
      if (!st) return;
      extraEvents.push({ at: st.time, selector: '#btn', type: 'click' });
      lab.run({ startAt: lab.index });
    }, { title: L('Inject a user click on #btn at the current virtual time', 'Current virtual time pe #btn pe user click inject karo') });

    const lab = createLabShell({
      key: 'browser:render',
      presets: PRESETS,
      draw,
      toolbar: [clickBtn],
      runOptions: () => ({ userEvents: [...(lab?.preset?.userEvents || []), ...extraEvents] }),
      onPreset: () => (extraEvents = []),
      onResult: (r) => timeline.setResult(r),
      restore,
    });

    // ---------------------------------------------------------------- panels
    const timeline = frameTimeline((stepIdx) => lab.player.goto(stepIdx));
    const tlPanel = panel({
      title: 'Frame timeline (virtual time)',
      kind: 'render',
      help: bi(
        'Top row = the **main thread** (task, microtasks, rAF, style, layout, paint). Below = **frames**: dotted lines = vsync (every 16.7ms), green = a frame was painted, red ✗ = a frame was **dropped** (a render was needed but the main thread was busy). Red border = **long task** (>50ms). Click a block → jump to that step.',
        'Upar row = **main thread** (task, microtasks, rAF, style, layout, paint). Neeche = **frames**: dotted lines = vsync (har 16.7ms), hara = frame paint hua, laal ✗ = frame **drop** hua (render chahiye tha par main thread busy). Laal border = **long task** (>50ms). Block pe click → us step pe jao.'
      ),
    });
    tlPanel.body.append(timeline.root);

    const pipeline = h('div', { class: 'bx-pipeline' });
    const statsRow = h('div', { class: 'bx-stats' });
    const pipePanel = panel({
      title: 'Pipeline status',
      kind: 'render',
      help: bi('A **lightly colored** chip = dirty (this work must be done in the next frame). **Glow** = this phase is running right now.', 'Chip **halka rang** = dirty (agle frame mein ye kaam karna padega). **Glow** = abhi ye phase chal raha hai.'),
    });
    pipePanel.body.append(pipeline, statsRow);

    const domView = h('div', { class: 'bx-screen is-dom' });
    const screenView = h('div', { class: 'bx-screen' });
    const domTitle = h('div', { class: 'bx-screen-title' }, L('DOM (memory — now)', 'DOM (memory — abhi)'));
    const screenTitle = h('div', { class: 'bx-screen-title' }, 'Screen (last paint)');
    const scrPanel = panel({
      title: 'DOM vs Screen',
      kind: 'render',
      help: bi(
        'Left = what the DOM tree looks like in memory **right now**. Right = what the user sees **on screen** (last paint). If they differ there is a yellow border: the DOM changed but has not been painted yet.',
        'Left = DOM tree **abhi** memory mein kaisa hai. Right = user ko **screen pe** kya dikh raha hai (last paint). Dono alag ho toh peela border: DOM badla hai par abhi paint nahi hua.'
      ),
    });
    scrPanel.body.append(h('div', { class: 'bx-screens' }, h('div', { class: 'bx-screen-box' }, domTitle, domView), h('div', { class: 'bx-screen-box' }, screenTitle, screenView)));

    const stackLane = lane({ empty: L('stack empty', 'stack khaali') });
    const taskLane = lane({ empty: L('no tasks', 'koi task nahi') });
    const microLane = lane({ empty: L('no microtasks', 'koi microtask nahi') });
    const rafLane = lane({ empty: L('no rAF callbacks', 'koi rAF callback nahi') });
    const loopPanel = panel({ title: 'Event loop (compact)', kind: 'macro' });
    const phaseEl = h('div', { class: 'small muted' });
    loopPanel.body.append(phaseEl,
      h('div', { class: 'tiny faint' }, 'Call stack'), stackLane,
      h('div', { class: 'bx-grid2', style: 'margin-top:6px' },
        h('div', null, h('div', { class: 'tiny faint' }, 'Task queue'), taskLane),
        h('div', null, h('div', { class: 'tiny faint' }, 'Microtasks'), microLane)),
      h('div', { class: 'tiny faint', style: 'margin-top:6px' }, 'rAF callbacks (next frame)'), rafLane);

    const consolePanel = panel({ title: 'Console', kind: 'stack' });
    consolePanel.body.append(lab.consoleV.root);

    const leftCol = h('div', { class: 'col gap-12 bx-sticky' }, lab.left, consolePanel.root,
      legend([['Task', 'macro'], ['Microtask', 'micro'], ['Render (rAF/style/layout/paint)', 'render'], ['Forced layout', 'err']]));
    const right = h('div', { class: 'col gap-12 bx-right' }, tlPanel.root, scrPanel.root, pipePanel.root, loopPanel.root);
    const simView = h('div', { class: 'lab bx-lab' }, leftCol, right);

    const t = tabs(
      [
        { id: 'sim', label: '🧪 Simulated pipeline (step-by-step)', render: () => simView },
        {
          id: 'real',
          label: '📈 Real browser experiment',
          render: () => {
            const ex = realExperiment((c) => (realCleanup = c), restore?.real);
            realApi = ex;
            return ex.root;
          },
        },
      ],
      { initial: restore?.tab }
    );
    p.body.append(t.root);
    lab.addCleanup(hoverLinks(right, lab.onRef));
    const ro = new ResizeObserver(() => timeline.redraw());
    ro.observe(tlPanel.body);
    lab.addCleanup(() => ro.disconnect());

    // ---------------------------------------------------------------- draw
    let lastStep = null;
    function draw(step) {
      lastStep = step;
      timeline.update(step);
      const ph = step.phase || '';
      const d = step.render.dirty;
      const stages = [
        ['JS', ph === 'script' || ph === 'task' || ph === 'microtasks', false],
        ['rAF', ph === 'render:raf', step.raf.length > 0],
        ['Style', ph === 'render:style', d.style],
        ['Layout', ph === 'render:layout', d.layout],
        ['Paint', ph === 'render:paint', d.paint],
        ['Composite', ph === 'render:composite', d.composite],
      ];
      mount(pipeline, stages.flatMap(([name, active, dirty], i) => [i ? h('span', { class: 'bx-pipe-arrow' }, '→') : null, h('span', { class: `bx-pipe${active ? ' active' : ''}${dirty ? ' dirty' : ''}`, style: name === 'JS' ? '--k: var(--c-macro)' : null, title: dirty ? L('dirty — must be done in the next frame', 'dirty — agle frame mein karna padega') : '' }, name)]));
      const r = lab.result;
      const framesSoFar = r.frames.filter((f) => f.start <= step.time + 1e-9);
      const dropped = framesSoFar.reduce((a, f) => a + f.dropped, 0);
      const longs = r.timeline.filter((e) => (e.type === 'task' || e.type === 'script') && e.long && e.start <= step.time).length;
      const forced = r.timeline.filter((e) => e.type === 'forced' && e.start <= step.time).length;
      mount(statsRow,
        stat('virtual time', fmtMs(step.time), 'webapi'),
        stat('frames painted', String(framesSoFar.length), 'render'),
        stat('dropped frames', String(dropped), dropped ? 'err' : 'ok'),
        stat('long tasks', String(longs), longs ? 'err' : 'ok'),
        stat('forced layouts', String(forced), forced ? 'warn' : 'ok'));
      // screens
      const stale = step.dom !== step.screen.tree;
      mount(domView, renderTree(step.dom));
      mount(screenView, renderTree(step.screen.tree), h('span', { class: 'bx-frameno' }, step.screen.frame ? `frame #${step.screen.frame} @${fmtMs(step.screen.time)}` : 'initial paint'));
      screenView.classList.toggle('is-stale', stale);
      mount(domTitle, L('DOM (memory — now)', 'DOM (memory — abhi)'), stale ? badge('changed, not painted yet', 'warn') : null);
      mount(screenTitle, L('Screen (what the user sees)', 'Screen (user ko dikh raha)'), step.screen.frame ? badge(`frame #${step.screen.frame}`, 'render') : badge('initial', 'pending'));
      // loop
      mount(phaseEl, rich(`Phase: **${phaseLabel(step.phase)}** · next vsync @${fmtMs(step.render.nextFrame)}${step.render.needsRender ? ' · render **needed**' : ''}`));
      renderKeyed(stackLane, step.stack, (f) => f.id, (f, i) => chip(f.kind === 'global' ? '(global)' : `${f.name}()`, f.kind === 'native' ? 'pending' : 'stack', { active: i === step.stack.length - 1 }));
      renderKeyed(taskLane, step.tasks, (x) => x.id, (x) => chip(x.label, 'macro', { sub: x.source }));
      renderKeyed(microLane, step.microtasks, (x) => x.id, (x) => chip(x.label, 'micro'));
      renderKeyed(rafLane, step.raf, (x) => x.id, (x) => chip(`rAF #${x.id}: ${x.cb}`, 'render'));
      clickBtn.disabled = !step.listeners.some((l) => l.type === 'click');
    }

    if (restore && Array.isArray(restore.extraEvents)) extraEvents = restore.extraEvents.slice();
    lab.run(restore?.step > 0 ? { startAt: restore.step } : {});
    return {
      unmount() {
        lab.destroy();
        realCleanup?.();
      },
      getState() {
        return { ...lab.state(), extraEvents, tab: t.current, real: realApi ? realApi.state() : restore?.real };
      },
      getContext() {
        const st = lastStep;
        let extra = '';
        if (st && lab.result) {
          const r = lab.result;
          extra = `Rendering: frames painted so far ${r.frames.filter((f) => f.start <= st.time).length}, dropped ${r.frames.filter((f) => f.start <= st.time).reduce((a, f) => a + f.dropped, 0)}, forced layouts ${r.timeline.filter((e) => e.type === 'forced' && e.start <= st.time).length}; dirty flags ${JSON.stringify(st.render.dirty)}; DOM differs from last paint: ${st.dom !== st.screen.tree}\nMain-thread timeline: ${r.timeline.filter((e) => e.type !== 'idle').slice(0, 40).map((e) => `${e.type}(${e.label}) ${fmtMs(e.start)}-${fmtMs(e.end)}`).join('; ')}`;
        }
        if (t.current === 'real') extra += '\n(User is on the Real browser experiment tab.)';
        return lab.context(extra);
      },
    };
  },
};

/* ------------------------------------------------------------------ screen preview (safe: built with DOM APIs) */
const TAGS = new Set(['div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'button', 'section', 'b', 'i', 'strong', 'em', 'small', 'label', 'code', 'header', 'footer', 'main', 'article', 'nav', 'a']);
const STYLE_OK = new Set(['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'background', 'backgroundColor', 'color', 'transform', 'opacity', 'display', 'padding', 'margin', 'marginLeft', 'marginTop', 'border', 'borderRadius', 'fontSize', 'fontWeight', 'textAlign', 'left', 'top', 'position', 'gap', 'flexDirection', 'justifyContent', 'alignItems', 'boxShadow', 'visibility', 'lineHeight']);
export function renderTree(tree) {
  const build = (n) => {
    if (n.t === 'text') return document.createTextNode(n.text);
    const tag = TAGS.has(n.tag) ? n.tag : 'div';
    const el = document.createElement(tag === 'a' ? 'span' : tag);
    for (const [k, v] of Object.entries(n.style)) {
      if (!STYLE_OK.has(k) || /url\(|expression|@import|javascript:/i.test(v)) continue;
      if (k === 'position' && !/^(relative|absolute|static)$/.test(v)) continue;
      el.style.setProperty(k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()), String(v));
    }
    if (n.id) el.title = `#${n.id}`;
    if (tag === 'button') el.type = 'button';
    for (const c of n.children) el.append(build(c));
    return el;
  };
  const root = document.createElement('div');
  root.style.position = 'relative';
  for (const c of tree.children) root.append(build(c));
  return root;
}

/* ------------------------------------------------------------------ frame timeline (SVG) */
function frameTimeline(onJump) {
  const wrap = h('div', { class: 'bx-tl' });
  const zoomSel = select([{ value: 'fit', label: 'Fit all' }, { value: '200', label: '200ms window' }, { value: '50', label: '50ms window (3 frames)' }], 'fit', () => redraw(), { title: 'Zoom' });
  const info = h('span', { class: 'faint' });
  const controls = h('div', { class: 'bx-tl-controls' }, 'Zoom:', zoomSel, info);
  const root = h('div', null, controls, wrap);
  let result = null;
  let step = null;
  function setResult(r) {
    result = r;
  }
  function update(st) {
    step = st;
    redraw();
  }
  function redraw() {
    if (!result || !step) return;
    const W = Math.max(420, wrap.clientWidth || 640);
    const gutter = 78;
    const plotW = W - gutter - 10;
    const evs = result.timeline.filter((e) => e.type !== 'idle');
    const endT = Math.max(FRAME_MS * 3, ...evs.map((e) => e.end), ...result.frames.map((f) => f.end), step.time) + 2;
    let t0 = 0;
    let t1 = endT;
    if (zoomSel.value !== 'fit') {
      const win = Number(zoomSel.value);
      t0 = Math.max(0, Math.min(endT - win, step.time - win * 0.4));
      t1 = t0 + win;
    }
    const px = plotW / (t1 - t0);
    const X = (t) => gutter + (t - t0) * px;
    const H = 112;
    const kids = [];
    kids.push(s('rect', { x: gutter, y: 14, width: plotW, height: 34, class: 'row-bg' }));
    kids.push(s('rect', { x: gutter, y: 58, width: plotW, height: 22, class: 'row-bg' }));
    kids.push(s('text', { x: 6, y: 35, class: 'lbl' }, 'Main thread'));
    kids.push(s('text', { x: 6, y: 73, class: 'lbl' }, 'Frames'));
    // vsync lines
    const firstV = Math.ceil(t0 / FRAME_MS);
    const lastV = Math.floor(t1 / FRAME_MS);
    if (lastV - firstV < 400) for (let k = firstV; k <= lastV; k++) kids.push(s('line', { x1: X(k * FRAME_MS), x2: X(k * FRAME_MS), y1: 10, y2: 84, class: 'tick vs' }));
    // axis labels
    const stepMs = niceStep((t1 - t0) / 6);
    for (let t = Math.ceil(t0 / stepMs) * stepMs; t <= t1; t += stepMs) kids.push(s('text', { x: X(t), y: 100, class: 'axis', 'text-anchor': 'middle' }, `${Math.round(t * 10) / 10}ms`));
    // events
    for (const e of evs) {
      if (e.end < t0 || e.start > t1) continue;
      const x = X(Math.max(t0, e.start));
      const w = Math.max(1.5, (Math.min(t1, e.end) - Math.max(t0, e.start)) * px);
      const future = e.start > step.time + 1e-9;
      const inner = e.type === 'micro' || e.type === 'forced' || e.type === 'heavy' || e.type === 'raf';
      const y = inner ? 24 : 16;
      const hgt = inner ? 22 : 30;
      const r = s('rect', { x, y, width: w, height: hgt, rx: 2, class: `ev${e.long ? ' long' : ''}`, style: `fill:${EV_COLOR[e.type] || 'var(--text-3)'};opacity:${future ? 0.22 : 0.95}` }, s('title', null, `${e.type}: ${e.label}\n${fmtMs(e.start)} → ${fmtMs(e.end)} (${fmtMs(e.end - e.start)})${e.long ? '\n⚠ LONG TASK (>50ms)' : ''}`));
      if (e.step != null) r.addEventListener('click', () => onJump(e.step));
      kids.push(r);
      if (e.long && w > 60 && !future) kids.push(s('text', { x: x + 4, y: 12, class: 'axis', style: 'fill:var(--err)' }, `long task ${fmtMs(e.end - e.start)}`));
    }
    // frames
    for (const f of result.frames) {
      if (f.end < t0 || f.vsync > t1) continue;
      const future = f.start > step.time + 1e-9;
      const late = f.start - f.vsync > 1 || f.dropped > 0;
      kids.push(s('rect', { x: X(Math.max(t0, f.vsync)), y: 60, width: Math.max(3, (f.end - Math.max(t0, f.vsync)) * px), height: 18, rx: 3, class: late ? 'frame-drop' : 'frame-ok', style: future ? 'opacity:0.25' : null }, s('title', null, `Frame #${f.n}: vsync ${fmtMs(f.vsync)}, painted ${fmtMs(f.start)}–${fmtMs(f.end)}${f.dropped ? `\n${f.dropped} frame(s) dropped before this` : ''}`)));
      for (let k = 1; k <= Math.min(f.dropped, 300); k++) {
        const tv = f.vsync - k * FRAME_MS;
        if (tv < t0 || tv > t1) continue;
        kids.push(s('text', { x: X(tv), y: 74, class: 'axis', 'text-anchor': 'middle', style: `fill:var(--err);opacity:${future ? 0.3 : 1}` }, '✗'));
      }
    }
    // cursor
    kids.push(s('line', { x1: X(step.time), x2: X(step.time), y1: 8, y2: 86, class: 'cursor' }));
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` }, ...kids);
    wrap.replaceChildren(svg);
    const frames = result.frames.length;
    info.textContent = `${evs.length} main-thread events · ${frames} frame(s) painted · total ${fmtMs(endT)}`;
  }
  return { root, update, setResult, redraw };
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/* ------------------------------------------------------------------ REAL browser experiment */
/**
 * @param {(cleanup: () => void) => void} registerCleanup
 * @param {object} [saved] state() of a previous instance (language switch): form values + last measurement
 */
function realExperiment(registerCleanup, saved) {
  const state = { running: false, raf: 0, timers: [], observer: null };
  let lastResult = saved?.last || null; // last measurement (raw numbers) so a language switch can redraw it
  const num = (v, d) => h('input', { type: 'number', value: d, min: 0, step: 10 });
  const modeSel = select([
    { value: 'repeat', label: 'Repeated long tasks (block X ms every Y ms)' },
    { value: 'single', label: 'Single long task (X ms, once)' },
    { value: 'chunked', label: 'Same total work, chunked (10ms pieces)' },
    { value: 'none', label: 'No blocking (baseline)' },
  ], saved?.mode || 'repeat', () => {});
  const blockIn = num('block', saved?.block ?? 120);
  const everyIn = num('every', saved?.every ?? 400);
  const durIn = num('duration', saved?.dur ?? 3000);
  const startBtn = button('▶ Start real measurement', () => start(), { variant: 'primary' });
  const status = h('div', { class: 'small muted' });
  const support = typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask');
  const anim = h('div', { class: 'bx-real-anim' }, h('div', { class: 'bx-real-ball' }), h('div', { class: 'bx-real-ball css', style: 'top: 9px; left: 0; opacity: 0.85' }));
  const chartBox = h('div');
  const statsBox = h('div', { class: 'bx-stats' });
  const ball = anim.firstChild;

  const cleanup = () => {
    state.running = false;
    cancelAnimationFrame(state.raf);
    state.timers.forEach(clearTimeout);
    state.timers = [];
    try {
      state.observer?.disconnect();
    } catch {}
    state.observer = null;
  };
  registerCleanup(cleanup);

  const busy = (ms) => {
    const end = performance.now() + ms;
    let x = 0;
    while (performance.now() < end) x += Math.sqrt(x + 1);
    return x;
  };

  function start() {
    if (state.running) return;
    cleanup();
    const mode = modeSel.value;
    const block = Math.min(1000, Math.max(0, Number(blockIn.value) || 0));
    const every = Math.max(50, Number(everyIn.value) || 400);
    const dur = Math.min(6000, Math.max(1000, Number(durIn.value) || 3000));
    state.running = true;
    startBtn.disabled = true;
    const frames = [];
    const longTasks = [];
    const blocks = [];
    const t0 = performance.now();
    anim.style.setProperty('--w', `${anim.clientWidth}px`);
    if (support) {
      try {
        state.observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) longTasks.push({ start: e.startTime - t0, dur: e.duration });
        });
        state.observer.observe({ type: 'longtask' });
      } catch {
        state.observer = null;
      }
    }
    let last = null;
    const loop = (ts) => {
      if (!state.running) return;
      const now = performance.now();
      if (last != null) frames.push({ t: now - t0, delta: ts - last });
      last = ts;
      const pos = ((now - t0) / 1600) % 2;
      const x = (pos < 1 ? pos : 2 - pos) * Math.max(0, anim.clientWidth - 36);
      ball.style.transform = `translateX(${x}px)`;
      if (now - t0 < dur) state.raf = requestAnimationFrame(loop);
      else finish();
    };
    state.raf = requestAnimationFrame(loop);
    const doBlock = (ms) => {
      const s0 = performance.now();
      busy(ms);
      blocks.push({ start: s0 - t0, dur: performance.now() - s0 });
    };
    if (mode === 'repeat') {
      const tick = () => {
        if (!state.running) return;
        doBlock(block);
        state.timers.push(setTimeout(tick, every));
      };
      state.timers.push(setTimeout(tick, 300));
    } else if (mode === 'single') {
      state.timers.push(setTimeout(() => state.running && doBlock(block), 500));
    } else if (mode === 'chunked') {
      let left = block;
      const chunk = () => {
        if (!state.running || left <= 0) return;
        const piece = Math.min(10, left);
        doBlock(piece);
        left -= piece;
        state.timers.push(setTimeout(chunk, 0));
      };
      state.timers.push(setTimeout(chunk, 500));
    }
    status.textContent =
      mode === 'none'
        ? L(`⏱ Measuring for ${dur}ms… (your real tab stays free)`, `⏱ Measuring for ${dur}ms… (tumhara real tab free hai)`)
        : L(`⏱ Measuring for ${dur}ms… (your real tab will freeze — that is expected)`, `⏱ Measuring for ${dur}ms… (tumhara real tab block hoga — ye expected hai)`);

    function finish() {
      const ltCopy = longTasks.slice();
      cleanup();
      startBtn.disabled = false;
      lastResult = { frames, longTasks: ltCopy, blocks, dur, support };
      showResult(lastResult);
    }
  }

  /** draw stats + chart for a finished measurement (also used to redraw it after a language switch) */
  function showResult({ frames, longTasks: ltCopy, blocks, dur, support }) {
    {
      const deltas = frames.map((f) => f.delta).filter((d) => d > 0);
      const sorted = [...deltas].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] || 16.7;
      const budget = Math.min(34, Math.max(4, median));
      const dropped = deltas.reduce((a, d) => a + Math.max(0, Math.round(d / budget) - 1), 0);
      const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
      const max = sorted[sorted.length - 1] || 0;
      const fps = (deltas.length / (frames.length ? frames[frames.length - 1].t / 1000 : 1)).toFixed(1);
      mount(statsBox,
        stat('avg FPS', fps, Number(fps) > 50 ? 'ok' : 'err'),
        stat('display frame', `${median.toFixed(1)}ms`, 'render'),
        stat('p95 frame', `${p95.toFixed(1)}ms`, p95 > budget * 1.5 ? 'warn' : 'ok'),
        stat('worst frame', `${max.toFixed(0)}ms`, max > 50 ? 'err' : 'ok'),
        stat('dropped (est.)', String(dropped), dropped ? 'err' : 'ok'),
        stat('long tasks', support ? String(ltCopy.length) : 'n/a', ltCopy.length ? 'err' : 'ok'));
      mount(chartBox, chart(frames, ltCopy.length ? ltCopy : blocks, budget, dur, !ltCopy.length));
      status.textContent =
        L(`✔ Done — ${frames.length} real frames measured with requestAnimationFrame + performance.now(). `, `✔ Done — ${frames.length} real frames measured with requestAnimationFrame + performance.now(). `) +
        (support
          ? 'Long tasks: PerformanceObserver("longtask").'
          : L(
              'This browser does not support the PerformanceObserver longtask entry (Firefox/Safari) — orange areas = our own blocking chunks.',
              'Is browser mein PerformanceObserver longtask supported nahi (Firefox/Safari) — orange areas = humare khud ke blocking chunks.'
            ));
    }
  }

  const pnl = panel({
    title: 'Real browser experiment',
    kind: 'render',
    help: bi(
      'This is **not a simulation**: the main thread of your real browser tab is blocked with a busy loop, and the real frame timestamps of `requestAnimationFrame` are measured.',
      'Ye **simulation nahi** hai: tumhare asli browser tab mein main thread ko busy-loop se block karke `requestAnimationFrame` ke real frame timestamps measure kiye jaate hain.'
    ),
  });
  pnl.body.append(h('div', { class: 'col gap-12' },
      h(
        'div',
        { class: 'row center gap-8 wrap' },
        h('span', { class: 'bx-real-badge' }, 'REAL measurement'),
        h(
          'span',
          { class: 'small muted' },
          rich(
            L(
              'Your browser, your CPU. Pink ball = **moved by JS (rAF)** (depends on the main thread), green ball = **CSS animation** (transform → compositor thread; in Chromium it keeps running even while the main thread is blocked).',
              'Tumhara browser, tumhara CPU. Pink ball = **JS (rAF) se move** (main thread pe depend), green ball = **CSS animation** (transform → compositor thread, Chromium mein main thread block hone pe bhi chalti rehti hai).'
            )
          )
        )
      ),
      h('div', { class: 'bx-real-form' },
        h('label', null, 'Workload', modeSel),
        h('label', null, 'Block X (ms, max 1000)', blockIn),
        h('label', null, 'Every Y (ms)', everyIn),
        h('label', null, 'Duration (ms)', durIn),
        startBtn),
      anim,
      status,
      statsBox,
      chartBox,
      h(
        'div',
        { class: 'small muted' },
        rich(
          L(
            'What to look for: during a block the **pink ball stops** (dropped frames), and the bars in the chart rise above the **16.7ms budget line**. In "Chunked" mode the same amount of work runs in 10ms pieces — frames keep flowing. These are all **real** numbers, so they vary from machine to machine.',
            'Kya dekhna hai: block ke dauraan **pink ball ruk jati hai** (frames drop), chart mein bars **16.7ms budget line** se upar. "Chunked" mode mein utna hi kaam 10ms tukdon mein — frames chalte rehte hain. Ye sab **real** numbers hain, isliye machine ke hisaab se badlenge.'
          )
        )
      )));
  if (lastResult) showResult(lastResult);
  return {
    root: pnl.root,
    state: () => ({ mode: modeSel.value, block: Number(blockIn.value), every: Number(everyIn.value), dur: Number(durIn.value), last: lastResult }),
  };
}

function chart(frames, longs, budget, dur, ownBlocks) {
  const W = 760;
  const H = 190;
  const padL = 34;
  const padB = 20;
  const maxD = Math.max(budget * 3, ...frames.map((f) => f.delta));
  const xs = (t) => padL + (t / dur) * (W - padL - 8);
  const ys = (d) => H - padB - (Math.min(d, maxD) / maxD) * (H - padB - 10);
  const kids = [];
  for (const l of longs) kids.push(s('rect', { x: xs(l.start), y: 6, width: Math.max(2, xs(l.start + l.dur) - xs(l.start)), height: H - padB - 6, class: 'lt' }, s('title', null, `${ownBlocks ? 'blocking work' : 'long task'}: ${l.dur.toFixed(0)}ms`)));
  const bw = Math.max(1.2, (W - padL) / Math.max(1, frames.length) - 0.6);
  for (const f of frames) {
    const y = ys(f.delta);
    kids.push(s('rect', { x: xs(f.t) - bw, y, width: bw, height: H - padB - y, class: `bar${f.delta > budget * 1.5 ? ' bad' : ''}` }, s('title', null, `frame @${f.t.toFixed(0)}ms: ${f.delta.toFixed(1)}ms`)));
  }
  kids.push(s('line', { x1: padL, x2: W - 6, y1: ys(budget), y2: ys(budget), class: 'budget' }));
  kids.push(s('text', { x: W - 8, y: ys(budget) - 4, 'text-anchor': 'end' }, `budget ${budget.toFixed(1)}ms`));
  for (const v of [0, Math.round(maxD / 2), Math.round(maxD)]) kids.push(s('text', { x: 4, y: ys(v) + 3 }, `${v}`));
  for (let t = 0; t <= dur; t += 1000) kids.push(s('text', { x: xs(t), y: H - 5, 'text-anchor': 'middle' }, `${t / 1000}s`));
  return h('div', null, h('div', { class: 'tiny faint' }, L('Real frame times (each bar = the gap of one frame, ms). Orange = blocking / long task.', 'Real frame times (har bar = ek frame ka gap, ms). Orange = blocking / long task.')), s('svg', { class: 'bx-chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', style: 'height:190px' }, ...kids));
}
