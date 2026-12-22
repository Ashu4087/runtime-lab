// Modules tab — a mini CommonJS project executed in real Node, with Module._load / _resolveFilename /
// _compile instrumented (server/node-lab/experiments/modules-trace.cjs). Replay: require chain, cache, graph.
import { h, s, panel, chip, renderKeyed, explainBox, consoleView, button, store, rich } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import { fmtMs, runController, statusLine, problemBox, presetSelect, inferredBadge, inspector } from './common.js';
import { buildModuleModel } from './smw-model.js';
import { MODULE_PRESETS } from './smw-presets.js';

const MAX_FILES = 5;
const NAME_RE = /^[a-z0-9_][\w-]{0,30}\.(js|json)$/i;

export const MODULES_THEORY = `
<h4>CommonJS: <code>require()</code> ke andar kya hota hai</h4>
<pre>
require('./a')  ─▶  Module._load(request, parent)
                     1. RESOLVE   './a' ─▶ /abs/path/a.js     (Module._resolveFilename)
                     2. CACHE?    Module._cache[filename] hai? ─▶ haan: seedha module.exports return  ♻
                     3. CREATE    new Module() ─▶ cache mein PEHLE hi daal do (loaded = false)
                     4. LOAD      .js  ─▶ wrapper function bana ke EXECUTE (synchronously!)
                                  .json ─▶ JSON.parse     .node ─▶ native addon
                     5. loaded = true, return module.exports
</pre>
<h4>Module wrapper</h4>
<p>Tumhari file ka code Node ek function mein lapet ke chalata hai (Node ab ise <code>vm.compileFunction</code> se karta hai, par <code>require('module').wrapper</code> mein ye text abhi bhi hai):</p>
<pre>(function (exports, require, module, __filename, __dirname) {
  // tumhara code — isliye variables "module-scoped" hain, global nahi
});</pre>
<p><code>exports</code> shuru mein <code>module.exports</code> ka hi <b>alias</b> hai. <code>require()</code> hamesha <b><code>module.exports</code></b> return karta hai — isliye <code>exports = …</code> (reassign) kaam nahi karta, sirf <code>exports.x = …</code> karta hai.</p>
<h4>Resolution algorithm (short)</h4>
<ul>
<li><b>Core module</b> (<code>fs</code>, <code>node:path</code>) → hamesha built-in, disk nahi dekhta.</li>
<li><b>Relative/absolute</b> (<code>./x</code>, <code>../x</code>, <code>/x</code>) → exact file, phir <code>.js</code>, <code>.json</code>, <code>.node</code>, phir folder ho to <code>package.json "main"</code> / <code>index.js</code>.</li>
<li><b>Bare name</b> (<code>lodash</code>) → <code>./node_modules/lodash</code>, phir <code>../node_modules/lodash</code>, … root tak (har parent folder).</li>
</ul>
<h4>Cache & cycles</h4>
<ul>
<li>Har file <b>ek hi baar</b> execute hoti hai; baad ke <code>require</code> cache se same object dete hain (singleton). Key = resolved absolute filename (<code>require.cache</code>).</li>
<li><b>Circular</b>: A → B → A. Jab B, A ko maangta hai, A cache mein hai par <code>loaded: false</code> → B ko A ka <b>adha-bana</b> <code>module.exports</code> milta hai (jitna us waqt tak set hua). Agar A baad mein <code>module.exports = naya object</code> kare, B ke paas purana hi reh jaata hai (bug!). Fix: properties add karo (<code>exports.x =</code>), ya require ko function ke andar (lazy) le jao.</li>
<li>Load ke beech error throw hua → Node us module ko cache se <b>hata deta hai</b>.</li>
</ul>
<h4>ES Modules (import/export) — alag model</h4>
<table><tr><th></th><th>CommonJS</th><th>ESM</th></tr>
<tr><td>Loading</td><td>synchronous, code chalte-chalte (runtime)</td><td>3 phases: <b>parse/fetch</b> (poora graph) → <b>link</b> (imports ↔ exports bind) → <b>evaluate</b> (post-order)</td></tr>
<tr><td>Exports</td><td><b>value copy</b> / object reference — jo <code>module.exports</code> tha</td><td><b>live bindings</b> — exporter variable badle to importer ko naya value dikhe</td></tr>
<tr><td>Cycles</td><td>adha-bana exports object</td><td>bindings already linked; access before init → <code>ReferenceError</code> (TDZ)</td></tr>
<tr><td>Top-level await</td><td>❌</td><td>✅ (graph ka evaluate async ho jaata hai)</td></tr>
<tr><td><code>this</code> / wrapper vars</td><td><code>module.exports</code>, <code>__dirname</code> available</td><td><code>undefined</code>; <code>import.meta.url</code> / <code>import.meta.dirname</code> (v20.11+)</td></tr></table>
<p><b>Ye lab ESM trace kyun nahi karta?</b> ESM loader customization ke liye <code>module.register()</code> hooks (<code>resolve</code>/<code>load</code>) v20.6 aur v18.19 mein aaye, aur Node 20+ mein ye hooks <b>alag loader thread</b> pe chalte hain. Inme <b>evaluate</b> phase ka koi hook nahi hai — "kaunsi file kab execute hui, partial state kya thi" wo dekh hi nahi sakte; aur Node 18.0–18.18 pe ye API hai hi nahi. Isliye truthful trace sirf CommonJS ka (jahan <code>Module._load</code> ek normal JS function hai). Isliye yahan saari files <b>CommonJS</b> hain (lab project ke root pe <code>"type": "commonjs"</code>).</p>
<h4>Ye lab kya record karta hai</h4>
<p>Preload script asli <code>Module._load</code>, <code>Module._resolveFilename</code>, <code>Module.prototype._compile</code> aur <code>.json</code> loader ko wrap karta hai — arguments, return value, <code>module.loaded</code> aur us moment ke <code>module.exports</code> keys ka snapshot. "Resolve skip hua (relativeResolveCache)" jaisi baatein resolve event ke <b>na hone</b> se inferred hain.</p>`;

export function createModulesTab() {
  const saved = store.get('nx-smw-modules', null);
  let preset = MODULE_PRESETS.find((p) => p.id === saved?.preset) || MODULE_PRESETS[0];
  let files = saved?.files && saved.files['index.js'] != null ? { ...saved.files } : { ...preset.files };
  let active = 'index.js';
  let model = null;
  let lastResult = null;
  let currentStep = null;
  const editors = new Map();
  const rc = runController();
  const status = statusLine();
  const explain = explainBox('Preset choose karo ya files edit karo, phir **▶ Run**. Har `require()` — resolve, cache check, wrapper execute, exports return — step-by-step dikhega.');
  const con = consoleView({ maxHeight: '170px' });
  const insp = inspector({ empty: 'Graph node / stack frame / cache entry pe click karo.' });
  const problemHost = h('div');
  const player = new Player({ onStep: (st) => draw(st), label: (st) => st.title });
  player.isBreak = (st) => st.file != null && st.line != null && !!editors.get(st.file)?.breakpoints.has(st.line);

  const fileBar = h('div', { class: 'nx-smw-files' });
  const editorHost = h('div', { class: 'nx-smw-editors' });

  function persist() {
    store.set('nx-smw-modules', { preset: preset.id, files: collect() });
  }
  function collect() {
    const out = {};
    for (const [n, ed] of editors) out[n] = ed.getValue();
    return out;
  }
  function makeEditors() {
    editors.clear();
    for (const [n, code] of Object.entries(files)) editors.set(n, new CodeEditor({ value: code, jsx: false, onRun: () => run(), maxHeight: '360px', minHeight: '200px', onChange: () => persist() }));
    if (!editors.has(active)) active = 'index.js';
    renderFiles();
  }
  function renderFiles(execFile) {
    const nameInput = h('input', { type: 'text', placeholder: 'new.js', title: 'naam.js ya naam.json' });
    const add = () => {
      const n = nameInput.value.trim();
      if (!NAME_RE.test(n)) return (nameInput.style.borderColor = 'var(--err)');
      if (editors.has(n) || editors.size >= MAX_FILES) return;
      const ed = new CodeEditor({ value: n.endsWith('.json') ? '{\n  "hello": "world"\n}\n' : `// ${n}\nmodule.exports = {};\n`, jsx: false, onRun: () => run(), maxHeight: '360px', minHeight: '200px', onChange: () => persist() });
      editors.set(n, ed);
      active = n;
      persist();
      renderFiles();
    };
    nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && add());
    fileBar.replaceChildren(
      ...[...editors.keys()].map((n) =>
        h(
          'button',
          { type: 'button', class: `nx-smw-file${n === active ? ' is-active' : ''}${n === execFile ? ' is-exec' : ''}`, onClick: () => switchTo(n), title: n === execFile ? 'abhi ye file execute ho rahi hai' : n },
          h('span', { class: `nx-smw-file__dot k-${n.endsWith('.json') ? 'io' : n.startsWith('node_modules/') ? 'webapi' : 'stack'}` }),
          n,
          n !== 'index.js'
            ? h('span', {
                class: 'nx-smw-file__x',
                title: 'file hatao',
                onClick: (e) => {
                  e.stopPropagation();
                  editors.delete(n);
                  if (active === n) active = 'index.js';
                  persist();
                  renderFiles();
                },
              }, '×')
            : null
        )
      ),
      editors.size < MAX_FILES ? h('span', { class: 'nx-smw-addfile' }, nameInput, button('+ file', add, { small: true })) : h('span', { class: 'nx-smw-hint', style: 'margin-left:8px' }, `max ${MAX_FILES} files`)
    );
    editorHost.replaceChildren(editors.get(active).root);
  }
  function switchTo(n, execFile) {
    if (!editors.has(n)) return;
    if (active !== n || execFile !== undefined) {
      active = n;
      renderFiles(execFile);
    }
  }

  const presetEl = presetSelect(MODULE_PRESETS, preset.id, (id) => {
    preset = MODULE_PRESETS.find((p) => p.id === id) || MODULE_PRESETS[0];
    files = { ...preset.files };
    active = 'index.js';
    makeEditors();
    persist();
    run();
  });
  const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: 'Ctrl+Enter' });
  const resetBtn = button('↺ Reset preset', () => {
    files = { ...preset.files };
    makeEditors();
    persist();
  }, { small: true, variant: 'ghost' });

  /* ---------- right side */
  const graphHost = h('div', { class: 'nx-smw-graph' });
  const stackEl = h('div', { class: 'nx-smw-stack' });
  const cacheEl = h('div', { class: 'lane nx-smw-cache', 'data-empty': 'require.cache khaali' });
  const expEl = h('div');
  const wrapEl = h('div');
  const graphPanel = panel({ title: 'Module graph', kind: 'io', help: 'Nodes = files, arrows = `require()` calls. **Solid** = pehli baar load (execute), **dashed hara** = cache hit, **laal dotted** = circular (partial exports), **grey** = core module. Neela glow = abhi execute ho rahi file.' });
  graphPanel.body.append(graphHost);
  const stackPanel = panel({ title: 'require() chain (call stack)', kind: 'stack', help: '`require` synchronous hai: har nested require pe parent file wahi ruki rehti hai. Upar = abhi chal raha.' });
  stackPanel.body.append(stackEl);
  const cachePanel = panel({ title: 'require.cache (Module._cache)', kind: 'heap', help: 'Module execute hone se **pehle** hi cache mein aa jaata hai (`loaded: false`). Isi se cycles infinite loop nahi bante.' });
  cachePanel.body.append(cacheEl);
  const expPanel = panel({ title: 'module.exports at this step', kind: 'micro' });
  expPanel.body.append(expEl);
  const wrapPanel = panel({ title: 'Module wrapper', kind: 'webapi', help: 'Node har CommonJS file ko is function mein lapet ke chalata hai. Text = `require("module").wrapper` (asli Node se).' });
  wrapPanel.body.append(wrapEl);
  const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
  inspPanel.body.append(insp.root);
  const conPanel = panel({ title: 'Console', kind: 'stack' });
  conPanel.body.append(con.root);

  const root = h(
    'div',
    { class: 'nx-stack' },
    h('details', { class: 'theory nx-smw-theory' }, h('summary', null, '📘 Samjho — CommonJS require(), cache, cycles & ESM'), h('div', { class: 'theory__body', html: MODULES_THEORY })),
    h(
      'div',
      { class: 'lab' },
      h('div', { class: 'nx-stack' }, h('div', { class: 'nx-toolbar' }, presetEl, runBtn, resetBtn), status.root, h('div', null, fileBar, editorHost), problemHost, player.root, explain.root, conPanel.root),
      h('div', { class: 'nx-stack' }, graphPanel.root, h('div', { class: 'nx-grid2' }, stackPanel.root, cachePanel.root), h('div', { class: 'nx-grid2' }, expPanel.root, wrapPanel.root), inspPanel.root)
    )
  );

  /* ---------- run */
  async function run() {
    persist();
    for (const ed of editors.values()) ed.clearMarks();
    problemHost.replaceChildren();
    runBtn.disabled = true;
    status.running('Real Node mein project chal raha hai (node index.js)…');
    try {
      const r = await rc.call('/api/node/modules/run', { files: collect() });
      if (!r) return;
      lastResult = r;
      const errFile = r.syntaxError?.file || r.events?.find((e) => e.e === 'err')?.frames?.[0]?.f || 'index.js';
      if (editors.has(errFile) && (r.syntaxError || r.events?.some((e) => e.e === 'err'))) switchTo(errFile);
      const pb = problemBox(r, { editor: editors.get(errFile), file: errFile });
      if (pb) problemHost.append(pb);
      model = buildModuleModel(r.events || []);
      con.clear();
      player.load(model.steps);
      if (!model.steps.length) {
        con.render(model.logs);
        explain.set({ title: 'Kuch record nahi hua', text: r.syntaxError ? `${r.syntaxError.file}: syntax error — fix karke phir Run karo.` : 'Program shuru hi nahi hua?', icon: '🤔' });
        drawGraph(null);
      }
      if (r.syntaxError) status.error(`Syntax error in ${r.syntaxError.file}`);
      else status.ok(`Done in **${fmtMs(r.durationMs)}** (Node ${r.node}) · ${model.steps.length} steps · execution order: ${model.order.join(' → ') || '—'}`);
    } catch (err) {
      status.error(`Run failed: ${err.message}`);
    } finally {
      runBtn.disabled = false;
    }
  }

  /* ---------- draw */
  function draw(st) {
    currentStep = st;
    if (st.file && editors.has(st.file)) switchTo(st.file, st.snap.executing);
    else renderFiles(st.snap.executing);
    for (const ed of editors.values()) ed.setActiveLine(null);
    if (st.file && editors.has(st.file)) editors.get(st.file).setActiveLine(st.line ?? null);
    explain.set({ title: st.title, text: st.text, icon: st.icon, kind: st.kind });
    con.render(model.logs.slice(0, st.snap.logCount));
    drawGraph(st);
    drawStack(st);
    drawCache(st);
    drawExports(st);
    drawWrapper(st);
  }

  function drawStack(st) {
    const frames = st.snap.stack.map((f, i, arr) => {
      const top = i === arr.length - 1;
      const kind = f.phase === 'exec' ? 'stack' : 'webapi';
      return h(
        'div',
        { class: `nx-smw-frame k-${kind}${top ? ' is-top' : ''}`, 'data-key': `f${f.id}` },
        f.from ? `${f.from}:${f.l ?? '?'}  require('${f.req}')` : `node ${f.req}  (main)`,
        h('small', null, f.to ? `${f.phase === 'exec' ? '▶ executing' : '… resolving'} ${f.to}${top ? '' : '  — ruka hua, andar wala require pending'}` : '… resolving')
      );
    });
    const old = new Set([...stackEl.children].map((c) => c.dataset.key));
    for (const f of frames) if (!old.has(f.dataset.key)) f.classList.add('enter');
    stackEl.replaceChildren(...(frames.length ? frames : [h('div', { class: 'nx-empty' }, 'koi require active nahi')]));
  }

  function drawCache(st) {
    renderKeyed(cacheEl, st.snap.cache, (c) => c.name, (c) =>
      chip(c.name, c.loaded ? 'ok' : 'macro', { sub: c.loaded ? 'loaded: true' : 'loaded: false (loading…)', onClick: () => inspectFile(c.name) })
    );
  }

  function expView(exp, partial) {
    if (!exp) return h('div', { class: 'nx-empty' }, 'Is step pe koi exports snapshot nahi.');
    const body = h('div', { class: `nx-smw-exp${partial ? ' is-partial' : ''}` });
    if (exp.type === 'object' || exp.type === 'function') {
      if (exp.type === 'function') body.append(h('div', null, `ƒ ${exp.fn}`));
      if (!exp.n && exp.type === 'object') body.append(h('div', null, '{ }  ', h('span', { class: 'faint' }, '(empty object)')));
      for (const [k, v] of exp.keys || []) body.append(h('div', null, h('span', { class: 'k' }, k), ': ', v));
      if (exp.n > (exp.keys || []).length) body.append(h('div', { class: 'faint' }, `… +${exp.n - exp.keys.length} more`));
    } else body.append(h('div', null, exp.value));
    return body;
  }

  function drawExports(st) {
    const ex = st.extra || {};
    let exp = ex.exp;
    let of = ex.expOf;
    if (!exp && st.snap.executing) {
      const f = model.files.find((x) => x.name === st.snap.executing);
      of = st.snap.executing;
      exp = null;
      expEl.replaceChildren(h('div', { class: 'nx-note' }, rich(`\`${of}\` abhi execute ho rahi hai — iska \`module.exports\` ban raha hai. Final value file khatam hone pe dikhegi${f?.exp ? '' : ''}.`)));
      return;
    }
    const partial = st.title.startsWith('CIRCULAR');
    expEl.replaceChildren(of ? h('div', { class: 'nx-sub' }, `require() ne return kiya — ${of}`, partial ? inferredBadge('Snapshot exactly us moment ka hai jab cyclic require return hua (asli object ke keys).') : null) : null, expView(exp, partial));
  }

  function drawWrapper(st) {
    const f = st.extra?.wrapFile || st.snap.executing;
    const w = model?.wrapper || ['(function (exports, require, module, __filename, __dirname) { ', '\n});'];
    if (!f || !editors.has(f) || f.endsWith('.json')) {
      wrapEl.replaceChildren(h('pre', { class: 'nx-smw-wrap' }, h('span', { class: 'w-wrap' }, w[0]), h('span', { class: 'w-dim' }, '/* file ka code */'), h('span', { class: 'w-wrap' }, w[1])));
      return;
    }
    const code = editors.get(f).getValue().replace(/\s+$/, '');
    const lines = code.split('\n');
    const shown = lines.slice(0, 7).join('\n') + (lines.length > 7 ? `\n  /* … ${lines.length - 7} more lines */` : '');
    wrapEl.replaceChildren(h('div', { class: 'nx-sub' }, `${f} as Node runs it`), h('pre', { class: 'nx-smw-wrap' }, h('span', { class: 'w-wrap' }, w[0]), shown, h('span', { class: 'w-wrap' }, w[1])));
  }

  /* ---------- graph */
  function layout() {
    const names = new Set([...editors.keys()]);
    for (const f of model?.files || []) names.add(f.name);
    const edges = model?.edges || [];
    // column = nesting depth at which the file was FIRST executed (real require nesting), BFS for the rest
    const depth = new Map();
    for (const f of model?.files || []) if (f.depth != null) depth.set(f.name, f.depth);
    depth.set('index.js', 0);
    const q = [...depth.keys()];
    while (q.length) {
      const n = q.shift();
      for (const e of edges) {
        if (e.from === n && !depth.has(e.to)) {
          depth.set(e.to, depth.get(n) + 1);
          q.push(e.to);
        }
      }
    }
    let maxD = Math.max(0, ...depth.values());
    for (const n of names) if (!depth.has(n)) depth.set(n, ++maxD);
    const cols = new Map();
    const orderIdx = (n) => {
      const f = model?.files.find((x) => x.name === n);
      return f?.firstStep ?? 1e9;
    };
    for (const n of [...names].sort((a, b) => orderIdx(a) - orderIdx(b))) {
      const d = depth.get(n);
      if (!cols.has(d)) cols.set(d, []);
      cols.get(d).push(n);
    }
    return { cols, depth };
  }

  function drawGraph(st) {
    const W = Math.max(380, graphHost.clientWidth || 600);
    const { cols, depth } = layout();
    const nCols = Math.max(1, cols.size);
    const maxRows = Math.max(1, ...[...cols.values()].map((c) => c.length));
    const nodeW = Math.min(150, Math.max(96, (W - 40) / nCols - 36));
    const nodeH = 38;
    const gapY = 22;
    const H = Math.max(120, maxRows * (nodeH + gapY) + 40);
    const colX = (d) => 20 + (d * (W - 40 - nodeW)) / Math.max(1, nCols - 1);
    const pos = new Map();
    for (const [d, list] of cols) {
      const total = list.length * nodeH + (list.length - 1) * gapY;
      list.forEach((n, i) => pos.set(n, { x: nCols === 1 ? (W - nodeW) / 2 : colX(d), y: (H - total) / 2 + i * (nodeH + gapY) }));
    }
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
    svg.append(s('defs', null, s('marker', { id: 'nx-smw-arr', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0,0 L10,5 L0,10 z', class: 'g-arrow' }))));
    const seen = new Map((st?.snap.edges || []).map((e) => [e.key, e]));
    for (const e of model?.edges || []) {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) continue;
      const se = seen.get(e.key);
      const kinds = se ? se.kinds : e.kinds;
      const cls = kinds.includes('error') ? 'e-error' : kinds.includes('partial') ? 'e-partial' : kinds.includes('fresh') ? 'e-fresh' : kinds.includes('core') ? 'e-core' : 'e-cached';
      const same = (depth.get(e.to) ?? 0) === (depth.get(e.from) ?? 0);
      const back = (depth.get(e.to) ?? 0) < (depth.get(e.from) ?? 0);
      let d;
      let lx;
      let ly;
      if (same) {
        const down = b.y > a.y;
        const x1 = a.x + nodeW;
        const y1 = a.y + nodeH / 2 + (down ? 6 : -6);
        const x2 = b.x + nodeW + 2;
        const y2 = b.y + nodeH / 2 + (down ? -6 : 6);
        const bulge = 34;
        d = `M${x1},${y1} C${x1 + bulge},${y1} ${x2 + bulge},${y2} ${x2},${y2}`;
        lx = x1 + bulge * 0.8;
        ly = (y1 + y2) / 2;
      } else if (!back) {
        const x1 = a.x + nodeW;
        const y1 = a.y + nodeH / 2;
        const x2 = b.x - 2;
        const y2 = b.y + nodeH / 2;
        const mx = (x1 + x2) / 2;
        d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
        lx = mx;
        ly = (y1 + y2) / 2 - 4;
      } else {
        const x1 = a.x + nodeW / 2 - 10;
        const y1 = a.y + nodeH;
        const x2 = b.x + nodeW / 2 + 10;
        const y2 = b.y + nodeH;
        const dy = 34 + Math.abs(x1 - x2) * 0.08;
        d = `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 + dy} ${x2},${y2 + 2}`;
        lx = (x1 + x2) / 2;
        ly = Math.max(y1, y2) + dy * 0.75;
      }
      const hot = st && st.edge === e.key;
      const path = s('path', { d, class: `g-edge ${cls}${!st || se ? '' : ' is-hidden'}${hot ? ' is-hot' : ''}`, 'marker-end': 'url(#nx-smw-arr)' });
      path.append(s('title', null, `${e.from} → ${e.to}: ${kinds.join(', ')}${e.lines.length ? ` (line ${e.lines.join(', ')})` : ''}`));
      svg.append(path);
      const cnt = se ? se.count : e.count;
      if ((se || !st) && cnt > 1) svg.append(s('text', { x: lx, y: ly, class: 'g-elabel', 'text-anchor': 'middle' }, `×${cnt}`));
    }
    for (const [n, p] of pos) {
      const f = model?.files.find((x) => x.name === n);
      const statusNow = st ? st.snap.status[n] || 'none' : f ? f.status : 'none';
      const kind = f?.kind || (n.endsWith('.json') ? 'json' : n.startsWith('node_modules/') ? 'pkg' : /\.(js|json)$/.test(n) ? 'user' : 'core');
      const exec = st && st.snap.executing === n;
      const sub = kind === 'pkg' && statusNow === 'loaded' ? 'package (node_modules) ✓' : kind === 'missing' ? 'MODULE_NOT_FOUND' : kind === 'core' ? 'core module' : statusNow === 'loaded' ? (f?.partialSeen ? 'loaded (was partial)' : 'loaded ✓') : statusNow === 'loading' ? (exec ? '▶ executing' : '⏸ waiting on require') : statusNow === 'error' ? 'threw — removed' : 'not loaded';
      const g = s('g', { class: `g-node s-${statusNow} k-${kind}${exec ? ' is-exec' : ''}`, transform: `translate(${p.x},${p.y})` });
      g.append(s('rect', { width: nodeW, height: nodeH, rx: kind === 'core' ? 16 : 7 }));
      const maxCh = Math.max(8, Math.floor((nodeW - 16) / 7.4));
      const base = n.startsWith('node_modules/') ? n.slice('node_modules/'.length) : n;
      const label = base.length > maxCh ? '…' + base.slice(-(maxCh - 1)) : base;
      g.append(s('text', { x: 10, y: 16 }, label));
      g.append(s('text', { x: 10, y: 30, class: 'g-sub' }, sub));
      g.append(s('title', null, n));
      g.addEventListener('click', () => {
        inspectFile(n);
        if (editors.has(n)) switchTo(n);
      });
      svg.append(g);
    }
    graphHost.replaceChildren(svg);
  }

  function inspectFile(n) {
    const f = model?.files.find((x) => x.name === n);
    const incoming = (model?.edges || []).filter((e) => e.to === n);
    const outgoing = (model?.edges || []).filter((e) => e.from === n);
    insp.show(
      n,
      [
        ['kind', f?.kind || '—'],
        ['final status', f?.status || 'not loaded'],
        ['required by', incoming.map((e) => `${e.from}${e.lines.length ? `:${e.lines.join(',')}` : ''} (${e.kinds.join('/')})`).join(', ') || '—'],
        ['requires', outgoing.map((e) => e.to).join(', ') || '—'],
        ['times required', String(f?.timesRequired ?? 0)],
        ['final module.exports', f?.exp ? expView(f.exp) : '—'],
      ],
      f?.partialSeen ? 'Is file ko kisi ne **adha-load** (circular) state mein require kiya tha — us waqt ke exports aur final exports alag ho sakte hain.' : f?.replaced ? '`module.exports` ko naye object se **replace** kiya gaya tha.' : null,
      f?.kind === 'core' ? 'pending' : 'io'
    );
  }

  makeEditors();
  drawGraph(null);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => drawGraph(currentStep)) : null;
  ro?.observe(graphHost);

  return {
    root,
    activate() {
      player.root.dispatchEvent(new MouseEvent('mousedown'));
      drawGraph(currentStep);
    },
    getContext() {
      const lines = ['Tab: Modules (CommonJS)', `Preset: ${preset.title}`];
      for (const [n, ed] of editors) lines.push(`--- ${n} ---`, ed.getValue());
      lines.push('---');
      if (model) {
        lines.push(`Execution order: ${model.order.join(' → ')}`);
        lines.push(`Edges: ${model.edges.map((e) => `${e.from}→${e.to}[${e.kinds.join('/')}]`).join(', ')}`);
      }
      const st = currentStep;
      if (st) {
        lines.push(`Current step ${player.index + 1}/${player.length}: ${st.title}${st.file ? ` (${st.file}:${st.line ?? '?'})` : ''}`);
        lines.push(`Explanation: ${st.text}`);
        lines.push(`require chain now: ${st.snap.stack.map((f) => `${f.from || 'main'} → require('${f.req}')${f.to ? ` = ${f.to}` : ''}`).join(' | ') || '(none)'}`);
        lines.push(`require.cache now: ${st.snap.cache.map((c) => `${c.name}${c.loaded ? '' : ' (loaded:false)'}`).join(', ')}`);
      }
      return lines.join('\n');
    },
    destroy() {
      player.destroy();
      rc.abort();
      status.destroy();
      ro?.disconnect();
    },
  };
}
