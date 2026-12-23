// Node.js Runtime → Event Loop Phases.
// Your code runs in a REAL Node child process with an async_hooks tracer; the recorded trace is
// replayed here step by step (phase ring, queues, call stack, console, editor line).
import { h, s, page, panel, chip, lane, renderKeyed, explainBox, consoleView, button, store, rich, helpTip, legend, L, T, bi } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import { loadNodeCss, runController, statusLine, problemBox, presetSelect, inspector, fmtMs, inferredBadge, nodeInfo, localizedCode, isPresetCode } from './common.js';
import { buildModel, stepSummary, PHASES, PHASE_KIND } from './engine/loop-model.js';

/* ------------------------------------------------------------------ presets */
// Preset code: only the comments are translated (same line count in both languages, so a recorded trace still
// matches the code after a language switch); console output stays English in both.
const PRESETS = [
  {
    id: 'race',
    group: 'Timers vs check',
    title: 'setTimeout vs setImmediate (main module)',
    race: true,
    note: bi(
      'Scheduled from the main module, the order is **non-deterministic**: it depends on whether 1ms passed before the loop started. Press **Run ×20** and look at the distribution.',
      'Main module se schedule kiya toh order **non-deterministic** hai: depend karta hai ki loop start hone tak 1ms beeta ya nahi. **Run ×20** dabao aur distribution dekho.'
    ),
    code: bi(
      `// From the main module: which one runs first? (see the distribution with Run ×20)
setTimeout(() => {
  console.log('timeout');
}, 0);

setImmediate(() => {
  console.log('immediate');
});
`,
      `// Main module se: kaun pehle chalega? (Run ×20 se distribution dekho)
setTimeout(() => {
  console.log('timeout');
}, 0);

setImmediate(() => {
  console.log('immediate');
});
`
    ),
  },
  {
    id: 'io-race',
    group: 'Timers vs check',
    title: 'Inside an I/O callback (deterministic)',
    race: true,
    note: bi(
      'An I/O callback runs in the **poll phase**. **Check** comes right after it, while timers need the loop to wrap around → `setImmediate` **always** runs first. Confirm it with Run ×20.',
      'I/O callback **poll phase** mein chalta hai. Uske baad seedha **check** aata hai, timers ke liye loop ko wrap karna padta hai → `setImmediate` **hamesha** pehle. Run ×20 karke confirm karo.'
    ),
    code: bi(
      `const fs = require('fs');

fs.readFile(__filename, () => {
  // now we are in the poll phase
  setTimeout(() => {
    console.log('timeout');
  }, 0);
  setImmediate(() => {
    console.log('immediate');
  });
});
`,
      `const fs = require('fs');

fs.readFile(__filename, () => {
  // ab hum poll phase mein hain
  setTimeout(() => {
    console.log('timeout');
  }, 0);
  setImmediate(() => {
    console.log('immediate');
  });
});
`
    ),
  },
  {
    id: 'imm-timeout',
    group: 'Timers vs check',
    title: 'setTimeout inside setImmediate',
    race: true,
    note: bi(
      'Scheduled inside the check phase: the new immediate goes to the check phase of the **next** iteration, and the timer to the timers phase of the next iteration — if 1ms has passed by then. See what happens with Run ×20.',
      'Check phase ke andar schedule kiya: naya immediate **agli** iteration ke check phase mein jayega, aur timer agli iteration ke timers phase mein — agar tab tak 1ms beet gaya ho. Run ×20 se dekho kya hota hai.'
    ),
    code: `setImmediate(() => {
  console.log('immediate 1');
  setTimeout(() => console.log('timeout from immediate'), 0);
  setImmediate(() => console.log('immediate from immediate'));
});
`,
  },
  {
    id: 'tick-promise',
    group: 'Microtasks',
    title: 'nextTick vs Promise priority',
    note: bi(
      'In Node the **nextTick queue** is drained first, then the **microtasks** (Promises/queueMicrotask). A nextTick scheduled inside a microtask runs after the microtasks are finished.',
      'Node mein **nextTick queue** pehle drain hoti hai, phir **microtasks** (Promises/queueMicrotask). Microtask ke andar se nextTick → microtasks khatam hone ke baad chalega.'
    ),
    code: `Promise.resolve().then(() => console.log('promise 1'));
process.nextTick(() => console.log('nextTick 1'));
queueMicrotask(() => console.log('queueMicrotask'));

process.nextTick(() => {
  console.log('nextTick 2');
  Promise.resolve().then(() => console.log('promise from tick'));
});

Promise.resolve().then(() => {
  console.log('promise 2');
  process.nextTick(() => console.log('tick from promise'));
});

console.log('sync code');
`,
  },
  {
    id: 'async-await',
    group: 'Microtasks',
    title: 'async/await chain + Promise.all',
    note: bi(
      '`await` pauses the function; the continuation becomes a **microtask**. `sleep()` is a timer → the function resumes in the microtask drain right after the **timers phase** callback.',
      '`await` function ko pause karta hai; continuation ek **microtask** banta hai. `sleep()` ek timer hai → resume **timers phase** ke callback ke baad microtask drain mein hota hai.'
    ),
    code: `const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function task(name, ms) {
  console.log(name, 'start');
  await sleep(ms);
  console.log(name, 'after sleep');
  await null;
  console.log(name, 'after await null');
  return name;
}

async function main() {
  const results = await Promise.all([task('A', 5), task('B', 1)]);
  console.log('all done:', results.join(','));
}

main();
console.log('main() returned a pending promise');
`,
  },
  {
    id: 'starve',
    group: 'Starvation',
    title: 'nextTick starvation (capped at 200)',
    note: bi(
      'A recursive `process.nextTick` **never lets the loop move on** — the timer and the immediate wait until the tick chain ends. (Capped at 200, otherwise the program would be stuck forever.)',
      'Recursive `process.nextTick` loop ko **aage badhne hi nahi deta** — timer aur immediate tab tak wait karte hain jab tak tick chain khatam na ho. (200 pe cap kiya hai, warna program hamesha atka rehta.)'
    ),
    code: bi(
      `let n = 0;
setTimeout(() => console.log('timeout finally ran, after', n, 'ticks'), 0);
setImmediate(() => console.log('immediate'));

function spin() {
  n++;
  if (n < 200) process.nextTick(spin); // cap — otherwise infinite starvation
  else console.log('ticks done:', n);
}
process.nextTick(spin);
`,
      `let n = 0;
setTimeout(() => console.log('timeout finally ran, after', n, 'ticks'), 0);
setImmediate(() => console.log('immediate'));

function spin() {
  n++;
  if (n < 200) process.nextTick(spin); // cap — warna infinite starvation
  else console.log('ticks done:', n);
}
process.nextTick(spin);
`
    ),
  },
  {
    id: 'recursive-imm',
    group: 'Starvation',
    title: 'Recursive setImmediate vs interval timer',
    note: bi(
      'A recursive `setImmediate` always goes to the **next iteration** → timers and I/O get a chance in between (no starvation). Look at the iterations in the timeline.',
      '`setImmediate` recursion har baar **agli iteration** mein jaata hai → beech mein timers/I/O ko mauka milta hai (no starvation). Timeline mein iterations dekho.'
    ),
    code: `let imm = 0;
function viaImmediate() {
  imm++;
  console.log('immediate', imm);
  if (imm < 5) setImmediate(viaImmediate);
}
setImmediate(viaImmediate);

let t = 0;
const timer = setInterval(() => {
  t++;
  console.log('interval tick', t);
  if (t === 3) clearInterval(timer);
}, 0);
`,
  },
  {
    id: 'fs-mix',
    group: 'I/O',
    title: 'fs.readFile + timers + immediates',
    note: bi(
      '`fs.readFile` runs on the thread pool (open → fstat → read → close, 4 round trips!). Its callback arrives in the **poll phase**. Turn on the "Node internals" toggle to also see the internal steps in between.',
      '`fs.readFile` thread pool pe chalta hai (open → fstat → read → close, 4 round trips!). Callback **poll phase** mein aata hai. "Node internals" toggle se beech ke internal steps bhi dekho.'
    ),
    code: `const fs = require('fs');

console.log('start');
setTimeout(() => console.log('timeout 0'), 0);
setTimeout(() => console.log('timeout 10'), 10);
setImmediate(() => console.log('immediate'));

fs.readFile(__filename, (err, data) => {
  console.log('readFile done:', data.length, 'bytes');
  process.nextTick(() => console.log('nextTick inside I/O'));
  setImmediate(() => console.log('immediate inside I/O'));
});

Promise.resolve().then(() => console.log('promise'));
console.log('end');
`,
  },
  {
    id: 'close',
    group: 'I/O',
    title: 'close callbacks (server & socket close)',
    note: bi(
      "A socket's `'close'` event arrives in the **close callbacks phase** (the handle's close callback). But the `'close'` of `server.close()` is emitted from a **nextTick**! You will see both here.",
      "Socket ka `'close'` event **close callbacks phase** mein aata hai (handle ka close callback). Par `server.close()` ka `'close'` **nextTick** se emit hota hai! Dono yahan dikhenge."
    ),
    code: `const net = require('net');

const server = net.createServer((socket) => {
  socket.on('data', (d) => {
    console.log('server got:', String(d));
    socket.end('pong');
  });
  socket.on('close', () => console.log('server-side socket closed'));
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  const client = net.connect(port, '127.0.0.1', () => client.write('ping'));
  client.on('data', (d) => console.log('client got:', String(d)));
  client.on('close', () => {
    console.log('client socket closed');
    server.close(() => console.log('server closed'));
  });
});
`,
  },
  {
    id: 'delays',
    group: 'Timers',
    title: 'Timers with different delays',
    note: bi(
      'Timers are kept in a **min-heap** ordered by due time. Same delay → insertion order. Microtasks are drained after every timer.',
      'Timers ek **min-heap** mein due time ke hisaab se rakhe jaate hain. Same delay → insertion order. Har timer ke baad microtasks drain hote hain.'
    ),
    code: `const start = Date.now();
for (const ms of [30, 0, 10, 5, 10]) {
  setTimeout(() => {
    console.log('timer', ms + 'ms', '-> fired at', Date.now() - start, 'ms');
    Promise.resolve().then(() => console.log('  microtask after', ms + 'ms timer'));
  }, ms);
}
`,
  },
  {
    id: 'blocking',
    group: 'Timers',
    title: 'Blocking the loop (sync CPU work)',
    note: bi(
      'While synchronous code is running, the event loop can do **nothing**. The 10ms timer runs at ~50ms. setTimeout means "at least this long", not exactly.',
      'Jab tak synchronous code chal raha hai, event loop **kuch bhi** nahi kar sakta. 10ms ka timer ~50ms pe chalega. setTimeout = "kam se kam itna", exact nahi.'
    ),
    code: bi(
      `const t0 = Date.now();
setTimeout(() => {
  console.log('timer wanted 10ms, got', Date.now() - t0, 'ms');
}, 10);

// 50ms of synchronous work — the loop is blocked
const end = Date.now() + 50;
while (Date.now() < end) {}
console.log('sync work done after', Date.now() - t0, 'ms');
`,
      `const t0 = Date.now();
setTimeout(() => {
  console.log('timer wanted 10ms, got', Date.now() - t0, 'ms');
}, 10);

// 50ms ka synchronous kaam — loop blocked
const end = Date.now() + 50;
while (Date.now() < end) {}
console.log('sync work done after', Date.now() - t0, 'ms');
`
    ),
  },
  {
    id: 'before-exit',
    group: 'Process',
    title: 'beforeExit / exit events',
    note: bi(
      "When the loop becomes empty, Node emits `'beforeExit'` — schedule new async work there and the loop runs **again**. In `'exit'` only synchronous code can run.",
      "Loop khaali hone pe Node `'beforeExit'` emit karta hai — yahan naya async kaam schedule karo toh loop **phir se** chalta hai. `'exit'` mein sirf sync code chal sakta hai."
    ),
    code: `let rounds = 0;
process.on('beforeExit', () => {
  console.log('beforeExit — loop is empty, round', rounds);
  if (rounds++ < 2) setTimeout(() => console.log('extra work', rounds), 1);
});
process.on('exit', (code) => console.log('exit, code =', code));
console.log('main done');
`,
  },
  {
    id: 'crash',
    group: 'Process',
    title: 'Uncaught error inside a timer',
    note: bi(
      'An error is thrown inside a callback and nobody catches it → the process crashes. The line is highlighted in the editor; callbacks left in the queues never run.',
      'Callback ke andar error throw hua aur kisi ne catch nahi kiya → process crash. Line number editor mein highlight hoga; queue mein bache callbacks kabhi nahi chalenge.'
    ),
    code: `setTimeout(() => {
  console.log('about to crash');
  const user = undefined;
  console.log(user.name); // TypeError
}, 5);

setTimeout(() => console.log('never runs'), 10);
`,
  },
];

const QUEUE_INFO = {
  tick: ['nextTick queue', 'tick', bi("Node's own queue (`process.nextTick`). It is drained completely **first** after every callback — even before Promises.", 'Node ki apni queue (`process.nextTick`). Har callback ke baad **sabse pehle** poori drain hoti hai — Promises se bhi pehle.')],
  micro: ['Microtask queue', 'micro', bi("V8's queue: Promise reactions (`.then`, `await` continuation) + `queueMicrotask`. Drained after the nextTick queue.", 'V8 ki queue: Promise reactions (`.then`, `await` continuation) + `queueMicrotask`. nextTick queue ke baad drain hoti hai.')],
  timers: ['Timers heap', 'macro', bi('Min-heap by due time. In the **timers phase** the timers that are already due run. `setTimeout(cb, 0)` = 1ms.', 'Min-heap by due time. **Timers phase** mein jo due ho chuke hain wo chalte hain. `setTimeout(cb, 0)` = 1ms.')],
  check: ['Check queue (setImmediate)', 'check', bi('`setImmediate` callbacks — they run in the check phase, **right after** the poll phase.', '`setImmediate` callbacks — poll phase ke **turant baad** check phase mein.')],
  io: [
    'Pending I/O requests',
    'io',
    bi(
      'Requests in progress in the OS or on the **thread pool** (fs, dns.lookup, crypto, zlib = thread pool; sockets = OS async I/O). When they complete, the callback runs in the **poll phase**.',
      'Requests jo OS ya **thread pool** pe chal rahe hain (fs, dns.lookup, crypto, zlib = thread pool; sockets = OS async I/O). Complete hone pe callback **poll phase** mein.'
    ),
  ],
  close: ['Close callbacks', 'close', bi("Close callbacks of handles after `close()`/`destroy()` — they run in the **close phase**.", '`close()`/`destroy()` ke baad handle ke close callbacks — **close phase** mein chalte hain.')],
  handles: ['Active handles', 'io', bi("Long-lived libuv handles (server, sockets…). As long as any ref'd handle/request is alive, **the loop does not exit**.", "Long-lived libuv handles (server, sockets…). Jab tak koi ref'd handle/request zinda hai, **loop exit nahi karta**.")],
};

const TYPE_NOTES = {
  Timeout: bi(
    'The resource of `setTimeout`/`setInterval`. Node keeps all timers in a JS-side priority queue and uses only **one** libuv uv_timer.',
    '`setTimeout`/`setInterval` ka resource. Node saare timers ek JS-side priority queue mein rakhta hai aur libuv ka sirf **ek** uv_timer use karta hai.'
  ),
  Immediate: bi("The resource of `setImmediate` — in the check phase's linked-list queue.", '`setImmediate` ka resource — check phase ki linked-list queue mein.'),
  TickObject: bi(
    'The resource of `process.nextTick`. Node itself also uses nextTick a lot internally (to emit events asynchronously).',
    '`process.nextTick` ka resource. Node khud bhi internally nextTick bahut use karta hai (events ko async emit karne ke liye).'
  ),
  Microtask: bi('The resource of `queueMicrotask` — V8 microtask queue.', '`queueMicrotask` ka resource — V8 microtask queue.'),
  PROMISE: bi(
    'Promise reaction: async_hooks creates a PROMISE resource for every `.then()`/`await`; its before/after = the run of the callback.',
    'Promise reaction: async_hooks har `.then()`/`await` ke liye ek PROMISE resource banata hai; uska before/after = callback ka run.'
  ),
  FSREQCALLBACK: bi(
    'A request of the fs callback API — the work happens on the **libuv thread pool** (on Linux too; there is no portable async kernel API for file I/O).',
    'fs callback API ka request — kaam **libuv thread pool** pe hota hai (Linux pe bhi; file I/O ke liye portable async kernel API nahi hai).'
  ),
  FSREQPROMISE: bi('A request of fs.promises — on the thread pool; the result resolves a Promise.', 'fs.promises ka request — thread pool pe, result Promise resolve karta hai.'),
  TCPSERVERWRAP: bi(
    "The handle of a listening TCP socket. New connections are accepted in the **poll phase** → `'connection'` event.",
    "Listening TCP socket ka handle. Naye connections **poll phase** mein accept hote hain → `'connection'` event."
  ),
  TCPWRAP: bi(
    "TCP socket handle. When data arrives: read callback in the poll phase → `'data'`. When it closes: close callback in the close phase → `'close'`.",
    "TCP socket handle. Data aane pe poll phase mein read callback → `'data'`. Close hone pe close phase mein close callback → `'close'`."
  ),
  TCPCONNECTWRAP: bi('connect() request — non-blocking connect in the OS; when it completes, the callback runs in the poll phase.', 'connect() request — OS non-blocking connect; complete hone pe poll phase mein callback.'),
  SHUTDOWNWRAP: bi('The shutdown request of socket.end() (closes the write side).', 'socket.end() ka shutdown request (write side band).'),
  WRITEWRAP: bi('Socket write request (when the data cannot be written completely right away).', 'socket write request (jab data turant poora write na ho paaye).'),
  GETADDRINFOREQWRAP: bi('`dns.lookup` → getaddrinfo() on the **thread pool** (it is a blocking OS call).', '`dns.lookup` → getaddrinfo() **thread pool** pe (blocking OS call hai).'),
};

/* ------------------------------------------------------------------ phase ring (SVG) */
function phaseRing() {
  const W = 440;
  const H = 318;
  const cx = W / 2;
  const cy = 166;
  const R = 128;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'nx-svg nx-ring', role: 'img', 'aria-label': 'Event loop phases' });
  const defs = s('defs', null, s('marker', { id: 'nx-arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0,0 L10,5 L0,10 z', class: 'nx-ring__arrowhead' })));
  svg.append(defs);
  const pos = PHASES.map((p, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / PHASES.length;
    return { ...p, x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), a };
  });
  // arcs between consecutive phases
  for (let i = 0; i < pos.length; i++) {
    const a0 = pos[i].a + 0.32;
    const a1 = pos[(i + 1) % pos.length].a - 0.32 + (i === pos.length - 1 ? 2 * Math.PI : 0);
    const p0 = [cx + R * Math.cos(a0), cy + R * Math.sin(a0)];
    const p1 = [cx + R * Math.cos(a1), cy + R * Math.sin(a1)];
    svg.append(s('path', { d: `M${p0[0]},${p0[1]} A${R},${R} 0 0 1 ${p1[0]},${p1[1]}`, class: `nx-ring__arc${i === pos.length - 1 ? ' is-wrap' : ''}`, 'marker-end': 'url(#nx-arrow)' }));
  }
  const nodes = new Map();
  for (const p of pos) {
    const g = s('g', { class: `nx-ring__node k-${p.kind}`, transform: `translate(${p.x},${p.y})` });
    g.append(s('rect', { x: -56, y: -17, width: 112, height: 34, rx: 9 }));
    g.append(s('text', { y: 4, 'text-anchor': 'middle', class: 'nx-ring__label' }, p.label));
    g.append(s('title', null, p.label));
    svg.append(g);
    nodes.set(p.id, g);
  }
  // center: nextTick + microtask gates
  const center = s('g', { class: 'nx-ring__center', transform: `translate(${cx},${cy})` });
  const mk = (y, kind, text) => {
    const g = s('g', { class: `nx-ring__gate k-${kind}`, transform: `translate(0,${y})` });
    g.append(s('rect', { x: -76, y: -12, width: 152, height: 24, rx: 12 }));
    const t = s('text', { y: 4, 'text-anchor': 'middle', class: 'nx-ring__gatelabel' }, text);
    g.append(t);
    center.append(g);
    return { g, t };
  };
  const tick = mk(-15, 'tick', '① nextTick queue');
  const micro = mk(17, 'micro', '② microtasks');
  center.append(s('text', { y: -36, 'text-anchor': 'middle', class: 'nx-ring__hint' }, 'after every callback'));
  svg.append(center);
  // main script badge (top-left) and exit badge (top-right)
  const main = s('g', { class: 'nx-ring__badge k-stack', transform: 'translate(44,20)' }, s('rect', { x: -40, y: -13, width: 80, height: 26, rx: 6 }), s('text', { y: 4, 'text-anchor': 'middle' }, 'main.js'));
  const exit = s('g', { class: 'nx-ring__badge k-close', transform: `translate(${W - 44},20)` }, s('rect', { x: -40, y: -13, width: 80, height: 26, rx: 6 }), s('text', { y: 4, 'text-anchor': 'middle' }, 'exit'));
  svg.append(main, exit);
  const root = h('div', { class: 'nx-ring-wrap' }, svg);

  return {
    root,
    nodes,
    set(step, counts) {
      const run = step?.stack?.[0];
      const runKind = run?.kind;
      const draining = runKind === 'tick' ? 'tick' : runKind === 'micro' ? 'micro' : null;
      const ph = step?.phase;
      for (const [id, g] of nodes) {
        g.classList.toggle('is-active', ph === id && !draining && !step?.idle);
        g.classList.toggle('is-host', ph === id && (!!draining || !!step?.idle));
        g.classList.toggle('is-wait', ph === id && !!step?.idle);
      }
      tick.g.classList.toggle('is-active', draining === 'tick');
      micro.g.classList.toggle('is-active', draining === 'micro');
      tick.t.textContent = `① nextTick queue · ${counts.tick}`;
      micro.t.textContent = `② microtasks · ${counts.micro}`;
      main.classList.toggle('is-active', ph === 'main' && !draining);
      main.classList.toggle('is-host', ph === 'main' && !!draining);
      exit.classList.toggle('is-active', ph === 'exit');
    },
  };
}

/* ------------------------------------------------------------------ the page */
export default {
  /** @param {HTMLElement} el  @param {{restore?: any}} [ctx] */
  async mount(el, ctx = {}) {
    await loadNodeCss();
    // ctx.restore = getState() of the previous instance (language switch): same preset, code, run result and step
    const restore = ctx.restore && typeof ctx.restore === 'object' ? ctx.restore : null;
    let preset = PRESETS.find((p) => p.id === (restore?.preset ?? store.get('node-el:preset'))) || PRESETS[0];
    const savedCode = localizedCode(restore ? restore.code : store.get(`node-el:code:${preset.id}`), preset.code);
    let model = null;
    let lastResult = null;
    let repeat = null;
    let selected = null;
    let showInternals = restore ? !!restore.internals : !!store.get('node-el:internals', false);
    const saveCode = (v) => (isPresetCode(v, preset.code) ? store.del(`node-el:code:${preset.id}`) : store.set(`node-el:code:${preset.id}`, v));

    const p = page({
      eyebrow: 'Node.js Runtime · real child process',
      title: 'Event Loop Phases',
      tagline: bi(
        'Your code runs in a **real Node.js** process; an `async_hooks` tracer records every scheduling + every callback. Then you replay it here step by step: which callback runs **in which phase**, from which **queue**, and why.',
        'Tumhara code **asli Node.js** process mein chalta hai; `async_hooks` tracer har schedule + har callback record karta hai. Phir yahan step-by-step replay: kaunsa callback **kis phase** mein, kis **queue** se, kyun.'
      ),
      theory: THEORY,
    });
    el.append(p.root);

    /* ---------- left column ---------- */
    const editor = new CodeEditor({
      value: savedCode,
      jsx: false,
      onRun: () => run(),
      onChange: saveCode,
    });
    if (restore?.bps?.length) {
      editor.breakpoints = new Set(restore.bps);
      editor.setValue(savedCode); // re-renders the gutter with the breakpoints
    }
    const status = statusLine();
    const rc = runController();
    const rcRepeat = runController();
    const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: L('Run it with the tracer in a real Node process (Ctrl+Enter)', 'Real Node process mein trace ke saath chalao (Ctrl+Enter)') });
    const repeatBtn = button('🎲 Run ×20', () => runRepeat(), { title: L('Run it 20 times without the tracer and look at the distribution of output orders', 'Bina tracer ke 20 baar chalao aur output order ka distribution dekho') });
    const internalsChk = h('input', { type: 'checkbox', checked: showInternals });
    internalsChk.addEventListener('change', () => {
      showInternals = internalsChk.checked;
      store.set('node-el:internals', showInternals);
      if (lastResult) rebuild(player.index);
    });
    const noteEl = h('div', { class: 'nx-elnote' });
    const sel = presetSelect(PRESETS, preset.id, (id) => {
      preset = PRESETS.find((x) => x.id === id) || PRESETS[0];
      store.set('node-el:preset', preset.id);
      editor.setValue(localizedCode(store.get(`node-el:code:${preset.id}`), preset.code));
      editor.clearMarks();
      setNote();
      resetView();
    });
    const resetBtn = button('↺', () => {
      store.del(`node-el:code:${preset.id}`);
      editor.setValue(T(preset.code));
      editor.clearMarks();
    }, { small: true, icon: true, title: L("Bring back the preset's original code", 'Preset ka original code wapas lao') });
    function setNote() {
      noteEl.replaceChildren(rich(preset.note || ''));
    }
    setNote();

    const player = new Player({ onStep: (st, i) => draw(st, i), label: (st) => T(st.title) });
    player.isBreak = (st) => st.line != null && editor.breakpoints.has(st.line) && (st.run || st.log || st.emit || st.icon === '➕');
    const startText = () => L('Press **Run** (or Ctrl+Enter) — the code runs in a real Node.js process, then use ◀ ▶ to look at every step.', '**Run** dabao (ya Ctrl+Enter) — code real Node.js process mein chalega, phir ◀ ▶ se har step dekho.');
    const explain = explainBox(startText());
    const problems = h('div');
    const cons = consoleView({ maxHeight: '220px' });
    const envEl = h('div', { class: 'nx-env' });
    nodeInfo().then((info) => {
      if (info) envEl.textContent = `Node ${info.node} · libuv ${info.versions?.uv} · V8 ${info.versions?.v8?.split('-')[0]} · ${info.platform}/${info.arch}`;
    });

    const consPanel = panel({ title: 'Console (real output, in order)', kind: 'stack', help: L("The child process's `console.*` output, recorded by the tracer (line number + the phase it was printed in).", 'Child process ka `console.*` output — tracer ne record kiya (line number + kis phase mein print hua).') });
    consPanel.body.append(cons.root);
    const left = h(
      'div',
      { class: 'nx-stack' },
      h('div', { class: 'nx-toolbar' }, sel, resetBtn, h('span', { class: 'grow' }), runBtn, repeatBtn),
      noteEl,
      editor.root,
      h(
        'div',
        { class: 'nx-toolbar' },
        h('label', { class: 'field' }, internalsChk, L('Show Node internals too', 'Node internals bhi dikhao')),
        helpTip(
          L(
            'Off: only callbacks related to your code. On: Node-internal callbacks too (like the open/fstat/read/close steps of `fs.readFile`, internal nextTicks, internal promises).',
            'Off: sirf tumhare code se jude callbacks. On: Node ke internal callbacks bhi (jaise `fs.readFile` ke open/fstat/read/close steps, internal nextTicks, internal promises).'
          )
        ),
        h('span', { class: 'grow' }),
        status.root
      ),
      player.root,
      explain.root,
      problems,
      consPanel.root,
      envEl
    );

    /* ---------- right column ---------- */
    const ring = phaseRing();
    const ringInfo = h('div', { class: 'nx-ringinfo' });
    const ringPanel = panel({
      title: 'Event loop (libuv)',
      kind: 'io',
      help: L(
        'Every iteration: timers → pending → idle/prepare → poll → check → close. **After every single callback** the nextTick queue is drained first, then the microtask queue (Node ≥ 11). The phase is **inferred** from the resource type (for I/O callbacks); for timers/immediates it is exact.',
        'Har iteration: timers → pending → idle/prepare → poll → check → close. **Har ek callback ke baad** pehle nextTick queue, phir microtask queue drain hoti hai (Node ≥ 11). Phase **inferred** hai resource type se (I/O callbacks ke liye), timers/immediates ke liye exact.'
      ),
      accent: true,
    });
    ringPanel.body.append(h('div', { class: 'nx-ringrow' }, ring.root, ringInfo));

    const stackLane = lane({ empty: L('call stack empty — the loop waits / next callback', 'call stack khaali — loop wait / next callback'), direction: 'stack' });
    const stackPanel = panel({
      title: 'Call stack (async context)',
      kind: 'stack',
      help: L(
        'Which callback is running right now (async_hooks before/after). Inner entries = events emitted synchronously / nested contexts inside that callback.',
        'Abhi kaunsa callback chal raha hai (async_hooks before/after). Andar wale = us callback ke andar sync emit hue events/nested contexts.'
      ),
    });
    stackPanel.body.append(stackLane);

    const lanes = {};
    const qGrid = h('div', { class: 'nx-qgrid' });
    for (const key of ['tick', 'micro', 'timers', 'check', 'io', 'close', 'handles']) {
      const [title, kind, help] = QUEUE_INFO[key];
      const l = lane({ empty: 'empty', direction: 'row', className: 'nx-qlane' });
      const count = h('span', { class: 'nx-qcount' }, '0');
      const box = h('div', { class: `nx-q k-${kind}`, dataset: { q: key } }, h('div', { class: 'nx-q__head' }, h('span', { class: 'nx-q__dot' }), h('span', null, title), count, helpTip(help)), l);
      lanes[key] = { lane: l, count, box };
      qGrid.append(box);
    }
    const waitLane = lane({ empty: '', direction: 'row', className: 'nx-qlane nx-qlane--wait' });
    lanes.micro.box.append(
      h(
        'div',
        { class: 'nx-q__sub' },
        'waiting (parent promise pending):',
        inferredBadge(
          L(
            "When a Promise reaction entered the queue is estimated from the parent promise's `promiseResolve` hook. It can differ slightly for thenables/adopted promises.",
            'Promise reaction kab queue mein aaya: parent promise ke `promiseResolve` hook se andaza. Thenable/adopted promises mein thoda alag ho sakta hai.'
          )
        )
      ),
      waitLane
    );
    const qPanel = panel({ title: 'Queues & handles (snapshot at this step)', kind: 'micro', help: L('A snapshot for every step. Click a chip → details.', 'Har step ka snapshot. Chip pe click karo → details.') });
    qPanel.body.append(qGrid);

    const timelineEl = h('div', { class: 'nx-tl' });
    const tlPanel = panel({
      title: L('Timeline — every callback, by iteration', 'Timeline — har callback, iteration-wise'),
      kind: 'macro',
      help: L(
        'Every block = one top-level callback (color = phase). Dashed = the loop is idle (waiting in poll). Click → jump to that step. Iteration boundaries are **inferred**.',
        'Har block = ek top-level callback (color = phase). Dashed = loop idle (poll mein wait). Click → us step pe jao. Iteration boundaries **inferred** hain.'
      ),
    });
    tlPanel.body.append(timelineEl);

    const insp = inspector();
    const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
    inspPanel.body.append(insp.root);

    const distEl = h('div');
    const distPanel = panel({
      title: 'Run ×N — output order distribution (no tracer)',
      kind: 'check',
      help: L(
        'The same code was run N times **without the tracer** (plain `node main.js`) — the most faithful timing. Every different output order is one row.',
        'Same code N baar **bina tracer ke** (plain `node main.js`) chalaya — sabse sachcha timing. Har alag output order ek row.'
      ),
    });
    distPanel.body.append(distEl);
    distPanel.root.classList.add('hidden');

    const right = h('div', { class: 'nx-stack' }, ringPanel.root, h('div', { class: 'nx-grid2 nx-el-mid' }, stackPanel.root, inspPanel.root), qPanel.root, tlPanel.root, distPanel.root);
    p.body.append(h('div', { class: 'lab' }, left, right));
    p.body.append(legend([['main / running JS', 'stack'], ['nextTick', 'tick'], ['microtask', 'micro'], ['timers', 'macro'], ['pending', 'pending'], ['poll / I/O', 'io'], ['thread pool', 'thread'], ['check', 'check'], ['close', 'close']]));

    /* ---------- drawing ---------- */
    function resName(id) {
      const r = model?.res.get(id);
      return r ? r.short : `#${id}`;
    }
    function chipFor(id, step, extra = {}) {
      const r = model.res.get(id);
      if (!r) return chip(`#${id}`, 'heap');
      let sub = r.line ? `L${r.line}` : r.u === 2 ? 'internal' : '';
      if (r.type === 'Timeout') sub = `${r.line ? `L${r.line} · ` : ''}${r.rep ? `every ${r.ms}ms` : `due ~${fmtMs(r.t0 + r.ms)}`}`;
      if (r.pool) sub = `${sub ? sub + ' · ' : ''}thread pool`;
      return chip(r.short, extra.kind || r.kind, {
        sub,
        active: step.active === id,
        title: r.label,
        onClick: () => inspect(id),
      });
    }

    function inspect(id) {
      selected = id;
      const r = model?.res.get(id);
      if (!r) return;
      const st = player.step;
      const runs = r.runs.map((x) => `${fmtMs(x.t0)}${x.t1 != null ? ` (${fmtMs(x.t1 - x.t0)})` : ''}`);
      insp.show(
        `${r.type} #${r.id}`,
        [
          ['label', r.label],
          ['asyncId / trigger', `${r.id} / ${r.trig}`],
          ['scheduled at', r.line ? `main.js line ${r.line}${r.col ? `:${r.col}` : ''}` : r.u === 2 ? 'Node internal (caused by your code)' : '—'],
          ['API', r.api || '—'],
          ['callback defined', r.cbLine ? `line ${r.cbLine}${r.cbEnd && r.cbEnd !== r.cbLine ? `–${r.cbEnd}` : ''}` : '— (unknown / internal)'],
          ['created at', fmtMs(r.t0)],
          r.type === 'Timeout' ? ['delay', `${r.ms} ms${r.rep ? ' (interval)' : ''}`] : null,
          r.enqAt != null && r.type === 'PROMISE' ? ['enqueued (inferred)', fmtMs(r.enqAt)] : null,
          ['runs', runs.length ? runs.slice(0, 6).join(', ') + (runs.length > 6 ? ` … (+${runs.length - 6})` : '') : 'never ran'],
          r.pool ? ['executes on', 'libuv thread pool'] : r.queue === 'io' || r.queue === 'handle' ? ['executes on', 'OS async I/O (epoll/kqueue/IOCP)'] : null,
          r.destroyedAt != null ? ['destroyed at', fmtMs(r.destroyedAt)] : null,
          st ? ['at this step', describeStatus(r, st)] : null,
        ].filter(Boolean),
        TYPE_NOTES[r.type] || `\`${r.type}\` async resource (async_hooks type).`,
        r.kind
      );
    }
    function describeStatus(r, st) {
      for (const [k, ids] of Object.entries(st.q)) if (Array.isArray(ids) && ids.includes(r.id)) return k === 'microWait' ? 'waiting for parent promise' : `in ${QUEUE_INFO[k]?.[0] || k}`;
      if (st.stack.some((f) => f.id === r.id)) return 'RUNNING (on call stack)';
      if (st.t < r.t0) return 'not created yet';
      return r.runs.some((x) => x.t1 != null && x.t1 <= st.t) ? 'done' : r.destroyedAt != null && r.destroyedAt <= st.t ? 'destroyed / cancelled' : '—';
    }

    function draw(st, i) {
      if (!model) return;
      editor.setActiveLine(st.line ?? null, st.error ? 'error' : 'exec');
      explain.set({ title: `${st.icon || ''} ${T(st.title)}`.trim(), text: st.text, kind: st.kind === 'err' ? 'err' : st.kind });
      const counts = { tick: st.q.n?.tick ?? st.q.tick.length, micro: st.q.n?.micro ?? st.q.micro.length };
      ring.set(st, counts);
      ringInfo.replaceChildren(
        h('div', { class: 'nx-ringinfo__row' }, h('span', { class: 'faint' }, 'phase'), h('b', null, st.phase === 'main' ? 'main script' : st.phase === 'exit' ? 'exit' : PHASES.find((x) => x.id === st.phase)?.label || st.phase)),
        h('div', { class: 'nx-ringinfo__row' }, h('span', { class: 'faint' }, 'iteration'), h('b', null, st.iter ? `#${st.iter}` : '—')),
        h('div', { class: 'nx-ringinfo__row' }, h('span', { class: 'faint' }, 'time'), h('b', null, fmtMs(st.t))),
        h('div', { class: 'nx-ringinfo__row' }, h('span', { class: 'faint' }, 'running'), h('b', null, st.stack.length ? st.stack[0].label : '—')),
        h(
          'div',
          { class: 'nx-ringinfo__note' },
          inferredBadge(
            L(
              'The phase is exact for timers/check/nextTick/microtasks (resource type). The phase of I/O callbacks (poll/pending) and the close phase are **estimated** from the resource type + `handle.close()`. Iteration boundaries come from the phase order + the "scheduled after the current batch started" rule.',
              'Phase timers/check/nextTick/microtask ke liye exact hai (resource type). I/O callbacks ka phase (poll/pending) aur close phase resource type + `handle.close()` se **andaza** hai. Iteration boundaries phase order + "current batch ke baad schedule hua" rule se.'
            )
          )
        )
      );
      // call stack
      renderKeyed(
        stackLane,
        st.stack,
        (f, k) => `${k}:${f.id ?? f.label}`,
        (f) => chip(f.label, f.kind, { sub: `${f.sub || ''}${f.line ? ` · L${f.line}` : ''}`, active: true, onClick: f.id != null ? () => inspect(f.id) : null })
      );
      // queues
      for (const key of ['tick', 'micro', 'timers', 'check', 'io', 'close', 'handles']) {
        const ids = st.q[key] || [];
        renderKeyed(lanes[key].lane, ids, (id) => id, (id) => chipFor(id, st, key === 'close' ? { kind: 'close' } : {}));
        const total = st.q.n?.[key] ?? ids.length;
        lanes[key].count.textContent = total > ids.length ? `${total} (showing ${ids.length})` : String(total);
        lanes[key].box.classList.toggle('is-busy', total > 0);
      }
      renderKeyed(waitLane, st.q.microWait || [], (id) => id, (id) => chipFor(id, st, { kind: 'micro' }));
      waitLane.parentElement?.classList.toggle('hidden', false);
      // console (+ raw stdout/stderr that bypassed console.*, shown at the end: its timing isn't traced)
      const lines = model.logs.slice(0, st.logN).map((l) => ({ kind: l.kind, text: l.text, tag: l.tag }));
      if (i === model.steps.length - 1) lines.push(...rawOutput());
      cons.render(lines);
      // timeline cursor
      for (const b of timelineEl.querySelectorAll('.nx-tl__b')) b.classList.toggle('is-cur', Number(b.dataset.step) <= i && Number(b.dataset.end) >= i);
      const cur = timelineEl.querySelector('.nx-tl__b.is-cur');
      if (cur) {
        // keep the current block visible inside the (scrollable) timeline only — never scroll the page
        const cr = timelineEl.getBoundingClientRect();
        const br = cur.getBoundingClientRect();
        if (br.top < cr.top || br.bottom > cr.bottom) timelineEl.scrollTop += br.top - cr.top - cr.height / 2;
      }
      if (selected != null) inspect(selected);
    }

    function rawOutput() {
      const out = [];
      const add = (text, kind, tag) => {
        const ls = String(text || '').split(/\r?\n/).filter((x) => x.length);
        if (!ls.length) return;
        out.push({ kind: 'sys', text: `— direct ${tag} (process.${tag}.write / worker threads / Node warnings) — order vs trace unknown —` });
        for (const l of ls.slice(0, 200)) out.push({ kind, text: l, tag });
      };
      if (!lastResult) return out;
      add(lastResult.stdout, 'log', 'stdout');
      // uncaught errors are already shown from the trace; skip Node's own crash dump on stderr
      if (!(lastResult.events || []).some((e) => e.e === 'err')) add(lastResult.stderr, 'warn', 'stderr');
      return out;
    }

    function drawTimeline() {
      timelineEl.replaceChildren();
      if (!model || !model.timeline.length) {
        timelineEl.append(h('div', { class: 'nx-empty' }, L('No loop callback ran (only the main script).', 'Koi loop callback nahi chala (sirf main script).')));
        return;
      }
      const items = model.timeline;
      // step range covered by each block: from its stepIndex to the step before the next block
      const shown = items.slice(0, 600);
      let lastIter = -1;
      const row = h('div', { class: 'nx-tl__row' });
      shown.forEach((b, k) => {
        if (b.iter !== lastIter && !b.idle) {
          row.append(h('div', { class: 'nx-tl__iter' }, b.iter ? `#${b.iter}` : 'pre'));
          lastIter = b.iter;
        }
        const next = shown.slice(k + 1).find((x) => x.stepIndex > b.stepIndex);
        const end = next ? next.stepIndex - 1 : model.steps.length - 1;
        const label = b.idle ? `${b.preLoop ? 'before loop start' : 'idle'} ${fmtMs(b.t1 - b.t0)}` : `${b.label}${b.line ? ` · L${b.line}` : ''}`;
        const el = h(
          'button',
          {
            type: 'button',
            class: `nx-tl__b k-${b.idle ? 'io' : b.kind}${b.idle ? ' is-idle' : ''}${b.internal ? ' is-internal' : ''}`,
            dataset: { step: b.stepIndex, end },
            title: `${label}\n${b.idle ? (b.preLoop ? 'main → loop start gap' : 'loop waiting in poll (inferred)') : `${b.phase} phase`} · iteration ${b.iter} · t=${fmtMs(b.t0)}`,
            onClick: () => {
              player.pause();
              player.goto(b.stepIndex);
            },
          },
          b.idle ? '⏳' : PHASES.find((x) => x.id === b.phase)?.short || b.phase
        );
        row.append(el);
      });
      timelineEl.append(row);
      if (items.length > shown.length) timelineEl.append(h('div', { class: 'nx-empty' }, L(`… +${items.length - shown.length} more callbacks (timeline cap)`, `… +${items.length - shown.length} aur callbacks (timeline cap)`)));
    }

    function resetView() {
      model = null;
      lastResult = null;
      player.load([]);
      editor.clearMarks();
      problems.replaceChildren();
      cons.clear();
      for (const k of Object.keys(lanes)) {
        lanes[k].lane.replaceChildren();
        lanes[k].count.textContent = '0';
      }
      waitLane.replaceChildren();
      stackLane.replaceChildren();
      timelineEl.replaceChildren(h('div', { class: 'nx-empty' }, L('Run the code — every callback shows up here.', 'Run karo — har callback yahan dikhega.')));
      ring.set(null, { tick: 0, micro: 0 });
      ringInfo.replaceChildren(h('div', { class: 'nx-ringinfo__note' }, rich(L('After a run, the current **phase**, **iteration** and time show up here.', 'Run ke baad yahan current **phase**, **iteration** aur time dikhega.'))));
      explain.set({ text: startText() });
      insp.clear();
      selected = null;
      distPanel.root.classList.add('hidden');
      repeat = null;
      status.clear();
    }

    function rebuild(at = 0) {
      const code = lastResult.code;
      model = buildModel(lastResult.events || [], { code, internals: showInternals });
      drawTimeline();
      player.load(model.steps, { startAt: Math.min(at, model.steps.length - 1) });
      if (!model.steps.length) explain.set({ title: L('No step was recorded', 'Koi step record nahi hua'), text: L('The trace is empty — see the error below.', 'Trace khaali hai — neeche error dekho.'), kind: 'err' });
    }

    /** Show a traced run result (fresh from the server, or kept across a language switch). */
    function showResult(r, at = 0) {
      lastResult = r;
      problems.replaceChildren();
      const pb = problemBox(r, { editor });
      if (pb) problems.append(pb);
      if (r.syntaxError) {
        status.error(L('Syntax error — the code never ran', 'Syntax error — code chala hi nahi'));
        model = null;
        player.load([]);
        return;
      }
      rebuild(at);
      const m = model.meta;
      status.ok(`Done · ${model.steps.length} steps · ${model.timeline.filter((x) => !x.idle).length} callbacks · ${m.iterations} loop iteration${m.iterations === 1 ? '' : 's'} · exit ${r.exitCode ?? r.signal ?? '?'} · ${fmtMs(r.durationMs)} wall`);
      if (model.meta.truncated) problems.append(h('div', { class: 'nx-note' }, rich(L(`✂ Showing only the first ${model.steps.length} steps (step cap).`, `✂ Sirf pehle ${model.steps.length} steps dikha rahe hain (step cap).`))));
    }

    async function run() {
      const code = editor.getValue();
      editor.clearMarks();
      problems.replaceChildren();
      runBtn.disabled = true;
      status.running(L('Tracing in a real Node.js process…', 'Real Node.js process mein trace ho raha hai…'));
      try {
        const r = await rc.call('/api/node/event-loop/run', { code });
        if (!r) return;
        showResult({ ...r, code }, 0);
      } catch (err) {
        status.error(L(`Run failed: ${err.message}`, `Run fail: ${err.message}`));
      } finally {
        runBtn.disabled = false;
      }
    }

    async function runRepeat() {
      const code = editor.getValue();
      repeatBtn.disabled = true;
      distPanel.root.classList.remove('hidden');
      distEl.replaceChildren(h('div', { class: 'nx-status is-running' }, h('span', { class: 'spinner' }), rich(L('Running plain `node main.js` 20 times (one after another)…', '20 baar plain `node main.js` chal raha hai (sequentially)…'))));
      try {
        const r = await rcRepeat.call('/api/node/event-loop/repeat', { code, runs: 20 });
        if (!r) return;
        if (r.syntaxError) {
          distEl.replaceChildren(h('div', { class: 'nx-problem' }, `Syntax error line ${r.syntaxError.line}: ${r.syntaxError.message}`));
          return;
        }
        showRepeat(r);
      } catch (err) {
        distEl.replaceChildren(h('div', { class: 'nx-problem' }, L(`Failed: ${err.message}`, `Fail: ${err.message}`)));
      } finally {
        repeatBtn.disabled = false;
      }
    }

    /** Render a Run ×N result (fresh, or kept across a language switch). */
    function showRepeat(r) {
      repeat = r;
      distPanel.root.classList.remove('hidden');
      {
        const max = Math.max(...r.outcomes.map((o) => o.count));
        distEl.replaceChildren(
          h(
            'div',
            { class: 'nx-note' },
            rich(
              `**${r.runs} runs** · Node ${r.node} · ${
                r.outcomes.length === 1
                  ? L('✅ the **same order** every time → deterministic (on this machine)', '✅ har baar **same order** → deterministic (is machine pe)')
                  : L(`🎲 **${r.outcomes.length} different orders** → non-deterministic!`, `🎲 **${r.outcomes.length} alag orders** → non-deterministic!`)
              }`
            )
          ),
          h(
            'div',
            { class: 'nx-dist' },
            r.outcomes.map((o) =>
              h(
                'div',
                { class: 'nx-dist__row' },
                h('div', { class: 'nx-dist__out mono' }, o.lines.length ? o.lines.join(' → ') : '(no output)'),
                h('div', { class: 'nx-dist__bar' }, h('div', { class: 'nx-dist__fill', style: { width: `${(o.count / max) * 100}%` } })),
                h('div', { class: 'nx-dist__n mono' }, `${o.count}×`)
              )
            )
          ),
          h('div', { class: 'nx-note' }, rich(preset.race ? raceNote(preset.id, r) : L('Every run is a separate process — the timing (CPU load, scheduling) is a little different each time.', 'Har run alag process hai — timing (CPU load, scheduling) har baar thodi alag hoti hai.'))),
          tracedVsPlain(r),
          r.errors?.length ? h('pre', { class: 'nx-problem__code' }, r.errors[0]) : null
        );
      }
    }

    function tracedVsPlain(r) {
      if (!model || !model.logs.length || !r.outcomes.length) return null;
      const traced = model.logs.map((l) => l.text).join(' → ');
      const top = r.outcomes[0].lines.join(' → ');
      if (traced === top)
        return h('div', { class: 'nx-note' }, rich(L(`The order of the traced run (\`${traced}\`) matches the most common plain order too. ✅`, `Traced run ka order (\`${traced}\`) bhi sabse common plain order jaisa hi hai. ✅`)));
      return h(
        'div',
        { class: 'nx-note nx-warnnote' },
        rich(
          L(
            `⚠️ The **traced run** produced the order \`${traced}\`, but without the tracer the most common one is \`${top}\`. The tracer (async_hooks + stack capture) adds a little time — in timing-sensitive races this can change the result. **For the true order, trust this distribution**; the trace is for understanding "what happened and how".`,
            `⚠️ **Traced run** mein order \`${traced}\` aaya, par bina tracer ke sabse zyada \`${top}\`. Tracer (async_hooks + stack capture) thoda time add karta hai — timing-sensitive races mein ye result badal sakta hai. **Order ki sachchai ke liye ye distribution dekho**; trace "kya-kaise hua" samjhne ke liye hai.`
          )
        )
      );
    }

    function raceNote(id, r) {
      if (id === 'race')
        return L(
          "From the main module: when the loop starts, the **timers phase** comes first. If process start + the main script took **≥1ms** (the timer's `_idleStart` comes from the ms-granularity loop clock), the timeout is due → it runs first; otherwise the check phase (immediate) runs first. Machine load, CPU speed — all of it changes this. That is why the Node docs say this order is **non-deterministic**.",
          'Main module se: loop start hote hi **timers phase** pehle aata hai. Agar process start + main script mein **≥1ms** lag gaya (timer ka `_idleStart` ms-granularity loop clock se hota hai) toh timeout due hai → pehle chalega; warna check phase (immediate) pehle. Machine load, CPU speed — sab isko badalte hain. Isliye Node docs kehte hain: ye order **non-deterministic** hai.'
        );
      if (id === 'io-race')
        return L(
          'Inside an I/O callback: poll → **check** (immediate) → close → next iteration → timers. So the **immediate always runs first**. This is guaranteed.',
          'I/O callback ke andar: poll → **check** (immediate) → close → next iteration → timers. Isliye har baar **immediate pehle**. Ye guarantee hai.'
        );
      return L(
        `Scheduled inside the check phase: the timers phase of the next iteration comes first, but the timer only runs if 1ms has passed by then. ${r.outcomes.length > 1 ? 'That is why a distribution shows up here too.' : 'On this machine only one order showed up.'}`,
        `Check phase ke andar schedule hua: agli iteration ka timers phase pehle aata hai, lekin timer tabhi chalega jab tak 1ms beet chuka ho. ${r.outcomes.length > 1 ? 'Isliye yahan bhi distribution dikha.' : 'Is machine pe ek hi order mila.'}`
      );
    }

    resetView();
    if (restore) {
      // language switch: rebuild everything from the kept raw results — no new run
      if (restore.result) showResult(restore.result, restore.step ?? 0);
      if (restore.repeat) showRepeat(restore.repeat);
      if (restore.selected != null && model?.res.get(restore.selected)) inspect(restore.selected);
    }

    return {
      unmount() {
        player.destroy();
        rc.abort();
        rcRepeat.abort();
        status.destroy();
      },
      /** Kept across a language switch (see app.js): the raw server results are re-rendered, never re-run. */
      getState() {
        return {
          preset: preset.id,
          code: editor.getValue(),
          bps: [...editor.breakpoints],
          internals: showInternals,
          result: lastResult,
          repeat,
          step: player.index,
          selected,
        };
      },
      getContext() {
        const st = player.step;
        const out = [
          `Module: Node.js Event Loop Phases (code runs in a real Node child process with async_hooks tracer).`,
          `Preset: ${T(preset.title)}`,
          `Code (main.js, CommonJS):\n${editor.getValue()}`,
        ];
        if (lastResult) out.push(`Run: exit=${lastResult.exitCode ?? lastResult.signal}, node=${lastResult.node}, steps=${model?.steps.length}, loop iterations≈${model?.meta.iterations}, internals=${showInternals}`);
        if (model && st) out.push(`Current step:\n${stepSummary(model, st)}`);
        if (model) out.push(`Console so far:\n${model.logs.slice(0, st ? st.logN : model.logs.length).map((l) => `[${l.tag}] ${l.text}`).join('\n') || '(none)'}`);
        if (repeat) out.push(`Run x${repeat.runs} (no tracer) outcomes:\n${repeat.outcomes.map((o) => `${o.count}x: ${o.lines.join(' -> ')}`).join('\n')}`);
        if (selected != null && model?.res.get(selected)) out.push(`Selected resource: ${model.res.get(selected).label} (${model.res.get(selected).type} #${selected})`);
        return out.join('\n\n');
      },
    };
  },
};

/* ------------------------------------------------------------------ theory */
const THEORY_EN = `
<h4>1 · Node = V8 + libuv + Node's glue code</h4>
<p><b>V8</b> runs your JS (call stack + heap + microtask queue). <b>libuv</b> (a C library) provides the event loop, the OS async I/O (Linux: <code>epoll</code>, macOS: <code>kqueue</code>, Windows: <code>IOCP</code>) and a <b>thread pool</b>. Node connects the two: <code>setTimeout</code>, <code>fs</code>, <code>net</code>, <code>process.nextTick</code> — these are all Node APIs, not V8 ones.</p>
<pre>
   ┌───────────────────────────┐
┌─>│           timers          │  setTimeout / setInterval that are due
│  └─────────────┬─────────────┘
│  ┌─────────────┴─────────────┐
│  │     pending callbacks     │  some I/O callbacks deferred from the previous iteration
│  └─────────────┬─────────────┘
│  ┌─────────────┴─────────────┐
│  │       idle, prepare       │  libuv/Node internal only
│  └─────────────┬─────────────┘      ┌───────────────┐
│  ┌─────────────┴─────────────┐      │   incoming:   │
│  │           poll            │<─────┤  connections, │  new I/O events; this is where the loop
│  └─────────────┬─────────────┘      │   data, etc.  │  blocks and WAITS
│  ┌─────────────┴─────────────┐      └───────────────┘
│  │           check           │  setImmediate callbacks
│  └─────────────┬─────────────┘
│  ┌─────────────┴─────────────┐
└──┤      close callbacks      │  socket.on('close'), handle close
   └───────────────────────────┘
  ⚡ AFTER every callback:  ① process.nextTick queue  →  ② microtasks (Promise, queueMicrotask)
</pre>
<h4>2 · nextTick and microtasks — "between the phases"</h4>
<ul>
<li>Neither of them is a libuv phase. In Node ≥ 11, after <b>every single</b> macrotask callback (every timer, every immediate, every I/O callback) Node drains first the <b>whole nextTick queue</b>, then the <b>whole microtask queue</b>. (Up to Node 10, timers/immediates ran together as a batch — now it behaves like the browser.)</li>
<li><code>process.nextTick</code> &gt; Promise: nextTick is Node's own queue and is drained first. A <code>nextTick</code> scheduled inside a microtask runs <b>after</b> the current microtask drain.</li>
<li>Recursive nextTick/microtasks = <b>starvation</b>: the loop can never move on to the next phase (timers and I/O are all stuck). That is why the Node docs recommend <code>setImmediate</code>.</li>
</ul>
<h4>3 · setTimeout vs setImmediate</h4>
<ul>
<li><code>setTimeout(cb, 0)</code> is really <b>1ms</b>. In the timers phase, "is it due?" is checked against the loop's cached clock (ms granularity).</li>
<li>Both scheduled from the <b>main module</b>: the order is <b>non-deterministic</b> — if 1ms passed before the loop started, the timeout runs first, otherwise the immediate.</li>
<li><b>Inside an I/O callback</b>: we are in the poll phase → the next phase is <b>check</b> → the immediate <b>always</b> runs first. Deterministic.</li>
</ul>
<h4>4 · The poll phase — where the loop "sleeps"</h4>
<p>If no immediate is pending, the poll phase <b>blocks and waits</b> on the OS — at most until the next timer is due. That is why an idle Node process uses 0% CPU. The loop exits when no <b>ref'd handle</b> (server, socket, timer, interval) or <b>pending request</b> is left — first <code>'beforeExit'</code>, then <code>'exit'</code>.</p>
<h4>5 · Close callbacks — a gotcha</h4>
<p><code>socket.destroy()</code> → libuv <code>uv_close()</code> → close callback in the <b>close phase</b> → <code>'close'</code> event. But Node emits the <code>'close'</code> event of <code>server.close()</code> from a <b>nextTick</b> (once all connections are closed). The "close callbacks" preset shows both.</p>
<h4>6 · Node vs browser event loop</h4>
<table class="data-table">
<tr><th></th><th>Browser (HTML spec)</th><th>Node (libuv)</th></tr>
<tr><td>Structure</td><td>Task queue(s) → one task → microtasks → (maybe) render</td><td>6 phases, each phase has its own queue</td></tr>
<tr><td>Microtasks</td><td>After every task</td><td>After every callback (Node ≥ 11) + <b>nextTick queue first</b></td></tr>
<tr><td>Rendering</td><td>rAF → style → layout → paint (~16ms frames)</td><td>No rendering</td></tr>
<tr><td>setImmediate</td><td>Does not exist</td><td>check phase</td></tr>
<tr><td>Blocking I/O</td><td>Web APIs on browser threads</td><td>OS async I/O + libuv thread pool (fs, dns.lookup, crypto, zlib)</td></tr>
</table>
<h4>7 · How this lab shows the truth</h4>
<p>The code runs in a <b>real</b> <code>node</code> child process with <code>--require tracer.cjs</code>. The tracer uses <code>async_hooks</code> (<code>init / before / after / promiseResolve / destroy</code>) to record every resource and every callback, takes your <b>line number</b> from the stack, writes <code>console.*</code> into the trace (without touching stdout), and buffers everything in memory and writes it to a file with <code>fs.writeSync</code> — so the tracer itself never adds new async work (timer/stream/IPC) to the loop. <b>Inferred</b> things (the exact phase of an I/O callback, iteration boundaries) carry an "inferred" badge in the UI: libuv does not expose its phases to JS, so they are estimated from the resource type + the order. The tracer's small overhead can shift timing slightly — that is why <b>Run ×20</b> runs without the tracer.</p>
`;

const THEORY_HI = `
<h4>1 · Node = V8 + libuv + Node ka glue code</h4>
<p><b>V8</b> tumhara JS chalata hai (call stack + heap + microtask queue). <b>libuv</b> (C library) event loop, OS async I/O (Linux: <code>epoll</code>, macOS: <code>kqueue</code>, Windows: <code>IOCP</code>) aur ek <b>thread pool</b> deta hai. Node in dono ko jodta hai: <code>setTimeout</code>, <code>fs</code>, <code>net</code>, <code>process.nextTick</code> — sab Node ke APIs hain, V8 ke nahi.</p>
<pre>
   ┌───────────────────────────┐
┌─>│           timers          │  setTimeout / setInterval jo due ho gaye
│  └─────────────┬─────────────┘
│  ┌─────────────┴─────────────┐
│  │     pending callbacks     │  pichli iteration se defer hue kuch I/O callbacks
│  └─────────────┬─────────────┘
│  ┌─────────────┴─────────────┐
│  │       idle, prepare       │  sirf libuv/Node internal
│  └─────────────┬─────────────┘      ┌───────────────┐
│  ┌─────────────┴─────────────┐      │   incoming:   │
│  │           poll            │<─────┤  connections, │  naye I/O events; yahin loop
│  └─────────────┬─────────────┘      │   data, etc.  │  block hokar WAIT karta hai
│  ┌─────────────┴─────────────┐      └───────────────┘
│  │           check           │  setImmediate callbacks
│  └─────────────┬─────────────┘
│  ┌─────────────┴─────────────┐
└──┤      close callbacks      │  socket.on('close'), handle close
   └───────────────────────────┘
  ⚡ HAR ek callback ke baad:  ① process.nextTick queue  →  ② microtasks (Promise, queueMicrotask)
</pre>
<h4>2 · nextTick aur microtasks — "phases ke beech"</h4>
<ul>
<li>Ye dono libuv ke phases <b>nahi</b> hain. Node ≥ 11 mein <b>har ek</b> macrotask callback (har timer, har immediate, har I/O callback) ke baad Node pehle <b>poori nextTick queue</b>, phir <b>poori microtask queue</b> drain karta hai. (Node 10 tak timers/immediates ek saath batch mein chalte the — ab browser jaisa behaviour hai.)</li>
<li><code>process.nextTick</code> &gt; Promise: nextTick Node ki apni queue hai aur pehle drain hoti hai. Microtask ke andar se <code>nextTick</code> kiya toh woh current microtask drain ke <b>baad</b> chalega.</li>
<li>Recursive nextTick/microtask = <b>starvation</b>: loop agle phase pe ja hi nahi sakta (timers, I/O sab atke). Isliye Node docs <code>setImmediate</code> prefer karne ko kehte hain.</li>
</ul>
<h4>3 · setTimeout vs setImmediate</h4>
<ul>
<li><code>setTimeout(cb, 0)</code> = asal mein <b>1ms</b>. Timers phase mein "due hua ya nahi" loop ke cached clock (ms granularity) se check hota hai.</li>
<li><b>Main module</b> se dono schedule kiye: order <b>non-deterministic</b> — loop start hone tak 1ms beeta toh timeout pehle, warna immediate.</li>
<li><b>I/O callback ke andar</b>: hum poll phase mein hain → next phase <b>check</b> hai → immediate <b>hamesha</b> pehle. Deterministic.</li>
</ul>
<h4>4 · Poll phase — loop yahin "sota" hai</h4>
<p>Agar koi immediate pending nahi hai, poll phase OS se <b>block hokar wait</b> karta hai — max utni der jitna agla timer due hone mein bacha hai. Isi liye idle Node process 0% CPU leta hai. Loop tab exit karta hai jab koi <b>ref'd handle</b> (server, socket, timer, interval) ya <b>pending request</b> nahi bachta — pehle <code>'beforeExit'</code>, phir <code>'exit'</code>.</p>
<h4>5 · Close callbacks — ek gotcha</h4>
<p><code>socket.destroy()</code> → libuv <code>uv_close()</code> → close callback <b>close phase</b> mein → <code>'close'</code> event. Lekin <code>server.close()</code> ka <code>'close'</code> event Node <b>nextTick</b> se emit karta hai (jab saare connections band ho jaayein). Preset "close callbacks" mein dono dikhte hain.</p>
<h4>6 · Node vs Browser event loop</h4>
<table class="data-table">
<tr><th></th><th>Browser (HTML spec)</th><th>Node (libuv)</th></tr>
<tr><td>Structure</td><td>Ek task queue(s) → ek task → microtasks → (maybe) render</td><td>6 phases, har phase ki apni queue</td></tr>
<tr><td>Microtasks</td><td>Har task ke baad</td><td>Har callback ke baad (Node ≥ 11) + <b>nextTick queue pehle</b></td></tr>
<tr><td>Rendering</td><td>rAF → style → layout → paint (~16ms frames)</td><td>Koi rendering nahi</td></tr>
<tr><td>setImmediate</td><td>Nahi hai</td><td>check phase</td></tr>
<tr><td>Blocking I/O</td><td>Web APIs browser threads pe</td><td>OS async I/O + libuv thread pool (fs, dns.lookup, crypto, zlib)</td></tr>
</table>
<h4>7 · Ye lab kaise sach dikhata hai</h4>
<p>Code ek <b>real</b> <code>node</code> child process mein chalta hai, <code>--require tracer.cjs</code> ke saath. Tracer <code>async_hooks</code> (<code>init / before / after / promiseResolve / destroy</code>) se har resource aur har callback record karta hai, stack se tumhari <b>line number</b> nikalta hai, <code>console.*</code> ko trace mein likhta hai (stdout touch kiye bina), aur sab kuch memory mein buffer karke <code>fs.writeSync</code> se file mein likhta hai — taaki tracer khud koi naya async kaam (timer/stream/IPC) loop mein na daale. <b>Inferred</b> cheezein (I/O callback ka exact phase, iteration boundaries) UI mein "inferred" badge ke saath hain: libuv apne phases JS ko expose nahi karta, isliye resource type + order se andaza lagaya jaata hai. Tracer ka thoda overhead timing ko halka sa badal sakta hai — isliye <b>Run ×20</b> bina tracer ke chalta hai.</p>
`;

const THEORY = bi(THEORY_EN, THEORY_HI);

export { PRESETS }; // for tests (bilingual preset consistency)
