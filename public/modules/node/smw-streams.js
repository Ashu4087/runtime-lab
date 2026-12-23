// Streams & backpressure tab — real node:stream objects in a child process, instrumented by
// server/node-lab/experiments/streams-trace.cjs; replayed here step by step.
import { h, panel, chip, renderKeyed, explainBox, consoleView, button, store, rich, L, T, bi } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import { fmtMs, fmtBytes, runController, statusLine, problemBox, field, slider, presetSelect, inferredBadge, inspector, lineChart, gantt, chartLegend, localizedCode } from './common.js';
import { buildStreamModel } from './smw-model.js';
import { STREAM_PRESETS } from './smw-presets.js';

const HWM_OPTS = [256, 1024, 2048, 4096, 8192, 16384, 65536];
const CHUNK_OPTS = [64, 256, 512, 1024, 2048, 4096, 16384, 65536];
const KIND_OF = { readable: 'io', writable: 'macro', transform: 'check', duplex: 'check', stream: 'heap' };
const SERIES_KIND = ['io', 'macro', 'check', 'thread', 'react', 'commit'];

export const STREAMS_THEORY = bi(`
<h4>A stream = sending data in pieces (chunks) through a buffer</h4>
<p>Instead of loading a whole 2 GB file into memory, a stream reads/writes it in <b>chunks</b>. Every stream has an <b>internal buffer</b> (a queue) and a limit — <code>highWaterMark</code> (bytes; default 16 KB, 64 KB in Node 22+; 64 KB for <code>fs.createReadStream</code>). It is <b>not a hard limit</b>, it is a <b>signal threshold</b>.</p>
<pre>
 PRODUCER (Readable)                         CONSUMER (Writable)
 _read() ──push(chunk)──▶ [ readable buffer ] ──'data'──▶ write(chunk) ──▶ [ writable buffer ] ──▶ _write(chunk, cb)
          ◀── push() false: "full" ──┘                    ◀── write() false: "full" ──┘          (one chunk at a time)
          ◀── stream calls _read() when buffer < hwm                'drain' ── when the buffer has emptied
</pre>
<h4>What is backpressure?</h4>
<ul>
<li><code>writable.write(chunk)</code> <b>always</b> accepts the chunk into the buffer — but once the buffer is ≥ highWaterMark it returns <b>false</b> = "wait".</li>
<li>The producer's job is to <b>stop</b> (readable <code>pause()</code>) and wait for the <code>'drain'</code> event. <code>pipe()</code> / <code>pipeline()</code> do this for you.</li>
<li>The readable side works the same way: <code>push()</code> false = buffer full → the stream stops calling <code>_read()</code>. That carries the slow consumer's speed <b>backwards</b> through the whole chain (fs read, network socket — all the way to the TCP window!).</li>
<li>If you <b>ignore</b> the return value: there is no error, the buffer (RAM) just keeps growing → with big data you get a memory blow-up / GC pressure / a crash. That is why the bug stays hidden.</li>
</ul>
<h4>pipe() vs pipeline()</h4>
<table><tr><th></th><th><code>a.pipe(b)</code></th><th><code>pipeline(a, b, cb)</code></th></tr>
<tr><td>Backpressure</td><td>✅</td><td>✅ (it uses pipe inside)</td></tr>
<tr><td>Cleanup on error</td><td>❌ the other streams stay open (leak)</td><td>✅ all are <code>destroy()</code>ed + the error goes to the callback</td></tr>
<tr><td>When is it done?</td><td>you must listen for 'finish'/'error' yourself</td><td>one callback / <code>await pipeline()</code> (stream/promises)</td></tr></table>
<h4>Connection to the event loop</h4>
<p>Streams are not threads — everything is <b>callbacks on the main thread</b>: the <code>_read</code> / <code>'data'</code> / <code>_write</code> callbacks run in the event loop phases (fs reads → thread pool → poll phase; a slow consumer using <code>setTimeout</code> → timers phase; <code>process.nextTick</code> is used a lot to schedule <code>'readable'</code>/<code>'data'</code>). That is why one slow <b>synchronous</b> transform slows down the whole process.</p>
<h4>What this lab measures (truth vs inference)</h4>
<ul>
<li>Your code runs in <b>real Node</b>. A preload script <b>wraps</b> <code>Readable.prototype.push</code>, <code>Writable.prototype.write/end</code>, the instance's <code>_read/_write</code> and the stream's <code>emit</code> — return values and <code>readableLength</code>/<code>writableLength</code> are exact.</li>
<li>Chunks are tracked by <b>object identity</b> (#id). Buffer queues are shown assuming FIFO (if you use <code>unshift()</code> the view will be slightly off).</li>
<li>Memory chart = a <code>process.memoryUsage()</code> sample every ~5 ms (<code>arrayBuffers</code> = memory used by Buffers).</li>
</ul>`, `
<h4>Stream = data ko tukdon (chunks) mein, ek buffer ke through bhejna</h4>
<p>Poori 2 GB file memory mein load karne ke bajaye stream usse <b>chunks</b> mein padhta/likhta hai. Har stream ke andar ek <b>internal buffer</b> (queue) hota hai aur ek limit — <code>highWaterMark</code> (bytes; default 16 KB, Node 22+ mein 64 KB; <code>fs.createReadStream</code> ka 64 KB). Ye <b>hard limit nahi</b>, ek <b>signal ki threshold</b> hai.</p>
<pre>
 PRODUCER (Readable)                         CONSUMER (Writable)
 _read() ──push(chunk)──▶ [ readable buffer ] ──'data'──▶ write(chunk) ──▶ [ writable buffer ] ──▶ _write(chunk, cb)
          ◀── push() false: "full" ──┘                    ◀── write() false: "full" ──┘          (ek time pe ek chunk)
          ◀── stream calls _read() jab buffer < hwm                 'drain' ── jab buffer khaali ho gaya
</pre>
<h4>Backpressure kya hai?</h4>
<ul>
<li><code>writable.write(chunk)</code> <b>hamesha</b> chunk ko buffer mein le leta hai — par agar buffer ≥ highWaterMark ho gaya to <b>false</b> return karta hai = "ruko".</li>
<li>Producer ka kaam hai <b>rukna</b> (readable <code>pause()</code>) aur <code>'drain'</code> event ka wait karna. <code>pipe()</code> / <code>pipeline()</code> ye apne aap karte hain.</li>
<li>Readable side pe bhi yahi: <code>push()</code> false = buffer full → stream <code>_read()</code> call karna band kar deta hai. Isse slow consumer ki speed <b>peeche ki taraf</b> poori chain tak pahunchti hai (fs read, network socket — TCP window tak!).</li>
<li>Agar return value <b>ignore</b> karo: koi error nahi aata, bas buffer (RAM) badhta jaata hai → bade data pe memory blow-up / GC pressure / crash. Isliye bug chupa rehta hai.</li>
</ul>
<h4>pipe() vs pipeline()</h4>
<table><tr><th></th><th><code>a.pipe(b)</code></th><th><code>pipeline(a, b, cb)</code></th></tr>
<tr><td>Backpressure</td><td>✅</td><td>✅ (andar pipe hi use hota hai)</td></tr>
<tr><td>Error pe cleanup</td><td>❌ doosre streams open reh jaate hain (leak)</td><td>✅ sab <code>destroy()</code> + callback mein error</td></tr>
<tr><td>Kab khatam?</td><td>khud 'finish'/'error' sunna padega</td><td>ek callback / <code>await pipeline()</code> (stream/promises)</td></tr></table>
<h4>Event loop se connection</h4>
<p>Streams khud thread nahi hain — sab kuch <b>main thread pe callbacks</b> hai: <code>_read</code> / <code>'data'</code> / <code>_write</code> callbacks event loop ke phases mein chalte hain (fs reads → thread pool → poll phase; <code>setTimeout</code> wala slow consumer → timers phase; <code>'readable'</code>/<code>'data'</code> scheduling ke liye <code>process.nextTick</code> bahut use hota hai). Isliye ek slow <b>synchronous</b> transform poore process ko slow karta hai.</p>
<h4>Ye lab kya measure karta hai (truth vs inference)</h4>
<ul>
<li>Tumhara code <b>asli Node</b> mein chalta hai. Preload script <code>Readable.prototype.push</code>, <code>Writable.prototype.write/end</code>, instance ke <code>_read/_write</code> aur stream <code>emit</code> ko <b>wrap</b> karta hai — return values, <code>readableLength</code>/<code>writableLength</code> exact hain.</li>
<li>Chunks ko <b>object identity</b> se track kiya gaya (#id). Buffer queues FIFO maan ke dikhaye gaye hain (<code>unshift()</code> use karoge to view thoda off hoga).</li>
<li>Memory chart = <code>process.memoryUsage()</code> har ~5 ms sample (<code>arrayBuffers</code> = Buffers ki memory).</li>
</ul>`);

/** @param {object} [restore] state from getState() (language switch) — restores code, params, trace and step without re-running */
export function createStreamsTab(restore) {
  const saved = restore || store.get('nx-smw-streams', null);
  let preset = STREAM_PRESETS.find((p) => p.id === saved?.preset) || STREAM_PRESETS[0];
  let params = { ...preset.params, ...(saved?.params || {}) };
  let model = null;
  let lastResult = null;
  let keyOnly = !!restore?.keyOnly;
  let currentStep = null;
  const rc = runController();
  const status = statusLine();
  const charts = [];

  const editor = new CodeEditor({ value: localizedCode(saved?.code, preset.code), jsx: false, onRun: () => run(), maxHeight: '420px', onChange: () => persist() });
  if (Array.isArray(restore?.bps)) {
    editor.breakpoints = new Set(restore.bps);
    editor.setValue(editor.getValue());
  }
  const player = new Player({ onStep: (st, i) => draw(st, i), label: (st) => T(st.title) });
  player.isBreak = (st) => st.line != null && editor.breakpoints.has(st.line);
  const explain = explainBox(
    L(
      'Pick a preset (or edit the code), set the sliders, then **▶ Run** (Ctrl+Enter). The streams run in a real Node process and every push / write / drain is replayed here.',
      'Preset choose karo (ya code edit karo), sliders set karo, phir **▶ Run** (Ctrl+Enter). Real Node process mein streams chalenge aur har push / write / drain yahan replay hoga.'
    )
  );
  const con = consoleView({ maxHeight: '160px' });
  const insp = inspector();
  const problemHost = h('div');

  function persist() {
    store.set('nx-smw-streams', { preset: preset.id, params, code: editor.getValue() });
  }

  /* ---------- params */
  const sel = (opts, val, fmt, on) => {
    const el = h('select', { onChange: (e) => on(Number(e.target.value)) }, opts.map((o) => h('option', { value: o, selected: o === val }, fmt(o))));
    return el;
  };
  const hwmSel = sel(HWM_OPTS, params.hwm, fmtBytes, (v) => ((params.hwm = v), persist(), updateHint()));
  const chunkSel = sel(CHUNK_OPTS, params.chunkSize, fmtBytes, (v) => ((params.chunkSize = v), persist(), updateHint()));
  const chunksSl = slider({ min: 2, max: 500, value: params.chunks, onInput: (v) => ((params.chunks = v), persist(), updateHint()) });
  const delaySl = slider({ min: 0, max: 50, value: params.delay, fmt: (v) => `${v} ms`, onInput: (v) => ((params.delay = v), persist(), updateHint()) });
  const hint = h('div', { class: 'nx-smw-hint' });
  function updateHint() {
    const total = params.chunks * params.chunkSize;
    const est = params.chunks * Math.max(1, params.delay);
    hint.replaceChildren(rich(`Total data **${fmtBytes(total)}** = ${(total / params.hwm).toFixed(1)}× highWaterMark · consumer time ≈ **${fmtMs(est)}**${est > 8000 ? L(' ⚠ too long (timeout 10 s)', ' ⚠ bahut lamba (timeout 10 s)') : ''}`));
  }
  function setParamsUi() {
    hwmSel.value = params.hwm;
    chunkSel.value = params.chunkSize;
    chunksSl.value = params.chunks;
    delaySl.value = params.delay;
    updateHint();
  }
  if (!HWM_OPTS.includes(params.hwm)) hwmSel.append(h('option', { value: params.hwm, selected: true }, fmtBytes(params.hwm)));
  updateHint();

  const presetEl = presetSelect(STREAM_PRESETS, preset.id, (id) => {
    preset = STREAM_PRESETS.find((p) => p.id === id) || STREAM_PRESETS[0];
    params = { ...preset.params };
    editor.setValue(T(preset.code));
    editor.clearMarks();
    setParamsUi();
    persist();
    run();
  });
  const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: 'Ctrl+Enter' });
  const keyChk = h('input', { type: 'checkbox' });
  keyChk.addEventListener('change', () => {
    keyOnly = keyChk.checked;
    if (lastResult) rebuild();
  });

  /* ---------- right side */
  const flowEl = h('div', { class: 'nx-smw-flow' });
  const kpis = h('div', { class: 'nx-kpis' });
  const chartBox = h('div');
  const chartLegendBox = h('div');
  const memBox = h('div');
  const ganttBox = h('div');
  let bufChart = null;
  let memChart = null;
  let gChart = null;

  const flowPanel = panel({
    title: 'Chunk flow — buffers at this step',
    kind: 'io',
    help: L(
      "Each stream's internal buffer. Chips = chunks (#id = the same Buffer object — follow it from push to consume). The line in the gauge = **highWaterMark**. Click a card/chip = details.",
      'Har stream ka internal buffer. Chips = chunks (#id = same Buffer object, push se consume tak follow karo). Gauge mein dikhi line = **highWaterMark**. Card/chip pe click = details.'
    ),
  });
  flowPanel.body.append(flowEl);
  const bufPanel = panel({
    title: 'Buffered bytes over time',
    kind: 'heap',
    help: L(
      '`readableLength` / `writableLength` at every event + ~5 ms samples. Dashed lines = highWaterMark. Yellow bands = the producer was **paused**. Vertical line = current step.',
      '`readableLength` / `writableLength` har event + ~5 ms samples pe. Dashed lines = highWaterMark. Peeli bands = producer **paused** tha. Vertical line = current step.'
    ),
  });
  bufPanel.body.append(chartLegendBox, chartBox);
  const memPanel = panel({
    title: 'Process memory (process.memoryUsage)',
    kind: 'heap',
    help: L('`arrayBuffers` = memory of Buffer objects (outside the V8 heap). It grows when backpressure is ignored.', '`arrayBuffers` = Buffer objects ki memory (V8 heap ke bahar). Backpressure ignore karoge to ye badhta hai.'),
  });
  memPanel.body.append(memBox);
  const ganttPanel = panel({
    title: 'Consumer work timeline',
    kind: 'stack',
    help: L(
      'Each bar = your `write()`/`transform()` processing one chunk (start → callback). Dashed = producer paused. Click = jump to that step.',
      'Har bar = tumhara `write()`/`transform()` ek chunk process kar raha hai (start → callback). Dashed = producer paused. Click = us step pe jao.'
    ),
  });
  ganttPanel.body.append(ganttBox);
  const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
  inspPanel.body.append(insp.root);
  const conPanel = panel({ title: 'Console', kind: 'stack' });
  conPanel.body.append(con.root);
  const sumPanel = panel({ title: 'Result', kind: 'ok' });
  sumPanel.body.append(kpis);

  const root = h(
    'div',
    { class: 'nx-stack' },
    h('details', { class: 'theory nx-smw-theory' }, h('summary', null, L('📘 Theory — streams, buffers & backpressure', '📘 Samjho — streams, buffers & backpressure')), h('div', { class: 'theory__body', html: STREAMS_THEORY })),
    h(
      'div',
      { class: 'lab' },
      h(
        'div',
        { class: 'nx-stack' },
        h(
          'div',
          { class: 'nx-toolbar' },
          presetEl,
          runBtn,
          h('span', { class: 'grow' }),
          h('label', { class: 'nx-smw-check', title: L('Only the important steps: write() false, drain, pause/resume, end, logs', 'Sirf important steps: write() false, drain, pause/resume, end, logs') }, keyChk, 'key events only')
        ),
        h(
          'div',
          { class: 'nx-smw-params' },
          field('highWaterMark', hwmSel, L('`highWaterMark` = the buffer threshold (bytes). Buffer above it → `write()` / `push()` return **false**.', '`highWaterMark` = buffer ki threshold (bytes). Buffer isse upar → `write()` / `push()` **false**.')),
          field('chunk size', chunkSel),
          field('chunks', chunksSl.root),
          field('consumer delay', delaySl.root, L('The consumer waits this long (`setTimeout`) for every chunk (simulates a slow disk / network).', 'Consumer har chunk pe itna `setTimeout` wait karta hai (slow disk / network ka simulation).'))
        ),
        hint,
        status.root,
        editor.root,
        problemHost,
        player.root,
        explain.root,
        conPanel.root
      ),
      h('div', { class: 'nx-stack' }, sumPanel.root, flowPanel.root, bufPanel.root, ganttPanel.root, h('div', { class: 'nx-grid2' }, memPanel.root, inspPanel.root))
    )
  );

  /* ---------- run */
  async function run() {
    persist();
    editor.clearMarks();
    problemHost.replaceChildren();
    runBtn.disabled = true;
    status.running(L('Streams are running in a real Node process…', 'Real Node process mein streams chal rahe hain…'));
    try {
      const r = await rc.call('/api/node/streams/run', { code: editor.getValue(), params });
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
      file: 'main.js',
      timeoutHint: L(
        "The program did not finish within 10 s — maybe the stream never called `end()`, or chunks × delay is too large.",
        'Program 10 s mein khatam nahi hua — shayad stream kabhi `end()` nahi hua, ya chunks × delay bahut zyada hai.'
      ),
    });
    if (pb) problemHost.append(pb);
    rebuild(at);
    if (r.syntaxError) status.error(L('Syntax error — the code did not run', 'Syntax error — code chala nahi'));
    else status.ok(`Done in **${fmtMs(r.durationMs)}** (Node ${r.node}) · ${r.events.length} events recorded · exit ${r.exitCode ?? r.signal}`);
  }

  function rebuild(at = 0) {
    model = buildStreamModel(lastResult.events || [], { keyOnly });
    con.clear();
    drawStatic();
    player.load(model.steps, { startAt: Math.max(0, at) });
    if (!model.steps.length) {
      explain.set({
        title: L('No stream activity was recorded', 'Koi stream activity record nahi hui'),
        text: L('Did the code use any `Readable`/`Writable`? (Name your streams with `LAB.name(stream, "name")`.)', 'Code ne koi `Readable`/`Writable` use nahi kiya? (`LAB.name(stream, "naam")` se streams ko naam do.)'),
        icon: '🤔',
      });
      con.render(model.logs);
    }
    if (model.truncated)
      explain.set({
        title: L('The trace is long', 'Trace lamba hai'),
        text: L(`Showing only the first ${model.steps.length} steps — try "key events only" or fewer chunks.`, `Sirf pehle ${model.steps.length} steps dikha rahe hain — "key events only" ya kam chunks try karo.`),
        icon: '✂',
      });
  }

  const rel = (t) => Math.max(0, t - (model?.t0 || 0));

  function drawStatic() {
    for (const c of charts.splice(0)) c.destroy();
    bufChart = memChart = gChart = null;
    chartBox.replaceChildren();
    memBox.replaceChildren();
    ganttBox.replaceChildren();
    chartLegendBox.replaceChildren();
    if (!model) return;
    const xMax = Math.max(1, rel(model.tEnd));
    // buffered bytes chart
    const series = [];
    const leg = [];
    let ki = 0;
    const hLines = [];
    for (const s of model.streams) {
      for (const side of ['r', 'w']) {
        const pts = model.series[`${s.id}:${side}`];
        if (!pts || !pts.length) continue;
        if (side === 'r' && s.kind === 'writable') continue;
        if (side === 'w' && s.kind === 'readable') continue;
        const kind = SERIES_KIND[ki++ % SERIES_KIND.length];
        series.push({ name: `${s.name} ${side === 'r' ? 'readableLength' : 'writableLength'}`, kind, step: true, area: ki === 1, points: pts.map(([t, v]) => [rel(t), v / 1024]) });
        leg.push([`${s.name}.${side === 'r' ? 'readableLength' : 'writableLength'}`, kind, 'line']);
        const hwm = side === 'r' ? s.rhwm : s.whwm;
        if (hwm && !hLines.find((l) => l.y === hwm / 1024)) hLines.push({ y: hwm / 1024, label: `hwm ${fmtBytes(hwm)}`, kind: 'warn' });
      }
    }
    const bands = model.pausedSegs.map((p) => ({ x0: rel(p.t0), x1: rel(p.t1), kind: 'warn', label: 'paused' }));
    leg.push(['highWaterMark', 'warn', 'dash'], ['producer paused', 'warn', 'wait']);
    chartLegendBox.append(chartLegend(leg));
    if (series.length) {
      bufChart = lineChart(chartBox, { series, xMax, yUnit: ' KB', height: 210, hLines, bands, cursor: 0 });
      charts.push(bufChart);
    } else chartBox.append(h('div', { class: 'nx-empty' }, L('No buffer data.', 'Koi buffer data nahi.')));
    // memory chart
    if (model.mem.length > 1) {
      memChart = lineChart(memBox, {
        series: [
          { name: 'arrayBuffers', kind: 'heap', area: true, points: model.mem.map((m) => [rel(m.t), (m.ab || 0) / 1048576]) },
          { name: 'heapUsed', kind: 'webapi', dashed: true, points: model.mem.map((m) => [rel(m.t), (m.heap || 0) / 1048576]) },
        ],
        xMax, yUnit: ' MB', height: 150, cursor: 0,
      });
      memBox.append(chartLegend([['arrayBuffers (Buffers)', 'heap', 'line'], ['V8 heapUsed', 'webapi', 'dash']]));
      charts.push(memChart);
    } else memBox.append(h('div', { class: 'nx-empty' }, L('The run was too short to take any samples.', 'Run itna chhota tha ki samples nahi bane.')));
    // gantt
    const rows = [];
    for (const s of model.streams) {
      const segs = model.procSegs.filter((p) => p.s === s.id).map((p) => ({ x0: rel(p.t0), x1: rel(p.t1), kind: 'stack', label: p.c != null ? `#${p.c}` : '', title: `${s.name}: chunk #${p.c} — ${fmtMs(p.t1 - p.t0)}`, data: p }));
      const ps = model.pausedSegs.filter((p) => p.s === s.id).map((p) => ({ x0: rel(p.t0), x1: rel(p.t1), kind: 'warn', style: 'wait', label: 'paused', title: `${s.name} paused ${fmtMs(p.t1 - p.t0)}`, data: p }));
      if (segs.length || ps.length) rows.push({ id: s.id, label: s.name, segments: [...ps, ...segs] });
    }
    if (rows.length) {
      gChart = gantt(ganttBox, {
        rows, xMax, labelW: 100, rowH: 24,
        markers: model.drains.length <= 30 ? model.drains.map((d) => ({ x: rel(d.t), kind: 'ok', label: '' })) : [],
        onClick: (seg) => {
          if (seg.data?.step != null) jumpToStep(seg.data.step);
        },
      });
      ganttBox.append(chartLegend([['processing a chunk', 'stack'], ['producer paused', 'warn', 'wait'], ["'drain'", 'ok', 'dash']]));
      charts.push(gChart);
    } else ganttBox.append(h('div', { class: 'nx-empty' }, L('No consumer activity.', 'Koi consumer activity nahi.')));
    // KPIs
    kpis.replaceChildren();
    for (const s of model.summary) {
      if (s.kind !== 'readable' && s.whwm) {
        const ratio = s.peakWl / s.whwm;
        kpis.append(kpi(`${fmtBytes(s.peakWl)}`, `${s.name}: peak writableLength (${ratio.toFixed(1)}× hwm)`, ratio > 2 ? 'err' : ratio > 1.05 ? 'warn' : 'ok'));
        kpis.append(kpi(`${s.nFalse}/${s.nWrite}`, `${s.name}: write() → false`, s.nFalse ? 'warn' : 'ok'));
        kpis.append(kpi(String(s.nDrain), `${s.name}: 'drain' events`, 'ok'));
      }
      if (s.kind === 'readable' && s.nPause) kpis.append(kpi(String(s.nPause), `${s.name}: paused (backpressure)`, 'warn'));
    }
    kpis.append(kpi(fmtBytes(Math.max(0, model.peakAb - model.baseAb)), 'arrayBuffers growth (peak − start)', 'heap'));
    kpis.append(kpi(fmtMs(rel(model.tEnd)), 'total time', 'stack'));
  }

  function kpi(v, l, k) {
    return h('div', { class: `nx-kpi k-${k}` }, h('div', { class: 'nx-kpi__v' }, v), h('div', { class: 'nx-kpi__l' }, l));
  }

  function jumpToStep(i) {
    player.pause();
    player.goto(Math.min(i, model.steps.length - 1));
  }

  /* ---------- per-step drawing */
  function draw(st) {
    currentStep = st;
    editor.setActiveLine(st.line ?? null);
    explain.set({ title: st.title, text: st.text, icon: st.icon, kind: st.kind === 'warn' ? 'macro' : st.kind });
    con.render(model.logs.slice(0, st.snap.logCount));
    const x = rel(st.t);
    bufChart?.update({ cursor: x });
    memChart?.update({ cursor: x });
    gChart?.update({ cursor: x });
    drawFlow(st);
  }

  function drawFlow(st) {
    const byId = new Map(model.streams.map((s) => [s.id, s]));
    const cards = st.snap.streams.filter((x) => byId.has(x.id));
    const nodes = [];
    cards.forEach((x, idx) => {
      const s = byId.get(x.id);
      if (idx) nodes.push(h('div', { class: 'nx-smw-arrow' }, '▼ pipe / data'));
      nodes.push(streamCard(s, x, st));
    });
    if (!nodes.length) nodes.push(h('div', { class: 'nx-empty' }, L('No stream is active yet at this step.', 'Is step tak koi stream active nahi.')));
    flowEl.replaceChildren(...nodes);
  }

  function streamCard(s, x, st) {
    const kind = KIND_OF[s.kind] || 'heap';
    const active = st.s === s.id;
    const counters = h(
      'div',
      { class: 'nx-smw-counters' },
      s.kind !== 'writable' ? h('span', null, 'push ', h('b', null, x.nPush)) : null,
      s.kind !== 'writable' && x.nPushFalse ? h('span', { class: 'is-bad' }, 'push→false ', h('b', null, x.nPushFalse)) : null,
      s.kind !== 'readable' ? h('span', null, 'write ', h('b', null, x.nWrite)) : null,
      s.kind !== 'readable' ? h('span', { class: x.nFalse ? 'is-bad' : '' }, 'write→false ', h('b', null, x.nFalse)) : null,
      s.kind !== 'readable' ? h('span', null, 'drain ', h('b', null, x.nDrain)) : null,
      s.kind !== 'readable' ? h('span', null, 'done ', h('b', null, x.done)) : null
    );
    const flags = [];
    if (s.kind !== 'writable' && x.flowing != null) flags.push(h('span', { class: `nx-smw-flag k-${x.flowing ? 'ok' : 'warn'}` }, x.flowing ? '▶ flowing' : '⏸ paused'));
    if (x.ended) flags.push(h('span', { class: 'nx-smw-flag k-close' }, 'ended'));
    if (x.finished) flags.push(h('span', { class: 'nx-smw-flag k-close' }, 'finished'));
    if (x.errored) flags.push(h('span', { class: 'nx-smw-flag k-err' }, 'error'));
    const card = h(
      'div',
      { class: `nx-smw-scard k-${kind}${active ? ' is-active' : ''}`, onClick: () => inspectStream(s, x) },
      h('div', { class: 'nx-smw-scard__head' }, h('span', { class: 'nx-smw-scard__name' }, s.name), h('span', { class: 'nx-smw-scard__kind' }, `${s.ctor} · ${s.kind}`), ...flags, counters)
    );
    const sides = h('div', { class: 'nx-smw-side' });
    if (s.kind !== 'writable') {
      sides.append(sideLabel('readable buffer', x.rl, s.rhwm), gauge(x.rl, s.rhwm, peakOf(s, 'r'), kind));
      sides.append(h('span'), chipLane(s, s.pushes, x.rq, 'io', st, L('empty', 'khaali')));
    }
    if (s.kind !== 'readable') {
      sides.append(sideLabel('writable buffer', x.wl, s.whwm), gauge(x.wl, s.whwm, peakOf(s, 'w'), kind));
      const queued = [x.wq[0], x.wq[1]];
      sides.append(h('span'), chipLane(s, s.writes, queued, 'macro', st, L('empty', 'khaali')));
      sides.append(
        h('span', { class: 'nx-smw-side__label' }, 'processing'),
        h('div', { class: 'nx-smw-proc' }, x.proc != null ? chip(`⚙ #${x.proc}`, 'stack', { active: st.c === x.proc && st.s === s.id, onClick: (e) => (e.stopPropagation(), inspectChunk(s, x.proc)) }) : h('span', { class: 'faint' }, 'idle — wait for next chunk'), h('span', { class: 'faint' }, `✅ ${x.done} done`))
      );
    }
    card.append(sides);
    return card;
  }

  function sideLabel(text, len, hwm) {
    return h('span', { class: 'nx-smw-side__label' }, text, h('b', null, `${fmtBytes(len || 0)}${hwm ? ` / ${fmtBytes(hwm)}` : ''}`));
  }

  function peakOf(s, side) {
    const pts = model.series[`${s.id}:${side}`] || [];
    return pts.reduce((m, p) => Math.max(m, p[1] || 0), 0);
  }

  function gauge(len, hwm, peak, kind) {
    const scale = Math.max((hwm || 1) * 2, peak || 0, 1);
    const pct = Math.min(100, ((len || 0) / scale) * 100);
    const over = hwm && len >= hwm;
    const way = hwm && len >= hwm * 2;
    return h(
      'div',
      { class: `nx-smw-gauge k-${kind}`, title: `${fmtBytes(len || 0)} buffered${hwm ? ` · hwm ${fmtBytes(hwm)}` : ''}` },
      h('div', { class: `nx-smw-gauge__fill${way ? ' is-way-over' : over ? ' is-over' : ''}`, style: { width: `${pct}%` } }),
      hwm ? h('div', { class: 'nx-smw-gauge__hwm', style: { left: `${(hwm / scale) * 100}%` } }) : null
    );
  }

  const laneCache = new Map();
  function chipLane(s, list, [a, b], kind, st, empty) {
    const key = `${s.id}:${kind}`;
    const lane = laneCache.get(key) || h('div', { class: 'nx-smw-chips', 'data-empty': empty });
    laneCache.set(key, lane);
    const items = list.slice(a, b);
    const MAX = 28;
    const shown = items.slice(0, MAX);
    renderKeyed(lane, shown, (c) => `c${c.c}`, (c) =>
      chip(`#${c.c}`, kind, { title: `${fmtBytes(c.size)}`, active: st.c === c.c && st.s === s.id, onClick: (e) => (e.stopPropagation(), inspectChunk(s, c.c)) })
    );
    if (items.length > MAX) lane.append(h('span', { class: 'nx-smw-more', 'data-key': 'more' }, `+${items.length - MAX} more (${fmtBytes(items.slice(MAX).reduce((m, c) => m + (c.size || 0), 0))})`));
    return lane;
  }

  function inspectStream(s, x) {
    const sum = model.summary.find((y) => y.id === s.id) || {};
    insp.show(
      `${s.name} — ${s.ctor}`,
      [
        ['kind', s.kind],
        s.rhwm != null ? ['readableHighWaterMark', fmtBytes(s.rhwm)] : null,
        s.whwm != null ? ['writableHighWaterMark', fmtBytes(s.whwm)] : null,
        s.kind !== 'writable' ? ['readableLength (now)', fmtBytes(x.rl || 0)] : null,
        s.kind !== 'readable' ? ['writableLength (now)', fmtBytes(x.wl || 0)] : null,
        s.kind !== 'writable' ? ['peak readable buffer', fmtBytes(sum.peakRl || 0)] : null,
        s.kind !== 'readable' ? ['peak writable buffer', fmtBytes(sum.peakWl || 0)] : null,
        ['push() / false', `${sum.nPush ?? 0} / ${sum.nPushFalse ?? 0}`],
        ['write() / false', `${sum.nWrite ?? 0} / ${sum.nFalse ?? 0}`],
        ["'drain' / pauses", `${sum.nDrain ?? 0} / ${sum.nPause ?? 0}`],
        s.readFn ? ['read() defined at', `main.js:${s.readFn}`] : null,
        s.writeFn ? ['write() defined at', `main.js:${s.writeFn}`] : null,
      ].filter(Boolean),
      s.kind === 'readable'
        ? L('Readable: the producer side. `push()` false → the stream stops calling `_read()`.', 'Readable: producer side. `push()` false → stream `_read()` call karna rok deta hai.')
        : L("Writable: the consumer side. `write()` false = backpressure signal; `'drain'` = the buffer is empty.", 'Writable: consumer side. `write()` false = backpressure signal; `\'drain\'` = buffer khaali.'),
      KIND_OF[s.kind]
    );
  }

  function inspectChunk(s, c) {
    const find = (list) => list.find((x) => x.c === c);
    let pushed = null;
    let written = null;
    for (const st of model.streams) {
      pushed = pushed || find(st.pushes);
      written = written || find(st.writes);
    }
    const proc = model.procSegs.find((p) => p.c === c);
    insp.show(
      `chunk #${c}`,
      [
        ['size', fmtBytes(pushed?.size ?? written?.size)],
        ['pushed (produced)', pushed ? `${fmtMs(rel(pushed.t), 2)}` : '—'],
        ['write() called', written ? `${fmtMs(rel(written.t), 2)}` : '—'],
        ['processing start', proc ? `${fmtMs(rel(proc.t0), 2)}` : '—'],
        ['processing done', proc ? `${fmtMs(rel(proc.t1), 2)}` : '—'],
        ['waited in writable buffer', proc && written ? fmtMs(proc.t0 - written.t) : '—'],
      ],
      L(
        'A chunk is identified by the same Buffer **object** (identity). `pipe()` passes that same object on to `write()`; a Transform creates a new chunk (a new #id).',
        'Chunk ki pehchaan = same Buffer **object** (identity). `pipe()` wahi object aage `write()` karta hai; Transform naya chunk banata hai (naya #id).'
      ),
      'io'
    );
  }

  setParamsUi();
  keyChk.checked = keyOnly;
  // language switch: bring back the previous run (raw result) and step — no new run
  if (restore?.result) showResult(restore.result, restore.step ?? 0);
  return {
    root,
    /** JSON-able state for a language switch (ctx.restore). */
    getState() {
      return { preset: preset.id, params: { ...params }, code: editor.getValue(), bps: [...editor.breakpoints], keyOnly, step: player.index, result: lastResult };
    },
    activate() {
      player.root.dispatchEvent(new MouseEvent('mousedown'));
    },
    getContext() {
      const st = currentStep;
      const lines = [
        'Tab: Streams & backpressure',
        `Preset: ${T(preset.title)}`,
        `Params: highWaterMark=${params.hwm} B, chunkSize=${params.chunkSize} B, chunks=${params.chunks}, consumer delay=${params.delay} ms`,
        '--- main.js ---',
        editor.getValue(),
        '---',
      ];
      if (model) {
        lines.push(`Summary: ${model.summary.map((s) => `${s.name}(${s.kind}) peakWritable=${s.peakWl}B peakReadable=${s.peakRl}B write→false=${s.nFalse}/${s.nWrite} drain=${s.nDrain} pauses=${s.nPause}`).join(' | ')}`);
        lines.push(`arrayBuffers growth: ${fmtBytes(model.peakAb - model.baseAb)}`);
      }
      if (st) {
        lines.push(`Current step ${player.index + 1}/${player.length}: ${T(st.title)}${st.line ? ` (main.js:${st.line})` : ''}`);
        lines.push(`Explanation: ${T(st.text)}`);
        lines.push(`Buffers now: ${st.snap.streams.map((x) => `${model.streams.find((s) => s.id === x.id)?.name || x.id}: readable=${x.rl ?? 0}B writable=${x.wl ?? 0}B flowing=${x.flowing}`).join('; ')}`);
      }
      if (lastResult?.events?.some((e) => e.e === 'err')) lines.push(`Error: ${lastResult.events.find((e) => e.e === 'err').msg}`);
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
