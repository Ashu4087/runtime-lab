// Runtime Lab — Browser JS Runtime › V8 Engine Internals
//
// Pipeline: Source → Scanner tokens → Parser AST → Ignition bytecode → feedback / ICs → TurboFan → deopt.
// Tabs:
//   • Parse            — acorn tokens + AST (hover = highlight source range)
//   • Real V8          — REAL output from the local Node (server/routes/v8-lab.js): bytecode, opt/deopt trace, %natives
//   • Explained model  — simplified step-able simulation (Maps, ICs, tiers, deopts) driven by ./v8/model.js
// Language: UI text uses L() at render time, module constants use bi(); model step texts are bi() values
// resolved with tr() (= shared T(); `T` here is the model's threshold table). getState()/ctx.restore keep
// code, preset, tabs, options, step and the cached REAL results across an EN ⇄ HI switch.
import { h, mount, page, panel, chip, badge, tabs, explainBox, consoleView, kvTable, api, loadCss, select, button, helpTip, renderKeyed, toast, store, rich, legend, L, T as tr, bi } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import * as acorn from '../../vendor/acorn.mjs';
import { analyzeSource, lineColOf } from './v8/source.js';
import { simulate, T, IC_KIND, tierLabel, kindExplain } from './v8/model.js';
import { PRESETS } from './v8/presets.js';
import { opcodeInfo, explainOperands } from './v8/opcodes.js';
import { THEORY } from './v8/theory.js';

const TIERS = ['IGNITION', 'SPARKPLUG', 'MAGLEV', 'TURBOFAN'];
const TIER_NAME = { IGNITION: 'Ignition', SPARKPLUG: 'Sparkplug', MAGLEV: 'Maglev', TURBOFAN: 'TurboFan' };
const EK_GRID = [
  ['PACKED_SMI_ELEMENTS', 'PACKED_DOUBLE_ELEMENTS', 'PACKED_ELEMENTS'],
  ['HOLEY_SMI_ELEMENTS', 'HOLEY_DOUBLE_ELEMENTS', 'HOLEY_ELEMENTS'],
];
const FLAG_DEFS = [
  { flag: '--no-concurrent-recompilation', label: 'sync compile', on: true, help: bi('Optimize right away on the main thread (deterministic timeline). The real default is a background thread (concurrent).', 'Optimization main thread pe turant (deterministic timeline). Real default = background thread (concurrent).') },
  { flag: '--trace-deopt-verbose', label: 'deopt positions', on: true, help: bi('`--trace-deopt-verbose`: the source position of every deopt (`;;; deoptimize at <file:line:col>`) + the frame translation dump.', '`--trace-deopt-verbose`: har deopt ka source position (`;;; deoptimize at <file:line:col>`) + frame translation dump.') },
  { flag: '--trace-baseline-batch-compilation', label: 'Sparkplug batches', on: true, help: bi('Sparkplug (baseline) batch compilation trace — only your functions are shown.', 'Sparkplug (baseline) batch compilation trace — sirf tumhare functions dikhaye jaate hain.') },
  { flag: '--maglev', label: '--maglev', on: false, help: bi('Enable the Maglev mid-tier compiler (if this Node build includes it).', 'Maglev mid-tier compiler enable karo (agar is Node build mein compiled ho).') },
  { flag: '--no-sparkplug', label: '--no-sparkplug', on: false, help: bi('Baseline compiler off.', 'Baseline compiler band.') },
  { flag: '--no-use-osr', label: '--no-use-osr', on: false, help: bi('On-stack replacement off (hot top-level loops are no longer optimized in the middle of the loop).', 'On-stack replacement band (hot top-level loops ab beech mein optimize nahi honge).') },
  { flag: '--no-turbofan', label: '--no-turbofan', on: false, help: bi('TurboFan off (only Ignition/Sparkplug/Maglev).', 'TurboFan band (sirf Ignition/Sparkplug/Maglev).') },
];

/** All language variants of a preset's code (preset code may be bi(en, hi)). */
const presetCodes = (pr) => (pr ? (typeof pr.code === 'string' ? [pr.code] : [pr.code.en, pr.code.hi].filter((c) => c != null)) : []);
/** true when `code` is the unmodified preset code in ANY language (then it is reloaded in the current language). */
const isPresetCode = (pr, code) => code != null && presetCodes(pr).includes(code);
/** Character offset of a 1-based line / 0-based column. */
function offsetOf(code, line, column) {
  const lines = code.split('\n');
  let off = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) off += lines[i].length + 1;
  return off + column;
}

export default {
  async mount(el, ctx) {
    await loadCss(new URL('./v8.css', import.meta.url));
    const R = ctx?.restore && ctx.restore.v8 === 1 ? ctx.restore : null; // state from before a language switch

    /* ------------------------------------------------------------ state */
    const st = {
      presetId: R?.presetId ?? store.get('v8:preset', PRESETS[0].id),
      code: null,
      analysis: null,
      model: null,
      modelOpts: { maglev: R ? !!R.maglev : store.get('v8:maglev', true) },
      real: { bytecode: null, trace: null, natives: null, error: null, loading: false, info: R?.real?.info ?? null },
      realFn: R?.realFn ?? null,
      flags: new Set(store.get('v8:flags', FLAG_DEFS.filter((f) => f.on).map((f) => f.flag))),
      selection: null, // {type:'map'|'site'|'fn'|'obj', id}
      showInternal: !!R?.showInternal,
      activeTab: 'model',
      lastRunAt: 0,
    };
    let abort = null;
    let sticky = []; // error lines that must survive editor.clearMarks()
    const addSticky = (line, kind = 'error') => {
      if (!line || sticky.some((m) => m.line === line && m.kind === kind)) return;
      sticky.push({ line, kind });
      editor.mark(line, kind);
    };
    const clearMarks = () => {
      editor.clearMarks();
      for (const m of sticky) editor.mark(m.line, m.kind);
    };
    const cleanups = [];
    const preset0 = PRESETS.find((p) => p.id === st.presetId) || PRESETS[0];
    st.presetId = preset0.id;

    /* ------------------------------------------------------------ page + editor */
    const p = page({
      eyebrow: 'Browser JS Runtime',
      title: 'V8 Engine Internals',
      tagline: L(
        'Source → **tokens** → **AST** → Ignition **bytecode** → **feedback / inline caches** → **TurboFan** → **deopt**. Real tab = the real V8 output of your local Node; Explained tab = a step-by-step **simplified model**.',
        'Source → **tokens** → **AST** → Ignition **bytecode** → **feedback / inline caches** → **TurboFan** → **deopt**. Real tab = tumhare local Node ka asli V8 output; Explained tab = step-by-step **simplified model**.'
      ),
      theory: THEORY,
    });
    el.append(h('div', { class: 'bx-v8' }, p.root));

    // Initial code: restored code, else the user's saved edit, else the preset in the current language.
    // Unmodified preset code (any language) is always (re)loaded in the current language.
    const saved = R ? (R.pristine ? null : R.code) : store.get(`v8:code:${preset0.id}`, null);
    const initialCode = saved != null && !isPresetCode(preset0, saved) ? saved : tr(preset0.code);
    const editor = new CodeEditor({ value: initialCode, jsx: false, onRun: () => run(), maxHeight: '40vh', minHeight: '200px' });
    if (R?.breakpoints?.length) {
      editor.breakpoints = new Set(R.breakpoints);
      editor.setValue(editor.getValue()); // re-renders the gutter (drops breakpoints beyond the last line)
    }
    const explain = explainBox(L('Press **Run** (or Ctrl+Enter). Parse, Real V8 and the Explained model all fill in together.', '**Run** dabao (ya Ctrl+Enter). Parse, Real V8 aur Explained model — teeno ek saath bharenge.'));
    let baseExplain = null;
    // explainBox() maps kind → var(--c-<kind>); ok/warn/err live in --ok/--warn/--err, so set those ourselves.
    const STATUS_VAR = { ok: 'var(--ok)', warn: 'var(--warn)', err: 'var(--err)' };
    const applyExplain = (o) => {
      explain.set({ ...o, title: String(tr(o.title) ?? '').replace(/\*\*|`/g, '') });
      if (STATUS_VAR[o.kind]) explain.root.style.setProperty('--k', STATUS_VAR[o.kind]);
    };
    const setExplain = (o, sticky = true) => {
      applyExplain(o);
      if (sticky) baseExplain = o;
    };
    const restoreExplain = () => baseExplain && applyExplain(baseExplain);

    const presetSel = select(
      PRESETS.map((x) => ({ value: x.id, label: x.title })),
      st.presetId,
      (id) => {
        st.presetId = id;
        store.set('v8:preset', id);
        const pr = PRESETS.find((x) => x.id === id);
        editor.setValue(tr(pr.code));
        editor.clearMarks();
        mount(presetNote, rich(pr.note));
        st.realFn = null;
        run();
      },
      { title: 'Preset programs' }
    );
    presetSel.classList.add('bx-v8-preset');
    const presetNote = h('div', { class: 'small muted bx-v8-note' }, rich(preset0.note));
    const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: 'Parse + model + real V8 (Ctrl+Enter)' });
    const resetBtn = button('↺', () => {
      const pr = PRESETS.find((x) => x.id === st.presetId);
      editor.setValue(tr(pr.code));
      store.del(`v8:code:${pr.id}`);
      run();
    }, { small: true, icon: true, title: L("Restore the preset's original code", 'Preset ka original code wapas lao') });

    const player = new Player({ onStep: (s, i) => drawStep(s, i), label: (s) => String(tr(s.title) ?? '') });
    player.isBreak = (s) => editor.breakpoints.has(s.line);
    // Work-around for shared Player: its scrub 'input' handler calls pause() → _updateUi() which resets
    // scrub.value to the current index *before* reading it, so dragging the timeline never moves.
    // Read the value first (capture phase on the parent runs before the target's own listener).
    const onScrub = (e) => {
      if (e.target !== player.scrub) return;
      const v = Number(e.target.value);
      e.stopImmediatePropagation();
      player.pause();
      player.goto(v);
    };
    player.root.addEventListener('input', onScrub, true);
    const playerWrap = h('div', { class: 'col gap-4' }, h('div', { class: 'tiny faint bx-v8-player-label' }, '🧠 Explained model steps (simplified) — ◀ ▶ / Space / gutter breakpoints'), player.root);

    const focusBar = h('div', { class: 'bx-v8-focus', 'data-empty': L('Hover a token / AST node / bytecode row → its source range shows here', 'Token / AST node / bytecode row pe hover karo → source range yahan dikhega') });


    /* ------------------------------------------------------------ pipeline strip */
    const pipe = h('div', { class: 'bx-v8-pipe', role: 'navigation', 'aria-label': 'V8 pipeline' });
    const STAGES = [
      { id: 'source', label: 'Source', tab: 'parse', help: L('Your JS text (UTF-16).', 'Tumhara JS text (UTF-16).') },
      { id: 'tokens', label: 'Tokens', tab: 'parse', sub: 'tokens', help: 'Scanner: characters → tokens.' },
      { id: 'ast', label: 'AST', tab: 'parse', sub: 'ast', help: 'Parser: tokens → syntax tree (inner functions lazy/pre-parsed).' },
      { id: 'bytecode', label: 'Bytecode', tab: 'real', sub: 'bytecode', help: 'Ignition bytecode (REAL, --print-bytecode).' },
      { id: 'feedback', label: 'Feedback / ICs', tab: 'model', sub: 'ic', help: 'Feedback vector: inline caches + type feedback.' },
      { id: 'opt', label: 'Sparkplug · Maglev · TurboFan', tab: 'real', sub: 'trace', help: 'Tier-up events (REAL --trace-opt).' },
      { id: 'deopt', label: 'Deopt', tab: 'real', sub: 'trace', help: 'Deoptimizations (REAL --trace-deopt).' },
    ];
    const stageEls = new Map();
    STAGES.forEach((sg, i) => {
      const count = h('span', { class: 'bx-v8-pipe__count' }, '—');
      const b = h('button', { class: `bx-v8-pipe__stage bx-v8-pipe__stage--${sg.id}`, type: 'button', title: sg.help, onClick: () => openStage(sg) }, h('span', { class: 'bx-v8-pipe__label' }, sg.label), count);
      stageEls.set(sg.id, { b, count });
      if (i) pipe.append(h('span', { class: 'bx-v8-pipe__arrow', 'aria-hidden': 'true' }, '→'));
      pipe.append(b);
    });
    function setStage(id, text, kind) {
      const s = stageEls.get(id);
      if (!s) return;
      s.count.textContent = text;
      s.b.dataset.kind = kind || '';
    }

    /* ------------------------------------------------------------ PARSE tab */
    const tokPanel = panel({
      title: 'Scanner → tokens',
      kind: 'stack',
      help: L(
        "From acorn's tokenizer (V8's scanner does the same). Each chip = one token, with its **type** below. Hover → highlights the source range. The scanner skips whitespace & comments.",
        'acorn ke tokenizer se (V8 ka scanner bhi yahi karta hai). Har chip = ek token; neeche uska **type**. Hover → source range highlight. Whitespace & comments scanner skip karta hai.'
      ),
    });
    const astPanel = panel({
      title: 'Parser → AST',
      kind: 'stack',
      help: L(
        'Abstract Syntax Tree (ESTree format, acorn). Hover a node → source range; click → details. V8 only **pre-parses** inner functions at first; the full AST is built on the first call.',
        'Abstract Syntax Tree (ESTree format, acorn). Node pe hover → source range; click → details. V8 inner functions ko pehle sirf **pre-parse** karta hai; poora AST pehli call pe banta hai.'
      ),
    });
    const astDetail = h('div', { class: 'bx-v8-astdetail small' });
    const parseRoot = h('div', { class: 'col gap-12' }, tokPanel.root, astPanel.root);

    /* ------------------------------------------------------------ REAL tab */
    const realHead = h('div', { class: 'bx-v8-realhead' });
    const fnSelWrap = h('span', { class: 'row center gap-4' });
    const flagRow = h('div', { class: 'bx-v8-flags' });
    const realRunBtn = button('⚙ Run on real V8', () => runReal(), { small: true, variant: 'primary', title: L('Run only Real V8 again', 'Sirf Real V8 dobara chalao') });
    const realStatus = h('div', { class: 'bx-v8-realstatus small' });
    const bcBody = h('div', { class: 'col gap-8' });
    const trBody = h('div', { class: 'col gap-8' });
    const ntBody = h('div', { class: 'col gap-8' });
    const rawBody = h('div', { class: 'col gap-8' });
    const realTabs = tabs(
      [
        { id: 'bytecode', label: '① Bytecode', render: () => bcBody },
        { id: 'trace', label: '② Opt / Deopt timeline', render: () => trBody },
        { id: 'natives', label: '③ Shapes & status (%natives)', render: () => ntBody },
        { id: 'raw', label: 'Raw', render: () => rawBody },
      ],
      { initial: R?.realTab || 'bytecode' }
    );
    const realRoot = h(
      'div',
      { class: 'col gap-8' },
      realHead,
      h('div', { class: 'row center gap-8 wrap' }, h('span', { class: 'small muted' }, 'Bytecode of'), fnSelWrap, realRunBtn, h('span', { class: 'grow' })),
      flagRow,
      realStatus,
      realTabs.root
    );

    /* ------------------------------------------------------------ MODEL tab */
    const maglevCb = h('input', { type: 'checkbox', checked: st.modelOpts.maglev });
    maglevCb.addEventListener('change', () => {
      st.modelOpts.maglev = maglevCb.checked;
      store.set('v8:maglev', maglevCb.checked);
      runModel();
    });
    const modelHead = h(
      'div',
      { class: 'row center gap-8 wrap bx-v8-modelhead' },
      badge('SIMPLIFIED MODEL', 'warn'),
      h('label', { class: 'field', title: L("Maglev is ON in Chrome; it is not compiled into this lab's Node 22 build.", 'Chrome mein Maglev ON hai; is lab ke Node 22 build mein compiled nahi.') }, maglevCb, 'Maglev tier (Chrome-like)'),
      h('span', { class: 'tiny faint' }, `thresholds ≈ V8 12 defaults: feedback ${T.FEEDBACK} · Maglev ${T.MAGLEV} · TurboFan ${T.TURBOFAN} calls`),
      helpTip(
        bi(
          'This is a **simplified model**: it counts calls (real V8 counts a budget ≈ bytecode size × invocations) and leaves out the details of OSR / inlining / field representation / slack tracking. Cross-check every concept in the **Real V8** tab (e.g. the deopt reasons should match exactly).',
          'Ye **simplified model** hai: calls ginta hai (V8 asal mein budget ≈ bytecode size × invocations ginta hai), OSR / inlining / field representation / slack tracking details nahi. Har concept ko **Real V8** tab se cross-check karo (e.g. deopt reasons exactly wahi aane chahiye).'
        )
      )
    );
    const mapsPanel = panel({
      title: 'Hidden classes (Maps) — transition tree',
      kind: 'heap',
      help: L(
        'Each box is a **Map** (hidden class). Edge `+x` = a transition (property added). Badges = which variables are on this Map right now. Click → inspector. Dictionary maps (slow) are dashed. Real: `%DebugPrint` / `%HaveSameMap` (Real → Shapes).',
        'Har box ek **Map** (hidden class). Edge `+x` = transition (property add). Badges = kaunse variables abhi is Map pe hain. Click → inspector. Dictionary maps (slow) dashed. Real: `%DebugPrint` / `%HaveSameMap` (Real → Shapes).'
      ),
    });
    const icPanel = panel({
      title: 'Inline caches & type feedback',
      kind: 'ok',
      className: 'bx-v8-icpanel',
      help: L(
        'Every property access / operator has a **feedback slot**. IC: uninitialized → **monomorphic** (1 map) → polymorphic (2–4) → **megamorphic**. Operators: None → SignedSmall → Number → Any. The feedback vector is only created after ~8 calls.',
        'Har property access / operator ek **feedback slot**. IC: uninitialized → **monomorphic** (1 map) → polymorphic (2–4) → **megamorphic**. Operators: None → SignedSmall → Number → Any. Feedback vector ~8 calls ke baad hi banta hai.'
      ),
    });
    const tierPanel = panel({
      title: 'Tiers — Ignition → Sparkplug → Maglev → TurboFan',
      kind: 'stack',
      help: L(
        'Current tier + calls of every function. Progress bar = how far away the next tier is (simplified thresholds). ⚠ = deopts. Real: `--trace-opt` timeline.',
        'Har function ka current tier + calls. Progress bar = agla tier kitna door (simplified thresholds). ⚠ = deopts. Real: `--trace-opt` timeline.'
      ),
    });
    const ekPanel = panel({
      title: 'Elements kinds (arrays)',
      kind: 'heap',
      help: L(
        'The elements kind lattice of arrays: transitions only go → (SMI→DOUBLE→ELEMENTS) and ↓ (PACKED→HOLEY), never back.',
        'Arrays ke elements kind lattice: transitions sirf → (SMI→DOUBLE→ELEMENTS) aur ↓ (PACKED→HOLEY), kabhi wapas nahi.'
      ),
    });
    const inspPanel = panel({ title: 'Inspector', kind: 'heap', help: L('Click any Map / IC / function / object. Default: the focus of the current step.', 'Kisi Map / IC / function / object pe click karo. Default: current step ka focus.') });
    const evPanel = panel({ title: 'Events timeline', kind: 'stack', help: L('Every important event (map, IC, tier-up, deopt). Click → jump to that step.', 'Har important event (map, IC, tier-up, deopt). Click → us step pe jao.') });
    const modelConsole = consoleView({ maxHeight: '160px' });
    const conPanel = panel({ title: 'Console (model)', kind: 'stack' });
    conPanel.body.append(modelConsole.root);
    const modelMsg = h('div', { class: 'bx-v8-modelmsg' });
    const modelRoot = h('div', { class: 'col gap-12' }, modelHead, modelMsg, tierPanel.root, icPanel.root, mapsPanel.root, ekPanel.root, evPanel.root, conPanel.root);
    inspPanel.root.classList.add('bx-v8-insp');

    const mainTabs = tabs(
      [
        { id: 'parse', label: '🔍 Parse (tokens + AST)', render: () => parseRoot },
        { id: 'real', label: '⚙️ Real V8 (local Node)', render: () => realRoot },
        { id: 'model', label: '🧠 Explained model', render: () => modelRoot },
      ],
      {
        initial: R?.tab || 'model',
        onChange: (id) => {
          st.activeTab = id;
          inspPanel.root.classList.toggle('hidden', id !== 'model');
          playerWrap.classList.toggle('bx-v8-dim', id !== 'model');
          if (id === 'model' && player.step) drawStep(player.step, player.index);
          else editor.setActiveLine(null);
        },
      }
    );
    const left = h(
      'div',
      { class: 'col bx-v8-left' },
      h('div', { class: 'row center gap-8 wrap' }, presetSel, runBtn, resetBtn),
      presetNote,
      editor.root,
      playerWrap,
      explain.root,
      inspPanel.root
    );
    const right = h('div', { class: 'col gap-8 bx-v8-right' }, pipe, focusBar, mainTabs.root);
    p.body.append(h('div', { class: 'lab' }, left, right));

    function openStage(sg) {
      mainTabs.open(sg.tab);
      if (sg.tab === 'real' && sg.sub) realTabs.open(sg.sub);
      if (sg.sub === 'ast') astPanel.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      if (sg.sub === 'ic') icPanel.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    /* ------------------------------------------------------------ source focus helpers */
    function focusRange(start, end, label) {
      const code = st.code ?? editor.getValue();
      if (start == null || start < 0 || start > code.length) return;
      end = Math.max(start, Math.min(end ?? start + 1, code.length));
      const a = lineColOf(code, start);
      const b = lineColOf(code, end);
      clearMarks();
      for (let ln = a.line; ln <= Math.min(b.line, a.line + 30); ln++) editor.mark(ln, 'range');
      const lines = code.split('\n');
      const lineText = lines[a.line - 1] ?? '';
      const segEnd = a.line === b.line ? b.column : lineText.length;
      mount(
        focusBar,
        h('span', { class: 'bx-v8-focus__where' }, `${label ? label + ' · ' : ''}L${a.line}:${a.column + 1}${b.line !== a.line ? `–L${b.line}` : ''}`),
        h('code', { class: 'bx-v8-focus__code' }, lineText.slice(Math.max(0, a.column - 40), a.column), h('mark', null, lineText.slice(a.column, Math.max(a.column + 1, segEnd)) || ' '), lineText.slice(segEnd, segEnd + 40))
      );
    }
    function focusLine(line, label) {
      const code = st.code ?? editor.getValue();
      const lines = code.split('\n');
      if (!line || line > lines.length) return;
      let off = 0;
      for (let i = 0; i < line - 1; i++) off += lines[i].length + 1;
      const txt = lines[line - 1];
      const ind = txt.length - txt.trimStart().length;
      focusRange(off + ind, off + txt.length, label);
    }

    /* ------------------------------------------------------------ RUN */
    /**
     * @param {{step?:number, selection?:object, cachedReal?:object}} [restore]  used after a language switch:
     *   jump to `step`, keep the inspector selection and reuse the cached REAL results (no new server run).
     */
    async function run(restore = null) {
      const code = editor.getValue();
      st.code = code;
      st.selection = restore?.selection ?? null;
      // unmodified preset code (any language) is not saved, so a reload shows it in the current language
      const pr = PRESETS.find((x) => x.id === st.presetId);
      if (isPresetCode(pr, code)) store.del(`v8:code:${st.presetId}`);
      else store.set(`v8:code:${st.presetId}`, code);
      sticky = [];
      editor.clearMarks();
      mount(focusBar);
      const a = analyzeSource(code, acorn, { tokens: true });
      st.analysis = a;
      setStage('source', `${code.split('\n').length} lines`);
      if (!a.ok) {
        const e = a.error;
        if (e.line) {
          editor.mark(e.line, 'error');
          editor.setActiveLine(e.line, 'error');
        }
        setExplain({
          title: `SyntaxError${e.line ? ` (line ${e.line}:${(e.column ?? 0) + 1})` : ''}`,
          text: L(
            `${e.message}\nThe parser could not match the token sequence here to the grammar. Look at the highlighted line, fix it, then Run.`,
            `${e.message}\nParser ne yahan token sequence ko grammar se match nahi kar paya. Line highlight dekho, fix karo, phir Run.`
          ),
          kind: 'err',
          icon: '⛔',
        });
        renderParseError(e);
        player.load([]);
        mount(modelMsg, h('div', { class: 'error-box small' }, `SyntaxError line ${e.line ?? '?'}: ${e.message}`));
        setStage('tokens', '✗', 'err');
        setStage('ast', '✗', 'err');
        abort?.abort();
        st.real = { ...st.real, bytecode: null, trace: null, natives: null, error: null, loading: false };
        renderReal();
        return;
      }
      renderParse(a);
      runModel(restore?.step ?? 0);
      if (restore?.cachedReal) useCachedReal(restore.cachedReal, code);
      else runReal();
    }

    /** Rebuild the REAL tabs from results cached before a language switch (positions remapped if only comments changed). */
    function useCachedReal(c, code) {
      if (c.code !== code && c.bytecode) {
        // a preset reloaded in the other language: only comment text differs, so line/column are the same
        for (const fn of c.bytecode.parsed?.functions || []) {
          for (const ins of fn.instructions || []) if (ins.line != null && ins.column != null) ins.pos = offsetOf(code, ins.line, ins.column);
        }
      }
      st.real = { ...st.real, bytecode: c.bytecode, trace: c.trace, natives: c.natives, info: c.info ?? st.real.info, error: null, loading: false };
      renderFlags();
      renderFnSelect();
      renderReal();
    }

    function runModel(startAt = 0) {
      const code = st.code ?? editor.getValue();
      let res;
      try {
        res = simulate(code, { maglev: st.modelOpts.maglev });
      } catch (err) {
        console.error(err);
        res = { ok: false, error: { kind: 'internal', message: `Model internal error: ${err.message}` }, steps: [], events: [], console: [] };
      }
      st.model = res;
      icLists.clear();
      mount(modelMsg);
      if (res.error) {
        const e = res.error;
        modelMsg.append(
          h(
            'div',
            { class: `bx-v8-msg k-${e.kind === 'runtime' ? 'err' : 'warn'}` },
            h('b', null, e.kind === 'unsupported' ? '🚧 Model limit: ' : e.kind === 'limit' ? '⏱ ' : e.kind === 'runtime' ? '💥 ' : '⚠ '),
            tr(e.message),
            e.line ? ` (line ${e.line})` : '',
            e.kind === 'unsupported'
              ? h('div', { class: 'tiny muted' }, L('The model is a small teaching interpreter. You can still look at the earlier steps; use the Real V8 tab for the full code.', 'Model ek chhota teaching-interpreter hai. Pichhle steps phir bhi dekh sakte ho; poore code ke liye Real V8 tab.'))
              : null
          )
        );
        if (e.line) addSticky(e.line, e.kind === 'runtime' ? 'error' : 'hint');
      }
      if (res.capped)
        modelMsg.append(
          h(
            'div',
            { class: 'bx-v8-msg k-warn' },
            L(`The trace is very long — only the first ${res.steps.length} steps were recorded (infinite loop / too many events?).`, `Trace bahut lamba hai — pehle ${res.steps.length} steps hi record kiye (infinite loop / bahut events?).`)
          )
        );
      player.load(res.steps, { startAt: Math.max(0, Math.min(startAt, res.steps.length - 1)) });
      if (!res.steps.length) drawEmptyModel();
    }

    /* ------------------------------------------------------------ PARSE rendering */
    function renderParseError(e) {
      mount(tokPanel.body, h('div', { class: 'error-box small' }, `SyntaxError (line ${e.line ?? '?'}): ${e.message}`));
      mount(astPanel.body, h('div', { class: 'faint small' }, L('No AST was built — fix the syntax error first.', 'AST nahi bana — pehle syntax error theek karo.')));
    }

    function tokCat(t) {
      const lbl = t.type.label;
      if (t.type.keyword) return 'kw';
      if (lbl === 'name') return 'name';
      if (lbl === 'num') return 'num';
      if (lbl === 'string' || lbl === 'template' || lbl === '`') return 'str';
      if (lbl === 'eof') return 'eof';
      return 'punc';
    }

    function renderParse(a) {
      const code = st.code;
      const toks = (a.tokens || []).filter((t) => t.type.label !== 'eof');
      setStage('tokens', String(toks.length));
      const LIMIT = 500;
      const wrap = h('div', { class: 'bx-v8-tokens' });
      const counts = {};
      for (const t of toks.slice(0, LIMIT)) {
        const cat = tokCat(t);
        counts[cat] = (counts[cat] || 0) + 1;
        let text = code.slice(t.start, t.end);
        if (a.nativeStarts?.has(t.start)) text = '%' + text.slice(1);
        const typeLbl = t.type.keyword ? 'keyword' : t.type.label === 'name' ? 'identifier' : t.type.label === 'num' ? 'number' : t.type.label === 'string' ? 'string' : t.type.label === 'template' ? 'template' : 'punctuator';
        const el2 = h(
          'button',
          { class: `bx-v8-tok bx-v8-tok--${cat}`, type: 'button', title: `${typeLbl} · L${t.loc.start.line}:${t.loc.start.column + 1}` },
          h('span', { class: 'bx-v8-tok__text' }, text.length > 24 ? text.slice(0, 23) + '…' : text),
          h('span', { class: 'bx-v8-tok__type' }, typeLbl === 'punctuator' ? 'punc' : typeLbl === 'identifier' ? 'name' : typeLbl === 'keyword' ? 'kw' : typeLbl === 'number' ? 'num' : 'str')
        );
        const show = () => focusRange(t.start, t.end, `token: ${typeLbl}`);
        el2.addEventListener('mouseenter', show);
        el2.addEventListener('focus', show);
        el2.addEventListener('click', show);
        wrap.append(el2);
      }
      mount(
        tokPanel.body,
        h('div', { class: 'row wrap gap-8 small muted bx-v8-tokstats' }, `${toks.length} tokens`, ...Object.entries(counts).map(([k, n]) => h('span', { class: `bx-v8-tokkey bx-v8-tok--${k}` }, `${{ kw: 'keyword', name: 'identifier', num: 'number', str: 'string', punc: 'punctuator' }[k] || k}: ${n}`))),
        wrap,
        toks.length > LIMIT ? h('div', { class: 'tiny faint' }, L(`… and ${toks.length - LIMIT} more tokens (showing the first ${LIMIT})`, `… aur ${toks.length - LIMIT} tokens (pehle ${LIMIT} dikhaye)`)) : null
      );
      // AST
      let nodes = 0;
      const MAX_NODES = 1500;
      const build = (node, keyName, depth) => {
        if (nodes++ > MAX_NODES) return null;
        const info = astInfo(node, a);
        const childEntries = [];
        for (const [k, v] of Object.entries(node)) {
          if (['type', 'start', 'end', 'loc', 'range', 'raw', 'sourceType'].includes(k)) continue;
          if (Array.isArray(v) && v.some((x) => x && typeof x.type === 'string')) childEntries.push([k, v.filter(Boolean)]);
          else if (v && typeof v === 'object' && typeof v.type === 'string') childEntries.push([k, [v]]);
        }
        const summary = h(
          'summary',
          { class: 'bx-v8-ast__sum' },
          keyName ? h('span', { class: 'bx-v8-ast__key' }, keyName + ': ') : null,
          h('span', { class: 'bx-v8-ast__type' }, node.type),
          info ? h('span', { class: 'bx-v8-ast__info' }, ' ', info) : null,
          h('span', { class: 'bx-v8-ast__loc' }, ` L${node.loc.start.line}`)
        );
        const show = (e) => {
          e.stopPropagation();
          focusRange(node.start, node.end, node.type);
        };
        summary.addEventListener('mouseenter', show);
        summary.addEventListener('click', (e) => {
          show(e);
          showAstDetail(node, a);
        });
        if (!childEntries.length) return leaf(summary, node, a, show);
        const det = h('details', { class: 'bx-v8-ast__node', open: depth < 2 }, summary);
        for (const [k, arr] of childEntries) {
          arr.forEach((c, i) => {
            const child = build(c, arr.length > 1 ? `${k}[${i}]` : k, depth + 1);
            if (child) det.append(child);
          });
        }
        return det;
      };
      const leaf = (summary, node, a2, show) => {
        const d = h('div', { class: 'bx-v8-ast__leaf' }, ...summary.childNodes);
        d.addEventListener('mouseenter', show);
        d.addEventListener('click', (e) => {
          show(e);
          showAstDetail(node, a2);
        });
        return d;
      };
      const tree = h('div', { class: 'bx-v8-ast' }, build(a.ast, null, 0));
      setStage('ast', `${Math.min(nodes, MAX_NODES)} nodes`);
      mount(astDetail, h('span', { class: 'faint' }, L('Click a node → its fields show here.', 'Kisi node pe click karo → uske fields yahan.')));
      const fnNames = a.functionNames.map((f) => f.name);
      mount(
        astPanel.body,
        h(
          'div',
          { class: 'small muted', style: 'margin-bottom:6px' },
          rich(
            fnNames.length
              ? L(
                  `Functions (SharedFunctionInfo names): ${fnNames.map((n) => `\`${n}\``).join(', ')} — most of them are still **lazy** (pre-parsed).`,
                  `Functions (SharedFunctionInfo names): ${fnNames.map((n) => `\`${n}\``).join(', ')} — inme se zyada-tar abhi **lazy** (pre-parsed) hain.`
                )
              : L('No named functions.', 'Koi named function nahi.')
          )
        ),
        tree,
        nodes > MAX_NODES ? h('div', { class: 'tiny faint' }, L(`The AST is very large — showing the first ${MAX_NODES} nodes.`, `AST bahut bada — pehle ${MAX_NODES} nodes dikhaye.`)) : null,
        astDetail
      );
    }

    function astInfo(n, a) {
      switch (n.type) {
        case 'Identifier':
          return a.nativeStarts?.has(n.start) ? `%${n.name.slice(1)} (V8 native)` : n.name;
        case 'Literal':
          return n.raw ?? String(n.value);
        case 'BinaryExpression':
        case 'LogicalExpression':
        case 'AssignmentExpression':
        case 'UpdateExpression':
        case 'UnaryExpression':
          return n.operator;
        case 'VariableDeclaration':
          return n.kind;
        case 'FunctionDeclaration':
        case 'FunctionExpression':
        case 'ClassDeclaration':
          return n.id ? n.id.name : '(anonymous)';
        case 'MemberExpression':
          return n.computed ? '[…]' : `.${n.property.name}`;
        case 'Property':
          return n.key?.name ?? n.key?.value ?? '';
        case 'CallExpression':
          return n.callee.type === 'Identifier' ? `${a.nativeStarts?.has(n.callee.start) ? '%' + n.callee.name.slice(1) : n.callee.name}()` : n.callee.type === 'MemberExpression' && !n.callee.computed ? `.${n.callee.property.name}()` : '';
        case 'TemplateElement':
          return JSON.stringify(n.value?.cooked ?? '');
        default:
          return '';
      }
    }

    function showAstDetail(n, a) {
      const rows = [
        ['type', n.type],
        ['range', `${n.start} – ${n.end}`],
        ['loc', `L${n.loc.start.line}:${n.loc.start.column + 1} → L${n.loc.end.line}:${n.loc.end.column + 1}`],
      ];
      for (const [k, v] of Object.entries(n)) {
        if (['type', 'start', 'end', 'loc', 'range'].includes(k)) continue;
        if (v == null || typeof v !== 'object') rows.push([k, String(v)]);
        else if (Array.isArray(v)) rows.push([k, `[${v.length}]`]);
        else if (typeof v.type === 'string') rows.push([k, v.type]);
      }
      const isFn = /Function/.test(n.type);
      mount(
        astDetail,
        kvTable(rows),
        isFn
          ? h(
              'div',
              { class: 'tiny muted', style: 'margin-top:4px' },
              rich(
                L(
                  'V8: this function gets a **SharedFunctionInfo**. Inside the top level it is **pre-parsed** first; the bytecode comes on the first call.',
                  'V8: is function ke liye ek **SharedFunctionInfo** banta hai. Top-level ke andar hai toh pehle **pre-parse** hota hai; bytecode pehli call pe.'
                )
              )
            )
          : null
      );
    }

    /* ------------------------------------------------------------ REAL V8 */
    function realFlags() {
      return FLAG_DEFS.filter((f) => st.flags.has(f.flag)).map((f) => f.flag).filter((f) => !st.real.info?.unsupportedFlags?.includes(f));
    }

    function renderFlags() {
      const info = st.real.info;
      mount(
        flagRow,
        h('span', { class: 'tiny faint' }, 'Flags:'),
        ...FLAG_DEFS.map((f) => {
          const unsupported = info?.unsupportedFlags?.includes(f.flag);
          const maglevOff = f.flag === '--maglev' && info && Number(info.maglevBuild) === 0;
          const cb = h('input', { type: 'checkbox', checked: st.flags.has(f.flag) && !unsupported, disabled: unsupported });
          cb.addEventListener('change', () => {
            if (cb.checked) st.flags.add(f.flag);
            else st.flags.delete(f.flag);
            store.set('v8:flags', [...st.flags]);
          });
          return h(
            'label',
            {
              class: `field bx-v8-flag${unsupported ? ' is-off' : ''}`,
              title:
                tr(f.help) +
                (unsupported ? L(' — this Node does not have this flag', ' — is Node mein ye flag nahi hai') : '') +
                (maglevOff ? L(' — ⚠ Maglev is not compiled into this Node build (v8_enable_maglev=0), so the flag has no effect', ' — ⚠ is Node build mein Maglev compiled nahi (v8_enable_maglev=0), flag ka asar nahi hoga') : ''),
            },
            cb,
            h('code', null, f.label)
          );
        })
      );
    }

    function renderRealHead() {
      const info = st.real.info;
      const r = st.real.bytecode || st.real.trace || st.real.natives;
      const nv = r?.nodeVersion || info?.nodeVersion;
      const v8 = r?.v8Version || info?.v8Version;
      mount(
        realHead,
        nv
          ? h(
              'div',
              { class: 'bx-v8-realbadge' },
              h('span', { class: 'bx-v8-realbadge__dot' }),
              h('b', null, 'REAL output'),
              ` from your local Node ${nv} (V8 ${v8})`,
              info ? h('span', { class: 'tiny faint' }, ` · ${info.platform}/${info.arch} · Maglev in build: ${info.maglevBuild == null ? '?' : Number(info.maglevBuild) ? 'yes' : 'no'} · pointer compression: ${info.pointerCompression == null ? '?' : Number(info.pointerCompression) ? 'yes (31-bit Smi)' : 'no (32-bit Smi)'}`) : null
            )
          : h('div', { class: 'bx-v8-realbadge is-pending' }, L('REAL V8 output — press Run (the code runs in a child `node` process)', 'REAL V8 output — Run dabao (code ek child `node` process mein chalega)'))
      );
    }

    function renderFnSelect() {
      const names = st.analysis?.ok ? st.analysis.functionNames.map((f) => f.name) : [];
      const pr = PRESETS.find((x) => x.id === st.presetId);
      // '' = "(anonymous / top-level)" is a valid choice; only null / unknown names fall back to the preset's function
      if (st.realFn == null || (st.realFn !== '' && !names.includes(st.realFn))) st.realFn = names.includes(pr?.fn) ? pr.fn : names[0] ?? '';
      const opts = names.map((n) => ({ value: n, label: `${n}()` }));
      opts.push({ value: '', label: '(anonymous / top-level)' });
      const sel = select(opts, st.realFn, (v) => {
        st.realFn = v;
        runReal(['bytecode']);
      }, { title: '--print-bytecode-filter' });
      mount(fnSelWrap, sel);
    }

    async function ensureInfo(signal) {
      if (st.real.info) return st.real.info;
      try {
        st.real.info = await api('/api/v8/info', undefined, { signal });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        st.real.info = null;
        throw err;
      }
      renderFlags();
      return st.real.info;
    }

    async function runReal(which = ['bytecode', 'trace', 'natives']) {
      const code = st.code ?? editor.getValue();
      if (!st.analysis?.ok) return;
      renderFnSelect();
      abort?.abort();
      const ac = new AbortController();
      abort = ac;
      st.real.loading = true;
      st.real.error = null;
      mount(realStatus, h('span', { class: 'spinner' }), L(' child `node` process running…', ' child `node` process chal raha hai…'));
      setStage('bytecode', '…');
      setStage('opt', '…');
      setStage('deopt', '…');
      try {
        await ensureInfo(ac.signal);
        const flags = realFlags();
        const jobs = [];
        if (which.includes('bytecode')) jobs.push(api('/api/v8/bytecode', { code, fn: st.realFn ?? '', flags }, { signal: ac.signal }).then((r) => (st.real.bytecode = r)));
        if (which.includes('trace')) jobs.push(api('/api/v8/opt-trace', { code, flags }, { signal: ac.signal }).then((r) => (st.real.trace = r)));
        if (which.includes('natives')) jobs.push(api('/api/v8/natives', { code, flags }, { signal: ac.signal }).then((r) => (st.real.natives = r)));
        await Promise.all(jobs);
        if (ac.signal.aborted) return;
        st.real.loading = false;
        mount(realStatus);
      } catch (err) {
        if (err.name === 'AbortError' || ac.signal.aborted) return;
        st.real.loading = false;
        const msg = String(err.message || err);
        const routeMissing = /No route for|Failed to fetch|NetworkError|Load failed|HTTP 404/i.test(msg);
        st.real.error = routeMissing ? 'route' : msg;
        mount(realStatus);
      }
      renderReal();
    }

    function renderReal() {
      renderRealHead();
      if (st.real.error === 'route') {
        const box = h(
          'div',
          { class: 'bx-v8-msg k-warn' },
          h('b', null, L('⚙ Real V8 route not found. ', '⚙ Real V8 route nahi mila. ')),
          rich(
            L(
              'Restart the server (`node server.js`) so the new route `server/routes/v8-lab.js` gets loaded, then reload the page and press **Run**.',
              'Server restart karo (`node server.js`) taaki naya route `server/routes/v8-lab.js` load ho, phir page reload karke **Run** dabao.'
            )
          )
        );
        for (const b of [bcBody, trBody, ntBody, rawBody]) mount(b, box.cloneNode(true));
        setStage('bytecode', '?', 'warn');
        setStage('opt', '?', 'warn');
        setStage('deopt', '?', 'warn');
        return;
      }
      if (st.real.error) {
        for (const b of [bcBody, trBody, ntBody]) mount(b, h('div', { class: 'bx-v8-msg k-err' }, `Real V8 error: ${st.real.error}`));
        return;
      }
      renderBytecode();
      renderTrace();
      renderNatives();
      renderRaw();
    }

    function runInfoLine(r) {
      if (!r) return null;
      const bits = [];
      if (r.timedOut) bits.push(badge(L('timeout (8 s) — process killed', 'timeout (8 s) — process kill kiya'), 'err'));
      if (r.truncated) bits.push(badge('output capped (512 KB)', 'warn'));
      if (r.runtimeError) bits.push(badge(`runtime error${r.runtimeErrorLine ? ` (line ${r.runtimeErrorLine})` : ''}`, 'err'));
      if (r.skippedFlags?.length) bits.push(badge(`skipped (unsupported): ${r.skippedFlags.join(' ')}`, 'warn'));
      return h('div', { class: 'row wrap gap-4 center tiny faint' }, h('code', { class: 'bx-v8-cmd' }, `node ${(r.flags || []).join(' ')} main.cjs`), `exit ${r.exitCode ?? '—'} · ${r.durationMs ?? '?'} ms`, ...bits);
    }

    function runtimeErrorBox(r) {
      if (!r?.runtimeError) return null;
      if (r.runtimeErrorLine) addSticky(r.runtimeErrorLine, 'error');
      return h('pre', { class: 'bx-v8-pre bx-v8-pre--err' }, String(r.runtimeError).split('\n').slice(0, 6).join('\n'));
    }

    /* --- bytecode */
    let bcRows = [];
    function renderBytecode() {
      const r = st.real.bytecode;
      if (!r) {
        mount(bcBody, h('div', { class: 'faint small' }, L('After Run, the REAL Ignition bytecode appears here.', 'Run ke baad yahan REAL Ignition bytecode aayega.')));
        setStage('bytecode', '—');
        return;
      }
      const fns = r.parsed?.functions || [];
      const fnName = r.parsed?.fn;
      bcRows = [];
      const out = [runInfoLine(r), runtimeErrorBox(r)];
      if (!fns.length) {
        setStage('bytecode', '0', 'warn');
        out.push(
          h(
            'div',
            { class: 'bx-v8-msg k-warn' },
            rich(
              fnName === ''
                ? L('Nothing was printed for top-level/anonymous.', 'Top-level/anonymous ke liye kuch print nahi hua.')
                : L(
                    `**No bytecode was printed** for \`${fnName}\` — so this function was **never called**: V8 only **pre-parsed** it (lazy parsing) and never built its bytecode! (Exception: parenthesized function expressions like \`(function …)\` are compiled eagerly by the **PIFE heuristic**.)`,
                    `\`${fnName}\` ka **koi bytecode print nahi hua** — matlab ye function **kabhi call hi nahi hua**: V8 ne isse sirf **pre-parse** kiya (lazy parsing), bytecode banaya hi nahi! (Exception: \`(function …)\` jaise parenthesized function expressions **PIFE heuristic** se eagerly compile hote hain.)`
                  )
            )
          )
        );
        mount(bcBody, ...out.filter(Boolean));
        return;
      }
      const params = r.parsed.params || [];
      setStage('bytecode', `${fnName || 'top'}: ${fns[0].instructions.length} insn`, 'ok');
      fns.forEach((fn, fi) => {
        const m = fn.meta || {};
        const rows = fn.instructions.map((ins) => {
          const info = opcodeInfo(ins.opcode);
          const tr = h(
            'tr',
            { class: `bx-v8-bc__row bx-v8-fam--${info.family}`, tabindex: '0', dataset: { off: String(ins.offset) } },
            h('td', { class: 'bx-v8-bc__off' }, `@${ins.offset}`),
            h('td', { class: 'bx-v8-bc__pos' }, ins.pos != null ? h('span', { class: `bx-v8-pos bx-v8-pos--${ins.posKind}`, title: `${ins.posKind} position (char offset ${ins.pos})` }, `${ins.posKind === 'statement' ? 'S' : 'E'} ${ins.line ? `L${ins.line}:${ins.column + 1}` : ins.pos}`) : ''),
            h('td', { class: 'bx-v8-bc__bytes' }, ins.bytes),
            h('td', { class: 'bx-v8-bc__op' }, ins.opcode),
            h('td', { class: 'bx-v8-bc__args' }, ins.operandsText)
          );
          const ctxInfo = { constantPool: fn.constantPool, params };
          const show = () => {
            const ops = explainOperands(ins, ctxInfo);
            setExplain(
              {
                title: `${ins.opcode}${ins.operandsText ? ' ' + ins.operandsText : ''}  (@${ins.offset})`,
                text: `${info.text}${ops.length ? '\n' + ops.map((o) => `• \`${o.raw}\` → ${o.text}`).join('\n') : ''}${ins.pos != null ? `\nSource position: ${ins.posKind} @ char ${ins.pos}${ins.line ? ` (line ${ins.line})` : ''} — ${L('click → highlight.', 'click karo → highlight.')}` : ''}`,
                kind: info.family === 'prop' ? 'heap' : info.family === 'jump' ? 'macro' : info.family === 'call' ? 'webapi' : 'stack',
                icon: '🔧',
              },
              false
            );
            if (ins.jumpTarget != null) highlightBcOffset(fi, ins.jumpTarget, 'target');
          };
          tr.addEventListener('mouseenter', show);
          tr.addEventListener('focus', show);
          tr.addEventListener('mouseleave', () => clearBcHighlight('target'));
          tr.addEventListener('click', () => {
            show();
            selectBcRow(tr);
            if (ins.pos != null && ins.pos <= st.code.length) {
              const end = tokenEndAt(ins.pos);
              focusRange(ins.pos, end, `${ins.opcode} @${ins.offset}`);
            } else mount(focusBar, h('span', { class: 'faint small' }, L(`${ins.opcode}: this instruction has no source position of its own (the previous position covers it).`, `${ins.opcode}: is instruction ka apna source position nahi hai (pichhli position se cover hota hai).`)));
          });
          bcRows.push({ fi, offset: ins.offset, tr });
          return tr;
        });
        const table = h(
          'table',
          { class: 'bx-v8-bc' },
          h('thead', null, h('tr', null, h('th', null, 'offset'), h('th', null, 'source'), h('th', null, 'bytes'), h('th', null, 'opcode'), h('th', null, 'operands'))),
          h('tbody', null, rows)
        );
        table.addEventListener('mouseleave', restoreExplain);
        const pnl = panel({
          title: `Ignition bytecode — ${fn.name || '(anonymous)'}${fns.length > 1 ? ` #${fi + 1}` : ''}`,
          kind: 'stack',
          help: 'REAL `--print-bytecode` output, parsed. Row hover → opcode explanation (left), click → source highlight. `S`/`E` = statement/expression source position. Operands: `a0` = argument, `r0` = register, `[n]` = constant pool / feedback slot / immediate.',
        });
        pnl.body.append(
          h(
            'div',
            { class: 'row wrap gap-8 small muted bx-v8-bcmeta' },
            h('span', null, h('b', null, m.bytecodeLength ?? '?'), ' bytes'),
            h('span', null, 'params: ', h('b', null, m.parameterCount != null ? `${m.parameterCount}` : '?'), m.parameterCount != null ? ` (= <this> + ${m.parameterCount - 1} args${params.length ? `: ${params.join(', ')}` : ''})` : ''),
            h('span', null, 'registers: ', h('b', null, m.registerCount ?? '?')),
            h('span', null, 'frame: ', h('b', null, m.frameSize ?? '?'), ' bytes'),
            fns.length > 1 ? badge(`${fns.length} functions matched filter`, 'warn') : null
          ),
          h('div', { class: 'bx-v8-bcwrap' }, table)
        );
        if (fn.constantPool?.length) {
          pnl.body.append(
            h('details', { class: 'bx-v8-sub', open: fn.constantPool.length <= 16 }, h('summary', null, `Constant pool (${fn.constantPool.length})`), h('table', { class: 'data-table bx-v8-cp' }, h('tbody', null, fn.constantPool.map((c) => h('tr', null, h('td', null, `[${c.index}]`), h('td', null, c.kind), h('td', { class: 'mono' }, c.value))))))
          );
        }
        if (fn.handlers?.length) {
          pnl.body.append(
            h(
              'details',
              { class: 'bx-v8-sub', open: true },
              h('summary', null, `Handler table — try/catch (${fn.handlers.length})`),
              h('div', { class: 'tiny muted' }, L('If an exception happens inside the bytecode range [from, to), execution jumps to the handler offset (catch block). Click → highlights the rows.', 'Bytecode range [from, to) ke andar exception aaye toh handler offset pe jump (catch block). Click → rows highlight.')),
              ...fn.handlers.map((hd) => {
                const b = h('button', { class: 'btn btn--sm', type: 'button' }, `try: @${hd.from}–@${hd.to}  →  catch @${hd.handler}`);
                b.addEventListener('click', () => {
                  clearBcHighlight('range');
                  for (const r2 of bcRows) if (r2.fi === fi && r2.offset >= hd.from && r2.offset < hd.to) r2.tr.classList.add('is-range');
                  highlightBcOffset(fi, hd.handler, 'target');
                });
                return b;
              })
            )
          );
        }
        out.push(pnl.root);
      });
      if (r.parsed.bootstrapCount)
        out.push(
          h(
            'div',
            { class: 'tiny faint' },
            L(`(${r.parsed.bootstrapCount} same-name function(s) from Node's bootstrap/internal code were printed too — hidden.)`, `(${r.parsed.bootstrapCount} same-name function(s) Node ke bootstrap/internal code se bhi print hue the — hide kiye.)`)
          )
        );
      mount(bcBody, ...out.filter(Boolean));
    }

    function tokenEndAt(pos) {
      const t = st.analysis?.tokens?.find((x) => x.start <= pos && x.end > pos) || st.analysis?.tokens?.find((x) => x.start >= pos);
      return t ? Math.max(t.end, pos + 1) : pos + 1;
    }
    function selectBcRow(tr) {
      for (const r of bcRows) r.tr.classList.remove('is-sel');
      tr.classList.add('is-sel');
    }
    function highlightBcOffset(fi, off, cls) {
      clearBcHighlight(cls);
      const row = bcRows.find((r) => r.fi === fi && r.offset === off);
      if (row) row.tr.classList.add(`is-${cls}`);
    }
    function clearBcHighlight(cls) {
      for (const r of bcRows) r.tr.classList.remove(`is-${cls}`);
    }

    /* --- trace timeline */
    const EV_META = {
      mark: ['🎯', 'warn', 'marked for optimization'],
      compile: ['🔧', 'stack', 'compiling'],
      compiled: ['🚀', 'ok', 'compiled'],
      installed: ['✅', 'ok', 'installed'],
      deopt: ['💥', 'err', 'DEOPT'],
      'deopt-mark': ['⚠️', 'err', 'marked for deopt (lazy)'],
      abort: ['⛔', 'warn', 'aborted'],
      disabled: ['🚫', 'warn', 'optimization disabled'],
      'baseline-enqueue': ['⚡', 'stack', 'Sparkplug: enqueued in batch'],
      'baseline-batch': ['⚡', 'ok', 'Sparkplug: batch compiled'],
      other: ['•', 'pending', ''],
    };
    function renderTrace() {
      const r = st.real.trace;
      if (!r) {
        mount(trBody, h('div', { class: 'faint small' }, L('After Run, the `--trace-opt --trace-deopt` timeline appears here.', 'Run ke baad `--trace-opt --trace-deopt` ka timeline yahan.')));
        return;
      }
      const tl = r.parsed?.timeline || [];
      const evs = tl.filter((e) => e.t === 'trace');
      const userEvs = evs.filter((e) => e.user !== false);
      const nOpt = userEvs.filter((e) => e.ev === 'compiled').length;
      const nDeopt = userEvs.filter((e) => e.ev === 'deopt').length;
      setStage('opt', `${nOpt} optimized`, nOpt ? 'ok' : '');
      setStage('deopt', String(nDeopt), nDeopt ? 'err' : 'ok');
      const showInt = h('input', { type: 'checkbox', checked: st.showInternal });
      showInt.addEventListener('change', () => {
        st.showInternal = showInt.checked;
        renderTrace();
      });
      const summary = (r.parsed.summary || []).map((s) =>
        chip(s.fn, s.deopts.length ? 'err' : s.final === 'TURBOFAN' || s.final === 'MAGLEV' ? 'ok' : 'stack', {
          sub: `${s.optimized.length ? `opt: ${s.optimized.join(', ')}` : 'not optimized'}${s.deopts.length ? ` · deopts: ${s.deopts.join(', ')}` : ''}${s.baseline ? ' · Sparkplug ✓' : ''}`,
        })
      );
      const list = h('div', { class: 'bx-v8-tl' });
      let shown = 0;
      for (const e of tl) {
        if (e.t === 'trace' && e.user === false && !st.showInternal) continue;
        if (shown++ > 600) break;
        if (e.t === 'log') list.append(h('div', { class: 'bx-v8-tl__row bx-v8-tl__row--log' }, h('span', { class: 'bx-v8-tl__icon' }, '🖨'), h('span', { class: 'mono' }, e.text)));
        else if (e.t === 'error') list.append(h('div', { class: 'bx-v8-tl__row k-err' }, h('span', { class: 'bx-v8-tl__icon' }, '💥'), h('span', { class: 'mono' }, String(e.text).split('\n')[0])));
        else if (e.t === 'text') list.append(h('div', { class: 'bx-v8-tl__row bx-v8-tl__row--text tiny' }, h('span', { class: 'bx-v8-tl__icon' }, '·'), h('span', { class: 'mono' }, e.text)));
        else {
          const [icon, kind, word] = EV_META[e.ev] || EV_META.other;
          const fnLabel = e.ev === 'baseline-batch' ? (e.functions || []).join(', ') : e.fn === '' ? '(anonymous / top-level)' : e.fn;
          const row = h(
            'div',
            { class: `bx-v8-tl__row k-${kind}${e.user === false ? ' is-internal' : ''}`, tabindex: '0' },
            h('span', { class: 'bx-v8-tl__icon' }, icon),
            h(
              'div',
              { class: 'grow' },
              h('div', null, h('b', null, word || e.ev), ' ', h('code', null, fnLabel || ''), e.target && e.ev !== 'baseline-enqueue' && e.ev !== 'baseline-batch' ? h('span', null, ' → ', badge(e.target, e.target === 'TURBOFAN' ? 'ok' : 'stack')) : null, e.osr ? badge('OSR', 'warn') : null, e.manual ? badge('manual', 'warn') : null, e.user === false ? badge('Node internal', 'pending') : null),
              e.reason ? h('div', { class: 'small' }, 'reason: ', h('b', null, e.reason), ' ', h('span', { class: 'faint' }, reasonHint(e.reason))) : null,
              e.ev === 'deopt' ? h('div', { class: 'tiny faint' }, `kind: ${e.kind}${e.from ? ` · from ${e.from}` : ''}${e.bytecodeOffset != null ? ` · bytecode offset @${e.bytecodeOffset}` : ''}${e.sourceLine ? ` · source line ${e.sourceLine}` : ''}`) : null,
              e.took ? h('div', { class: 'tiny faint' }, `took ${e.took.prepare} + ${e.took.execute} + ${e.took.finalize} ms (prepare/execute/finalize)`) : null,
              e.ev === 'baseline-enqueue' ? h('div', { class: 'tiny faint' }, `estimated size ${e.size} · batch budget ${e.budget}/${e.budgetMax} ${L('(compiles when the batch is full)', '(batch bharne pe compile hota hai)')}`) : null
            )
          );
          row.addEventListener('click', () => {
            if (e.sourceLine) {
              focusLine(e.sourceLine, `deopt: ${e.reason}`);
              editor.mark(e.sourceLine, 'hint');
            }
            if (e.ev === 'deopt' && e.bytecodeOffset != null && e.fn === st.real.bytecode?.parsed?.fn) {
              realTabs.open('bytecode');
              const row2 = bcRows.find((x) => x.offset === e.bytecodeOffset);
              if (row2) {
                selectBcRow(row2.tr);
                row2.tr.scrollIntoView({ block: 'center', behavior: 'smooth' });
                row2.tr.click();
              }
            }
          });
          row.addEventListener('mouseenter', () => setExplain({ title: `${word || e.ev}: ${fnLabel || ''}`, text: traceExplain(e), kind, icon }, false));
          row.addEventListener('mouseleave', restoreExplain);
          list.append(row);
        }
      }
      if (!tl.length) list.append(h('div', { class: 'faint small' }, L('No events (the program is too small / no function got hot).', 'Koi event nahi (program bahut chhota / functions hot nahi hue).')));
      mount(
        trBody,
        ...[
          runInfoLine(r),
          runtimeErrorBox(r),
          summary.length ? h('div', { class: 'bx-v8-summary' }, ...summary) : null,
          h(
            'div',
            { class: 'row wrap gap-8 center tiny faint' },
            legend([['Sparkplug/compile', 'stack'], ['optimized', 'ok'], ['marked', 'warn'], ['deopt', 'err']]),
            h('span', { class: 'grow' }),
            h('label', { class: 'field' }, showInt, L(`Show Node-internal functions (${evs.length - userEvs.length})`, `Node-internal functions (${evs.length - userEvs.length}) dikhao`)),
            r.parsed.bootstrapEvents ? h('span', null, `· ${r.parsed.bootstrapEvents} bootstrap events hidden`) : null
          ),
          list,
          r.parsed.timelineTruncated ? h('div', { class: 'tiny faint' }, L('The timeline was long — showing the first 3000 events.', 'Timeline lamba tha — pehle 3000 events.')) : null,
        ].filter(Boolean)
      );
    }

    function reasonHint(reason) {
      if (/hot and stable/.test(reason)) return L('— ran many times + stable feedback', '— baar-baar chala + feedback stable');
      if (/small function/.test(reason)) return L('— small function, optimized early', '— chhota function, jaldi optimize');
      if (/wrong map/.test(reason)) return L("— the object's shape (Map) differs from the assumption", '— object ka shape (Map) assumption se alag');
      if (/not a Smi/.test(reason)) return L('— expected a Smi (small int)', '— Smi (small int) expect tha');
      if (/Number or Oddball/.test(reason)) return L('— expected a number', '— number expect tha');
      if (/Insufficient type feedback/.test(reason)) return L('— this path never ran before optimization', '— ye path optimize ke waqt chala hi nahi tha');
      if (/manual/.test(reason)) return '— %OptimizeFunctionOnNextCall';
      return '';
    }
    function traceExplain(e) {
      switch (e.ev) {
        case 'mark':
          return L(
            `V8 marked \`${e.fn || 'top-level'}\` for **${e.target}** (${e.reason || ''}). ${e.concurrency === 'Concurrent' ? 'It will compile on a background thread.' : ''}`,
            `V8 ne \`${e.fn || 'top-level'}\` ko **${e.target}** ke liye mark kiya (${e.reason || ''}). ${e.concurrency === 'Concurrent' ? 'Compile background thread pe hoga.' : ''}`
          );
        case 'compile':
          return L(
            `${e.target} compile started${e.osr ? ' — **OSR**: switches to optimized code in the middle of a running loop' : ''}.`,
            `${e.target} compile shuru${e.osr ? ' — **OSR**: chalti hui loop ke beech optimized code pe switch' : ''}.`
          );
        case 'compiled':
          return L(
            `${e.target} code ready. From now on \`${e.fn || 'top-level'}\` runs optimized machine code (as long as the assumptions hold).`,
            `${e.target} code ready. Ab se \`${e.fn || 'top-level'}\` optimized machine code chalayega (jab tak assumptions sahi hain).`
          );
        case 'installed':
          return L('The result of the concurrent compile was installed on the function.', 'Concurrent compile ka result function pe install hua.');
        case 'deopt':
          return L(
            `**Deopt** (${e.kind}): reason **${e.reason}**. Optimized frame → interpreter frame; execution continues at bytecode offset @${e.bytecodeOffset ?? '?'}.${e.sourceLine ? ` Source line ${e.sourceLine} (click → highlight).` : ' (Turn on the `deopt positions` flag to get the source line.)'}`,
            `**Deopt** (${e.kind}): reason **${e.reason}**. Optimized frame → interpreter frame; bytecode offset @${e.bytecodeOffset ?? '?'} se continue.${e.sourceLine ? ` Source line ${e.sourceLine} (click → highlight).` : ' (`deopt positions` flag on karo source line ke liye.)'}`
          );
        case 'baseline-enqueue':
          return L(
            `\`${e.fn}\` was added to the Sparkplug batch (estimated size ${e.size}). When the batch budget of ${e.budgetMax} fills up, all of them compile together — in small programs the batch sometimes never compiles at all!`,
            `Sparkplug batch mein \`${e.fn}\` add hua (estimated size ${e.size}). Batch budget ${e.budgetMax} bharne pe saare ek saath compile hote hain — chhote programs mein kabhi-kabhi batch kabhi compile hi nahi hota!`
          );
        case 'baseline-batch':
          return L(`Sparkplug compiled the batch: ${(e.functions || []).join(', ')}.`, `Sparkplug ne batch compile kiya: ${(e.functions || []).join(', ')}.`);
        default:
          return e.line || '';
      }
    }

    /* --- natives */
    function renderNatives() {
      const r = st.real.natives;
      if (!r) {
        mount(ntBody, h('div', { class: 'faint small' }, L('After Run, the `%GetOptimizationStatus`, `%DebugPrint`, `%HaveSameMap` results appear here.', 'Run ke baad `%GetOptimizationStatus`, `%DebugPrint`, `%HaveSameMap` results yahan.')));
        return;
      }
      const P = r.parsed || {};
      const out = [runInfoLine(r), runtimeErrorBox(r)];
      out.push(
        h(
          'div',
          { class: 'tiny muted' },
          rich(
            L(
              `A probe was auto-added **after** your code (\`--allow-natives-syntax\`): \`%GetOptimizationStatus\` of the top-level functions, \`%DebugPrint\` / \`%HasFastProperties\` / elements kind of the top-level objects, and \`%HaveSameMap\` for every pair.`,
              `Tumhare code ke **baad** ek probe auto-add hua (\`--allow-natives-syntax\`): top-level functions ka \`%GetOptimizationStatus\`, top-level objects ka \`%DebugPrint\` / \`%HasFastProperties\` / elements kind, aur har pair ka \`%HaveSameMap\`.`
            ) + (P.calibration ? ` Status bits: ${P.calibration.layoutVerified ? L('✓ layout verified on this V8', '✓ layout is V8 pe verify hua') : '⚠ ' + tr(P.calibration.note)}.` : '')
          )
        )
      );
      // functions
      const fp = panel({
        title: '%GetOptimizationStatus (end of program)',
        kind: 'stack',
        help: L('Bit flags (src/runtime/runtime-test.cc). Hover a chip → its meaning. This is the status after the program finished.', 'Bit flags (src/runtime/runtime-test.cc). Hover chip → meaning. Program khatam hone ke baad ka status hai.'),
      });
      if (P.functions?.length) {
        for (const f of P.functions) {
          fp.body.append(
            h(
              'div',
              { class: 'bx-v8-status' },
              h('div', { class: 'row center gap-8 wrap' }, h('code', null, `${f.name}`), h('span', { class: 'mono small' }, `= ${f.status}`), h('span', { class: 'mono tiny faint' }, `0b${(f.status >>> 0).toString(2)}`), badge(tierText(f.decoded.tier), /TurboFan|Maglev/.test(f.decoded.tier) ? 'ok' : /lazy/.test(f.decoded.tier) ? 'pending' : 'stack')),
              h('div', { class: 'row wrap gap-4' }, ...f.decoded.bits.map((b) => h('span', { class: 'bx-v8-bit', title: tr(b.info) || null }, `bit ${b.bit}: ${b.name}`)))
            )
          );
        }
      } else fp.body.append(h('div', { class: 'faint small' }, L('No top-level function found.', 'Koi top-level function nahi mila.')));
      out.push(fp.root);
      // objects + map groups
      const op = panel({
        title: 'Objects → real Maps (%DebugPrint)',
        kind: 'heap',
        help: L('Same Map address = same hidden class (within one process). `in-object` vs `properties[i]` = backing store. DictionaryProperties = slow mode.', 'Same Map address = same hidden class (ek hi process mein). `in-object` vs `properties[i]` = backing store. DictionaryProperties = slow mode.'),
      });
      if (P.objects?.length) {
        const groups = P.mapGroups || [];
        if (groups.length) {
          op.body.append(
            h(
              'div',
              { class: 'bx-v8-groups' },
              ...groups.map((g, gi) =>
                h(
                  'div',
                  { class: 'bx-v8-group' },
                  h('div', { class: 'tiny faint' }, `Map ${short(g.mapAddress)} · ${g.mapDesc}`),
                  h('div', { class: 'row wrap gap-4' }, ...g.members.map((m) => chip(m, 'heap', { sub: gi === 0 && g.members.length > 1 ? 'shared' : g.members.length > 1 ? 'shared' : 'alone' })))
                )
              )
            )
          );
        }
        const tbl = h(
          'table',
          { class: 'data-table bx-v8-objs' },
          h('thead', null, h('tr', null, h('th', null, 'name'), h('th', null, 'Map'), h('th', null, 'properties'), h('th', null, 'elements kind'), h('th', null, 'mode'))),
          h(
            'tbody',
            null,
            P.objects.map((o) => {
              const d = o.debug;
              const props = d?.properties?.filter((x) => !x.accessor || o.isArray === false) || [];
              const tr = h(
                'tr',
                { tabindex: '0' },
                h('td', null, h('code', null, o.name)),
                h('td', { class: 'mono tiny' }, d ? short(d.mapAddress) : '—'),
                h('td', { class: 'small' }, d ? props.filter((x) => !(o.isArray && x.name === 'length')).map((x) => `${x.name}${x.location ? ` @${x.location}` : ''}`).join(', ') || '—' : o.isArray ? `(array length ${o.length}, DebugPrint skipped)` : '—'),
                h('td', { class: 'mono tiny' }, o.elementsKind || '—'),
                h('td', null, badge(o.fast ? 'fast' : 'dictionary', o.fast ? 'ok' : 'warn'))
              );
              tr.addEventListener('click', () => showRawDebug(o));
              return tr;
            })
          )
        );
        op.body.append(h('div', { class: 'bx-v8-bcwrap' }, tbl), h('div', { class: 'tiny faint' }, L('Click a row → the full parsed DebugPrint appears below.', 'Row click → poora parsed DebugPrint neeche.')));
        const same = P.sameMap || [];
        if (same.length) {
          op.body.append(
            h(
              'details',
              { class: 'bx-v8-sub', open: same.length <= 10 },
              h('summary', null, `%HaveSameMap pairs (${same.length})`),
              h('div', { class: 'row wrap gap-4' }, ...same.map((s2) => chip(`${s2.a} ~ ${s2.b}`, s2.same ? 'ok' : 'err', { sub: s2.same ? 'same Map ✓' : 'different Map' })))
            )
          );
        }
      } else op.body.append(h('div', { class: 'faint small' }, L('No top-level object variable found (const/let/var = object/array).', 'Koi top-level object variable nahi mila (const/let/var = object/array).')));
      out.push(op.root);
      const dbg = h('div', { class: 'bx-v8-debug' });
      out.push(dbg);
      if (P.userDebugPrints?.length) {
        const up = panel({ title: L(`Your own %DebugPrint calls (${P.userDebugPrints.length})`, `Tumhare apne %DebugPrint (${P.userDebugPrints.length})`), kind: 'heap' });
        for (const d of P.userDebugPrints.slice(0, 20)) up.body.append(h('details', { class: 'bx-v8-sub' }, h('summary', null, `${d.instanceType || d.kind} · map ${short(d.mapAddress)} ${d.elementsKind ? '· ' + d.elementsKind : ''}`), h('pre', { class: 'bx-v8-pre' }, d.raw)));
        out.push(up.root);
      }
      if (P.logs?.length) {
        const c = consoleView({ maxHeight: '140px' });
        c.render(P.logs.map((l) => ({ kind: l.level === 'error' ? 'error' : l.level === 'warn' ? 'warn' : 'log', text: l.text })));
        const cp = panel({ title: 'Program output (natives run)', kind: 'stack' });
        cp.body.append(c.root);
        out.push(cp.root);
      }
      mount(ntBody, ...out.filter(Boolean));
      function showRawDebug(o) {
        const d = o.debug;
        if (!d) {
          mount(dbg, h('div', { class: 'faint small' }, L(`${o.name}: no DebugPrint taken (large array).`, `${o.name}: DebugPrint nahi liya (bada array).`)));
          return;
        }
        const m = d.map || {};
        mount(
        dbg,
          panel({ title: `%DebugPrint(${o.name}) — parsed`, kind: 'heap' }).root
        );
        const body = dbg.firstChild.querySelector('.panel__body');
        body.append(
          kvTable([
            ['instance type', d.instanceType || '—'],
            ['map', `${d.mapAddress} <${d.mapDesc}>`],
            ['properties mode', d.fastProperties ? 'FastProperties' : 'DictionaryProperties (slow)'],
            ['instance size', m.instanceSize ?? '—'],
            ['inobject properties', m.inobjectProperties ?? '—'],
            ['unused property fields', m.unusedPropertyFields ?? '—'],
            ['elements kind', d.elementsKind || '—'],
            ['back pointer', m.backPointer ? `${m.backPointer.address} <${m.backPointer.desc}>` : '— (root map)'],
            ['map flags', (m.flags || []).join(', ') || '—'],
            ['transitions', (m.transitions || []).map((t) => `${t.name} → ${t.to}`).join('; ') || '—'],
          ]),
          d.properties?.length ? h('table', { class: 'data-table', style: 'margin-top:6px' }, h('thead', null, h('tr', null, h('th', null, 'property'), h('th', null, 'value'), h('th', null, 'details'), h('th', null, 'location'))), h('tbody', null, d.properties.map((x) => h('tr', null, h('td', null, h('code', null, x.name)), h('td', { class: 'mono tiny' }, x.value), h('td', { class: 'tiny' }, x.details), h('td', { class: 'tiny' }, x.location))))) : null,
          h('details', { class: 'bx-v8-sub' }, h('summary', null, 'raw DebugPrint'), h('pre', { class: 'bx-v8-pre' }, d.raw))
        );
        dbg.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    /** decodeOptStatus().tier is an English label from the server; one of them has a Hinglish wording. */
    function tierText(t) {
      return /^no active tier bit/.test(t) ? L(t, 'no active tier bit (e.g. deopt ke turant baad)') : t;
    }

    function short(addr) {
      if (!addr) return '—';
      return addr.length > 10 ? `0x…${addr.slice(-6)}` : addr;
    }

    /* --- raw */
    function renderRaw() {
      const sec = (title, r) =>
        r
          ? h(
              'details',
              { class: 'bx-v8-sub', open: false },
              h('summary', null, `${title} — exit ${r.exitCode ?? '—'}${r.timedOut ? ' · TIMEOUT' : ''}${r.truncated ? ' · capped' : ''}`),
              runInfoLine(r),
              h('div', { class: 'tiny faint' }, L('stdout (lab markers removed):', 'stdout (lab markers hata ke):')),
              h('pre', { class: 'bx-v8-pre' }, (r.raw || '').slice(0, 200000) || '(empty)'),
              r.stderr ? [h('div', { class: 'tiny faint' }, 'stderr:'), h('pre', { class: 'bx-v8-pre bx-v8-pre--err' }, r.stderr.slice(0, 50000))] : null
            )
          : null;
      mount(
        rawBody,
        h(
          'div',
          { class: 'tiny muted' },
          rich(
            L(
              'If parsing fails or something looks odd — here is the **completely raw** V8 output. The temp folder path is replaced with `{lab}`.',
              'Parsing fail ho ya kuch ajeeb lage — yahan **bilkul raw** V8 output hai. Temp folder path `{lab}` se replace kiya gaya hai.'
            )
          )
        ),
        ...[sec('--print-bytecode', st.real.bytecode), sec('--trace-opt --trace-deopt', st.real.trace), sec('--allow-natives-syntax probe', st.real.natives)].filter(Boolean)
      );
    }

    /* ------------------------------------------------------------ MODEL rendering */
    function drawEmptyModel() {
      for (const pnl of [mapsPanel, icPanel, tierPanel, ekPanel, inspPanel, evPanel]) mount(pnl.body, h('div', { class: 'faint small' }, '—'));
      modelConsole.clear();
    }

    function drawStep(s, i) {
      if (!s) return;
      setExplain({ title: s.title, text: s.text, kind: s.kind, icon: s.icon }); // bi() values, resolved in applyExplain / rich()
      if (st.activeTab === 'model') {
        clearMarks();
        editor.setActiveLine(s.line);
        const site = s.focus?.site && findSite(s, s.focus.site);
        if (site && site.line !== s.line) editor.mark(site.line, 'hint');
      }
      const sitesN = s.functions.reduce((n, f) => n + f.sites.filter((x) => x.kind !== 'call').length, 0);
      setStage('feedback', `${sitesN} sites`, sitesN ? 'ok' : '');
      drawTiers(s);
      drawMaps(s);
      drawEK(s);
      drawICs(s);
      drawInspector(s);
      drawEvents(s, i);
      const lines = st.model.console.slice(0, s.consoleCount).map((c) => ({ kind: c.kind, text: c.text, tag: c.line ? `L${c.line}` : null }));
      modelConsole.render(lines);
    }

    function findSite(s, key) {
      for (const f of s.functions) for (const x of f.sites) if (x.key === key) return x;
      return null;
    }
    function mapById(s, id) {
      return s.maps.find((m) => m.id === id);
    }
    function mapName(s, id) {
      const m = mapById(s, id);
      if (!m) return `M${id}`;
      if (m.hidden) return m.label;
      if (m.isArray && m.elementsKind) return `M${m.id}·${m.elementsKind.replace('_ELEMENTS', '')}`;
      return `M${m.id}${m.dict ? '·dict' : ''}`;
    }
    function objsOnMap(s, id) {
      return s.objects.filter((o) => o.map === id).map((o) => o.name);
    }
    function select2(sel) {
      st.selection = sel;
      if (player.step) drawStep(player.step, player.index);
    }
    function isSel(type, id) {
      const sel = st.selection;
      return sel && sel.type === type && sel.id === id;
    }

    function drawTiers(s) {
      const fns = s.functions.filter((f) => !f.top);
      if (!fns.length) {
        mount(tierPanel.body, h('div', { class: 'faint small' }, L('No functions.', 'Koi function nahi.')));
        return;
      }
      const rows = fns.map((f) => {
        const cur = f.tier;
        const ladder = h(
          'div',
          { class: 'bx-v8-ladder' },
          TIERS.map((t) => {
            const reached = cur === t;
            const disabled = t === 'MAGLEV' && !st.modelOpts.maglev;
            return h('span', { class: `bx-v8-rung${reached ? ' is-on' : ''}${disabled ? ' is-disabled' : ''}${t === 'TURBOFAN' && reached ? ' is-top' : ''}`, title: disabled ? 'Maglev off (option)' : TIER_NAME[t] }, TIER_NAME[t]);
          })
        );
        const since = f.calls - f.tierBase;
        let next = null;
        if (f.compiled && !f.feedback) next = { label: 'feedback vector', at: T.FEEDBACK, val: f.calls };
        else if (f.compiled && cur !== 'TURBOFAN' && !f.neverOpt) {
          const target = st.modelOpts.maglev && cur !== 'MAGLEV' ? ['Maglev', T.MAGLEV] : ['TurboFan', T.TURBOFAN];
          next = { label: target[0], at: target[1], val: since };
        }
        const pct = next ? Math.min(100, Math.round((next.val / next.at) * 100)) : 100;
        const row = h(
          'div',
          { class: `bx-v8-tier${isSel('fn', f.id) || s.focus?.fn === f.id ? ' is-focus' : ''}`, tabindex: '0' },
          h('div', { class: 'row center gap-8' }, h('code', { class: 'bx-v8-tier__name' }, f.name), h('span', { class: 'tiny faint' }, f.compiled ? `${f.calls} call${f.calls === 1 ? '' : 's'}${f.pife ? ' · eager compiled (PIFE)' : ''}` : L('lazy — only pre-parsed', 'lazy — sirf pre-parsed')), f.deopts.length ? badge(`⚠ ${f.deopts.length} deopt`, 'err') : null, h('span', { class: 'grow' }), f.feedback ? badge('feedback ✓', 'ok') : null),
          f.compiled ? ladder : null,
          next ? h('div', { class: 'bx-v8-progress', title: `${next.val}/${next.at} → ${next.label}` }, h('div', { class: 'bx-v8-progress__bar', style: { width: `${pct}%` } }), h('span', { class: 'bx-v8-progress__txt' }, `→ ${next.label}: ${next.val}/${next.at}`)) : null
        );
        row.addEventListener('click', () => select2({ type: 'fn', id: f.id }));
        row.dataset.key = `fn${f.id}`;
        return row;
      });
      mount(tierPanel.body, ...rows);
    }

    function drawMaps(s) {
      const maps = s.maps.filter((m) => !m.hidden && !m.isArray);
      if (!maps.length) {
        mount(mapsPanel.body, h('div', { class: 'faint small' }, L('No object Map has been created yet.', 'Abhi koi object Map nahi bana.')));
        return;
      }
      // flatten tree: roots → children (transitions) → dictionary maps attached to their source
      const byParent = new Map();
      const dictBySrc = new Map();
      for (const m of maps) {
        if (m.dict) {
          const k = m.normalizedFrom;
          if (!dictBySrc.has(k)) dictBySrc.set(k, []);
          dictBySrc.get(k).push(m);
          continue;
        }
        const k = m.parent ?? 'root';
        if (!byParent.has(k)) byParent.set(k, []);
        byParent.get(k).push(m);
      }
      const rows = [];
      const visit = (m, depth, edge) => {
        rows.push({ m, depth, edge });
        for (const c of byParent.get(m.id) || []) visit(c, depth + 1, `+${c.via}`);
        for (const d of dictBySrc.get(m.id) || []) rows.push({ m: d, depth: depth + 1, edge: 'delete →' });
      };
      for (const r of byParent.get('root') || []) visit(r, 0, null);
      const container = mapsPanel.body.querySelector('.bx-v8-maps') || h('div', { class: 'bx-v8-maps' });
      renderKeyed(
        container,
        rows,
        (r) => `m${r.m.id}`,
        (r) => {
          const m = r.m;
          const names = objsOnMap(s, m.id);
          const focused = s.focus?.map === m.id || isSel('map', m.id);
          const props = m.dict ? 'dictionary (hash table)' : m.props.length ? `{ ${m.props.map((p) => p.name).join(', ')} }` : '{ }';
          const node = h(
            'div',
            { class: `bx-v8-mrow${m.dict ? ' is-dict' : ''}`, style: { '--depth': r.depth } },
            r.edge ? h('span', { class: `bx-v8-medge${m.dict ? ' is-dict' : ''}` }, r.edge) : null,
            chip(h('span', null, h('b', null, `M${m.id}`), ' ', props), m.dict ? 'warn' : 'heap', {
              sub: r.depth === 0 && !m.dict ? m.rootLabel : m.dict ? 'slow properties' : `${m.props.length} field${m.props.length === 1 ? '' : 's'}${m.props.some((p) => p.location !== 'in-object') ? ' · backing store' : ''}`,
              active: focused,
              onClick: () => select2({ type: 'map', id: m.id }),
            }),
            names.length ? h('span', { class: 'bx-v8-mobjs' }, ...names.slice(0, 6).map((n) => h('span', { class: 'bx-v8-objtag' }, n)), names.length > 6 ? h('span', { class: 'tiny faint' }, `+${names.length - 6}`) : null) : m.count ? h('span', { class: 'tiny faint' }, `${m.count} obj`) : null
          );
          return node;
        }
      );
      if (!container.isConnected) mount(mapsPanel.body, container);
    }

    function drawEK(s) {
      const arrays = s.objects.filter((o) => o.elementsKind);
      const anyArrayMap = s.maps.some((m) => m.isArray && m.count > 0);
      if (!arrays.length && !anyArrayMap) {
        mount(ekPanel.body, h('div', { class: 'faint small' }, L('No arrays yet.', 'Abhi koi array nahi.')));
        return;
      }
      const grid = h('div', { class: 'bx-v8-ek' });
      EK_GRID.forEach((row, ri) =>
        row.forEach((k, ci) => {
          const here = arrays.filter((a) => a.elementsKind === k);
          const m = s.maps.find((x) => x.isArray && x.elementsKind === k);
          const cell = h(
            'div',
            { class: `bx-v8-ek__cell${here.length ? ' is-used' : ''}${m && s.focus?.map === m.id ? ' is-focus' : ''}`, title: kindExplain(k), style: { gridRow: ri + 1, gridColumn: ci * 2 + 1 } },
            h('div', { class: 'bx-v8-ek__name' }, k.replace('_ELEMENTS', '')),
            h('div', { class: 'row wrap gap-4' }, ...here.map((a) => h('span', { class: 'bx-v8-objtag', title: a.preview }, a.name)), !here.length && m?.count ? h('span', { class: 'tiny faint' }, `${m.count} arr`) : null)
          );
          if (m) cell.addEventListener('click', () => select2({ type: 'map', id: m.id }));
          grid.append(cell);
          if (ci < 2) grid.append(h('div', { class: 'bx-v8-ek__arrow', style: { gridRow: ri + 1, gridColumn: ci * 2 + 2 } }, '→'));
        })
      );
      mount(ekPanel.body, grid, h('div', { class: 'tiny faint', style: 'margin-top:4px' }, L('↓ PACKED → HOLEY is one-way too. Array Maps are shared per elements kind.', '↓ PACKED → HOLEY bhi one-way. Array Maps elements kind ke hisaab se shared hote hain.')));
    }

    const icLists = new Map(); // fn id → persistent list element (so renderKeyed only animates changes)
    function drawICs(s) {
      const groups = s.functions.filter((f) => f.sites.length);
      if (!groups.length) {
        mount(icPanel.body, h('div', { class: 'faint small' }, L('No IC site recorded yet (functions are lazy / no feedback vector).', 'Abhi koi IC site record nahi hui (functions lazy / feedback vector nahi).')));
        return;
      }
      const out = [];
      for (const f of groups) {
        const sites = f.sites.filter((x) => x.kind !== 'call');
        if (!sites.length) continue;
        if (!f.feedback) {
          // nothing recorded yet → one compact line instead of N identical "no feedback" rows
          const det = h(
            'details',
            { class: 'bx-v8-icnofb' },
            h(
              'summary',
              null,
              h('code', null, f.name),
              ' ',
              badge('no feedback vector yet', 'pending'),
              h(
                'span',
                { class: 'tiny faint' },
                L(
                  ` ${sites.length} site(s) ran, but no feedback was recorded (lazy feedback allocation: after ~${T.FEEDBACK} calls / loop iterations)`,
                  ` ${sites.length} site(s) chale, par feedback record nahi hua (lazy feedback allocation: ~${T.FEEDBACK} calls / loop iterations ke baad)`
                )
              )
            ),
            h('div', { class: 'row wrap gap-4', style: 'margin:4px 0 0 18px' }, ...sites.map((x) => h('code', { class: 'tiny', title: `L${x.line}` }, x.label)))
          );
          out.push(det);
          continue;
        }
        out.push(h('div', { class: 'bx-v8-icfn' }, h('code', null, f.name), badge('feedback vector ✓', 'ok')));
        let list = icLists.get(f.id);
        if (!list) icLists.set(f.id, (list = h('div', { class: 'bx-v8-iclist' })));
        renderKeyed(
          list,
          sites,
          (x) => `${x.key}:${x.state || x.hint}:${x.maps.length}`,
          (x) => {
            const isMap = x.state != null;
            const noFb = !x.executed && x.noFeedback > 0;
            const stateLabel = noFb ? 'no feedback' : isMap ? x.state : x.hint;
            const kind = noFb ? 'pending' : isMap ? IC_KIND[x.state] : x.hint === 'SignedSmall' ? 'ok' : x.hint === 'None' ? 'pending' : x.hint === 'Any' ? 'err' : 'warn';
            const focused = s.focus?.site === x.key || isSel('site', x.key);
            const row = h(
              'div',
              { class: `bx-v8-ic${focused ? ' is-focus' : ''}`, tabindex: '0' },
              h('span', { class: 'bx-v8-ic__kind tiny faint' }, isMap ? x.kind : x.kind === 'compare' ? 'compare' : 'binary op'),
              h('code', { class: 'bx-v8-ic__label', title: x.label }, x.label),
              h('span', { class: 'tiny faint' }, `L${x.line}`),
              h('span', { class: 'grow' }),
              isMap && x.maps.length ? h('span', { class: 'bx-v8-ic__maps' }, ...x.maps.slice(0, 5).map((id) => h('span', { class: 'bx-v8-maptag' }, mapName(s, id))), x.maps.length > 5 ? '…' : null) : null,
              chip(stateLabel, kind, { title: noFb ? L(`${x.noFeedback} execution(s) — the feedback vector did not exist yet`, `${x.noFeedback} execution(s) — feedback vector tab tak bana hi nahi tha`) : isMap ? 'IC state' : 'BinaryOperation/Compare feedback' })
            );
            row.addEventListener('click', () => {
              select2({ type: 'site', id: x.key });
              focusLine(x.line, x.label);
            });
            return row;
          }
        );
        out.push(list);
      }
      mount(icPanel.body, ...out, h('div', { class: 'row wrap gap-8 tiny faint', style: 'margin-top:6px' }, legend([['monomorphic / Smi', 'ok'], ['polymorphic / Number', 'warn'], ['megamorphic / Any', 'err'], ['no feedback', 'pending']])));
    }

    function drawInspector(s) {
      const sel = st.selection || (s.focus?.site ? { type: 'site', id: s.focus.site } : s.focus?.map != null ? { type: 'map', id: s.focus.map } : s.focus?.fn != null ? { type: 'fn', id: s.focus.fn } : null);
      const body = [];
      if (st.selection) body.push(h('div', { class: 'row center gap-8 tiny faint' }, 'pinned selection', button('× unpin', () => select2(null), { small: true })));
      if (!sel) body.push(h('div', { class: 'faint small' }, L('Click a Map / IC / function.', 'Map / IC / function pe click karo.')));
      else if (sel.type === 'map') {
        const m = mapById(s, sel.id);
        if (m) {
          const names = objsOnMap(s, m.id);
          body.push(
            h('div', { class: 'bx-v8-insp__title' }, chip(`Map M${m.id}${m.dict ? ' (dictionary)' : ''}`, m.dict ? 'warn' : 'heap')),
            kvTable([
              ['root', m.rootLabel || '—'],
              ['back pointer', m.parent != null ? `M${m.parent}` : m.normalizedFrom != null ? `— (normalized from M${m.normalizedFrom})` : '— (root)'],
              ['transitions', m.transitions.length ? m.transitions.map((t) => `+${t.name} → M${t.to}`).join(', ') : '—'],
              ['in-object slots', String(m.inobject)],
              ['elements kind', m.elementsKind || (m.isArray ? '—' : 'HOLEY_ELEMENTS (plain object default)')],
              ['objects on this Map', `${m.count}${names.length ? ` (${names.join(', ')})` : ''}`],
            ]),
            m.dict
              ? h('div', { class: 'small muted', style: 'margin-top:6px' }, rich(L("Dictionary map: the properties live in the object's **NameDictionary** hash table. The Map no longer describes offsets.", 'Dictionary map: properties object ke **NameDictionary** hash table mein. Map ab offsets describe nahi karta.')))
              : m.props.length
                ? h('table', { class: 'data-table', style: 'margin-top:6px' }, h('thead', null, h('tr', null, h('th', null, 'property'), h('th', null, 'field'), h('th', null, 'location'))), h('tbody', null, m.props.map((pp) => h('tr', null, h('td', null, h('code', null, pp.name)), h('td', null, String(pp.field)), h('td', null, pp.location === 'in-object' ? badge('in-object', 'ok') : badge(pp.location, 'warn'))))))
                : h('div', { class: 'small faint' }, L('No named properties (root map).', 'Koi named property nahi (root map).')),
            h(
              'div',
              { class: 'tiny faint', style: 'margin-top:6px' },
              rich(
                L(
                  "Real cross-check: in Real → Shapes, look at `%DebugPrint`'s `back pointer`, `inobject properties`, `location: in-object / properties[i]`.",
                  'Real cross-check: Real → Shapes tab mein `%DebugPrint` ka `back pointer`, `inobject properties`, `location: in-object / properties[i]`.'
                )
              )
            )
          );
        }
      } else if (sel.type === 'site') {
        const x = findSite(s, sel.id);
        if (x) {
          const isMap = x.state != null;
          body.push(
            h('div', { class: 'bx-v8-insp__title' }, chip(x.label, isMap ? IC_KIND[x.state] : 'stack', { sub: isMap ? `${x.kind} IC` : `${x.kind} feedback` })),
            kvTable([
              ['function / line', `${s.functions.find((f) => f.sites.includes(x))?.name ?? '?'} · L${x.line}`],
              [isMap ? 'IC state' : 'type feedback', isMap ? x.state : x.hint],
              ['executions', `${x.count}${x.noFeedback ? L(` (${x.noFeedback} before the feedback vector — not recorded)`, ` (${x.noFeedback} before feedback vector — record nahi hue)`) : ''}`],
              ...(x.targets ? [['call targets', x.targets.join(', ') || '—']] : []),
              ...(x.oob ? [['out-of-bounds seen', 'yes']] : []),
            ])
          );
          if (isMap && x.maps.length) {
            body.push(h('div', { class: 'small', style: 'margin-top:6px' }, L('Shapes (Maps) seen by this site:', 'Shapes (Maps) jo is site ne dekhe:')));
            body.push(
              h(
                'div',
                { class: 'col gap-4' },
                ...x.maps.map((id) => {
                  const m = mapById(s, id);
                  return chip(mapName(s, id), m?.dict ? 'warn' : 'heap', { sub: m ? (m.hidden ? 'builtin/primitive map' : m.dict ? 'dictionary' : `{ ${m.props.map((pp) => `${pp.name}@${pp.field}`).join(', ')} }${m.elementsKind && m.isArray ? ' ' + m.elementsKind : ''}`) : '', onClick: () => select2({ type: 'map', id }) });
                })
              )
            );
          }
          body.push(
            h(
              'div',
              { class: 'tiny faint', style: 'margin-top:6px' },
              rich(
                isMap
                  ? L(
                      'In the real bytecode this site is a `GetNamedProperty`/`GetKeyedProperty`/`Set…` instruction whose last operand `[n]` = the feedback slot.',
                      'Real bytecode mein ye site ek `GetNamedProperty`/`GetKeyedProperty`/`Set…` instruction hai jiska last operand `[n]` = feedback slot.'
                    )
                  : L("In the real bytecode it looks like `Add r0, [3]` — `[3]` = this operator's feedback slot.", 'Real bytecode mein `Add r0, [3]` jaisa — `[3]` = is operator ka feedback slot.')
              )
            )
          );
        }
      } else if (sel.type === 'fn') {
        const f = s.functions.find((x) => x.id === sel.id);
        if (f) {
          body.push(
            h('div', { class: 'bx-v8-insp__title' }, chip(f.name, 'stack', { sub: tierLabel(f.tier) })),
            kvTable([
              ['calls', String(f.calls)],
              ['tier', tierLabel(f.tier)],
              ['feedback vector', f.feedback ? 'allocated' : `not yet (~${T.FEEDBACK} calls)`],
              ['Sparkplug code', f.baseline ? 'yes' : 'no'],
              ['optimized', f.optimized ? `${TIER_NAME[f.optimized.tier]} at call #${f.optimized.atCall}` : '—'],
              ['deopts', f.deopts.length ? f.deopts.map((d) => `${d.reason} (L${d.line}, call #${d.atCall})`).join('; ') : '—'],
              ['IC / feedback sites', String(f.sites.length)],
            ]),
            h('div', { class: 'tiny faint', style: 'margin-top:6px' }, rich('Real cross-check: Real → Opt/Deopt timeline + `%GetOptimizationStatus` (Shapes tab).'))
          );
        }
      }
      mount(inspPanel.body, ...body);
    }

    function drawEvents(s, i) {
      const evs = st.model.events.slice(0, s.eventsCount);
      const list = h('div', { class: 'bx-v8-events' });
      const recent = evs.slice(-80);
      for (const e of recent) {
        const cur = e.step === i;
        const row = h('button', { class: `bx-v8-ev k-${e.kind}${cur ? ' is-cur' : ''}`, type: 'button', title: `step ${e.step + 1}` }, h('span', { class: 'bx-v8-ev__line tiny faint' }, `L${e.line ?? '?'}`), h('span', { class: 'bx-v8-ev__t' }, rich(e.title)));
        row.addEventListener('click', () => player.goto(e.step));
        list.append(row);
      }
      if (!recent.length) list.append(h('div', { class: 'faint small' }, L('No events yet.', 'Abhi koi event nahi.')));
      mount(evPanel.body, list);
      list.scrollTop = list.scrollHeight;
      const nDe = evs.filter((e) => e.ev === 'deopt').length;
      if (!st.real.trace) {
        setStage('opt', `${evs.filter((e) => e.ev === 'turbofan' || e.ev === 'maglev').length} (model)`);
        setStage('deopt', `${nDe} (model)`, nDe ? 'err' : '');
      }
    }

    /* ------------------------------------------------------------ boot */
    renderFlags();
    renderReal();
    drawEmptyModel();
    if (R) {
      // language switch: same code (or the same preset in the new language) → reuse the cached REAL results
      const prR = PRESETS.find((x) => x.id === st.presetId);
      const c = R.real;
      const codeNow = editor.getValue();
      const reusable = c && (c.code === codeNow || (R.pristine && isPresetCode(prR, c.code) && isPresetCode(prR, codeNow)));
      run({ step: R.step ?? 0, selection: R.selection ?? null, cachedReal: reusable ? c : null });
    } else run();

    return {
      unmount() {
        abort?.abort();
        player.destroy();
        for (const c of cleanups) c();
      },
      /** JSON-able state kept across a language switch (see docs/ARCHITECTURE.md → "Language switch"). */
      getState() {
        const pr = PRESETS.find((x) => x.id === st.presetId);
        const code = editor.getValue();
        const pristine = isPresetCode(pr, code);
        const r = st.real;
        const haveReal = !r.loading && !r.error && (r.bytecode || r.trace || r.natives);
        return {
          v8: 1,
          presetId: st.presetId,
          pristine, // unmodified preset → reload it in the new language
          code: pristine ? null : code,
          tab: st.activeTab,
          realTab: realTabs.current,
          realFn: st.realFn,
          maglev: st.modelOpts.maglev,
          showInternal: st.showInternal,
          selection: st.selection,
          step: player.index,
          breakpoints: [...editor.breakpoints],
          real: haveReal ? { code: st.code, bytecode: r.bytecode, trace: r.trace, natives: r.natives, info: r.info } : r.info ? { info: r.info } : null,
        };
      },
      getContext() {
        const lines = [];
        const pr = PRESETS.find((x) => x.id === st.presetId);
        lines.push(`Module: V8 Engine Internals (Browser JS Runtime)`);
        lines.push(`Preset: ${pr?.title ?? 'custom'} · Active tab: ${st.activeTab}`);
        lines.push('Code:');
        lines.push('```js');
        lines.push(editor.getValue().trimEnd());
        lines.push('```');
        if (st.analysis && !st.analysis.ok) lines.push(`SyntaxError: ${st.analysis.error.message} (line ${st.analysis.error.line})`);
        const s = player.step;
        if (st.model) {
          lines.push('');
          lines.push(`Explained model (SIMPLIFIED, Maglev ${st.modelOpts.maglev ? 'on' : 'off'}): step ${player.index + 1}/${player.length}${st.model.error ? ` · model error: ${tr(st.model.error.message)}` : ''}`);
          if (s) {
            lines.push(`Current step (line ${s.line}): ${tr(s.title)}`);
            lines.push(`  ${String(tr(s.text)).replace(/\*\*|`/g, '').replace(/\n/g, '\n  ')}`);
            for (const f of s.functions.filter((x) => !x.top)) lines.push(`  fn ${f.name}: ${f.calls} calls, tier ${f.tier}${f.deopts.length ? `, deopts: ${f.deopts.map((d) => d.reason).join(', ')}` : ''}`);
            for (const f of s.functions) for (const x of f.sites.filter((y) => y.kind !== 'call')) lines.push(`  site ${f.name}:L${x.line} ${x.label} → ${x.state ?? x.hint}${x.maps.length ? ` [${x.maps.map((id) => mapName(s, id)).join(', ')}]` : ''}`);
            for (const m of s.maps.filter((x) => !x.hidden && !x.isArray)) lines.push(`  map M${m.id}${m.dict ? ' (dictionary)' : ''}: {${m.props.map((pp) => `${pp.name}@${pp.location}`).join(', ')}} parent ${m.parent != null ? 'M' + m.parent : '-'}${objsOnMap(s, m.id).length ? ` objects: ${objsOnMap(s, m.id).join(', ')}` : ''}`);
          }
        }
        const r = st.real;
        if (r.error) lines.push(`\nReal V8: error — ${r.error === 'route' ? 'route not loaded (server restart needed)' : r.error}`);
        const any = r.bytecode || r.trace || r.natives;
        if (any) {
          lines.push('');
          lines.push(`REAL V8 (local Node ${any.nodeVersion}, V8 ${any.v8Version}), flags: ${(r.trace?.flags || []).join(' ')}`);
          if (r.bytecode) {
            const fns = r.bytecode.parsed?.functions || [];
            if (!fns.length) lines.push(`  bytecode for ${r.bytecode.parsed?.fn}: none printed (never called → lazy, not compiled)`);
            for (const f of fns.slice(0, 2)) {
              lines.push(`  bytecode ${f.name} (${f.meta?.bytecodeLength} bytes, ${f.meta?.registerCount} registers):`);
              for (const ins of f.instructions.slice(0, 60)) lines.push(`    @${ins.offset} ${ins.pos != null ? `${ins.posKind?.[0].toUpperCase()}>L${ins.line ?? '?'} ` : ''}${ins.opcode} ${ins.operandsText}`);
            }
          }
          if (r.trace) {
            const ev = (r.trace.parsed?.timeline || []).filter((e) => e.t === 'log' || (e.t === 'trace' && e.user !== false)).slice(0, 40);
            lines.push('  opt/deopt timeline:');
            for (const e of ev) lines.push(`    ${e.t === 'log' ? `log: ${e.text}` : `${e.ev} ${e.fn ?? ''} ${e.target ?? ''} ${e.reason ? `reason: ${e.reason}` : ''}`.trim()}`);
          }
          if (r.natives?.parsed) {
            const P = r.natives.parsed;
            for (const f of P.functions || []) lines.push(`  %GetOptimizationStatus(${f.name}) = ${f.status} → ${f.decoded.bits.map((b) => b.name).join('|')}`);
            for (const o of P.objects || []) lines.push(`  ${o.name}: map ${o.debug?.mapAddress ?? '?'} ${o.fast ? 'fast' : 'DICTIONARY'} ${o.elementsKind ?? ''}`);
            for (const sm of P.sameMap || []) lines.push(`  %HaveSameMap(${sm.a}, ${sm.b}) = ${sm.same}`);
          }
        }
        return lines.join('\n');
      },
    };
  },
};
