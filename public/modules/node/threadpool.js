// Node.js Runtime → libuv Thread Pool.
// Real experiments in a child process with UV_THREADPOOL_SIZE = 1…8: measure submit/completion of each task,
// infer what ran on which pool thread (FIFO model), and compare with work that does NOT use the pool.
import { h, page, panel, chip, lane, renderKeyed, explainBox, consoleView, button, store, rich, helpTip, tabs, select, legend, L, T, bi } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import { loadNodeCss, runController, statusLine, problemBox, presetSelect, inspector, fmtMs, inferredBadge, nodeInfo, gantt, lineChart, chartLegend, slider, field, localizedCode, isPresetCode } from './common.js';
import { expandJobs, assignThreads, taskSegments, countWaves, poolAt } from './engine/pool-model.js';
import { buildModel, stepSummary, both } from './engine/loop-model.js';

const KIND_INFO = {
  pbkdf2: {
    label: 'crypto.pbkdf2',
    api: "crypto.pbkdf2('secret', 'salt', N, 64, 'sha512', cb)",
    single: true,
    note: bi('CPU-heavy key derivation. One call = **one** pool job → it runs on a thread from start to finish.', 'CPU-heavy key derivation. Ek call = **ek** pool job → threads pe poora ka poora chalta hai.'),
  },
  scrypt: { label: 'crypto.scrypt', api: "crypto.scrypt('secret', 'salt', 64, { N }, cb)", single: true, note: bi('CPU + memory heavy (128·N·r bytes). One call = one pool job.', 'CPU + memory heavy (128·N·r bytes). Ek call = ek pool job.') },
  fs: {
    label: 'fs.readFile',
    api: 'fs.readFile(file, cb)',
    single: false,
    note: bi(
      "`fs.readFile` = open → fstat → read (512 KB chunks) → close: **every step is a separate pool job**, one after another. The jobs are small and interleave with other tasks' jobs.",
      '`fs.readFile` = open → fstat → read (512 KB chunks) → close: **har step ek alag pool job**, ek ke baad ek. Jobs chhote hain aur dusre tasks ke jobs ke saath interleave hote hain.'
    ),
  },
  zlib: {
    label: 'zlib.gzip',
    api: 'zlib.gzip(buffer, cb)',
    single: false,
    note: bi(
      "The zlib async API compresses the input in chunks — **every chunk is one pool job**, and the next chunk is queued after the previous chunk's callback → all tasks move forward round-robin (fair sharing); you don't see batches.",
      'zlib async API input ko chunks mein compress karta hai — **har chunk ek pool job**, aur next chunk pichle ke callback ke baad queue hota hai → saare tasks round-robin aage badhte hain (fair sharing), batches nahi dikhte.'
    ),
  },
  dns: {
    label: 'dns.lookup',
    api: "dns.lookup('localhost', cb)",
    single: true,
    note: bi(
      "`dns.lookup` calls the OS's `getaddrinfo()` — which is **blocking**, so Node runs it on a pool thread. (`dns.resolve*` is different: c-ares, network I/O, no pool.)",
      '`dns.lookup` OS ka `getaddrinfo()` call karta hai — jo **blocking** hai, isliye Node use pool thread pe chalata hai. (`dns.resolve*` alag hai: c-ares, network I/O, pool nahi.)'
    ),
  },
};

const PRESETS = [
  {
    id: 'batches',
    title: 'pbkdf2 ×8 · pool 4 → 2 batches',
    cfg: { kind: 'pbkdf2', n: 8, pool: 4, iterations: 100000, httpN: 0 },
    note: bi(
      'Classic: 8 tasks, 4 threads → the first 4 run together, the other 4 **wait in the queue**, then the second batch. Dashed in the Gantt chart = queue wait.',
      'Classic: 8 tasks, 4 threads → pehle 4 saath, baaki 4 **queue** mein wait, phir doosra batch. Gantt mein dashed = queue wait.'
    ),
  },
  {
    id: 'pool1',
    title: 'pbkdf2 ×8 · pool 1 → fully serial',
    cfg: { kind: 'pbkdf2', n: 8, pool: 1, iterations: 100000, httpN: 0 },
    note: bi('`UV_THREADPOOL_SIZE=1`: only one thread → the tasks run one by one. Total ≈ 8 × the time of one task.', '`UV_THREADPOOL_SIZE=1`: sirf ek thread → tasks ek-ek karke. Total ≈ 8 × ek task ka time.'),
  },
  {
    id: 'pool8',
    title: 'pbkdf2 ×8 · pool 8 → all at once',
    cfg: { kind: 'pbkdf2', n: 8, pool: 8, iterations: 100000, httpN: 0 },
    note: bi(
      '8 threads → all 8 in parallel. But CPU cores are limited — if threads > (free) cores, every task gets a little slower.',
      '8 threads → saare 8 parallel. Par CPU cores limited hain — agar threads > (free) cores, har task thoda slow ho jaata hai.'
    ),
  },
  {
    id: 'dns-stuck',
    title: 'Pool busy + http.get("localhost") → DNS waits!',
    cfg: { kind: 'pbkdf2', n: 8, pool: 4, iterations: 150000, httpN: 3, httpHost: 'localhost' },
    note: bi(
      '**Real-world gotcha**: `localhost` is a hostname → `dns.lookup` → **thread pool**. The pool is full of pbkdf2 → your HTTP request is stuck in the queue waiting for DNS!',
      '**Real-world gotcha**: `localhost` hostname hai → `dns.lookup` → **thread pool**. Pool pbkdf2 se bhara hai → tumhari HTTP request DNS ke liye queue mein atki rehti hai!'
    ),
  },
  {
    id: 'ip-fast',
    title: 'Pool busy + http.get("127.0.0.1") → no wait',
    cfg: { kind: 'pbkdf2', n: 8, pool: 4, iterations: 150000, httpN: 3, httpHost: '127.0.0.1' },
    note: bi(
      'An IP address → DNS is skipped. TCP/HTTP goes through **OS async I/O** (epoll/kqueue/IOCP), not the pool → a busy pool makes no difference.',
      'IP address diya → DNS skip. TCP/HTTP **OS async I/O** (epoll/kqueue/IOCP) se hota hai, pool se nahi → pool busy hone se koi farak nahi.'
    ),
  },
  {
    id: 'zlib',
    title: 'zlib.gzip ×4 · pool 2 → chunk-wise sharing',
    cfg: { kind: 'zlib', n: 4, pool: 2, sizeMB: 2, httpN: 0 },
    note: bi(
      'zlib makes every chunk a separate job → all 4 tasks interleave and finish at about **the same time**. Look at the "Threads view".',
      'zlib har chunk ko alag job banata hai → saare 4 tasks interleave hote hain aur lagbhag **saath** khatam hote hain. "Threads view" mein dekho.'
    ),
  },
  {
    id: 'fs',
    title: 'fs.readFile 8 MB ×6 · pool 4',
    cfg: { kind: 'fs', n: 6, pool: 4, sizeMB: 8, httpN: 0 },
    note: bi('The file is in the OS page cache, so it is very fast. One readFile = ~19 small pool jobs (open, fstat, 16× read, close).', 'File OS page cache mein hai toh bahut fast. Ek readFile = ~19 chhote pool jobs (open, fstat, 16× read, close).'),
  },
  { id: 'scrypt', title: 'scrypt ×6 · pool 3', cfg: { kind: 'scrypt', n: 6, pool: 3, scryptLog2: 14, httpN: 0 }, note: '6 tasks / 3 threads → 2 waves.' },
  {
    id: 'dns',
    title: 'dns.lookup("localhost") ×8 · pool 2',
    cfg: { kind: 'dns', n: 8, pool: 2, httpN: 0 },
    note: bi(
      'Every lookup is small, but pool 2 → at most 2 at a time. With a slow DNS server this becomes a big bottleneck.',
      'Har lookup chhota hai, par pool 2 → max 2 ek saath. Slow DNS server ho toh ye bahut bada bottleneck banta hai.'
    ),
  },
];

const CUSTOM_PRESETS = [
  {
    id: 'mix',
    title: 'pbkdf2 ×5 + readFile + timer',
    // only the comments differ between the languages (same line count: recorded traces keep matching)
    code: bi(
      `const crypto = require('crypto');
const fs = require('fs');
const t0 = Date.now();

for (let i = 1; i <= 5; i++) {
  crypto.pbkdf2('secret', 'salt', 100000, 64, 'sha512', () => {
    console.log('pbkdf2 #' + i + ' done at', Date.now() - t0, 'ms');
  });
}

// this goes to the pool too — queued behind pbkdf2!
fs.readFile(__filename, () => {
  console.log('readFile done at', Date.now() - t0, 'ms');
});

// timers do not use the pool
setTimeout(() => console.log('timer (10ms) fired at', Date.now() - t0, 'ms'), 10);
`,
      `const crypto = require('crypto');
const fs = require('fs');
const t0 = Date.now();

for (let i = 1; i <= 5; i++) {
  crypto.pbkdf2('secret', 'salt', 100000, 64, 'sha512', () => {
    console.log('pbkdf2 #' + i + ' done at', Date.now() - t0, 'ms');
  });
}

// ye bhi pool mein jayega — pbkdf2 ke peeche queue!
fs.readFile(__filename, () => {
  console.log('readFile done at', Date.now() - t0, 'ms');
});

// timers pool use nahi karte
setTimeout(() => console.log('timer (10ms) fired at', Date.now() - t0, 'ms'), 10);
`
    ),
  },
  {
    id: 'dns',
    title: 'dns.lookup vs dns.resolve4',
    code: bi(
      `const dns = require('dns');
const crypto = require('crypto');
const t0 = Date.now();

// keep the pool busy
for (let i = 0; i < 4; i++) crypto.pbkdf2('x', 'y', 150000, 32, 'sha256', () => {});

// lookup = getaddrinfo() on the THREAD POOL → waits behind pbkdf2
dns.lookup('localhost', (err, addr) => {
  console.log('dns.lookup localhost ->', addr, 'after', Date.now() - t0, 'ms');
});
`,
      `const dns = require('dns');
const crypto = require('crypto');
const t0 = Date.now();

// pool ko busy karo
for (let i = 0; i < 4; i++) crypto.pbkdf2('x', 'y', 150000, 32, 'sha256', () => {});

// lookup = getaddrinfo() on the THREAD POOL → waits behind pbkdf2
dns.lookup('localhost', (err, addr) => {
  console.log('dns.lookup localhost ->', addr, 'after', Date.now() - t0, 'ms');
});
`
    ),
  },
  {
    id: 'promises',
    title: 'fs.promises + await',
    code: `const fsp = require('fs/promises');

async function main() {
  const t0 = Date.now();
  const [a, b] = await Promise.all([
    fsp.readFile(__filename, 'utf8'),
    fsp.stat(__filename),
  ]);
  console.log('read', a.length, 'chars, size', b.size, 'in', Date.now() - t0, 'ms');
}
main();
`,
  },
];

/* ================================================================== helpers */
const kindLabel = (k) => KIND_INFO[k]?.label || k;
function workFor(cfg) {
  if (cfg.kind === 'pbkdf2') return { key: 'iterations', label: 'iterations', min: 25000, max: 400000, step: 25000, fmt: (x) => `${x / 1000}k` };
  if (cfg.kind === 'scrypt') return { key: 'scryptLog2', label: 'N = 2^x', min: 12, max: 15, step: 1, fmt: (x) => `2^${x}` };
  if (cfg.kind === 'fs') return { key: 'sizeMB', label: 'file size', min: 1, max: 32, step: 1, fmt: (x) => `${x} MB` };
  if (cfg.kind === 'zlib') return { key: 'sizeMB', label: 'input size', min: 1, max: 8, step: 1, fmt: (x) => `${x} MB` };
  return null;
}
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/* ================================================================== page */
export default {
  /** @param {HTMLElement} el  @param {{restore?: any}} [ctx] */
  async mount(el, ctx = {}) {
    await loadNodeCss();
    const cleanups = [];
    const contexts = {};
    // language switch: ctx.restore = { tab, tabs: { pool, sync, custom } } from getState() — results are re-rendered, never re-run
    const restore = ctx.restore && typeof ctx.restore === 'object' ? ctx.restore : null;
    const saved = restore?.tabs || {};
    const states = {};
    let activeTab = restore?.tab || store.get('node-tp:tab', 'pool');

    const p = page({
      eyebrow: 'Node.js Runtime · real experiments',
      title: 'libuv Thread Pool',
      tagline: bi(
        'Node is single-threaded… only for JS. The heavy work of `fs`, `dns.lookup`, `crypto` and `zlib` runs on **libuv worker threads** (**4** by default). Change `UV_THREADPOOL_SIZE` in a real child process here and **measure** it.',
        'Node single-threaded hai… sirf JS ke liye. `fs`, `dns.lookup`, `crypto`, `zlib` ka heavy kaam **libuv ke worker threads** (default **4**) pe hota hai. Yahan real child process mein `UV_THREADPOOL_SIZE` badal ke **naap ke** dekho.'
      ),
      theory: THEORY,
    });
    el.append(p.root);
    const envEl = h('div', { class: 'nx-env' });
    nodeInfo().then((info) => {
      if (info) envEl.textContent = `Node ${info.node} · libuv ${info.versions?.uv} · ${info.cpus} logical CPUs (${info.cpuModel || '?'}) · ${info.platform}/${info.arch}`;
    });

    const t = tabs(
      [
        { id: 'pool', label: '① Pool experiment (N tasks × pool size)', render: () => renderPoolTab(cleanups, contexts, states, saved.pool) },
        { id: 'sync', label: '② Sync vs async — main thread block', render: () => renderSyncTab(cleanups, contexts, states, saved.sync) },
        { id: 'custom', label: '③ Your code (traced)', render: () => renderCustomTab(cleanups, contexts, states, saved.custom) },
      ],
      {
        initial: activeTab,
        onChange: (id) => {
          activeTab = id;
          store.set('node-tp:tab', id);
        },
      }
    );
    p.body.append(t.root, envEl);

    return {
      unmount() {
        for (const fn of cleanups) {
          try {
            fn();
          } catch {}
        }
      },
      getContext() {
        const fn = contexts[activeTab];
        return `Module: Node.js libuv Thread Pool (real child-process experiments). Active tab: ${activeTab}\n\n${fn ? fn() : ''}`;
      },
      /** Kept across a language switch: tab + each tab's knobs, code, raw result and step (tabs never opened keep their old state). */
      getState() {
        const tabsState = { ...saved };
        for (const [id, fn] of Object.entries(states)) tabsState[id] = fn();
        return { tab: activeTab, tabs: tabsState };
      },
    };
  },
};

/* ================================================================== tab 1: pool experiment */
function renderPoolTab(cleanups, contexts, states, saved) {
  let preset = PRESETS.find((x) => x.id === (saved?.preset ?? store.get('node-tp:preset'))) || PRESETS[0];
  const cfg = { kind: 'pbkdf2', n: 8, pool: 4, iterations: 100000, scryptLog2: 14, sizeMB: 2, httpN: 0, httpHost: '127.0.0.1', heartbeat: 5, ...preset.cfg, ...(saved?.cfg || {}) };
  let model = null;
  let view = saved?.view === 'threads' ? 'threads' : 'tasks';
  let selected = null;

  const status = statusLine();
  const rc = runController();
  const explain = explainBox(
    L(
      'Choose a preset or set the knobs, then **Run** — a real Node process does the work and measures the time of every task.',
      'Preset choose karo ya knobs set karo, phir **Run** — ek real Node process ye kaam karega aur har task ka time naapega.'
    )
  );
  const player = new Player({ onStep: (st) => draw(st), label: (st) => T(st.title) });
  const insp = inspector({
    empty: L(
      'Click any bar in the Gantt chart — the task/job details (submit, inferred start, thread, wait) show up here.',
      'Gantt ke kisi bar pe click karo — task/job ki details (submit, inferred start, thread, wait) yahan.'
    ),
  });
  cleanups.push(() => player.destroy(), () => rc.abort(), () => status.destroy());

  /* ---------- controls ---------- */
  const noteEl = h('div', { class: 'nx-elnote' });
  const sel = presetSelect(PRESETS, preset.id, (id) => {
    preset = PRESETS.find((x) => x.id === id) || PRESETS[0];
    store.set('node-tp:preset', preset.id);
    Object.assign(cfg, { httpN: 0, httpHost: '127.0.0.1' }, preset.cfg);
    syncControls();
    run();
  });
  const kindSel = select(Object.keys(KIND_INFO).map((k) => ({ value: k, label: KIND_INFO[k].label })), cfg.kind, (v) => {
    cfg.kind = v;
    buildWork();
  });
  const nS = slider({ min: 1, max: 16, value: cfg.n, onInput: (v) => (cfg.n = v) });
  const poolS = slider({ min: 1, max: 8, value: cfg.pool, onInput: (v) => (cfg.pool = v), fmt: (x) => `${x}` });
  const workWrap = h('span');
  let workS = null;
  function buildWork() {
    const w = workFor(cfg);
    workWrap.replaceChildren();
    if (!w) {
      workWrap.append(field('work', h('span', { class: 'faint small' }, 'fixed (localhost lookup)')));
      return;
    }
    if (cfg[w.key] == null || cfg[w.key] < w.min || cfg[w.key] > w.max) cfg[w.key] = w.key === 'sizeMB' ? (cfg.kind === 'fs' ? 8 : 2) : w.min;
    workS = slider({ min: w.min, max: w.max, step: w.step, value: cfg[w.key], fmt: w.fmt, onInput: (v) => (cfg[w.key] = v) });
    workWrap.append(field(`work: ${w.label}`, workS.root));
  }
  const httpS = slider({ min: 0, max: 8, value: cfg.httpN, onInput: (v) => (cfg.httpN = v), width: '90px' });
  const hostSel = select([{ value: '127.0.0.1', label: "host '127.0.0.1' (IP)" }, { value: 'localhost', label: "host 'localhost' (needs DNS)" }], cfg.httpHost, (v) => (cfg.httpHost = v));
  function syncControls() {
    kindSel.value = cfg.kind;
    nS.value = cfg.n;
    poolS.value = cfg.pool;
    httpS.value = cfg.httpN;
    hostSel.value = cfg.httpHost;
    buildWork();
    noteEl.replaceChildren(rich(preset.note));
  }
  const runBtn = button('▶ Run experiment', () => run(), { variant: 'primary' });
  const viewSel = select([{ value: 'tasks', label: 'Tasks view' }, { value: 'threads', label: 'Threads view (inferred)' }], view, (v) => {
    view = v;
    drawGantt(player.step);
  });

  const kpis = h('div', { class: 'nx-kpis' });
  const poolStateEl = h('div', { class: 'nx-pool' });
  const ganttHost = h('div');
  const hbHost = h('div');
  const problems = h('div');

  const left = h(
    'div',
    { class: 'nx-stack' },
    h('div', { class: 'nx-toolbar' }, sel),
    noteEl,
    panel({ title: 'Experiment knobs', kind: 'thread' }).root,
    h('div', { class: 'nx-toolbar' }, runBtn, status.root),
    player.root,
    explain.root,
    problems,
    panel({
      title: 'Pool state at this moment',
      kind: 'thread',
      help: L(
        'Work queue (FIFO) → a free thread picks the next job. The thread assignment is **inferred**: JS can only see the submit and callback times.',
        'Work queue (FIFO) → free thread pick karta hai. Thread assignment **inferred** hai: JS sirf submit aur callback time dekh sakta hai.'
      ),
    }).root
  );
  const knobs = left.children[2].querySelector('.panel__body');
  knobs.append(
    h(
      'div',
      { class: 'nx-knobs' },
      field('task kind', kindSel, L('What kind of work to send to the pool.', 'Kis type ka kaam pool pe bhejna hai.')),
      field('tasks (N)', nS.root, L('How many tasks are submitted at once.', 'Kitne tasks ek saath submit honge.')),
      field(
        'UV_THREADPOOL_SIZE',
        poolS.root,
        L(
          'Env var — set when the process starts (libuv reads it once, when the pool is first used). Default 4, max 1024.',
          'Env var — process start pe set hota hai (libuv pool pehli baar use hote hi ek baar padhta hai). Default 4, max 1024.'
        )
      ),
      workWrap,
      field(
        'concurrent http.get',
        httpS.root,
        L(
          'This many requests to a local HTTP server at the same time — that is network I/O (not the pool)… unless the hostname needs DNS.',
          'Saath mein local HTTP server ko itni requests — ye network I/O hai (pool nahi)… jab tak hostname DNS na maange.'
        )
      ),
      field('http host', hostSel)
    ),
    h(
      'div',
      { class: 'small faint', style: 'margin-top:8px' },
      rich(L('Every run also has a **5ms heartbeat** `setInterval` — it measures how free the main thread is.', 'Har run mein ek **5ms heartbeat** `setInterval` bhi chalta hai — main thread kitna free hai, wo naapta hai.'))
    )
  );
  left.lastChild.querySelector('.panel__body').append(poolStateEl);

  const ganttPanel = panel({
    title: 'Gantt — measured submit/done, inferred thread timing',
    kind: 'thread',
    actions: [viewSel],
    help: L(
      'Solid = running on a thread (inferred), dashed = waiting in the queue. The end of a bar = the callback ran on the main thread (measured).',
      'Solid = thread pe chal raha (inferred), dashed = queue mein wait. Bar ka end = callback main thread pe chala (measured).'
    ),
    accent: true,
  });
  ganttPanel.body.append(
    chartLegend([
      ['running on pool thread', 'thread'],
      ['waiting in pool queue', 'thread', 'wait'],
      ['network I/O (OS, no pool)', 'io'],
    ]),
    ganttHost,
    h(
      'div',
      { class: 'nx-ganttnote' },
      inferredBadge(
        L(
          'JS can measure only two things: when a request was submitted and when its callback ran. The actual start on a thread = "when a thread became free" (libuv\'s FIFO queue model) — that is **inferred**. The callback runs a little after the thread finishes (in the poll phase).',
          'JS sirf do cheezein naap sakta hai: request kab submit hui aur callback kab chala. Thread pe actual start = "jab koi thread free hua" (libuv ka FIFO queue model) — isse **infer** kiya hai. Callback thread ke khatam hone ke thoda baad (poll phase) chalta hai.'
        )
      ),
      h('span', { class: 'small faint' }, L(' Click a bar → details.', ' Bar pe click → details.'))
    )
  );
  const hbPanel = panel({
    title: 'Main thread heartbeat (setInterval 5ms) — lag',
    kind: 'stack',
    help: L('The actual gap of every tick − 5ms. ~0 = the event loop was free (the pool work runs on other threads).', 'Har tick ka actual gap − 5ms. ~0 = event loop free tha (pool ka kaam alag threads pe).'),
  });
  hbPanel.body.append(hbHost);
  const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
  inspPanel.body.append(insp.root);
  const right = h('div', { class: 'nx-stack' }, h('div', { class: 'nx-kpiwrap' }, kpis), ganttPanel.root, hbPanel.root, inspPanel.root);

  let ganttChart = null;
  let hbChart = null;
  cleanups.push(() => ganttChart?.destroy(), () => hbChart?.destroy());

  /* ---------- model ---------- */
  function buildPoolModel(res) {
    const P = res.pool;
    const jobs = assignThreads(expandJobs(res.reqs), P);
    const tasks = res.tasks.map((t) => ({ ...t, segs: taskSegments(t, jobs) }));
    for (const t of tasks) {
      const mine = jobs.filter((j) => j.task === t.i);
      t.start = mine.length ? Math.min(...mine.map((j) => j.start)) : t.submit;
      t.wait = mine.reduce((a, j) => a + j.waited, 0);
      t.run = mine.reduce((a, j) => a + (j.end - j.start), 0);
      t.jobs = mine.length;
      t.threads = [...new Set(mine.map((j) => j.thread + 1))];
    }
    const http = res.http.map((r) => {
      const dnsJobs = jobs.filter((j) => j.task === `h${r.j}`);
      const dns = dnsJobs[0] || null;
      return { ...r, dns };
    });
    const tEnd = Math.max(...tasks.map((t) => t.done), ...http.map((r) => r.end || 0), 1);
    const single = KIND_INFO[res.kind].single;
    const runTimes = tasks.map((t) => t.run).filter((x) => x > 0);
    const waves = single ? countWaves(tasks.map((t) => t.done), median(runTimes)) : null;
    const maxLag = res.heartbeat.length ? Math.max(...res.heartbeat.map((x) => x[1])) : 0;

    // ---- steps ----
    const evs = [];
    evs.push({ t: 0, type: 'submit' });
    for (const tk of tasks) {
      evs.push({ t: tk.start, type: 'start', task: tk });
      evs.push({ t: tk.done, type: 'done', task: tk });
    }
    for (const r of http) {
      evs.push({ t: r.start, type: 'hstart', http: r });
      if (r.dns) {
        evs.push({ t: r.dns.start, type: 'hdns', http: r });
        evs.push({ t: r.dns.end, type: 'hdnsdone', http: r });
      }
      evs.push({ t: r.end, type: 'hend', http: r });
    }
    evs.sort((a, b) => a.t - b.t || order(a.type) - order(b.type));
    const steps = [];
    let doneCount = 0;
    for (const e of evs) {
      if (e.type === 'start' && (!single || e.task.wait < 0.5)) continue; // immediate start (or many small jobs) → covered by submit/done steps
      if (e.type === 'done') doneCount++;
      steps.push({ ...e, ...explainPoolEvent(e, res, { P, single, doneCount, n: tasks.length }) });
    }
    return { res, P, jobs, tasks, http, tEnd, single, runTimes, waves, maxLag, steps };
  }
  function order(type) {
    return { submit: 0, done: 1, hdnsdone: 2, hend: 3, start: 4, hdns: 5, hstart: 6 }[type] ?? 9;
  }

  function explainPoolEvent(e, res, { P, single, doneCount, n }) {
    const K = kindLabel(res.kind);
    switch (e.type) {
      case 'submit': {
        const imm = Math.min(n, P);
        return {
          icon: '📤',
          kind: 'thread',
          title: `${n} × ${K} submit — main thread free!`,
          text: both((l) => {
            const api = KIND_INFO[res.kind].api;
            const threads = `${P} thread${P > 1 ? 's' : ''}`;
            const rest = Math.max(0, n - imm);
            return (
              l(
                `The main thread called \`${api}\` ${n} times. Each call only put a **request into libuv's work queue** and returned immediately (non-blocking). `,
                `Main thread ne ${n} baar \`${api}\` call kiya. Har call ne sirf ek **request libuv ki work queue** mein daali aur turant return ho gaya (non-blocking). `
              ) +
              (single
                ? l(
                    `The pool has **${threads}** → the first ${imm} jobs go onto threads right away, the other ${rest} **wait in the queue**.`,
                    `Pool mein **${threads}** hain → pehle ${imm} jobs turant threads pe, baaki ${rest} **queue mein wait**.`
                  )
                : l('This kind creates **many small jobs** (one task = several jobs), which interleave across all tasks.', 'Ye kind **bahut saare chhote jobs** banata hai (ek task = kai jobs), jo saare tasks ke beech interleave honge.')) +
              (res.http.length
                ? l(`\n${res.http.length} HTTP request(s) started at the same time too (host \`${res.http[0].host}\`).`, `\nSaath mein ${res.http.length} HTTP request(s) bhi shuru hui (host \`${res.http[0].host}\`).`)
                : '')
            );
          }),
        };
      }
      case 'start':
        return {
          icon: '▶',
          kind: 'thread',
          title: both((l) => l(`${K} #${e.task.i} → starts on thread T${e.task.threads[0] || '?'} (inferred)`, `${K} #${e.task.i} → thread T${e.task.threads[0] || '?'} pe start (inferred)`)),
          text: both((l) =>
            l(
              `This task waited **${fmtMs(e.task.wait)}** in the queue — all ${P} threads were busy. As soon as a thread became free, it took this next job from the FIFO queue.`,
              `Ye task **${fmtMs(e.task.wait)}** queue mein wait kar raha tha — saare ${P} threads busy the. Jaise hi ek thread free hua, FIFO queue se ye agla job utha.`
            )
          ),
        };
      case 'done':
        return {
          icon: '✅',
          kind: 'io',
          title: `${K} #${e.task.i} done (${doneCount}/${n}) — callback on main thread`,
          text: both(
            (l) =>
              l(
                `The worker thread finished the work → libuv signalled the main thread (uv_async) → the callback ran in the **poll phase** @ ${fmtMs(e.t)}. `,
                `Worker thread ne kaam khatam kiya → libuv ne main thread ko signal kiya (uv_async) → callback **poll phase** mein chala @ ${fmtMs(e.t)}. `
              ) +
              (single
                ? l(`It ran ~${fmtMs(e.task.run)} on a thread and waited ${fmtMs(e.task.wait)} in the queue.`, `Thread pe ~${fmtMs(e.task.run)} chala, queue mein ${fmtMs(e.task.wait)} wait.`)
                : l(`${e.task.jobs} pool jobs, with ${fmtMs(e.task.wait)} of queue wait in total between them.`, `${e.task.jobs} pool jobs, unke beech queue mein total ${fmtMs(e.task.wait)} wait.`))
          ),
        };
      case 'hstart':
        return e.http.host === 'localhost'
          ? {
              icon: '🌐',
              kind: 'webapi',
              title: `http.get('localhost') #${e.http.j} start`,
              text: both((l) =>
                l(
                  "A hostname was given → the TCP connect first needs `dns.lookup('localhost')` — and `dns.lookup` runs on the **thread pool**! If the pool is busy, this lookup **gets queued** too.",
                  "Hostname diya hai → TCP connect se pehle `dns.lookup('localhost')` chahiye — aur `dns.lookup` **thread pool** pe chalta hai! Pool busy hai toh ye lookup bhi **queue mein lag jayega**."
                )
              ),
            }
          : {
              icon: '🌐',
              kind: 'io',
              title: `http.get('127.0.0.1') #${e.http.j} start`,
              text: both((l) =>
                l(
                  "An IP address → DNS is skipped. TCP connect, request write, response read — all through **OS async I/O** (epoll/kqueue/IOCP), on the main thread's event loop. **The thread pool is not used.**",
                  'IP address → DNS skip. TCP connect, request write, response read — sab **OS async I/O** (epoll/kqueue/IOCP) se, main thread ke event loop pe. **Thread pool use nahi hota.**'
                )
              ),
            };
      case 'hdns':
        return {
          icon: '▶',
          kind: 'webapi',
          title: `DNS lookup for http #${e.http.j} finally gets a thread`,
          text: both((l) =>
            l(
              `\`getaddrinfo('localhost')\` got a thread — after waiting **${fmtMs(e.http.dns.waited)}** in the queue! Your HTTP request did nothing all that time.`,
              `\`getaddrinfo('localhost')\` ko thread mila — **${fmtMs(e.http.dns.waited)}** queue mein wait karke! Itni der tumhari HTTP request ne kuch nahi kiya.`
            )
          ),
        };
      case 'hdnsdone':
        return { icon: '✅', kind: 'webapi', title: `DNS done for http #${e.http.j}`, text: both((l) => l('Got the address → now the TCP connect (OS async I/O).', 'Address mil gaya → ab TCP connect (OS async I/O).')) };
      case 'hend':
        return {
          icon: '🏁',
          kind: 'io',
          title: `http #${e.http.j} response complete — ${fmtMs(e.http.end - e.http.start)}`,
          text: both((l) => {
            const total = fmtMs(e.http.end - e.http.start);
            return e.http.dns
              ? l(
                  `Total ${total}, of which ~${fmtMs(e.http.dns.waited)} was just DNS waiting in the **pool queue**. Fix: use an IP, or raise \`UV_THREADPOOL_SIZE\`, or use a custom \`lookup\` / caching.`,
                  `Total ${total}, jisme ~${fmtMs(e.http.dns.waited)} sirf **pool queue** mein DNS ka wait tha. Fix: IP use karo, ya \`UV_THREADPOOL_SIZE\` badhao, ya custom \`lookup\` / caching.`
                )
              : l(`Total ${total} — however busy the pool is, network I/O is not affected.`, `Total ${total} — pool kitna bhi busy ho, network I/O pe asar nahi.`);
          }),
        };
      default:
        return { title: e.type, text: '' };
    }
  }

  /* ---------- drawing ---------- */
  function drawKpis() {
    const m = model;
    const n = m.tasks.length;
    const expected = Math.ceil(n / m.P);
    const items = [
      [fmtMs(m.tEnd), 'total time (last callback)', 'stack'],
      [m.single ? fmtMs(median(m.runTimes)) : `${m.jobs.filter((j) => typeof j.task === 'number').length} jobs`, m.single ? 'median run per task (inferred)' : 'pool jobs for all tasks', 'thread'],
      [m.single ? `${m.waves} / ${expected}` : '—', m.single ? 'waves observed / ⌈N/P⌉' : 'waves (n/a: many small jobs)', 'thread'],
      [fmtMs(median(m.tasks.map((t) => t.wait))), 'median queue wait', 'pending'],
      [fmtMs(m.maxLag), 'max main-thread lag', m.maxLag > 20 ? 'err' : 'ok'],
    ];
    if (m.http.length) items.push([fmtMs(median(m.http.map((r) => r.end - r.start))), `median http latency (${m.http[0].host})`, m.http[0].host === 'localhost' ? 'webapi' : 'io']);
    kpis.replaceChildren(...items.map(([v, l, k]) => h('div', { class: `nx-kpi k-${k}` }, h('div', { class: 'nx-kpi__v' }, v), h('div', { class: 'nx-kpi__l' }, l))));
  }

  function ganttRows() {
    const m = model;
    if (view === 'threads') {
      const rows = Array.from({ length: m.P }, (_, k) => ({ id: `T${k}`, label: `thread T${k + 1}`, segments: [] }));
      for (const j of m.jobs) {
        const isHttp = typeof j.task === 'string';
        rows[j.thread].segments.push({ x0: j.start, x1: j.end, kind: 'thread', opacity: isHttp ? 0.25 : 0.3 + 0.7 * ((j.task % 4) / 3), label: isHttp ? `dns ${j.task}` : `#${j.task}`, title: `${isHttp ? `dns.lookup for http ${j.task}` : `${kindLabel(m.res.kind)} #${j.task}`}${j.parts > 1 ? ` · chunk ${j.part + 1}/${j.parts}` : ''}\nstart ${fmtMs(j.start)} → end ${fmtMs(j.end)} (inferred)`, data: { job: j } });
      }
      rows.push({ id: 'main', label: 'main thread', segments: m.tasks.map((t) => ({ x0: t.done, x1: t.done + Math.max(0.3, m.tEnd / 400), kind: 'stack', title: `callback #${t.i} @ ${fmtMs(t.done)}`, data: { task: t } })) });
      return rows;
    }
    const rows = m.tasks.map((t) => ({
      id: `t${t.i}`,
      label: `${m.res.kind} #${t.i}`,
      segments: t.segs.map((sg) => ({ ...sg, label: sg.style === 'solid' && m.single ? `T${sg.job ? sg.job.thread + 1 : '?'}` : '', title: `${kindLabel(m.res.kind)} #${t.i}\n${sg.style === 'wait' ? 'waiting in pool queue' : 'running on a pool thread (inferred)'}: ${fmtMs(sg.x0)} → ${fmtMs(sg.x1)}`, data: { task: t, seg: sg } })),
    }));
    for (const r of m.http) {
      const segs = [];
      let x = r.start;
      if (r.dns) {
        if (r.dns.start - r.start > 0.05) segs.push({ x0: r.start, x1: r.dns.start, style: 'wait', kind: 'thread', label: 'dns.lookup queued in pool', title: 'dns.lookup waiting in pool queue', data: { http: r } });
        segs.push({ x0: r.dns.start, x1: r.dns.end, kind: 'thread', label: 'dns', title: 'dns.lookup on a pool thread', data: { http: r } });
        x = r.dns.end;
      }
      segs.push({ x0: x, x1: r.end, kind: 'io', label: 'tcp+http', title: 'TCP connect + HTTP over OS async I/O (no pool)', data: { http: r } });
      rows.push({ id: `h${r.j}`, label: `http #${r.j}`, segments: segs });
    }
    return rows;
  }

  function drawGantt(st) {
    if (!model) return;
    const opts = {
      rows: ganttRows(),
      xMax: model.tEnd * 1.04,
      labelW: 104,
      rowH: view === 'threads' ? 26 : 22,
      cursor: st ? st.t : null,
      selected,
      onClick: (seg, row) => {
        selected = row.id;
        showDetails(seg.data || {}, row);
        drawGantt(player.step);
      },
    };
    if (!ganttChart) ganttChart = gantt(ganttHost, opts);
    else ganttChart.update(opts);
  }

  function drawHeartbeat(st) {
    if (!model) return;
    const pts = model.res.heartbeat;
    const opts = {
      series: [{ name: 'lag', kind: 'stack', points: pts, area: true }],
      xMax: model.tEnd * 1.04,
      yMax: Math.max(5, model.maxLag * 1.2),
      yUnit: 'ms',
      height: 140,
      cursor: st ? st.t : null,
      hLines: [{ y: 5, label: '5ms', kind: 'pending' }],
    };
    if (!hbChart) hbChart = lineChart(hbHost, opts);
    else hbChart.update(opts);
  }

  function showDetails(d, row) {
    const m = model;
    if (d.task) {
      const t = d.task;
      insp.show(
        `${kindLabel(m.res.kind)} #${t.i}`,
        [
          ['submitted (measured)', fmtMs(t.submit)],
          ['first thread start (inferred)', fmtMs(t.start)],
          ['callback ran (measured)', fmtMs(t.done)],
          ['total latency', fmtMs(t.done - t.submit)],
          ['time in queue (inferred)', fmtMs(t.wait)],
          ['time on threads (inferred)', fmtMs(t.run)],
          ['pool jobs', t.jobs],
          ['thread(s)', t.threads.map((x) => `T${x}`).join(', ') || '—'],
          d.job || d.seg?.job ? ['this job', `${fmtMs((d.job || d.seg.job).start)} → ${fmtMs((d.job || d.seg.job).end)}${(d.job || d.seg.job).parts > 1 ? ` (chunk ${(d.job || d.seg.job).part + 1}/${(d.job || d.seg.job).parts})` : ''}`] : null,
        ].filter(Boolean),
        KIND_INFO[m.res.kind].note,
        'thread'
      );
    } else if (d.http) {
      const r = d.http;
      insp.show(
        `http.get #${r.j} (${r.host})`,
        [
          ['start', fmtMs(r.start)],
          ['end', fmtMs(r.end)],
          ['latency', fmtMs(r.end - r.start)],
          r.dns ? ['dns.lookup queue wait (inferred)', fmtMs(r.dns.waited)] : ['dns.lookup', 'skipped (IP address)'],
          r.err ? ['error', r.err] : null,
        ].filter(Boolean),
        r.dns
          ? L('`localhost` → `dns.lookup` → **thread pool**. If the pool is busy, the HTTP request waits for DNS.', '`localhost` → `dns.lookup` → **thread pool**. Pool busy ho toh HTTP request DNS ke liye wait karti hai.')
          : L('IP address → straight to the TCP connect; network I/O goes through the **OS** async mechanism, not the pool.', 'IP address → seedha TCP connect; network I/O **OS** ke async mechanism se hota hai, pool se nahi.'),
        r.dns ? 'webapi' : 'io'
      );
    } else if (d.job) {
      showDetails({ task: model.tasks.find((t) => t.i === d.job.task) || null, job: d.job }, row);
    }
  }

  function drawPoolState(st) {
    const m = model;
    const tt = st ? st.t + 1e-6 : 0;
    const snap = poolAt(m.jobs, m.P, tt);
    const qLane = lane({ empty: L('queue empty', 'queue khaali'), className: 'nx-qlane' });
    const label = (j) => (typeof j.task === 'string' ? `dns ${j.task}` : `#${j.task}${j.parts > 1 ? `·${j.part + 1}` : ''}`);
    renderKeyed(qLane, snap.queued.slice(0, 40), (j) => `${j.task}:${j.part}`, (j) => chip(label(j), 'thread', { dim: true, sub: `wait ${fmtMs(tt - j.submit)}` }));
    const threads = h(
      'div',
      { class: 'nx-threads' },
      snap.threads.map((j, k) =>
        h('div', { class: `nx-thread${j ? ' is-busy' : ''}` }, h('span', { class: 'nx-thread__name' }, `T${k + 1}`), j ? chip(label(j), 'thread', { active: true, sub: `running ${fmtMs(tt - j.start)}` }) : h('span', { class: 'nx-thread__idle' }, 'idle'))
      )
    );
    const doneN = m.tasks.filter((x) => x.done <= tt).length;
    poolStateEl.replaceChildren(
      h('div', { class: 'nx-sub' }, `Work queue (FIFO) · ${snap.queued.length}${snap.queued.length > 40 ? ' (showing 40)' : ''}`),
      qLane,
      h('div', { class: 'nx-sub', style: 'margin-top:8px' }, `Threads (UV_THREADPOOL_SIZE=${m.P})`, inferredBadge(L('Which job ran on which thread — estimated with a FIFO + "earliest free thread" model.', 'Kaunsa job kis thread pe — FIFO + "earliest free thread" model se andaza.'))),
      threads,
      h('div', { class: 'nx-sub', style: 'margin-top:8px' }, `Main thread: ${doneN}/${m.tasks.length} callbacks done`)
    );
  }

  function draw(st) {
    if (!model) return;
    explain.set({ title: `${st.icon || ''} ${T(st.title)}`, text: st.text, kind: st.kind });
    drawGantt(st);
    drawHeartbeat(st);
    drawPoolState(st);
  }

  /** Show an experiment result (fresh, or the raw result kept across a language switch). */
  function showResult(res, at = 0) {
    problems.replaceChildren();
    model = buildPoolModel(res);
    drawKpis();
    player.load(model.steps, { startAt: Math.max(0, at) });
    status.ok(`Done in ${fmtMs(res.durationMs)} wall · pool ${res.pool} · ${res.cpus} CPUs · Node ${res.node}`);
    const errs = res.tasks.filter((t) => t.err);
    if (errs.length) problems.append(h('div', { class: 'nx-problem' }, `Task error: ${errs[0].err}`));
  }

  async function run() {
    runBtn.disabled = true;
    problems.replaceChildren();
    status.running(L(`${cfg.n} × ${kindLabel(cfg.kind)} in a child process with UV_THREADPOOL_SIZE=${cfg.pool}…`, `UV_THREADPOOL_SIZE=${cfg.pool} ke saath child process mein ${cfg.n} × ${kindLabel(cfg.kind)}…`));
    try {
      const res = await rc.call('/api/node/threadpool/run', cfg);
      if (!res) return;
      showResult(res);
    } catch (err) {
      status.error(err.message);
    } finally {
      runBtn.disabled = false;
    }
  }

  contexts.pool = () => {
    const out = [`Tab: Pool experiment. Config: ${JSON.stringify(cfg)}`];
    if (model) {
      const m = model;
      out.push(`Result (pool=${m.P}, cpus=${m.res.cpus}, node=${m.res.node}): total ${fmtMs(m.tEnd)}, waves ${m.waves ?? 'n/a'} (expected ceil(N/P)=${Math.ceil(m.tasks.length / m.P)}), max main-thread lag ${fmtMs(m.maxLag)}`);
      out.push(`Tasks (submit → done ms, inferred wait/run): ${m.tasks.map((t) => `#${t.i}: ${t.submit.toFixed(1)}→${t.done.toFixed(1)} (wait ${t.wait.toFixed(1)}, run ${t.run.toFixed(1)}, T${t.threads.join('/')})`).join('; ')}`);
      if (m.http.length) out.push(`HTTP (${m.http[0].host}): ${m.http.map((r) => `#${r.j}: ${(r.end - r.start).toFixed(1)}ms${r.dns ? ` (dns waited ${r.dns.waited.toFixed(1)}ms in pool queue)` : ''}`).join('; ')}`);
      const st = player.step;
      if (st) out.push(`Current step: ${T(st.title)} @ ${fmtMs(st.t)}`);
    }
    return out.join('\n');
  };

  states.pool = () => ({ preset: preset.id, cfg: { ...cfg }, view, result: model?.res ?? null, step: player.index, selected });

  syncControls();
  const root = h('div', null, h('div', { class: 'lab' }, left, right));
  let destroyed = false;
  cleanups.push(() => (destroyed = true));
  if (saved) {
    // language switch: re-render the kept result (no new run)
    if (saved.result)
      setTimeout(() => {
        if (destroyed) return;
        showResult(saved.result, saved.step ?? 0);
        if (saved.selected != null) {
          selected = saved.selected;
          drawGantt(player.step);
        }
      }, 0);
  } else {
    // first visit: run the default preset once so the page isn't empty
    setTimeout(() => !destroyed && run(), 60);
  }
  return root;
}

/* ================================================================== tab 2: sync vs async */
function renderSyncTab(cleanups, contexts, states, saved) {
  const cfg = { n: 4, iterations: 100000, pool: 4, ...(saved?.cfg || {}) };
  let model = null;
  const status = statusLine();
  const rc = runController();
  const player = new Player({ onStep: (st) => draw(st), label: (st) => T(st.title) });
  const explain = explainBox(
    L(
      'Press **Run**: first the work runs with `pbkdf2Sync` on the main thread, then with `pbkdf2` (async) on the pool — meanwhile a 5ms heartbeat timer measures how "alive" the event loop is.',
      '**Run** dabao: pehle same kaam `pbkdf2Sync` se main thread pe, phir `pbkdf2` (async) se pool pe — beech mein ek 5ms heartbeat timer naapta rahega ki event loop kitna "zinda" hai.'
    )
  );
  cleanups.push(() => player.destroy(), () => rc.abort(), () => status.destroy());
  const nS = slider({ min: 1, max: 8, value: cfg.n, onInput: (v) => (cfg.n = v) });
  const itS = slider({ min: 25000, max: 300000, step: 25000, value: cfg.iterations, fmt: (x) => `${x / 1000}k`, onInput: (v) => (cfg.iterations = v) });
  const poolS = slider({ min: 1, max: 8, value: cfg.pool, onInput: (v) => (cfg.pool = v) });
  const runBtn = button('▶ Run comparison', () => run(), { variant: 'primary' });
  const kpis = h('div', { class: 'nx-kpis' });
  const chartHost = h('div');
  const ganttHost = h('div');
  let chart = null;
  let gchart = null;
  cleanups.push(() => chart?.destroy(), () => gchart?.destroy());

  const code = h(
    'pre',
    { class: 'codeblock' },
    L(
      `// A) on the main thread (blocking)\nfor (let i = 0; i < N; i++)\n  crypto.pbkdf2Sync('secret', 'salt', ITER, 64, 'sha512');\n\n// B) on the thread pool (non-blocking)\nfor (let i = 0; i < N; i++)\n  crypto.pbkdf2('secret', 'salt', ITER, 64, 'sha512', cb);\n\n// the whole time: setInterval(heartbeat, 5)  +  perf_hooks.monitorEventLoopDelay()`,
      `// A) main thread pe (blocking)\nfor (let i = 0; i < N; i++)\n  crypto.pbkdf2Sync('secret', 'salt', ITER, 64, 'sha512');\n\n// B) thread pool pe (non-blocking)\nfor (let i = 0; i < N; i++)\n  crypto.pbkdf2('secret', 'salt', ITER, 64, 'sha512', cb);\n\n// poore time: setInterval(heartbeat, 5)  +  perf_hooks.monitorEventLoopDelay()`
    )
  );
  const knobs = panel({ title: 'Knobs', kind: 'thread' });
  knobs.body.append(h('div', { class: 'nx-knobs' }, field('tasks (N)', nS.root), field('iterations', itS.root), field('UV_THREADPOOL_SIZE', poolS.root)));
  const left = h(
    'div',
    { class: 'nx-stack' },
    h(
      'div',
      { class: 'nx-elnote' },
      rich(
        L(
          'The same CPU work, two ways. The **sync** version blocks the main thread → timers, I/O and HTTP requests all stop. The **async** version hands the work to the pool threads → the main thread stays free.',
          'Same CPU kaam, do tareeke. **Sync** version main thread ko block karta hai → timers, I/O, HTTP requests sab ruk jaate hain. **Async** version kaam pool threads ko deta hai → main thread free.'
        )
      )
    ),
    code,
    knobs.root,
    h('div', { class: 'nx-toolbar' }, runBtn, status.root),
    player.root,
    explain.root
  );
  const chartPanel = panel({
    title: 'Event-loop lag over time (heartbeat setInterval 5ms)',
    kind: 'stack',
    accent: true,
    help: L(
      'Y = how late each heartbeat tick was. During the sync block not a single tick runs — right after the block ends, one tick arrives very late.',
      'Y = har heartbeat tick kitna late aaya. Sync block ke dauran ek bhi tick nahi chalta — block khatam hote hi ek tick bahut late aata hai.'
    ),
  });
  chartPanel.body.append(chartLegend([['heartbeat lag', 'stack', 'line'], ['pbkdf2Sync (main thread blocked)', 'close'], ['async pbkdf2 (pool)', 'thread']]), chartHost);
  const gPanel = panel({ title: 'Where did the work run?', kind: 'thread', help: L('Sync: everything on the main thread, one after another. Async: on the pool threads (inferred FIFO), in parallel.', 'Sync: sab main thread pe, ek ke baad ek. Async: pool threads pe (inferred FIFO), parallel.') });
  gPanel.body.append(ganttHost);
  const right = h('div', { class: 'nx-stack' }, kpis, chartPanel.root, gPanel.root);

  function build(res) {
    const steps = [];
    const S = res.sync;
    const A = res.async;
    const hb = res.heartbeat;
    const lagIn = (a, b) => Math.max(0, ...hb.filter(([t]) => t >= a && t <= b + 60).map((x) => x[1]));
    const syncLag = lagIn(S.start, S.end);
    const asyncLag = lagIn(A.start, A.end);
    const jobs = assignThreads(A.tasks.map((t) => ({ task: t.i, submit: t.submit, done: t.done, parts: 1, part: 0 })), res.pool);
    steps.push({
      t: Math.max(0, S.start - 20),
      icon: '💓',
      kind: 'stack',
      title: both((l) => l('The heartbeat is running — the loop is free', 'Heartbeat chal raha hai — loop free')),
      text: both((l) => l('A `setInterval` callback every 5ms. Lag ~0ms → the event loop manages to run every tick on time.', 'Har 5ms pe `setInterval` callback. Lag ~0ms → event loop har tick time pe chala pa raha hai.')),
    });
    S.tasks.forEach((tk, k) =>
      steps.push({
        t: tk.start,
        icon: '⛔',
        kind: 'close',
        title: `pbkdf2Sync #${k} — main thread BLOCKED`,
        text: both(
          (l) =>
            l(
              `This call runs **on the main thread** (${fmtMs(tk.end - tk.start)}). Meanwhile the event loop can do **nothing at all**: heartbeat timer, I/O callbacks, incoming HTTP — everything waits. `,
              `Ye call **main thread pe** chal raha hai (${fmtMs(tk.end - tk.start)}). Is dauran event loop **kuch bhi nahi** kar sakta: heartbeat timer, I/O callbacks, incoming HTTP — sab wait. `
            ) + (k ? l('And one after another — no parallelism.', 'Aur ek ke baad ek — koi parallelism nahi.') : '')
        ),
      })
    );
    const firstAfter = hb.find(([t]) => t > S.end);
    steps.push({
      t: S.end,
      icon: '😮‍💨',
      kind: 'stack',
      title: both((l) => l(`Sync finished — the loop was stuck for ${fmtMs(S.end - S.start)}`, `Sync khatam — ${fmtMs(S.end - S.start)} tak loop jam tha`)),
      text: both((l) => {
        const late = fmtMs(firstAfter ? firstAfter[1] : syncLag);
        const missed = Math.round((S.end - S.start) / 5);
        return l(
          `The heartbeat tick that came now was **${late} late** (the ~${missed} ticks in between never ran — setInterval does not "catch up" on missed ticks). \`monitorEventLoopDelay\` max: **${fmtMs(S.eld.max)}**.`,
          `Ab jo heartbeat tick aaya wo **${late} late** tha (beech ke ~${missed} ticks kabhi chale hi nahi — setInterval missed ticks ko "catch up" nahi karta). \`monitorEventLoopDelay\` max: **${fmtMs(S.eld.max)}**.`
        );
      }),
    });
    steps.push({
      t: A.start,
      icon: '📤',
      kind: 'thread',
      title: `${res.n} × pbkdf2 (async) submit → thread pool`,
      text: both((l) =>
        l(
          `The main thread put ${res.n} requests into the pool's queue and was free again. Pool size ${res.pool}: ${Math.min(res.n, res.pool)} in parallel${res.n > res.pool ? ', the rest in the queue' : ''}.`,
          `Main thread ne ${res.n} requests pool ki queue mein daali aur free ho gaya. Pool size ${res.pool}: ${Math.min(res.n, res.pool)} parallel${res.n > res.pool ? `, baaki queue mein` : ''}.`
        )
      ),
    });
    A.tasks.forEach((tk) =>
      steps.push({
        t: tk.done,
        icon: '✅',
        kind: 'thread',
        title: `pbkdf2 #${tk.i} done (callback)`,
        text: both((l) =>
          l(`The work on the thread finished → callback in the poll phase @ ${fmtMs(tk.done)}. The heartbeat kept running all along.`, `Thread pe kaam khatam → callback poll phase mein @ ${fmtMs(tk.done)}. Heartbeat is dauran bhi chalta raha.`)
        ),
      })
    );
    steps.push({
      t: A.end + 10,
      icon: '🏁',
      kind: 'ok',
      title: `Async: ${fmtMs(A.end - A.start)} total, max lag ${fmtMs(asyncLag)}`,
      text: both((l) =>
        l(
          `Sync: **${fmtMs(S.end - S.start)}** total and the loop was blocked for **${fmtMs(syncLag)}**. Async: **${fmtMs(A.end - A.start)}** total (parallel threads) and a loop lag of only **${fmtMs(asyncLag)}**. In a server, \`*Sync\` APIs inside a request handler = a freeze for all users.`,
          `Sync: **${fmtMs(S.end - S.start)}** total aur loop **${fmtMs(syncLag)}** tak blocked. Async: **${fmtMs(A.end - A.start)}** total (parallel threads) aur loop lag sirf **${fmtMs(asyncLag)}**. Server mein \`*Sync\` APIs request handler ke andar = saare users ke liye freeze.`
        )
      ),
    });
    steps.sort((a, b) => a.t - b.t);
    return { res, steps, jobs, syncLag, asyncLag, tEnd: Math.max(...hb.map((x) => x[0]), A.end) + 5 };
  }

  function draw(st) {
    if (!model) return;
    explain.set({ title: `${st.icon} ${T(st.title)}`, text: st.text, kind: st.kind });
    const { res } = model;
    const opts = {
      series: [{ name: 'lag', kind: 'stack', points: res.heartbeat, area: true, dots: true }],
      xMax: model.tEnd,
      yUnit: 'ms',
      height: 220,
      bands: [
        { x0: res.sync.start, x1: res.sync.end, kind: 'close', label: `pbkdf2Sync ×${res.n}` },
        { x0: res.async.start, x1: res.async.end, kind: 'thread', label: `pbkdf2 ×${res.n} (pool)` },
      ],
      cursor: st.t,
    };
    if (!chart) chart = lineChart(chartHost, opts);
    else chart.update(opts);
    const rows = [
      { id: 'main', label: 'main thread', segments: res.sync.tasks.map((tk) => ({ x0: tk.start, x1: tk.end, kind: 'close', label: `sync #${tk.i}`, title: `pbkdf2Sync #${tk.i}: ${fmtMs(tk.end - tk.start)} ON THE MAIN THREAD` })) },
      ...Array.from({ length: res.pool }, (_, k) => ({
        id: `T${k}`,
        label: `pool T${k + 1}`,
        segments: model.jobs.filter((j) => j.thread === k).map((j) => ({ x0: j.start, x1: j.end, kind: 'thread', label: `#${j.task}`, title: `pbkdf2 #${j.task} on pool thread (inferred) ${fmtMs(j.start)} → ${fmtMs(j.end)}` })),
      })),
    ];
    const gopts = { rows, xMax: model.tEnd, labelW: 96, cursor: st.t };
    if (!gchart) gchart = gantt(ganttHost, gopts);
    else gchart.update(gopts);
  }

  /** Show a comparison result (fresh, or the raw result kept across a language switch). */
  function showResult(r, at = 0) {
    model = build(r);
    kpis.replaceChildren(
      ...[
        [fmtMs(r.sync.end - r.sync.start), `sync total (${r.n} tasks, serial)`, 'close'],
        [fmtMs(r.async.end - r.async.start), `async total (pool ${r.pool})`, 'thread'],
        [fmtMs(r.sync.eld.max), 'loop delay max — sync (monitorEventLoopDelay)', 'err'],
        [fmtMs(r.async.eld.max), 'loop delay max — async', 'ok'],
      ].map(([v, l, k]) => h('div', { class: `nx-kpi k-${k}` }, h('div', { class: 'nx-kpi__v' }, v), h('div', { class: 'nx-kpi__l' }, l)))
    );
    player.load(model.steps, { startAt: Math.max(0, at) });
    status.ok(`Done · Node ${r.node} · ${r.cpus} CPUs`);
  }

  async function run() {
    runBtn.disabled = true;
    status.running(L('Child process: first pbkdf2Sync, then async pbkdf2…', 'Child process: pehle pbkdf2Sync, phir async pbkdf2…'));
    try {
      const res = await rc.call('/api/node/threadpool/sync', cfg);
      if (!res) return;
      showResult(res);
    } catch (err) {
      status.error(err.message);
    } finally {
      runBtn.disabled = false;
    }
  }
  states.sync = () => ({ cfg: { ...cfg }, result: model?.res ?? null, step: player.index });
  let destroyed = false;
  cleanups.push(() => (destroyed = true));
  // language switch: re-render the kept raw result (no new run) once the tab is in the DOM
  if (saved?.result) setTimeout(() => !destroyed && showResult(saved.result, saved.step ?? 0), 0);
  contexts.sync = () => {
    const out = [`Tab: Sync vs async. Config: ${JSON.stringify(cfg)}`];
    if (model) {
      const r = model.res;
      out.push(`sync: ${fmtMs(r.sync.end - r.sync.start)} total, ELD max ${fmtMs(r.sync.eld.max)}, heartbeat max lag ${fmtMs(model.syncLag)}`);
      out.push(`async: ${fmtMs(r.async.end - r.async.start)} total, ELD max ${fmtMs(r.async.eld.max)}, heartbeat max lag ${fmtMs(model.asyncLag)}`);
      if (player.step) out.push(`Current step: ${T(player.step.title)}`);
    }
    return out.join('\n');
  };
  return h('div', { class: 'lab' }, left, right);
}

/* ================================================================== tab 3: custom code */
function renderCustomTab(cleanups, contexts, states, saved) {
  let preset = CUSTOM_PRESETS.find((x) => x.id === (saved?.preset ?? store.get('node-tp:custom'))) || CUSTOM_PRESETS[0];
  let pool = saved?.pool ?? 4;
  let model = null;
  let lastRes = null;
  const status = statusLine();
  const rc = runController();
  const saveCode = (v) => (isPresetCode(v, preset.code) ? store.del(`node-tp:code:${preset.id}`) : store.set(`node-tp:code:${preset.id}`, v));
  const startCode = localizedCode(saved ? saved.code : store.get(`node-tp:code:${preset.id}`), preset.code);
  const editor = new CodeEditor({ value: startCode, jsx: false, onRun: () => run(), onChange: saveCode });
  if (saved?.bps?.length) {
    editor.breakpoints = new Set(saved.bps);
    editor.setValue(startCode);
  }
  const player = new Player({ onStep: (st) => draw(st), label: (st) => T(st.title) });
  player.isBreak = (st) => st.line != null && editor.breakpoints.has(st.line) && (st.run || st.log);
  const explain = explainBox(
    L(
      'Write your own code that uses `fs` / `crypto` / `dns.lookup` / `zlib`. Choose a pool size, **Run** — the tracer records the submit + callback time of every pool request.',
      'Apna code likho jo `fs` / `crypto` / `dns.lookup` / `zlib` use kare. Pool size choose karo, **Run** — tracer har pool request ka submit + callback time record karega.'
    )
  );
  const cons = consoleView({ maxHeight: '200px' });
  const problems = h('div');
  cleanups.push(() => player.destroy(), () => rc.abort(), () => status.destroy());
  const sel = presetSelect(CUSTOM_PRESETS, preset.id, (id) => {
    preset = CUSTOM_PRESETS.find((x) => x.id === id) || CUSTOM_PRESETS[0];
    store.set('node-tp:custom', preset.id);
    editor.setValue(localizedCode(store.get(`node-tp:code:${preset.id}`), preset.code));
    editor.clearMarks();
  });
  const poolS = slider({ min: 1, max: 8, value: pool, onInput: (v) => (pool = v) });
  const runBtn = button('▶ Run (traced)', () => run(), { variant: 'primary' });
  const ganttHost = h('div');
  let chart = null;
  cleanups.push(() => chart?.destroy());
  const consPanel = panel({ title: 'Console', kind: 'stack' });
  consPanel.body.append(cons.root);
  const left = h('div', { class: 'nx-stack' }, h('div', { class: 'nx-toolbar' }, sel, field('UV_THREADPOOL_SIZE', poolS.root), runBtn), editor.root, status.root, player.root, explain.root, problems, consPanel.root);
  const gPanel = panel({
    title: 'Pool requests from your code (submit → callback)',
    kind: 'thread',
    accent: true,
    help: L(
      'Every row = one async operation that your code started. Solid = on a pool thread (inferred), dashed = waiting in the queue. Non-pool things (timers, sockets) are not shown here — they do not use the pool at all.',
      'Har row = ek async operation jo tumhare code ne shuru kiya. Solid = pool thread pe (inferred), dashed = queue wait. Non-pool cheezein (timers, sockets) yahan nahi — wo pool use hi nahi karti.'
    ),
  });
  gPanel.body.append(chartLegend([['on pool thread (inferred)', 'thread'], ['waiting in queue', 'thread', 'wait']]), ganttHost);
  const insp = inspector();
  const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
  inspPanel.body.append(insp.root);
  const right = h('div', { class: 'nx-stack' }, gPanel.root, inspPanel.root);

  function buildPoolView(m, P) {
    // one "task" per user-level operation (root resource), jobs = pool requests (ZLIB: one per chunk)
    const reqs = [];
    for (const r of m.res.values()) {
      if (!r.pool || !r.runs.length) continue;
      const root = r.u === 1 ? r : m.res.get(r.root) || r;
      reqs.push({ type: r.type, task: root.id, t0: r.t0, done: r.runs.map((x) => x.t0) });
    }
    const jobs = assignThreads(expandJobs(reqs), P);
    const tasksMap = new Map();
    for (const j of jobs) {
      const root = m.res.get(j.task);
      if (!tasksMap.has(j.task)) tasksMap.set(j.task, { i: j.task, label: `${root?.short || j.type}${root?.line ? ` L${root.line}` : ''}`, line: root?.line, submit: root?.t0 ?? j.submit, done: 0 });
      const tk = tasksMap.get(j.task);
      tk.done = Math.max(tk.done, j.end);
    }
    const tasks = [...tasksMap.values()].sort((a, b) => a.submit - b.submit);
    for (const tk of tasks) tk.segs = taskSegments(tk, jobs);
    return { jobs, tasks, tEnd: Math.max(1, ...tasks.map((x) => x.done), ...m.steps.map((s) => s.t)) };
  }

  function draw(st) {
    if (!model) return;
    editor.setActiveLine(st.line ?? null, st.error ? 'error' : 'exec');
    explain.set({ title: `${st.icon || ''} ${T(st.title)}`, text: st.text, kind: st.kind === 'err' ? 'err' : st.kind });
    cons.render(model.logs.slice(0, st.logN).map((l) => ({ kind: l.kind, text: l.text, tag: l.tag })));
    const pv = model.pv;
    const opts = {
      rows: pv.tasks.map((tk) => ({
        id: tk.i,
        label: tk.label.length > 22 ? tk.label.slice(0, 21) + '…' : tk.label,
        segments: tk.segs.map((sg) => ({ ...sg, title: `${tk.label}\n${sg.style === 'wait' ? 'queued' : 'on pool thread'}: ${fmtMs(sg.x0)} → ${fmtMs(sg.x1)}`, data: tk })),
      })),
      xMax: pv.tEnd * 1.03,
      labelW: 150,
      cursor: st.t,
      onClick: (seg) => {
        const tk = seg.data;
        insp.show(
          tk.label,
          [
            ['submitted', fmtMs(tk.submit)],
            ['callback', fmtMs(tk.done)],
            ['latency', fmtMs(tk.done - tk.submit)],
            ['pool jobs', pv.jobs.filter((j) => j.task === tk.i).length],
            ['queue wait (inferred)', fmtMs(pv.jobs.filter((j) => j.task === tk.i).reduce((a, j) => a + j.waited, 0))],
          ],
          L('Submit = when your code called the API; callback = when the result arrived on the main thread (poll phase).', 'Submit = jab tumhare code ne API call kiya; callback = jab result main thread pe aaya (poll phase).'),
          'thread'
        );
        if (tk.line) editor.setActiveLine(tk.line);
      },
    };
    if (!pv.tasks.length) {
      ganttHost.replaceChildren(h('div', { class: 'nx-empty' }, L('This code made no thread-pool request (use fs / crypto / dns.lookup / zlib).', 'Is code ne koi thread-pool request nahi ki (fs / crypto / dns.lookup / zlib use karo).')));
      chart = null;
      return;
    }
    if (!chart || !chart.root.isConnected) {
      ganttHost.replaceChildren();
      chart = gantt(ganttHost, opts);
    } else chart.update(opts);
  }

  /** Show a traced result (fresh, or the raw result kept across a language switch). res.code = the code that ran. */
  function showResult(res, at = 0) {
    lastRes = res;
    problems.replaceChildren();
    const pb = problemBox(res, { editor });
    if (pb) problems.append(pb);
    if (res.syntaxError) {
      status.error('Syntax error');
      return;
    }
    model = buildModel(res.events, { code: res.code });
    model.pv = buildPoolView(model, res.pool);
    player.load(model.steps, { startAt: Math.max(0, at) });
    status.ok(`Done · ${model.pv.tasks.length} pool operation(s), ${model.pv.jobs.length} pool job(s) · pool ${res.pool} · exit ${res.exitCode ?? res.signal}`);
  }

  async function run() {
    runBtn.disabled = true;
    problems.replaceChildren();
    editor.clearMarks();
    status.running(`Traced run, UV_THREADPOOL_SIZE=${pool}…`);
    try {
      const code = editor.getValue();
      const res = await rc.call('/api/node/threadpool/custom', { code, pool });
      if (!res) return;
      showResult({ ...res, code });
    } catch (err) {
      status.error(err.message);
    } finally {
      runBtn.disabled = false;
    }
  }
  states.custom = () => ({ preset: preset.id, code: editor.getValue(), bps: [...editor.breakpoints], pool, result: lastRes, step: player.index });
  let destroyed = false;
  cleanups.push(() => (destroyed = true));
  if (saved?.result) setTimeout(() => !destroyed && showResult(saved.result, saved.step ?? 0), 0);
  contexts.custom = () => {
    const out = [`Tab: Your code (traced), UV_THREADPOOL_SIZE=${pool}\nCode:\n${editor.getValue()}`];
    if (model) {
      out.push(`Pool operations: ${model.pv.tasks.map((tk) => `${tk.label}: ${tk.submit.toFixed(1)}→${tk.done.toFixed(1)}ms`).join('; ')}`);
      if (player.step) out.push(`Current step:\n${stepSummary(model, player.step)}`);
      out.push(`Console: ${model.logs.map((l) => l.text).join(' | ')}`);
    }
    if (lastRes?.timedOut) out.push('Run timed out.');
    return out.join('\n');
  };
  return h('div', { class: 'lab' }, left, right);
}

/* ================================================================== theory */
const THEORY_EN = `
<h4>1 · "Node is single-threaded" — half true</h4>
<p>Your <b>JavaScript</b> runs on a single thread (the main thread). But the Node process has more threads inside: V8's GC/compiler threads, and the <b>libuv thread pool</b> — <b>4 worker threads</b> by default, which do the blocking work so that the main thread stays free.</p>
<pre>
 main thread (JS + event loop)                 libuv thread pool (UV_THREADPOOL_SIZE = 4)
 ─────────────────────────────                 ──────────────────────────────────────────
 crypto.pbkdf2(…, cb) ──► uv_queue_work() ──►  ┌ work queue (FIFO) ┐   T1 ███ job
                                               │ job5 job6 job7 …  │──►T2 ███ job
 (returns at once, loop free)                  └───────────────────┘   T3 ███ job
                                                                       T4 ███ job
 poll phase: cb(result) ◄── uv_async signal ◄── thread finishes job
</pre>
<h4>2 · Who uses the pool, and who does not?</h4>
<table class="data-table">
<tr><th>Thread pool (blocking OS calls / CPU)</th><th>OS async I/O — NOT the pool (epoll / kqueue / IOCP)</th></tr>
<tr><td><code>fs.*</code> (file I/O — on every platform; <code>fs.watch</code> is the exception)<br><code>dns.lookup()</code> (getaddrinfo)<br><code>crypto.pbkdf2/scrypt/randomBytes/randomFill/generateKeyPair</code><br><code>zlib.*</code> async (gzip, deflate, brotli)</td><td><code>net</code>, <code>http</code>, <code>https</code> sockets (TCP/UDP)<br>pipes, TTY, signals, child process events<br><code>dns.resolve*()</code> (c-ares, network queries)<br>timers (<code>setTimeout</code>) — libuv timer, main thread</td></tr>
</table>
<p>For network sockets the OS itself reports "data is ready" (readiness / completion notification), so no thread is needed. For regular files there is no portable non-blocking API (Linux io_uring / Windows IOCP are a different story; libuv still mostly uses the pool), so <code>fs</code> → pool.</p>
<h4>3 · Why 4 by default? When should you raise it?</h4>
<ul>
<li>4 is a conservative default: every thread's stack takes memory, and more threads = more context switching. The pool is created <b>lazily</b> (on the first request) and its size is fixed by the <code>UV_THREADPOOL_SIZE</code> env var <b>when the process starts</b> (max 1024). Setting it later from inside your code does not work (once the pool exists).</li>
<li>Raise it when you have a lot of parallel <code>fs</code> / <code>dns.lookup</code> / <code>crypto</code> work and the latency comes from queue wait. For CPU-bound work (pbkdf2), more threads than <b>CPU cores</b> do not help — the tasks just get slower.</li>
<li>Gotcha: the DNS lookup (<code>dns.lookup</code>) of <code>http.get('somehost')</code> also goes to the pool — a busy pool = slow outgoing requests (see the "DNS waits" preset).</li>
<li>CPU-heavy JS (your own loop) does not go to the pool! Use <code>worker_threads</code> for that (module 8).</li>
</ul>
<h4>4 · Sync APIs = a blocked main thread</h4>
<p><code>fs.readFileSync</code>, <code>crypto.pbkdf2Sync</code>, <code>zlib.gzipSync</code> do the work <b>on the main thread</b> — meanwhile the event loop is completely stopped: timers are late, HTTP requests wait in the queue. Fine in startup/CLI scripts; not in server request handlers. Measure it in tab ② with <code>perf_hooks.monitorEventLoopDelay()</code> + a heartbeat.</p>
<h4>5 · What this lab measures and what it infers</h4>
<p><b>Measured:</b> the submit time and callback time of every request (<code>process.hrtime</code> inside the child process), the heartbeat lag, the event-loop delay histogram. <b>Inferred:</b> when a job started on a thread and on which thread — libuv does not expose that. Model: one FIFO queue, and the thread that becomes free first takes the next job (libuv's actual behaviour). The callback arrives a little after the thread finishes (the main thread must get its turn in the poll phase), so inferred start times can be slightly late.</p>
`;

const THEORY_HI = `
<h4>1 · "Node single-threaded hai" — aadha sach</h4>
<p>Tumhara <b>JavaScript</b> ek hi thread (main thread) pe chalta hai. Lekin Node process ke andar aur threads bhi hote hain: V8 ke GC/compiler threads, aur <b>libuv ka thread pool</b> — default <b>4 worker threads</b>, jo blocking kaam karte hain taaki main thread free rahe.</p>
<pre>
 main thread (JS + event loop)                 libuv thread pool (UV_THREADPOOL_SIZE = 4)
 ─────────────────────────────                 ──────────────────────────────────────────
 crypto.pbkdf2(…, cb) ──► uv_queue_work() ──►  ┌ work queue (FIFO) ┐   T1 ███ job
                                               │ job5 job6 job7 …  │──►T2 ███ job
 (turant return, loop free)                    └───────────────────┘   T3 ███ job
                                                                       T4 ███ job
 poll phase: cb(result) ◄── uv_async signal ◄── thread finishes job
</pre>
<h4>2 · Kaun pool use karta hai, kaun nahi?</h4>
<table class="data-table">
<tr><th>Thread pool (blocking OS calls / CPU)</th><th>OS async I/O — pool NAHI (epoll / kqueue / IOCP)</th></tr>
<tr><td><code>fs.*</code> (file I/O — sab platforms pe; <code>fs.watch</code> exception)<br><code>dns.lookup()</code> (getaddrinfo)<br><code>crypto.pbkdf2/scrypt/randomBytes/randomFill/generateKeyPair</code><br><code>zlib.*</code> async (gzip, deflate, brotli)</td><td><code>net</code>, <code>http</code>, <code>https</code> sockets (TCP/UDP)<br>pipes, TTY, signals, child process events<br><code>dns.resolve*()</code> (c-ares, network queries)<br>timers (<code>setTimeout</code>) — libuv timer, main thread</td></tr>
</table>
<p>Network sockets ke liye OS khud bata deta hai "data ready hai" (readiness / completion notification), isliye thread ki zarurat nahi. Regular files ke liye portable non-blocking API nahi hai (Linux io_uring/Windows IOCP alag cheez hai; libuv ab bhi zyadatar pool use karta hai), isliye <code>fs</code> → pool.</p>
<h4>3 · Default 4 kyun? Kab badhayein?</h4>
<ul>
<li>4 ek conservative default hai: har thread ka stack memory leta hai, aur zyada threads = zyada context switching. Pool <b>lazily</b> banta hai (pehli request pe) aur size <code>UV_THREADPOOL_SIZE</code> env var se <b>process start pe</b> fix hota hai (max 1024). Code ke andar baad mein set karna kaam nahi karta (pool ban chuka ho toh).</li>
<li>Badhao jab: bahut saara parallel <code>fs</code> / <code>dns.lookup</code> / <code>crypto</code> kaam ho aur latency queue wait se aa rahi ho. CPU-bound kaam (pbkdf2) ke liye <b>CPU cores se zyada</b> threads se faayda nahi — tasks bas slow ho jaate hain.</li>
<li>Gotcha: <code>http.get('somehost')</code> ka DNS (<code>dns.lookup</code>) bhi pool mein jaata hai — busy pool = slow outgoing requests (preset "DNS waits" dekho).</li>
<li>CPU-heavy JS (tumhara apna loop) pool pe nahi jaata! Uske liye <code>worker_threads</code> use karo (module 8).</li>
</ul>
<h4>4 · Sync APIs = main thread block</h4>
<p><code>fs.readFileSync</code>, <code>crypto.pbkdf2Sync</code>, <code>zlib.gzipSync</code> kaam <b>main thread pe</b> karte hain — us dauran event loop poori tarah ruka rehta hai: timers late, HTTP requests queue mein. Startup/CLI scripts mein theek hai; server request handlers mein nahi. Tab ② mein <code>perf_hooks.monitorEventLoopDelay()</code> + heartbeat se naap ke dekho.</p>
<h4>5 · Ye lab kya naapta hai, kya infer karta hai</h4>
<p><b>Measured:</b> har request ka submit time aur callback time (child process ke andar <code>process.hrtime</code>), heartbeat lag, event-loop delay histogram. <b>Inferred:</b> job thread pe kab start hua aur kis thread pe — libuv ye expose nahi karta. Model: ek FIFO queue, jo thread sabse pehle free hota hai wo agla job leta hai (libuv ka actual behaviour). Callback thread ke khatam hone ke thoda baad aata hai (main thread ko poll phase mein mauka milna chahiye), isliye inferred start times thode late ho sakte hain.</p>
`;

const THEORY = bi(THEORY_EN, THEORY_HI);

export { PRESETS, CUSTOM_PRESETS, KIND_INFO }; // for tests (bilingual preset consistency)
