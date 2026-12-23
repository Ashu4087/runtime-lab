// Shared page shell for the 4 React modules: presets + editor + Run + Player + phase rail + explanation
// + console on the left; live / time-travel preview + module panels on the right.
import { h, s, mount, page, panel, button, select, explainBox, rich, toast, badge, loadCss, store, helpTip, L, T, bi } from '../../../shared/ui.js';
import { isBi } from '../../../shared/i18n.js';
import { CodeEditor } from '../../../shared/editor.js';
import { Player } from '../../../shared/player.js';
import { createLab } from '../engine/runtime.js';
import { createDomHost } from '../engine/hosts.js';

loadCss(new URL('../react.css', import.meta.url));

export const LEVELS = [
  { value: 1, label: '⚙ phases' },
  { value: 2, label: '⚙ components' },
  { value: 3, label: '⚙ every fiber' },
];

const PHASES = [
  {
    id: 'event',
    label: 'Event / task',
    kind: 'macro',
    help: bi('A macrotask is running: the script, a click/input event, a timer, or the Scheduler\'s MessageChannel message.', 'Koi macrotask chal raha hai: script, click/input event, timer, ya Scheduler ka MessageChannel message.'),
  },
  {
    id: 'render',
    label: 'Render',
    sub: 'beginWork ↓ completeWork ↑',
    kind: 'react',
    help: bi(
      '**Render phase**: components are called, the Fiber tree is built and diffed. Pure — the DOM is not touched. In concurrent mode it can pause/restart.',
      '**Render phase**: components call hote hain, Fiber tree banta hai, diff hota hai. Pure — DOM nahi chhuta. Concurrent mode mein ruk/restart ho sakta hai.'
    ),
  },
  { id: 'commit:before-mutation', label: 'Before mutation', kind: 'commit', help: bi('Commit ① — snapshot before the DOM changes (getSnapshotBeforeUpdate).', 'Commit ① — DOM badalne se pehle ka snapshot (getSnapshotBeforeUpdate).') },
  { id: 'commit:mutation', label: 'Mutation', sub: 'DOM ops', kind: 'commit', help: bi('Commit ② — insert / move / update / remove on the real DOM. Layout effect cleanups run here too.', 'Commit ② — insert / move / update / remove asli DOM pe. Layout effect cleanups bhi yahin.') },
  { id: 'commit:layout', label: 'Layout', sub: 'useLayoutEffect, refs', kind: 'commit', help: bi('Commit ③ — `root.current` has been swapped; useLayoutEffect setups + refs. No paint yet.', 'Commit ③ — `root.current` swap ho chuka; useLayoutEffect setup + refs. Paint abhi nahi hua.') },
  { id: 'paint', label: 'Paint', kind: 'render', help: bi('The browser does style → layout → paint. The user now sees the new UI.', 'Browser style → layout → paint karta hai. Ab user ko naya UI dikhta hai.') },
  { id: 'passive', label: 'Passive', sub: 'useEffect', kind: 'effect', help: bi('`flushPassiveEffects`: all useEffect cleanups, then all setups.', '`flushPassiveEffects`: saare useEffect cleanups, phir saare setups.') },
];
function phaseIndex(phase) {
  if (!phase) return -1;
  if (phase === 'render' || phase === 'render-done') return 1;
  if (phase === 'commit' || phase === 'commit:before-mutation') return 2;
  if (phase === 'commit:mutation') return 3;
  if (phase === 'commit:after-swap' || phase === 'commit:layout' || phase === 'commit:swap') return 4;
  if (phase === 'paint') return 5;
  if (phase === 'passive') return 6;
  if (phase === 'event') return 0;
  return -1;
}

const PREVIEW_CSS = `
:host { all: initial; display: block; font: 14px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: var(--text, #e6edf3); }
.wrap { position: relative; min-height: 60px; }
.live, .ghost { padding: 12px 14px; }
.ghost { position: relative; }
.ghost[hidden], .live[hidden] { display: none; }
button { font: 600 13px system-ui, sans-serif; padding: 6px 12px; border-radius: 7px; border: 1px solid var(--border-2, #31405a); background: var(--panel-3, #212c3a); color: var(--text, #e6edf3); cursor: pointer; margin: 2px 4px 2px 0; }
button:hover { border-color: var(--accent, #5b9dff); }
button:active { transform: translateY(1px); }
button:disabled { opacity: .5; }
input, select, textarea { font: 13px system-ui, sans-serif; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--border-2, #31405a); background: var(--bg-2, #0f151d); color: var(--text, #e6edf3); margin: 2px 4px 2px 0; }
input[type=checkbox] { width: auto; }
ul, ol { margin: 6px 0; padding-left: 22px; }
li { margin: 2px 0; }
h1, h2, h3 { margin: 4px 0 8px; font-size: 17px; }
p { margin: 4px 0; }
label { margin-right: 6px; }
hr { border: 0; border-top: 1px solid var(--border, #243040); }
.card, section { border: 1px solid var(--border, #243040); border-radius: 8px; padding: 8px 10px; margin: 6px 0; }
.rx-flash { animation: rxflash 0.9s ease-out; outline: 2px solid var(--c-commit, #e879f9); outline-offset: 1px; border-radius: 3px; }
@keyframes rxflash { 0% { background: color-mix(in srgb, var(--c-commit, #e879f9) 40%, transparent); } 100% { background: transparent; } }
`;

/** preset code in the current language (preset.code may be bi(en, hi)) */
const presetCode = (p) => T(p.code);
/** true when `code` is the unmodified preset code in ANY language */
const isPresetCode = (p, code) => code === p.code || (isBi(p.code) && (code === p.code.en || code === p.code.hi));

/**
 * @param {HTMLElement} el
 * @param {object} cfg  { id, eyebrow, title, tagline, theory, presets, defaultLevel, horizon, buildPanels(ctx) → {root}, onStep(step, ctx), contextExtra(ctx),
 *                        restore (= mount ctx.restore after a language switch), saveState() → JSON (module UI state), loadState(saved) }
 *   Preset fields title / desc / code / actions[].label|title may be bilingual bi(en, hi) values.
 */
export function createShell(el, cfg) {
  const storeKey = `react:${cfg.id}`;
  const saved = store.get(storeKey, {});
  // ctx.restore from the shell's language switch: { preset, level, code, custom, ranCode, ranCustom, step, history, sel, extra }
  const restore = cfg.restore && typeof cfg.restore === 'object' && cfg.restore.v === 1 ? cfg.restore : null;
  let preset = cfg.presets.find((p) => p.id === (restore ? restore.preset : saved.preset)) || cfg.presets[0];
  let level = (restore ? restore.level : saved.level) ?? preset.level ?? cfg.defaultLevel ?? 2;
  let initialCode;
  if (restore) initialCode = restore.custom && typeof restore.code === 'string' ? restore.code : presetCode(preset);
  else initialCode = typeof saved.code === 'string' && saved.presetCode === preset.id && !isPresetCode(preset, saved.code) ? saved.code : presetCode(preset);
  /** live clicks / scripted actions / +1s since the last Run — replayed after a language switch */
  let history = [];
  let lastRunCode = null;
  /** a restore that is still being replayed (getState must not lose it if the language flips again) */
  let inflight = null;

  const p = page({ eyebrow: cfg.eyebrow || 'React.js Internals', title: cfg.title, tagline: cfg.tagline, theory: cfg.theory, actions: [] });
  el.append(p.root);

  /* ---------------------------------------------------------------- left column */
  const editor = new CodeEditor({
    value: initialCode,
    jsx: true,
    onRun: () => run(),
    onChange: (v) => store.set(storeKey, { ...store.get(storeKey, {}), code: v, presetCode: preset.id }),
    maxHeight: '340px',
    minHeight: '200px',
  });
  const presetSel = select(
    cfg.presets.map((x) => ({ value: x.id, label: x.title })),
    preset.id,
    (v) => {
      preset = cfg.presets.find((x) => x.id === v);
      editor.setValue(presetCode(preset));
      editor.clearMarks();
      if (preset.level) {
        level = preset.level;
        levelSel.value = String(level);
      }
      store.set(storeKey, { ...store.get(storeKey, {}), preset: v, level, code: null, presetCode: v });
      presetDesc.replaceChildren(rich(preset.desc || ''));
      renderActions();
      run();
    },
    { title: 'Preset examples' }
  );
  presetSel.classList.add('rx-preset-sel');
  const levelSel = select(LEVELS, level, (v) => {
    level = Number(v);
    store.set(storeKey, { ...store.get(storeKey, {}), level });
    run();
  }, {
    title: bi(
      'Detail level: how detailed the recorded steps are (phases = only the big milestones, components = every component + hook queue, every fiber = every beginWork/completeWork)',
      'Detail level: kitne detailed steps record karne hain (phases = sirf bade milestones, components = har component + hook queue, every fiber = har beginWork/completeWork)'
    ),
  });
  levelSel.classList.add('rx-level-sel');
  const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: 'Run (Ctrl/Cmd + Enter)' });
  const resetBtn = button('↺', () => {
    editor.setValue(presetCode(preset));
    store.set(storeKey, { ...store.get(storeKey, {}), preset: preset.id, level, code: null });
    run();
  }, { small: true, title: bi('Bring back the preset\'s original code', 'Preset ka original code wapas lao') });
  const presetDesc = h('div', { class: 'rx-preset-desc' }, rich(preset.desc || ''));

  const player = new Player({ onStep: (st, i) => drawStep(st, i), label: (st) => String(T(st.title) ?? '') });
  player.isBreak = (st) => st.line != null && editor.breakpoints.has(st.line);
  // Workaround (shared Player bug): its scrub 'input' handler calls pause() first, which resets
  // scrub.value to the current index before goto() reads it → dragging never moves. Replace the
  // element with one whose handler reads the value BEFORE pausing.
  {
    const fixed = player.scrub.cloneNode(true);
    player.scrub.replaceWith(fixed);
    player.scrub = fixed;
    fixed.addEventListener('input', () => {
      const v = Number(fixed.value);
      player.pause();
      player.goto(v);
    });
  }

  const phaseRail = h('div', { class: 'rx-phases' });
  const whereBar = h('div', { class: 'rx-where' });
  const explain = explainBox(
    L(
      'Press **Run** (or Ctrl+Enter). Then use ◀ ▶ to see every internal step — the editor highlights the line, and the Fiber tree / hooks / timeline on the right update.',
      '**Run** dabao (ya Ctrl+Enter). Phir ◀ ▶ se har internal step dekho — editor mein line highlight hogi, right side pe Fiber tree / hooks / timeline update honge.'
    )
  );
  const consoleBox = h('div', { class: 'console rx-console' });
  const consolePanel = panel({
    title: 'Console',
    kind: 'stack',
    help: bi(
      'Your `console.log` output + React\'s warnings/errors (like in the React DevTools console). Click a line = jump to that step.',
      'Tumhare `console.log` + React ke warnings/errors (jaise React DevTools console mein). Line pe click = us step pe jao.'
    ),
  });
  consolePanel.body.classList.add('flush');
  consolePanel.body.append(consoleBox);

  const left = h(
    'div',
    { class: 'col gap-8 rx-left' },
    h('div', { class: 'rx-toolbar' }, presetSel, runBtn, levelSel, resetBtn),
    presetDesc,
    editor.root,
    player.root,
    h('div', { class: 'rx-phasebox' }, phaseRail, whereBar),
    explain.root,
    consolePanel.root
  );

  /* ---------------------------------------------------------------- preview */
  const previewHost = h('div', { class: 'rx-preview-host' });
  const shadow = previewHost.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = PREVIEW_CSS + (cfg.previewCss || '');
  const liveEl = document.createElement('div');
  liveEl.className = 'live';
  const ghostEl = document.createElement('div');
  ghostEl.className = 'ghost';
  ghostEl.hidden = true;
  ghostEl.setAttribute('inert', '');
  const wrapEl = document.createElement('div');
  wrapEl.className = 'wrap';
  wrapEl.append(liveEl, ghostEl);
  shadow.append(styleEl, wrapEl);

  const previewBadge = h('span', { class: 'rx-live-badge' }, '…');
  const goLiveBtn = button('⏭ Live', () => player.goto(player.steps.length - 1), {
    small: true,
    title: bi('Go to the latest step — the preview becomes live and you can click/type', 'Latest step pe jao — preview live ho jayega, click/type kar sakte ho'),
  });
  const advanceBtn = button('⏱ +1s', () => advance(1000), {
    small: true,
    title: bi('Move the virtual clock 1 second forward (pending setTimeout/setInterval will run)', 'Virtual clock 1 second aage badhao (pending setTimeout/setInterval chalenge)'),
  });
  const autoJump = h('input', {
    type: 'checkbox',
    checked: saved.autoJump !== false,
    title: bi('After a live click, jump the player to the first of the new steps', 'Live click ke baad player naye steps ke pehle step pe jaaye'),
  });
  autoJump.addEventListener('change', () => store.set(storeKey, { ...store.get(storeKey, {}), autoJump: autoJump.checked }));
  const actionsEl = h('div', { class: 'rx-preview-actions' });
  const previewPanel = panel({
    title: 'Preview (real DOM)',
    kind: 'render',
    help: bi(
      'This is the real DOM built by the mini-React **DOM host**. On the last step it is **LIVE**: click/type → new steps are recorded. On an earlier step you see the DOM of that moment (time-travel view); nodes touched by the commit flash.',
      'Ye asli DOM hai jo mini-React ke **DOM host** ne banaya. Last step pe ye **LIVE** hai: click/type karo → naye steps record honge. Peeche ke step pe ho to yahan us waqt ka DOM (time-travel view) dikhta hai; commit wale nodes flash hote hain.'
    ),
    actions: [previewBadge],
  });
  previewPanel.body.append(
    h('div', { class: 'rx-preview-bar' }, goLiveBtn, advanceBtn, h('label', { class: 'field tiny' }, autoJump, 'auto-jump'), actionsEl),
    previewHost
  );

  /* ---------------------------------------------------------------- right column */
  const ctx = {
    cfg,
    editor,
    player,
    explain,
    get lab() {
      return lab;
    },
    get step() {
      return player.step;
    },
    get steps() {
      return player.steps;
    },
    get preset() {
      return preset;
    },
    sel: { pair: null },
    select(pair, opts = {}) {
      ctx.sel.pair = pair;
      if (opts.hook != null) ctx.sel.hook = opts.hook;
      redraw();
    },
    redraw: () => redraw(),
    gotoStep: (i) => player.goto(i),
    fiberByPair(step, pair) {
      if (!step?.trees || pair == null) return null;
      const f = step.trees.fibers;
      let found = null;
      for (const id in f) {
        const x = f[id];
        if (x.pair === pair) {
          // prefer the WIP copy when a render is in progress
          if (!found || (step.trees.wipRoot && inTree(step.trees, x.id, step.trees.wipRoot))) found = x;
        }
      }
      return found;
    },
    previewPanel,
    consolePanel,
  };
  const panels = cfg.buildPanels(ctx);
  if (restore) {
    try {
      cfg.loadState?.(restore.extra ?? undefined);
    } catch (err) {
      console.error('react module loadState failed', err);
    }
  }
  const right = h('div', { class: 'col gap-12 rx-right' }, previewPanel.root, panels.root);
  p.body.append(h('div', { class: 'lab rx-lab' }, h('div', { class: 'rx-left-sticky' }, left), right));

  /* ---------------------------------------------------------------- run */
  let lab = null;
  let running = false;
  const domHost = createDomHost(document);
  const onRejection = (e) => {
    if (!lab) return;
    e.preventDefault();
    lab.tracer.log('error', `Uncaught (in promise) ${e.reason?.message ?? String(e.reason)}`, { source: 'runtime', line: lab.rt.line });
  };
  window.addEventListener('unhandledrejection', onRejection);

  /**
   * Run the program. opts (used when restoring after a language switch):
   *   code    – program to run (default: the editor's code)
   *   replay  – history entries to re-apply in order (live clicks, scripted actions, +1s)
   *   step    – player step to show afterwards (clamped)
   *   sel     – fiber selection to bring back
   */
  async function run(opts = {}) {
    if (running) return;
    running = true;
    runBtn.disabled = true;
    try {
      lab?.destroy();
      lab = null;
      history = [];
      liveEl.replaceChildren();
      editor.clearMarks();
      ctx.sel = { pair: null };
      const code = typeof opts.code === 'string' ? opts.code : editor.getValue();
      lastRunCode = code;
      inflight = opts.replay || opts.step != null ? { history: (opts.replay || []).slice(), step: opts.step ?? null, sel: opts.sel ?? null } : null;
      const created = createLab({ code, host: domHost, container: liveEl, level, horizon: preset.horizon ?? cfg.horizon ?? 3000, maxSteps: preset.maxSteps ?? 5000 });
      if (!created.ok) {
        player.load([]);
        const where = `${created.error.message}${created.error.line ? ` (line ${created.error.line})` : ''}`;
        explain.set({
          title: 'Compile error',
          text: L(
            `${where}\nYour code could not be parsed (JSX → JS), so nothing ran. Fix the highlighted line and press **Run** again.`,
            `${where}\nTumhara code parse nahi ho paya (JSX → JS), isliye kuch bhi nahi chala. Highlighted line theek karo aur **Run** dobara dabao.`
          ),
          icon: '⛔',
          kind: 'err',
        });
        if (created.error.line) editor.mark(created.error.line, 'error');
        renderConsole([{ kind: 'error', text: created.error.message, line: created.error.line }]);
        previewBadge.textContent = 'error';
        return;
      }
      lab = created;
      for (const w of created.compiled.warnings) lab.tracer.log('warn', w.message, { line: w.line, source: 'runtime' });
      lab.onUpdate = ({ from, busy }) => {
        if (busy) return toast(bi('The previous interaction is still being simulated…', 'Pichla interaction abhi simulate ho raha hai…'), 'warn', 1200);
        player.load(lab.steps, { startAt: autoJump.checked ? from : lab.steps.length - 1 });
        for (const e of lab.errors) if (e.line) editor.mark(e.line, 'error');
        if (lab.vm.aborted && lab.tracer.full) toast(bi('Trace limit reached — no new steps will be recorded. Press **Run** again.', 'Trace limit pahunch gayi — naye steps record nahi honge. **Run** dobara dabao.'), 'warn', 4000);
        cfg.onNewSteps?.(ctx, from);
      };
      lab.onLive = (rec) => history.push({ kind: 'live', rec });
      await lab.start();
      if (preset.autoScript && preset.script) await lab.runScript(preset.script);
      for (const x of opts.replay || []) {
        if (lab !== created) return; // unmounted / re-run meanwhile
        await replayOne(x);
      }
      if (lab !== created) return;
      const last = lab.steps.length - 1;
      player.load(lab.steps, { startAt: opts.step != null ? Math.max(0, Math.min(Number(opts.step) || 0, last)) : 0 });
      if (opts.sel && opts.sel.pair != null) {
        ctx.sel = { ...opts.sel };
        redraw();
      }
      for (const e of lab.errors) if (e.line) editor.mark(e.line, 'error');
      cfg.onRun?.(ctx);
    } catch (err) {
      console.error(err);
      explain.set({ title: 'Lab error', text: String(err?.message || err), icon: '⛔', kind: 'err' });
    } finally {
      running = false;
      inflight = null;
      runBtn.disabled = false;
    }
  }
  /** re-apply one recorded interaction (no player updates; run() loads the player once at the end) */
  async function replayOne(x) {
    if (!x || !lab) return;
    if (x.kind === 'live') {
      if (await lab.replayLive(x.rec)) history.push(x);
    } else if (x.kind === 'script' && Array.isArray(x.script)) {
      await lab.runScript(x.script);
      history.push(x);
    } else if (x.kind === 'advance' && x.ms > 0) {
      await lab.advance(x.ms);
      history.push(x);
    }
  }
  async function advance(ms) {
    if (!lab || lab.vm.busy || running) return;
    const from = lab.steps.length;
    history.push({ kind: 'advance', ms });
    await lab.advance(ms);
    if (lab.steps.length > from) player.load(lab.steps, { startAt: autoJump.checked ? from : lab.steps.length - 1 });
    else toast(bi(`+${ms}ms: no timer was due`, `+${ms}ms: koi timer due nahi tha`), 'stack', 1400);
  }
  async function runScriptAction(script) {
    if (!lab || lab.vm.busy || running) return;
    const from = lab.steps.length;
    history.push({ kind: 'script', script });
    await lab.runScript(script);
    player.load(lab.steps, { startAt: autoJump.checked ? from : lab.steps.length - 1 });
  }
  function renderActions() {
    actionsEl.replaceChildren(
      ...(preset.actions || []).map((a) =>
        button(a.label, () => runScriptAction(a.script), { small: true, title: a.title || bi('Scripted input (virtual time) — deterministic', 'Scripted input (virtual time) — deterministic') })
      )
    );
  }
  renderActions();
  ctx.runScriptAction = runScriptAction;
  ctx.run = run;

  /* ---------------------------------------------------------------- drawing */
  let lastGhostKey = null;
  function drawStep(st, i) {
    if (!st) return;
    explain.set({ title: st.title, text: st.text, icon: ICONS[st.k] || '💡', kind: st.k });
    if (st.line) editor.setActiveLine(st.line, st.k === 'err' ? 'error' : 'exec');
    else editor.setActiveLine(null);
    drawPhases(st);
    drawPreview(st, i);
    renderConsole(lab ? lab.tracer.console.slice(0, st.consoleLen) : []);
    if (st.pair != null && cfg.followFiber !== false) ctx.sel.pair = st.pair;
    cfg.onStep?.(st, ctx);
  }
  function redraw() {
    if (player.step) cfg.onStep?.(player.step, ctx);
  }
  function drawPhases(st) {
    const idx = phaseIndex(st.phase);
    mount(
      phaseRail,
      PHASES.map((ph, k) =>
        h(
          'div',
          { class: `rx-phase k-${ph.kind}${k === idx ? ' is-on' : ''}${k < idx ? ' is-past' : ''}`, title: T(ph.help).replace(/\*\*|`/g, '') },
          h('div', { class: 'rx-phase__l' }, ph.label),
          ph.sub ? h('div', { class: 'rx-phase__s' }, ph.sub) : null
        )
      )
    );
    const task = st.task ? `${st.task.label}${st.task.phase === 'microtasks' ? ' → microtasks' : ''}` : L('idle (event loop empty)', 'idle (event loop khaali)');
    mount(
      whereBar,
      h('span', { class: 'rx-where__t', title: L('Virtual clock (slow() and render cost move it forward)', 'Virtual clock (slow() aur render cost isse aage badhate hain)') }, `⏱ ${st.t.toFixed(2)}ms`),
      h('span', { class: 'rx-where__task', title: L('Which macrotask is running on the main thread right now', 'Main thread pe abhi kaunsa macrotask chal raha hai') }, `🧵 ${task}`),
      st.micro ? h('span', { class: 'rx-where__micro' }, `⚡ ${st.micro}`) : null,
      st.trees?.root?.renderLanes ? h('span', { class: 'rx-where__lanes' }, `lanes: ${laneLabel(st.trees.root.renderLanes)}`) : null
    );
  }
  function drawPreview(st, i) {
    const atEnd = i === player.steps.length - 1;
    const busy = lab?.vm?.busy;
    if (atEnd || !st.dom) {
      liveEl.hidden = false;
      ghostEl.hidden = true;
      previewBadge.className = 'rx-live-badge is-live';
      previewBadge.textContent = busy ? '● simulating…' : L('● LIVE — click / type here', '● LIVE — click / type karo');
      lastGhostKey = null;
      return;
    }
    liveEl.hidden = true;
    ghostEl.hidden = false;
    previewBadge.className = 'rx-live-badge is-ghost';
    previewBadge.textContent = `⏪ time-travel: step ${i + 1}/${player.steps.length}`;
    const prev = player.steps[i - 1];
    const flashIds = new Set();
    if (lab && prev) for (const op of lab.tracer.domOps.slice(prev.domOpsLen, st.domOpsLen)) if (op.node != null && op.op !== 'create') flashIds.add(op.node);
    const key = st.dom;
    if (key !== lastGhostKey || flashIds.size) {
      ghostEl.replaceChildren(...buildGhost(st.dom, flashIds));
      lastGhostKey = key;
    }
  }
  function renderConsole(lines) {
    consoleBox.replaceChildren(
      ...lines.slice(-200).map((l) =>
        h(
          'div',
          {
            class: `console__line ${l.kind || 'log'}${l.source === 'react' ? ' rx-react-line' : ''}`,
            title: l.step != null ? L('Click: jump to the step of this log line', 'Click: is log wale step pe jao') : null,
            onClick: l.step != null ? () => player.goto(Math.min(l.step, player.steps.length - 1)) : null,
            style: l.step != null ? 'cursor:pointer' : null,
          },
          h('span', { class: 'console__tag' }, l.source === 'react' ? 'React' : l.line ? `L${l.line}` : ''),
          h('span', null, l.text)
        )
      )
    );
    consoleBox.scrollTop = consoleBox.scrollHeight;
  }

  // theme changes → preview inherits CSS vars automatically (custom properties cross the shadow boundary)
  if (restore) {
    // language switch: run the same program again (in the new language if it was an unmodified preset),
    // re-apply the recorded interactions and go back to the same step
    let code;
    if (typeof restore.ranCode === 'string') code = restore.ranCustom ? restore.ranCode : presetCode(preset);
    run({ code, replay: Array.isArray(restore.history) ? restore.history : [], step: restore.step, sel: restore.sel });
  } else run();

  return {
    ctx,
    unmount() {
      player.destroy();
      lab?.destroy();
      lab = null;
      window.removeEventListener('unhandledrejection', onRejection);
      liveEl.replaceChildren();
    },
    getContext() {
      const st = player.step;
      const lines = [];
      lines.push(`Module: React → ${T(cfg.title)}`);
      lines.push(`Preset: ${T(preset.title)}`);
      lines.push('Code (JSX):\n```jsx\n' + editor.getValue() + '\n```');
      if (st) {
        lines.push(`Current step ${player.index + 1}/${player.steps.length} @ ${st.t.toFixed(2)}ms (phase: ${st.phase || '-'}): ${T(st.title)}`);
        lines.push(`Explanation: ${String(T(st.text) ?? '').replace(/\*\*/g, '')}`);
        if (st.line) lines.push(`Highlighted line: ${st.line}`);
        if (st.trees?.root) lines.push(`Root lanes: pending=${laneLabel(st.trees.root.pendingLanes)}, rendering=${laneLabel(st.trees.root.renderLanes)}`);
        const f = ctx.fiberByPair(st, ctx.sel.pair);
        if (f) {
          lines.push(`Selected fiber: ${f.name} (${f.tagName}) flags=[${f.flagNames.join(', ')}] lanes=${laneLabel(f.lanes)}`);
          if (f.hooks?.length) lines.push('Hooks: ' + f.hooks.map((x) => `#${x.i} ${x.kind}=${x.value}${x.queue?.length ? ` (pending: ${x.queue.map((u) => u.action + '@' + u.lane).join(', ')})` : ''}`).join(' | '));
        }
      }
      if (lab) {
        const cons = lab.tracer.console.slice(0, st ? st.consoleLen : undefined).slice(-12);
        if (cons.length) lines.push('Console (last lines):\n' + cons.map((c) => `  [${c.kind}] ${T(c.text)}`).join('\n'));
      }
      const extra = T(cfg.contextExtra?.(ctx));
      if (extra) lines.push(extra);
      return lines.join('\n');
    },
    /** JSON-able state kept across a language switch (see `restore` above) */
    getState() {
      const code = editor.getValue();
      const ran = lastRunCode;
      let extra = null;
      try {
        extra = cfg.saveState?.() ?? null;
      } catch (err) {
        console.error('react module saveState failed', err);
      }
      return {
        v: 1,
        preset: preset.id,
        level,
        code,
        custom: !isPresetCode(preset, code),
        // the trace on screen came from the last Run; if the editor was edited after that, re-run that code
        ranCode: ran != null && ran !== code ? ran : undefined,
        ranCustom: ran != null && ran !== code ? !isPresetCode(preset, ran) : undefined,
        step: inflight ? inflight.step : player.steps.length ? player.index : null,
        history: inflight ? inflight.history.slice() : history.slice(),
        sel: inflight ? inflight.sel : ctx.sel ? { ...ctx.sel } : null,
        extra,
      };
    },
  };
}

const ICONS = { react: '⚛️', commit: '🧩', effect: '🪝', err: '⛔', warn: '⚠️', ok: '✅', macro: '📨', micro: '⚡', render: '🖌', stack: '📜' };

export function laneLabel(lanes) {
  if (!lanes) return 'NoLanes';
  const names = [];
  for (let i = 0; i < 31; i++) {
    const bit = 1 << i;
    if (lanes & bit) names.push(LANE_SHORT(bit));
  }
  return names.join('|');
}
function LANE_SHORT(bit) {
  if (bit === 1) return 'Sync';
  if (bit === 2) return 'InputContHydration';
  if (bit === 4) return 'InputContinuous';
  if (bit === 8) return 'DefaultHydration';
  if (bit === 16) return 'Default';
  if (bit === 32) return 'TransitionHydration';
  if (bit >= 64 && bit <= 2097152) return `Transition${Math.log2(bit) - 5}`;
  if (bit >= 4194304 && bit <= 67108864) return `Retry${Math.log2(bit) - 21}`;
  if (bit === 134217728) return 'SelectiveHydration';
  if (bit === 268435456) return 'IdleHydration';
  if (bit === 536870912) return 'Idle';
  if (bit === 1073741824) return 'Offscreen';
  return String(bit);
}

export function inTree(trees, id, rootId) {
  const f = trees.fibers;
  const stack = [rootId];
  let guard = 0;
  while (stack.length && guard++ < 5000) {
    const x = f[stack.pop()];
    if (!x) continue;
    if (x.id === id) return true;
    if (x.sibling) stack.push(x.sibling);
    if (x.child) stack.push(x.child);
  }
  return false;
}

/* ---------------------------------------------------------------- ghost (time-travel) DOM */
const BLOCKED_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'style']);
function buildGhost(snap, flashIds) {
  const make = (n) => {
    if (n.text !== undefined && !n.tag) {
      const t = document.createTextNode(n.text);
      return t;
    }
    if (!n.tag || BLOCKED_TAGS.has(n.tag)) return document.createComment('blocked');
    let el;
    try {
      el = /^(svg|path|circle|rect|line|g|polyline|polygon|ellipse|text)$/.test(n.tag) ? document.createElementNS('http://www.w3.org/2000/svg', n.tag) : document.createElement(n.tag);
    } catch {
      el = document.createElement('span');
    }
    for (const [k, v] of Object.entries(n.attrs || {})) {
      if (/^on/i.test(k) || v == null) continue;
      if ((k === 'href' || k === 'src' || k === 'action') && /^\s*javascript:/i.test(String(v))) continue;
      try {
        el.setAttribute(k, String(v));
      } catch {}
    }
    if (n.value !== undefined && 'value' in el) el.value = n.value;
    if (n.checked !== undefined) el.checked = n.checked;
    if (n.hidden) el.style.display = 'none';
    if (flashIds.has(n.id)) el.classList.add('rx-flash');
    for (const c of n.children || []) el.append(make(c));
    if (!n.children?.length && n.text != null && n.tag) el.textContent = n.text;
    return el;
  };
  return (snap.children || []).map(make);
}

export { h, s, mount, panel, button, select, rich, badge, helpTip };
