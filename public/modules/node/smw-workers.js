// Workers tab — worker_threads experiments in a real Node process (server/node-lab/experiments/workers.cjs).
//   block   : CPU work on the main thread vs in a Worker while a heartbeat setInterval measures loop lag
//   message : postMessage cost — structured clone vs transfer, by payload size/kind
//   atomics : SharedArrayBuffer counter — plain ++ (data race) vs Atomics.add
import { h, panel, explainBox, consoleView, button, store, rich, codeBlock, L, T, bi } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import { fmtMs, fmtBytes, runController, statusLine, problemBox, field, slider, presetSelect, inferredBadge, inspector, lineChart, gantt, chartLegend, localizedCode } from './common.js';
import { buildWorkerModel } from './smw-model.js';
import { WORKER_PRESETS, PRIMES, MSG_CODE, ATOMIC_CODE } from './smw-presets.js';

export const WORKERS_THEORY = bi(`
<h4>Why is Node called "single-threaded"?</h4>
<p>Your JavaScript runs on <b>one thread</b> (the main thread) — one V8 isolate, one event loop. If a callback eats 400 ms of CPU, then for those 400 ms <b>no other callback can run</b>: timers are late, HTTP requests wait, everything is stuck. (The libuv thread pool is only for Node's <i>internal</i> work — fs, dns.lookup, crypto, zlib; your JS does not run there.)</p>
<h4>worker_threads</h4>
<pre>
 PROCESS (one PID, one memory space)
 ├─ main thread : V8 isolate #1 + event loop + your code
 ├─ Worker 1    : V8 isolate #2 + ITS OWN event loop + own module cache + own heap
 ├─ Worker 2    : …
 └─ libuv thread pool (4 threads, SHARED by all isolates)
      main ⇄ worker : MessagePort (postMessage → structured clone)  |  SharedArrayBuffer (shared memory)
</pre>
<ul>
<li>Every worker has a <b>separate JS heap</b> — objects are not shared, they are <b>copied</b> (structured clone). Big messages = the cost of serializing/copying, synchronously on the sender thread.</li>
<li><b>Transfer list</b> (<code>postMessage(msg, [arrayBuffer])</code>): no memory copy, the ownership moves — the sender's buffer becomes <b>detached</b> (byteLength 0).</li>
<li><b>SharedArrayBuffer</b>: truly shared memory. Now data races are possible! <code>Atomics.add/load/store/wait/notify</code> make it safe.</li>
<li>Creating a worker is <b>expensive</b> (a new isolate + Node bootstrap, ~10–40 ms, a few MB of memory) → real apps keep a <b>pool</b> (e.g. Piscina).</li>
</ul>
<h4>worker_threads vs child_process vs cluster</h4>
<table>
<tr><th></th><th>worker_threads</th><th>child_process (fork/spawn)</th><th>cluster</th></tr>
<tr><td>What it is</td><td>a new thread + isolate in the same process</td><td>a completely new OS process</td><td>N Node processes sharing one port (built on fork)</td></tr>
<tr><td>Memory</td><td>separate heaps, but SharedArrayBuffer / transfer possible</td><td>fully separate (more RAM)</td><td>each worker = a whole process</td></tr>
<tr><td>Communication</td><td>MessagePort (fast, in-process), shared memory</td><td>IPC channel (JSON serialize, OS pipe) / stdio</td><td>IPC; the OS/master distributes connections</td></tr>
<tr><td>Crash isolation</td><td>weak (same process; an uncaught error stays in the worker, but OOM hits everyone)</td><td>full isolation</td><td>one worker crashes → the others keep running</td></tr>
<tr><td>Best for</td><td>CPU-heavy JS (images, parsing, crypto in JS)</td><td>running other programs, full isolation</td><td>scaling an HTTP server across all CPU cores</td></tr></table>
<h4>What this lab measures</h4>
<ul>
<li><b>Heartbeat</b>: a <code>setInterval(10ms)</code> on the main thread; the real gap of every tick is recorded — gap ≫ 10 ms = the loop was blocked. Plus <code>perf_hooks.monitorEventLoopDelay</code> (max/p99 per phase).</li>
<li>Worker timestamps are mapped onto the main thread's clock with <code>performance.timeOrigin + performance.now()</code> (absolute) — sub-millisecond accurate.</li>
<li>The result of the Atomics race is <b>machine-dependent</b> (cores, JIT) — but with a plain <code>++</code> lost updates show up almost every time.</li>
</ul>`, `
<h4>Node "single-threaded" kyun kehlata hai?</h4>
<p>Tumhara JavaScript <b>ek hi thread</b> (main thread) pe chalta hai — ek V8 isolate, ek event loop. Agar koi callback 400 ms CPU khaata hai, to un 400 ms mein <b>koi aur callback nahi chal sakta</b>: timers late, HTTP requests wait, sab atak jaata hai. (libuv thread pool sirf Node ke <i>internal</i> kaam — fs, dns.lookup, crypto, zlib — ke liye hai; tumhara JS wahan nahi chalta.)</p>
<h4>worker_threads</h4>
<pre>
 PROCESS (ek PID, ek memory space)
 ├─ main thread : V8 isolate #1 + event loop + tumhara code
 ├─ Worker 1    : V8 isolate #2 + APNA event loop + apna module cache + apna heap
 ├─ Worker 2    : …
 └─ libuv thread pool (4 threads, sab isolates SHARE karte hain)
      main ⇄ worker : MessagePort (postMessage → structured clone)  |  SharedArrayBuffer (shared memory)
</pre>
<ul>
<li>Har worker ka <b>alag JS heap</b> hai — objects share nahi hote, <b>copy</b> hote hain (structured clone). Bade messages = serialize/copy ka cost, sender thread pe synchronously.</li>
<li><b>Transfer list</b> (<code>postMessage(msg, [arrayBuffer])</code>): memory copy nahi, ownership move — sender ka buffer <b>detached</b> (byteLength 0).</li>
<li><b>SharedArrayBuffer</b>: sach mein shared memory. Ab data races possible! <code>Atomics.add/load/store/wait/notify</code> se safe.</li>
<li>Worker banana <b>mehenga</b> hai (naya isolate + Node bootstrap, ~10–40 ms, kuch MB memory) → real apps <b>pool</b> rakhte hain (e.g. Piscina).</li>
</ul>
<h4>worker_threads vs child_process vs cluster</h4>
<table>
<tr><th></th><th>worker_threads</th><th>child_process (fork/spawn)</th><th>cluster</th></tr>
<tr><td>Kya hai</td><td>same process mein naya thread + isolate</td><td>bilkul naya OS process</td><td>N Node processes jo ek port share karte hain (fork ke upar)</td></tr>
<tr><td>Memory</td><td>alag heaps, par SAB/transfer possible</td><td>poora alag (zyada RAM)</td><td>har worker = poora process</td></tr>
<tr><td>Communication</td><td>MessagePort (fast, in-process), shared memory</td><td>IPC channel (JSON serialize, OS pipe) / stdio</td><td>IPC; connections OS/master distribute karta hai</td></tr>
<tr><td>Crash isolation</td><td>kam (same process; uncaught error worker tak, par OOM sabko)</td><td>poora isolation</td><td>ek worker crash → baaki chalte rehte</td></tr>
<tr><td>Best for</td><td>CPU-heavy JS (image, parsing, crypto in JS)</td><td>dusre programs chalana, poora isolation</td><td>HTTP server ko saare CPU cores pe scale karna</td></tr></table>
<h4>Ye lab kya measure karta hai</h4>
<ul>
<li><b>Heartbeat</b>: main thread pe <code>setInterval(10ms)</code>; har tick ka actual gap record — gap ≫ 10 ms = loop block tha. Saath mein <code>perf_hooks.monitorEventLoopDelay</code> (har phase ka max/p99).</li>
<li>Worker ke timestamps <code>performance.timeOrigin + performance.now()</code> (absolute) se main ke clock pe map kiye — sub-millisecond accurate.</li>
<li>Atomics race ka result <b>machine-dependent</b> hai (cores, JIT) — par plain <code>++</code> ke saath lost updates almost hamesha dikhte hain.</li>
</ul>`);

/** @param {object} [restore] state from getState() (language switch) — restores code, params, results and step without re-running */
export function createWorkersTab(restore) {
  const saved = restore || store.get('nx-smw-workers', null);
  let preset = WORKER_PRESETS.find((p) => p.id === saved?.preset) || WORKER_PRESETS[0];
  let exp = saved?.exp || preset.exp;
  const params = {
    block: { n: 3000000, hbMs: 10, modes: ['main', 'worker'], ...(saved?.params?.block || (preset.exp === 'block' ? preset.params : {})) },
    message: { payload: 'buffer', bytes: 4 * 1024 * 1024, count: 4, ...(saved?.params?.message || {}) },
    atomics: { workers: 4, iterations: 1000000, modes: ['plain', 'atomic'], ...(saved?.params?.atomics || {}) },
  };
  let model = null;
  let lastResult = null;
  let currentStep = null;
  const rc = runController();
  const status = statusLine();
  const charts = [];
  const editor = new CodeEditor({ value: localizedCode(saved?.work, preset.work || PRIMES), jsx: false, onRun: () => run(), maxHeight: '320px', minHeight: '180px', onChange: () => persist() });
  if (Array.isArray(restore?.bps)) {
    editor.breakpoints = new Set(restore.bps);
    editor.setValue(editor.getValue());
  }
  const player = new Player({ onStep: (st) => draw(st), label: (st) => T(st.title) });
  player.isBreak = (st) => exp === 'block' && st.line != null && editor.breakpoints.has(st.line);
  const explain = explainBox(
    L('Pick an experiment, then **▶ Run**. Everything runs with real `worker_threads` in a real Node process.', 'Experiment choose karo, phir **▶ Run**. Sab kuch real `worker_threads` ke saath real Node process mein chalta hai.')
  );
  const con = consoleView({ maxHeight: '140px' });
  const insp = inspector();
  const problemHost = h('div');

  function persist() {
    store.set('nx-smw-workers', { preset: preset.id, exp, params, work: editor.getValue() });
  }

  /* ---------- experiment chooser + params */
  const EXPS = [
    ['block', '🔥 Main vs Worker'],
    ['message', '✉ postMessage cost'],
    ['atomics', '🔢 SharedArrayBuffer + Atomics'],
  ];
  const seg = h('div', { class: 'nx-smw-seg' });
  const paramsHost = h('div', { class: 'nx-smw-params' });
  const codeHost = h('div');
  function renderSeg() {
    seg.replaceChildren(...EXPS.map(([id, label]) => h('button', { type: 'button', class: id === exp ? 'is-on' : '', onClick: () => setExp(id) }, label)));
  }
  function setExp(id) {
    if (exp === id) return;
    exp = id;
    renderSeg();
    renderParams();
    persist();
    clearViz();
  }
  const selectNum = (opts, val, fmt, on) => {
    const list = opts.includes(val) ? opts : [...opts, val].sort((a, b) => a - b);
    return h('select', { onChange: (e) => on(Number(e.target.value)) }, list.map((o) => h('option', { value: o, selected: o === val }, fmt(o))));
  };
  const modeChecks = (all, cur, labels, on) =>
    h(
      'span',
      { class: 'row gap-8' },
      all.map((m) => {
        const c = h('input', { type: 'checkbox', checked: cur.includes(m) });
        c.addEventListener('change', () => {
          const next = all.filter((x) => (x === m ? c.checked : cur.includes(x)));
          if (!next.length) return (c.checked = true);
          on(next);
        });
        return h('label', { class: 'nx-smw-check' }, c, labels[m]);
      })
    );
  function renderParams() {
    paramsHost.replaceChildren();
    codeHost.replaceChildren();
    if (exp === 'block') {
      const p = params.block;
      const nIn = h('input', { type: 'number', min: 1, max: 50000000, value: p.n, style: 'width:120px' });
      nIn.addEventListener('change', () => ((p.n = Math.max(1, Math.min(50000000, Number(nIn.value) || 1))), (nIn.value = p.n), persist()));
      paramsHost.append(
        field('work(n): n', nIn, L('Your `work(n)` receives this number (primes: limit, fib: n, busy-wait: ms).', 'Ye number tumhare `work(n)` ko milta hai (primes: limit, fib: n, busy-wait: ms).')),
        field(
          'heartbeat',
          slider({ min: 2, max: 50, value: p.hbMs, fmt: (v) => `${v} ms`, onInput: (v) => ((p.hbMs = v), persist()) }).root,
          L('`setInterval(hb)` on the main thread — if it arrives on time, the loop is free.', 'Main thread pe `setInterval(hb)` — time pe aaya to loop free hai.')
        ),
        field('run modes', modeChecks(['main', 'worker'], p.modes, { main: 'main thread', worker: 'Worker' }, (m) => ((p.modes = m), persist())))
      );
      codeHost.append(h('div', { class: 'nx-sub' }, L('work.js — editable (both main and the worker run this)', 'work.js — editable (main aur worker dono yahi chalate hain)')), editor.root);
    } else if (exp === 'message') {
      const p = params.message;
      paramsHost.append(
        field(
          'payload',
          h('select', { onChange: (e) => ((p.payload = e.target.value), persist()) }, [['buffer', 'Uint8Array (binary)'], ['object', 'array of objects'], ['string', 'string']].map(([v, l]) => h('option', { value: v, selected: v === p.payload }, l))),
          L(
            '`object` = lots of small objects — structured clone has to walk every object (slow). Transfer works only for ArrayBuffers.',
            '`object` = bahut saare chhote objects — structured clone ko har object walk karna padta hai (slow). Transfer sirf ArrayBuffer ke liye.'
          )
        ),
        field('size', selectNum([1024, 65536, 1048576, 4194304, 16777216], p.bytes, fmtBytes, (v) => ((p.bytes = v), persist()))),
        field('messages / mode', slider({ min: 1, max: 10, value: p.count, onInput: (v) => ((p.count = v), persist()) }).root)
      );
      codeHost.append(h('div', { class: 'nx-sub' }, 'Experiment code (harness, read-only)'), codeBlock(T(MSG_CODE), { jsx: false }));
    } else {
      const p = params.atomics;
      paramsHost.append(
        field('workers', slider({ min: 1, max: 8, value: p.workers, onInput: (v) => ((p.workers = v), persist()) }).root),
        field('increments / worker', selectNum([10000, 100000, 500000, 1000000, 2000000, 5000000], p.iterations, (v) => v.toLocaleString(), (v) => ((p.iterations = v), persist()))),
        field('modes', modeChecks(['plain', 'atomic'], p.modes, { plain: 'plain ++', atomic: 'Atomics.add' }, (m) => ((p.modes = m), persist())))
      );
      codeHost.append(h('div', { class: 'nx-sub' }, 'Worker code (harness, read-only)'), codeBlock(T(ATOMIC_CODE), { jsx: false }));
    }
  }

  const presetEl = presetSelect(WORKER_PRESETS, preset.id, (id) => {
    preset = WORKER_PRESETS.find((p) => p.id === id) || WORKER_PRESETS[0];
    exp = preset.exp;
    Object.assign(params[exp], structuredClone(preset.params));
    if (preset.work) editor.setValue(T(preset.work));
    editor.clearMarks();
    renderSeg();
    renderParams();
    persist();
    run();
  });
  const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: L('Ctrl+Enter (in the editor)', 'Ctrl+Enter (editor mein)') });

  /* ---------- right side */
  const vizHost = h('div', { class: 'nx-stack' });
  const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
  inspPanel.body.append(insp.root);
  const conPanel = panel({ title: 'Console', kind: 'stack' });
  conPanel.body.append(con.root);

  const root = h(
    'div',
    { class: 'nx-stack' },
    h(
      'details',
      { class: 'theory nx-smw-theory' },
      h('summary', null, L('📘 Theory — worker_threads, isolates, messages & shared memory', '📘 Samjho — worker_threads, isolates, messages & shared memory')),
      h('div', { class: 'theory__body', html: WORKERS_THEORY })
    ),
    h(
      'div',
      { class: 'lab' },
      h('div', { class: 'nx-stack' }, h('div', { class: 'nx-toolbar' }, presetEl, runBtn), seg, paramsHost, status.root, codeHost, problemHost, player.root, explain.root, conPanel.root),
      h('div', { class: 'nx-stack' }, vizHost, inspPanel.root)
    )
  );

  function clearViz() {
    for (const c of charts.splice(0)) c.destroy();
    vizHost.replaceChildren(h('div', { class: 'panel' }, h('div', { class: 'panel__body nx-empty' }, L('Press ▶ Run — the results will show up here.', '▶ Run dabao — results yahan aayenge.'))));
    player.load([]);
    model = null;
    lastResult = null;
    currentStep = null;
  }

  /* ---------- run */
  async function run() {
    persist();
    editor.clearMarks();
    problemHost.replaceChildren();
    runBtn.disabled = true;
    status.running(
      exp === 'block'
        ? L('Real Node: first on the main thread, then in a Worker…', 'Real Node: pehle main thread pe, phir Worker mein…')
        : exp === 'message'
          ? L('Real Node: sending messages to the worker…', 'Real Node: worker ko messages bhej rahe hain…')
          : L('Real Node: workers are incrementing a shared counter…', 'Real Node: workers shared counter badha rahe hain…')
    );
    try {
      const body = { exp, params: params[exp] };
      if (exp === 'block') body.workCode = editor.getValue();
      const r = await rc.call('/api/node/workers/run', body);
      if (!r) return;
      showResult(r, 0);
    } catch (err) {
      status.error(`Run failed: ${err.message}`);
    } finally {
      runBtn.disabled = false;
    }
  }

  /** Show a raw server result (fresh run, or kept across a language switch — no re-run). */
  function showResult(r, at = 0) {
    lastResult = r;
    problemHost.replaceChildren();
    const pb = problemBox(r, {
      editor,
      file: 'work.js',
      timeoutHint:
        (r.exp || exp) === 'block'
          ? L('The experiment did not finish within 15 s — `n` is too large or `work()` has an infinite loop.', 'Experiment 15 s mein khatam nahi hua — `n` bahut bada hai ya `work()` mein infinite loop hai.')
          : L('The experiment did not finish within 15 s — the machine may be very busy; try a smaller size or fewer messages/workers.', 'Experiment 15 s mein khatam nahi hua — machine shayad bahut busy hai; chhota size ya kam messages/workers try karo.'),
    });
    if (pb) problemHost.append(pb);
    const werr = (r.events || []).filter((e) => e.e === 'werr');
    if (werr.length) {
      const w = werr[0];
      const fr = w.frames?.find((f) => f.f === 'work.js');
      if (fr) editor.mark(fr.l, 'error');
      problemHost.append(
        h(
          'div',
          { class: 'nx-problem' },
          h(
            'div',
            { class: 'nx-problem__item' },
            h('b', null, `${w.mode === 'worker' ? 'Worker thread' : 'Experiment'} error${fr ? ` — work.js:${fr.l}` : ''}`),
            h('div', { class: 'mono small' }, `${w.name}: ${w.msg}`),
            w.mode === 'worker'
              ? h(
                  'div',
                  { class: 'small muted' },
                  rich(L("Uncaught error in the worker → the worker's `'error'` event reached the main thread (the process did not crash).", "Worker mein uncaught error → worker ka `'error'` event main thread pe aaya (process crash nahi hua)."))
                )
              : null
          )
        )
      );
    }
    model = buildWorkerModel(r.events || [], r.exp || exp);
    con.clear();
    drawViz();
    player.load(model.steps, { startAt: Math.max(0, at) });
    if (r.syntaxError) status.error('Syntax error in work.js');
    else status.ok(`Done in **${fmtMs(r.durationMs)}** (Node ${r.node}) · ${model.steps.length} steps`);
  }

  const rel = (t) => Math.max(0, t - (model?.t0 || 0));
  let cursorCharts = [];
  let msgGantt = null;

  function kpi(v, l, k, cls = '') {
    return h('div', { class: `nx-kpi k-${k}` }, h('div', { class: `nx-kpi__v ${cls}` }, v), h('div', { class: 'nx-kpi__l' }, l));
  }

  function drawViz() {
    for (const c of charts.splice(0)) c.destroy();
    cursorCharts = [];
    msgGantt = null;
    vizHost.replaceChildren();
    if (!model) return;
    if (model.exp === 'block') drawBlock();
    else if (model.exp === 'message') drawMessage();
    else drawAtomics();
  }

  /* ----- block */
  function drawBlock() {
    const m = model;
    const xMax = Math.max(1, rel(m.tEnd));
    const lagIn = (a, b) => m.hb.filter(([t]) => t >= a && t <= b + 60).reduce((mx, x) => Math.max(mx, x[1]), 0);
    const cols = h('div', { class: 'nx-smw-vs' });
    for (const mode of ['main', 'worker']) {
      const ph = m.phases[mode];
      if (!ph) continue;
      const w = m.works[mode];
      const ws = m.workers.find((x) => x.mode === mode);
      const maxLag = lagIn(ph.start ?? 0, ph.end ?? m.tEnd);
      const bad = maxLag > 50;
      cols.append(
        h(
          'div',
          { class: `nx-smw-vs__col k-${mode === 'main' ? 'stack' : 'thread'}` },
          h('div', { class: 'nx-smw-vs__title' }, mode === 'main' ? '🔥 work() on MAIN thread' : '🧵 work() in a WORKER'),
          h('div', { class: `nx-smw-big ${bad ? 'is-bad' : 'is-good'}` }, fmtMs(maxLag)),
          h('div', { class: 'nx-smw-small' }, 'max heartbeat lag (main event loop blocked)'),
          h(
            'div',
            { class: 'nx-kpis', style: 'margin-top:8px' },
            w ? kpi(fmtMs(w.t1 - w.t0), 'work() duration', mode === 'main' ? 'stack' : 'thread') : null,
            ws && ws.wonline != null ? kpi(fmtMs(ws.wonline - ws.wspawn), 'worker spawn → online', 'pending') : null,
            ph.loop ? kpi(fmtMs(ph.loop.max), 'monitorEventLoopDelay max', 'check') : null
          )
        )
      );
    }
    const sum = panel({
      title: 'Main thread responsiveness',
      kind: 'stack',
      help: L(
        'Heartbeat = a `setInterval` on the main thread. If it arrives late, the event loop was blocked. Note: if the machine is busy (other programs), worker mode can also show a few ms of lag — that is OS scheduling, not JS.',
        'Heartbeat = main thread pe `setInterval`. Uska late aana = event loop block. Note: machine busy ho (doosre programs) to worker mode mein bhi kuch ms lag aa sakta hai — OS scheduling, JS nahi.'
      ),
    });
    sum.body.append(cols);
    vizHost.append(sum.root);

    // heartbeat chart
    const chartP = panel({
      title: 'Heartbeat lag on the main thread',
      kind: 'check',
      help: L(
        'Each point = one `setInterval` tick. y = how late it arrived compared to the expected time. Bands = while `work()` was running (blue = on the main thread, purple = in the worker).',
        'Har dot = ek `setInterval` tick. y = expected se kitna late aaya. Bands = jab `work()` chal raha tha (neela = main thread pe, purple = worker mein).'
      ),
    });
    const box = h('div');
    chartP.body.append(chartLegend([['heartbeat lag (over the interval it covers)', 'check', 'line'], ['work() on main thread', 'stack', 'wait'], ['work() in worker', 'thread', 'wait']]), box);
    vizHost.append(chartP.root);
    const bands = [];
    for (const w of Object.values(m.works)) bands.push({ x0: rel(w.t0), x1: rel(w.t1), kind: w.where === 'main' ? 'stack' : 'thread', label: w.where === 'main' ? 'main busy' : 'worker busy' });
    // each tick "owns" the interval since the previous tick: plateau at its lag over [t - gap, t]
    const pts = [];
    for (const [t, lag, gap] of m.hb) pts.push([rel(t - gap), lag], [rel(t), lag]);
    const c1 = lineChart(box, { series: [{ name: 'lag', kind: 'check', area: true, points: pts }], xMax, yUnit: ' ms', height: 200, bands, cursor: 0 });
    charts.push(c1);
    cursorCharts.push(c1);

    // threads gantt
    const gP = panel({ title: 'Threads timeline', kind: 'thread', help: L('Which thread was doing what, and when. Gaps in the heartbeat row = the main loop was stuck.', 'Kaunsa thread kab kya kar raha tha. Heartbeat row mein gaps = main loop atka hua.') });
    const gBox = h('div');
    gP.body.append(gBox);
    vizHost.append(gP.root);
    const rows = [];
    const mainSegs = Object.values(m.works).filter((w) => w.where === 'main').map((w) => ({ x0: rel(w.t0), x1: rel(w.t1), kind: 'stack', label: 'work()', title: `main: work() ${fmtMs(w.t1 - w.t0)}`, data: { work: w } }));
    rows.push({ id: 'main', label: 'main thread', segments: mainSegs });
    rows.push({ id: 'hb', label: 'setInterval', segments: m.hb.map(([t, lag, gap]) => ({ x0: rel(t) - 0.4, x1: rel(t) + 0.4, kind: lag > 5 ? 'warn' : 'check', title: `tick, lag ${fmtMs(lag)}`, data: { hb: [rel(t), lag, `tick gap ${fmtMs(gap)}`] } })) });
    for (const ws of m.workers.filter((x) => x.wspawn != null)) {
      const w = m.works[ws.mode];
      const segs = [];
      if (ws.wonline != null) segs.push({ x0: rel(ws.wspawn), x1: rel((w && w.t0) || ws.wonline), kind: 'pending', style: 'wait', label: 'boot', title: `spawn → work start ${fmtMs(((w && w.t0) || ws.wonline) - ws.wspawn)} (isolate + Node bootstrap + require)` });
      if (w && w.where === 'worker') segs.push({ x0: rel(w.t0), x1: rel(w.t1), kind: 'thread', label: 'work()', title: `worker: work() ${fmtMs(w.t1 - w.t0)}`, data: { work: w } });
      rows.push({ id: `w${ws.tid}`, label: `worker #${ws.tid ?? '?'}`, segments: segs });
    }
    const g = gantt(gBox, { rows, xMax, labelW: 100, rowH: 24, cursor: 0, onClick: (seg) => (seg.data?.work ? inspectWork(seg.data.work) : seg.data?.hb ? inspectHb(seg.data.hb) : null) });
    charts.push(g);
    cursorCharts.push(g);
  }

  function inspectHb(p) {
    insp.show(
      'heartbeat tick',
      [['at', fmtMs(p[0])], ['lag', fmtMs(p[1])], ['note', p[2] || '']],
      p[1] > 5
        ? L('This tick arrived late: the main thread was busy with synchronous work and could not reach the timers phase.', 'Ye tick late aaya: main thread synchronous kaam mein busy tha, timers phase tak pahunch hi nahi paya.')
        : L('On time — the loop is free.', 'Time pe — loop free.'),
      p[1] > 5 ? 'warn' : 'check'
    );
  }
  function inspectWork(w) {
    insp.show(`work() on ${w.where}`, [['started', fmtMs(rel(w.t0))], ['finished', fmtMs(rel(w.t1))], ['duration', fmtMs(w.t1 - w.t0)], ['result', w.result], w.tr != null ? ['result message received on main', fmtMs(rel(w.tr))] : null].filter(Boolean), w.where === 'main' ? L('The main event loop was **stopped** for this whole duration.', 'Is poore duration mein main event loop **ruka** raha.') : L("The worker's own thread — the main loop was free.", 'Worker ka apna thread — main loop free tha.'), w.where === 'main' ? 'stack' : 'thread');
  }

  /* ----- message */
  function drawMessage() {
    const m = model;
    const byMode = (mode) => m.msgs.filter((x) => x.mode === mode);
    const avg = (list, f) => (list.length ? list.reduce((s, x) => s + f(x), 0) / list.length : null);
    const clone = byMode('clone');
    const tr = byMode('transfer');
    const sum = panel({ title: `postMessage: ${m.cfg.payload ?? params.message.payload} · ${fmtBytes(m.cfg.bytes ?? params.message.bytes)}`, kind: 'thread' });
    const cols = h('div', { class: 'nx-smw-vs' });
    const col = (title, list, k) =>
      h(
        'div',
        { class: `nx-smw-vs__col k-${k}` },
        h('div', { class: 'nx-smw-vs__title' }, title),
        h('div', { class: 'nx-smw-big' }, fmtMs(avg(list, (x) => x.t1 - x.t0))),
        h('div', { class: 'nx-smw-small' }, 'avg: sender (main thread) blocked inside postMessage()'),
        h('div', { class: 'nx-kpis', style: 'margin-top:8px' }, kpi(fmtMs(avg(list, (x) => x.tr - x.t0)), 'avg send → worker received', 'thread'), kpi(fmtMs(avg(list, (x) => x.tb - x.t0)), 'avg round trip', 'micro'))
      );
    cols.append(col('📋 structured clone (copy)', clone, 'stack'));
    if (tr.length) cols.append(col('🚚 transfer (move, zero-copy)', tr, 'ok'));
    sum.body.append(cols);
    if (tr.length && clone.length) {
      const a = avg(clone, (x) => x.tr - x.t0);
      const b = avg(tr, (x) => x.tr - x.t0);
      const k = (a / Math.max(b, 0.001)).toFixed(0);
      const ok = tr.every((x) => x.detached) ? '✔ verified' : '';
      sum.body.append(
        h(
          'div',
          { class: 'nx-note', style: 'margin-top:8px' },
          rich(L(`Transfer arrived **${k}×** faster. After the transfer the sender's buffer has \`byteLength = 0\` (detached) ${ok}.`, `Transfer **${k}×** fast pahuncha. Transfer ke baad sender ka buffer: \`byteLength = 0\` (detached) ${ok}.`))
        )
      );
    } else if (m.cfg.payload !== 'buffer')
      sum.body.append(
        h(
          'div',
          { class: 'nx-note', style: 'margin-top:8px' },
          rich(L('Objects/strings cannot be transferred — they always use **structured clone** (copy). Lots of small objects = serialize + deserialize every object.', 'Objects/strings transfer nahi ho sakte — hamesha **structured clone** (copy). Bahut saare chhote objects = har object serialize + deserialize.'))
        )
      );
    vizHost.append(sum.root);

    const gP = panel({
      title: 'Per message timeline (relative to postMessage call)',
      kind: 'thread',
      help: L(
        'Blue = the main thread inside postMessage() (serialize/copy). Purple dashed = transit + deserialize on the worker. Green = the ack coming back. Click = details.',
        'Neela = main thread postMessage() ke andar (serialize/copy). Purple dashed = transit + worker pe deserialize. Hara = ack wapas. Click = details.'
      ),
    });
    const gBox = h('div');
    gP.body.append(chartLegend([['main: serialize / copy', 'stack'], ['transit + deserialize', 'thread', 'wait'], ['ack back to main', 'micro']]), gBox);
    vizHost.append(gP.root);
    const rows = m.msgs.map((x) => ({
      id: x.i,
      label: `#${x.i} ${x.mode}`,
      segments: [
        { x0: 0, x1: x.t1 - x.t0, kind: 'stack', title: `postMessage() blocked ${fmtMs(x.t1 - x.t0)}`, data: x },
        { x0: x.t1 - x.t0, x1: x.tr - x.t0, kind: 'thread', style: 'wait', title: `→ worker ${fmtMs(x.tr - x.t1)}`, data: x },
        { x0: x.tr - x.t0, x1: x.tb - x.t0, kind: 'micro', title: `ack ${fmtMs(x.tb - x.tr)}`, data: x },
      ],
    }));
    const xMax = Math.max(0.05, ...m.msgs.map((x) => x.tb - x.t0));
    const g = gantt(gBox, { rows, xMax, labelW: 110, rowH: 22, onClick: (seg) => inspectMsg(seg.data) });
    charts.push(g);
    msgGantt = g;

    const tP = panel({ title: 'Measurements', kind: 'heap' });
    tP.body.append(
      h(
        'table',
        { class: 'nx-table' },
        h('thead', null, h('tr', null, ['#', 'mode', 'size', 'postMessage() blocked', '→ worker', 'round trip', 'detached?'].map((x, i) => h('th', { class: i >= 2 && i <= 5 ? 'num' : '' }, x)))),
        h(
          'tbody',
          null,
          m.msgs.map((x) =>
            h('tr', { 'data-click': '1', onClick: () => inspectMsg(x) }, h('td', null, `#${x.i}`), h('td', null, x.mode), h('td', { class: 'num' }, fmtBytes(x.bytes)), h('td', { class: 'num' }, fmtMs(x.t1 - x.t0)), h('td', { class: 'num' }, fmtMs(x.tr - x.t0)), h('td', { class: 'num' }, fmtMs(x.tb - x.t0)), h('td', null, x.mode === 'transfer' ? (x.detached ? 'yes (byteLength 0)' : 'no') : '—'))
          )
        )
      )
    );
    vizHost.append(tP.root);
  }

  function inspectMsg(x) {
    if (!x) return;
    insp.show(
      `message #${x.i} (${x.mode})`,
      [['payload', `${x.payload} · ${fmtBytes(x.bytes)}`], ['postMessage() blocked sender', fmtMs(x.t1 - x.t0)], ['worker received after', fmtMs(x.tr - x.t0)], ['ack back after', fmtMs(x.tb - x.t0)], ['worker saw size', String(x.size)], ['sender buffer detached', x.mode === 'transfer' ? (x.detached ? 'yes' : 'no') : 'n/a']],
      x.mode === 'transfer'
        ? L('Transfer: the ownership of the memory moved — no copy.', 'Transfer: memory ka ownership move hua — koi copy nahi.')
        : L('Clone: serialize (copy) on the sender, deserialize (a new copy) on the receiver. Both threads spend CPU.', 'Clone: sender pe serialize (copy), receiver pe deserialize (naya copy). Dono threads ka CPU lagta hai.'),
      x.mode === 'transfer' ? 'ok' : 'stack'
    );
  }

  /* ----- atomics */
  function drawAtomics() {
    const m = model;
    const sum = panel({ title: `Shared counter: ${m.cfg.workers ?? params.atomics.workers} workers × ${Number(m.cfg.iterations ?? params.atomics.iterations).toLocaleString()} increments`, kind: 'thread' });
    const cols = h('div', { class: 'nx-smw-vs' });
    for (const mode of ['plain', 'atomic']) {
      const c = m.counts[mode];
      if (!c) continue;
      const pct = c.expected ? (c.actual / c.expected) * 100 : 0;
      const ws = m.workers.filter((x) => x.mode === mode && x.t0 != null);
      const dur = ws.length ? Math.max(...ws.map((x) => x.t1)) - Math.min(...ws.map((x) => x.t0)) : null;
      cols.append(
        h(
          'div',
          { class: `nx-smw-vs__col k-${c.lost > 0 ? 'err' : 'ok'}` },
          h('div', { class: 'nx-smw-vs__title' }, mode === 'plain' ? '❌ arr[0]++ (plain)' : '✅ Atomics.add(arr, 0, 1)'),
          h('div', { class: `nx-smw-big ${c.lost > 0 ? 'is-bad' : 'is-good'}` }, c.actual.toLocaleString()),
          h('div', { class: 'nx-smw-small' }, `expected ${c.expected.toLocaleString()}`),
          h('div', { class: 'nx-smw-bar k-' + (c.lost > 0 ? 'err' : 'ok'), style: 'margin:8px 0 4px' }, h('i', { style: { width: `${Math.min(100, pct)}%` } })),
          h('div', { class: 'nx-kpis' }, kpi(c.lost.toLocaleString(), `lost updates (${(100 - pct).toFixed(1)}%)`, c.lost ? 'err' : 'ok'), dur != null ? kpi(fmtMs(dur), 'counting time (all workers)', 'thread') : null)
        )
      );
    }
    sum.body.append(cols);
    if (m.cfg.workers === 1)
      sum.body.append(
        h(
          'div',
          { class: 'nx-note', style: 'margin-top:8px' },
          rich(L('Only **1 worker** → no other thread writes at the same time, so even plain `++` gives the right count. A race needs ≥ 2 workers.', 'Sirf **1 worker** → koi doosra thread saath mein nahi likh raha, isliye plain `++` bhi sahi count deta hai. Race ke liye ≥ 2 workers chahiye.'))
        )
      );
    vizHost.append(sum.root);

    const gP = panel({
      title: 'Worker threads timeline',
      kind: 'thread',
      help: L(
        'Grey dashed = worker boot (new isolate). Yellow dashed = waiting for "GO" in `Atomics.wait()`. Purple = the counting loop. All on one SharedArrayBuffer.',
        'Grey dashed = worker boot (new isolate). Peela dashed = `Atomics.wait()` pe "GO" ka intezaar. Purple = counting loop. Sab ek hi SharedArrayBuffer pe.'
      ),
    });
    const gBox = h('div');
    gP.body.append(chartLegend([['boot (isolate + bootstrap)', 'pending', 'wait'], ['Atomics.wait() — waiting for GO', 'warn', 'wait'], ['counting loop', 'thread']]), gBox);
    vizHost.append(gP.root);
    const rows = [];
    for (const w of m.workers.sort((a, b) => (a.mode === b.mode ? a.k - b.k : a.mode === 'plain' ? -1 : 1))) {
      const segs = [];
      if (w.wspawn != null && w.wready != null) segs.push({ x0: rel(w.wspawn), x1: rel(w.wready), kind: 'pending', style: 'wait', title: `boot ${fmtMs(w.wready - w.wspawn)}` });
      if (w.wready != null && m.go[w.mode] != null) segs.push({ x0: rel(w.wready), x1: rel(m.go[w.mode]), kind: 'warn', style: 'wait', title: 'Atomics.wait()' });
      if (w.t0 != null) segs.push({ x0: rel(w.t0), x1: rel(w.t1), kind: w.mode === 'plain' ? 'err' : 'thread', label: w.mode, title: `counting ${fmtMs(w.t1 - w.t0)}`, data: w });
      rows.push({ id: w.key, label: `${w.mode} · w${w.k}`, segments: segs });
    }
    const xMax = Math.max(1, rel(m.tEnd));
    const g = gantt(gBox, { rows, xMax, labelW: 96, rowH: 20, cursor: 0, markers: Object.entries(m.go).map(([mode, t]) => ({ x: rel(t), label: `GO (${mode})`, kind: 'stack' })), onClick: (seg) => seg.data && insp.show(`worker ${seg.data.k} (${seg.data.mode})`, [['thread id', String(seg.data.tid)], ['counting', fmtMs(seg.data.t1 - seg.data.t0)], ['boot', seg.data.wready != null ? fmtMs(seg.data.wready - seg.data.wspawn) : '—']], seg.data.mode === 'plain' ? L('`arr[0]++` — non-atomic; updates get lost when it interleaves with other threads.', '`arr[0]++` — non-atomic; doosre threads ke saath interleave hone pe updates khote hain.') : '`Atomics.add` — hardware-level atomic increment.', 'thread') });
    charts.push(g);
    cursorCharts.push(g);
  }

  /* ---------- per step */
  function draw(st) {
    currentStep = st;
    editor.setActiveLine(exp === 'block' && st.line ? st.line : null);
    explain.set({ title: st.title, text: st.text, icon: st.icon, kind: st.kind === 'warn' ? 'macro' : st.kind });
    con.render(model.logs.slice(0, st.logCount));
    const x = rel(st.t);
    for (const c of cursorCharts) c.update({ cursor: x });
    if (msgGantt && st.ev?.e === 'msg') msgGantt.update({ selected: st.ev.i });
  }

  renderSeg();
  renderParams();
  clearViz();
  // language switch: bring back the previous run (raw result) and step — no new run
  if (restore?.result) showResult(restore.result, restore.step ?? 0);
  return {
    root,
    /** JSON-able state for a language switch (ctx.restore). */
    getState() {
      return { preset: preset.id, exp, params: structuredClone(params), work: editor.getValue(), bps: [...editor.breakpoints], step: player.index, result: lastResult };
    },
    activate() {
      player.root.dispatchEvent(new MouseEvent('mousedown'));
    },
    getContext() {
      const lines = ['Tab: Workers (worker_threads)', `Experiment: ${exp}`, `Params: ${JSON.stringify(params[exp])}`];
      if (exp === 'block') lines.push('--- work.js ---', editor.getValue(), '---');
      if (model) {
        if (model.exp === 'block') {
          for (const [mode, w] of Object.entries(model.works)) lines.push(`${mode}: work() took ${fmtMs(w.t1 - w.t0)}`);
          for (const [mode, ph] of Object.entries(model.phases)) if (ph.loop) lines.push(`${mode} phase monitorEventLoopDelay max=${fmtMs(ph.loop.max)} p99=${fmtMs(ph.loop.p99)}`);
          lines.push(`max heartbeat lag overall: ${fmtMs(Math.max(0, ...model.hb.map((x) => x[1])))}`);
        } else if (model.exp === 'message') {
          for (const m of model.msgs) lines.push(`#${m.i} ${m.mode} ${fmtBytes(m.bytes)}: postMessage blocked ${fmtMs(m.t1 - m.t0)}, received after ${fmtMs(m.tr - m.t0)}, round trip ${fmtMs(m.tb - m.t0)}`);
        } else {
          for (const c of Object.values(model.counts)) lines.push(`${c.mode}: expected ${c.expected}, actual ${c.actual}, lost ${c.lost}`);
        }
      }
      if (currentStep) lines.push(`Current step ${player.index + 1}/${player.length}: ${T(currentStep.title)}`, `Explanation: ${T(currentStep.text)}`);
      return lines.join('\n');
    },
    destroy() {
      player.destroy();
      rc.abort();
      status.destroy();
      for (const c of charts.splice(0)) c.destroy();
    },
  };
}
