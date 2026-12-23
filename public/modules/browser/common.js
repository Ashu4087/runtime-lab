// Runtime Lab — Browser JS Runtime: shared pieces for the exec-context / event-loop / rendering pages.
//   createLabShell(...)  editor + presets + Run + Player + explanation + console + banners + inspector
//   valueEl(v)           DevTools-like value pill (refs are hover-linked to heap cards)
//   hoverLinks(root)     hovering a ref highlights every element with the same data-ref
import { h, mount, button, select, explainBox, consoleView, kvTable, store, toast, rich, loadCss, chip, badge, L, T, bi } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import { runTrace } from './engine/index.js';

export const cssReady = loadCss(new URL('./browser.css', import.meta.url));

/* ------------------------------------------------------------------ values */
export function valueEl(v, { long = false } = {}) {
  if (!v) return h('span', { class: 'bx-v bx-v-undef' }, '—');
  switch (v.t) {
    case 'num':
    case 'big':
      return h('span', { class: 'bx-v bx-v-num' }, v.v);
    case 'str':
      return h('span', { class: 'bx-v bx-v-str', title: v.v }, `'${long ? v.v : v.v.length > 40 ? v.v.slice(0, 39) + '…' : v.v}'`);
    case 'bool':
    case 'undef':
    case 'null':
      return h('span', { class: 'bx-v bx-v-kw' }, v.v);
    case 'sym':
      return h('span', { class: 'bx-v bx-v-sym' }, v.v);
    case 'tdz':
      return h('span', { class: 'bx-v bx-v-tdz', title: TDZ_TITLE }, '‹uninitialized›');
    case 'hole':
      return h('span', { class: 'bx-v bx-v-kw' }, 'empty');
    case 'acc':
      return h('span', { class: 'bx-v bx-v-native' }, v.v);
    case 'native':
      return h('span', { class: 'bx-v bx-v-native', title: 'Built-in (native) object' }, v.v);
    case 'ref':
      return h('span', { class: 'bx-ref', 'data-ref': `o${v.id}`, title: `Heap object #${v.id} — click to inspect` }, h('span', { class: 'bx-ref__id' }, `#${v.id}`), ' ', v.v);
  }
  return h('span', { class: 'bx-v' }, String(v.v));
}

const TDZ_TITLE = bi('Temporal Dead Zone: the binding exists but is not initialized yet — accessing it throws a ReferenceError', 'Temporal Dead Zone: binding bana hai par initialize nahi hua — access karoge toh ReferenceError');

/** hover any [data-ref] → highlight all elements with that ref in root */
export function hoverLinks(root, onClickRef) {
  let cur = null;
  const set = (key) => {
    if (cur === key) return;
    if (cur) root.querySelectorAll(`[data-ref="${cur}"]`).forEach((e) => e.classList.remove('hl'));
    cur = key;
    if (cur) root.querySelectorAll(`[data-ref="${cur}"]`).forEach((e) => e.classList.add('hl'));
  };
  const over = (e) => set(e.target.closest?.('[data-ref]')?.dataset.ref || null);
  const click = (e) => {
    const el = e.target.closest?.('[data-ref]');
    if (el && onClickRef) {
      e.stopPropagation();
      onClickRef(el.dataset.ref);
    }
  };
  root.addEventListener('mouseover', over);
  root.addEventListener('mouseleave', () => set(null));
  root.addEventListener('click', click);
  return () => {
    root.removeEventListener('mouseover', over);
    root.removeEventListener('click', click);
  };
}

export const fmtMs = (ms) => (ms == null ? '—' : `${Math.round(ms * 100) / 100}ms`);

const ICONS = { create: '🏗', call: '📥', return: '📤', stmt: '▶', await: '⏸', resume: '⏯', microtask: '🟢', checkpoint: '🔁', task: '🟧', 'task-end': '🏁', enqueue: '⏰', render: '🎞', error: '❌', throw: '⚠️', done: '✅', limit: '⛔', host: '🌐', yield: '⏸' };

/* ------------------------------------------------------------------ inspector */
// Steps are frozen snapshots (Object.freeze), so we can't cache on the step itself.
// A WeakMap keyed by the step works with frozen objects and frees the cache with the step.
const heapMaps = new WeakMap();
export function heapById(step) {
  if (!step) return new Map();
  let map = heapMaps.get(step);
  if (!map) {
    map = new Map(step.heap.map((o) => [o.id, o]));
    heapMaps.set(step, map);
  }
  return map;
}

/** who references object #id in this step (envs + objects) */
export function referrers(step, id) {
  const out = [];
  for (const e of Object.values(step.envs)) for (const [n, b] of e.vars) if (b.v?.t === 'ref' && b.v.id === id) out.push(`${e.name} → ${n}`);
  for (const o of step.heap) if (o.refs.includes(id)) for (const [k, v] of o.props) if (v.t === 'ref' && v.id === id) out.push(`#${o.id} ${o.cls}.${k}`);
  for (const f of step.stack) if (f.thisV?.t === 'ref' && f.thisV.id === id) out.push(`this of ${f.name}()`);
  return out;
}

export function objectDetails(step, id, { onEnv } = {}) {
  const o = heapById(step).get(id);
  if (!o) return h('div', { class: 'muted small' }, rich(L(`Object #${id} is not on the heap at this step (not created yet, or already garbage collected).`, `Object #${id} is step pe heap mein nahi hai (abhi bana nahi, ya garbage collect ho chuka).`)));
  const rows = o.props.map(([k, v, f]) => [k + (f === 'ne' ? ' (non-enum)' : f === 'private' ? ' (private)' : ''), valueEl(v, { long: true })]);
  const slots = [];
  if (o.proto) slots.push(['[[Prototype]]', valueEl(o.proto)]);
  if (o.fn) {
    if (o.fn.envId != null) slots.push(['[[Environment]]', h('span', { class: 'bx-envlink', onClick: () => onEnv?.(o.fn.envId) }, `🔗 ${o.fn.envName || 'Global'}`)]);
    slots.push(['kind', `${o.fn.cls ? 'class' : o.fn.arrow ? 'arrow function' : o.fn.async ? 'async function' : o.fn.gen ? 'generator function' : o.fn.native ? 'native' : 'function'}${o.fn.kind === 'method' ? ' (method)' : ''}`]);
    if (o.fn.bound) slots.push(['[[BoundThis]]', valueEl(o.fn.bound.thisArg)], ['[[BoundTarget]]', valueEl(o.fn.bound.target)]);
    if (o.fn.resolver) slots.push(['internal', o.fn.resolver]);
  }
  if (o.promise) {
    slots.push(['[[PromiseState]]', h('span', { class: `bx-pstate ${o.promise.state}` }, o.promise.state)]);
    slots.push(['[[PromiseResult]]', valueEl(o.promise.result, { long: true })]);
    slots.push(['[[IsHandled]]', String(o.promise.handled)]);
    slots.push(['reactions', o.promise.reactions.length ? h('div', { class: 'col gap-4' }, o.promise.reactions.map((r) => h('div', { class: 'small mono' }, `then(${r.onFulfilled || '–'}, ${r.onRejected || '–'})${r.derived ? ` → Promise #${r.derived}` : ''}`))) : h('span', { class: 'faint' }, 'none')]);
  }
  if (o.entries) slots.push([`entries (${o.size})`, h('div', { class: 'col gap-4' }, o.entries.map(([k, v]) => h('div', null, valueEl(k), ' => ', valueEl(v))))]);
  if (o.gen) slots.push(['[[GeneratorState]]', o.gen]);
  if (o.frozen) slots.push(['extensible', `false (${o.frozen})`]);
  const refs = referrers(step, id);
  return h(
    'div',
    { class: 'col gap-8' },
    h('div', { class: 'row center gap-8 wrap' }, h('b', null, `#${o.id} ${o.cls}`), badge(o.kind, 'heap'), o.garbage ? badge('unreachable (garbage)', 'err') : null, o.internal ? badge('internal', 'pending') : null),
    o.fn?.src ? h('pre', { class: 'bx-src' }, o.fn.src) : null,
    rows.length ? kvTable(rows) : h('div', { class: 'faint small' }, o.kind === 'function' ? L('no own enumerable properties', 'koi own enumerable property nahi') : L('{} empty', '{} khaali')),
    slots.length ? h('div', { class: 'bx-slots' }, h('div', { class: 'tiny faint' }, 'Internal slots'), kvTable(slots)) : null,
    h('div', { class: 'tiny faint' }, refs.length ? `Referenced by: ${refs.slice(0, 8).join(', ')}` : L('No direct references (from the stack/scopes/objects)', 'Koi direct reference nahi (stack/scopes/objects se)'))
  );
}

export function envDetails(step, id) {
  const e = step.envs[id];
  if (!e) return h('div', { class: 'muted small' }, L('This environment is not reachable at this step.', 'Environment is step pe reachable nahi hai.'));
  const chain = [];
  for (let x = e; x; x = step.envs[x.outer]) chain.push(x.name);
  return h(
    'div',
    { class: 'col gap-8' },
    h('div', null, h('b', null, e.name), ' ', badge(e.kind, 'stack')),
    e.vars.length ? kvTable(e.vars.map(([n, b]) => [`${n} (${b.k})`, valueEl(b.v, { long: true })])) : h('div', { class: 'faint small' }, L('no bindings', 'koi binding nahi')),
    e.thisV ? kvTable([['this', valueEl(e.thisV)]]) : null,
    h('div', { class: 'tiny faint' }, `Scope chain: ${chain.join(' → ')}`)
  );
}

/* ------------------------------------------------------------------ presets (bilingual code) */
const trimCode = (c) => String(c ?? '').replace(/^\n/, '');
/** preset code in the current language */
export const presetCode = (p) => trimCode(T(p.code));
/** true if `code` equals the preset's code in ANY language (= the user did not edit it) */
export function isPresetCode(p, code) {
  const c = p.code;
  const variants = c && typeof c === 'object' ? [c.en, c.hi] : [c];
  return variants.some((v) => v != null && trimCode(v) === code);
}

/* ------------------------------------------------------------------ lab shell */
/**
 * @param {object} o
 *  key, presets:[{id,label,code,html?,userEvents?,note?}] (label/note/code may be bilingual bi(en, hi)),
 *  draw(step,i,steps,result), onResult(result), toolbar: extra nodes, runOptions(): extra runTrace options,
 *  interceptRun(result)→bool (true = handled, don't load player),
 *  restore: state from a previous lab.state() (language switch) → keeps preset, code, breakpoints
 */
export function createLabShell(o) {
  const presetSel = select(o.presets.map((p) => ({ value: p.id, label: p.label })), store.get(`${o.key}:preset`, o.presets[0].id), (id) => loadPreset(id), { title: L('Preset examples', 'Preset examples') });
  presetSel.classList.add('bx-preset');
  const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: L('Record the code (Ctrl+Enter)', 'Code ko record karo (Ctrl+Enter)') });
  const stepsSel = select([{ value: 2000, label: '2k steps' }, { value: 5000, label: '5k steps' }, { value: 15000, label: '15k steps' }], store.get(`${o.key}:max`, 5000), (v) => store.set(`${o.key}:max`, Number(v)), { title: 'Max steps (infinite-loop guard)' });
  stepsSel.classList.add('bx-small-select');
  const presetNote = h('div', { class: 'bx-preset-note small muted' });
  const banner = h('div', { class: 'bx-banner hidden' });
  const editor = new CodeEditor({ value: '', jsx: false, onRun: () => run(), maxHeight: o.editorMax || '380px', minHeight: '180px' });
  const explain = explainBox(L('Pick a preset or write your own code, then press **▶ Run** (Ctrl+Enter). Then use ◀ ▶ to walk through every step.', 'Preset chuno ya apna code likho, phir **▶ Run** (Ctrl+Enter) dabao. Phir ◀ ▶ se har step dekho.'));
  const consoleV = consoleView({ maxHeight: o.consoleMax || '180px' });
  let result = null;
  let preset = null;
  let current = null;
  let currentIndex = -1;
  const listeners = [];

  const player = new Player({
    onStep: (step, i, steps) => {
      current = step;
      currentIndex = i;
      drawCommon(step);
      o.draw(step, i, steps, result);
      inspector.refresh();
    },
    label: (s) => T(s.title),
  });
  player.isBreak = (s) => editor.breakpoints.has(s.line) || s.debugger;
  // Workaround for shared Player scrubber: its own 'input' handler calls pause() (which resets the slider
  // value) before reading it. A capture listener on an ancestor always runs first: read, then jump.
  player.root.addEventListener('input', (e) => {
    if (e.target !== player.scrub) return;
    e.stopPropagation();
    const v = Number(player.scrub.value);
    player.pause();
    player.goto(v);
  }, true);

  function drawCommon(step) {
    editor.clearMarks();
    if (step.line) {
      if (step.nextLine && step.nextLine !== step.line && step.kind !== 'done') editor.mark(step.nextLine, 'next');
      editor.setActiveLine(step.line, step.kind === 'error' || step.kind === 'throw' ? 'error' : 'exec');
    }
    if (step.fnLine) editor.mark(step.fnLine, 'hint');
    explain.set({ title: step.title, text: step.text, icon: ICONS[step.kind] || '💡', kind: step.color === 'err' ? 'close' : step.color === 'ok' ? 'check' : step.color === 'warn' ? 'tick' : step.color === 'loop' ? 'stack' : step.color });
    const lines = result.console.slice(0, step.consoleLen).map((l) => ({ kind: l.kind, text: l.text, tag: l.tag || null }));
    consoleV.render(lines);
  }

  function setBanner(kind, html) {
    banner.className = `bx-banner bx-banner--${kind}`;
    mount(banner, html);
  }

  function loadPreset(id, { keepCode = false } = {}) {
    preset = o.presets.find((p) => p.id === id) || o.presets[0];
    store.set(`${o.key}:preset`, preset.id);
    presetSel.value = preset.id;
    if (!keepCode) editor.setValue(presetCode(preset));
    mount(presetNote, preset.note ? rich(preset.note) : '');
    o.onPreset?.(preset);
  }

  function run(extra = {}) {
    const code = editor.getValue();
    store.set(`${o.key}:code:${preset?.id}`, code);
    runBtn.disabled = true;
    runBtn.textContent = '⏳ Running…';
    setTimeout(() => {
      try {
        const opts = { maxSteps: Number(stepsSel.value) || 5000, maxMs: 2500, html: preset?.html, userEvents: preset?.userEvents, ...(o.runOptions?.() || {}), ...extra };
        result = runTrace(code, opts);
        banner.classList.add('hidden');
        editor.clearMarks();
        if (result.syntaxError) {
          const se = result.syntaxError;
          setBanner('err', [
            h('b', null, `SyntaxError: ${se.message}`),
            se.line ? ` (line ${se.line}${se.col != null ? `, col ${se.col + 1}` : ''})` : '',
            se.hint ? h('div', { class: 'small' }, rich(se.hint)) : null,
            h('div', { class: 'small muted' }, L('The code could not even be parsed, so nothing ran (a JS engine parses the whole script first).', 'Code parse hi nahi hua, isliye kuch bhi execute nahi hua (JS engine pehle poora script parse karta hai).')),
          ]);
          if (se.line) editor.mark(se.line, 'error');
          explain.set({ title: L('SyntaxError — parsing failed', 'SyntaxError — parse fail'), text: `Line ${se.line}: ${se.message}`, icon: '❌', kind: 'close' });
          consoleV.render([{ kind: 'error', text: `Uncaught SyntaxError: ${se.message}`, tag: se.line ? `L${se.line}` : null }]);
          player.load([]);
          o.onResult?.(result);
          return;
        }
        if (result.internalError) {
          setBanner('err', [h('b', null, '⚠️ Interpreter error (lab bug / unsupported feature)'), h('pre', { class: 'small' }, result.internalError.split('\n').slice(0, 3).join('\n'))]);
          console.error(result.internalError);
        } else if (result.stop) {
          setBanner('warn', [
            h('b', null, L('⛔ Simulation stopped: ', '⛔ Simulation roka gaya: ')),
            rich(result.stop.message),
            h('div', { class: 'small muted' }, L('The steps recorded so far can still be replayed below.', 'Jo steps record hue woh neeche replay ho sakte hain.')),
          ]);
        }
        const startAt = extra.startAt ?? 0;
        o.onResult?.(result);
        if (o.interceptRun?.(result)) return;
        player.load(result.steps, { startAt: Math.min(startAt, result.steps.length - 1) });
      } catch (err) {
        console.error(err);
        setBanner('err', [h('b', null, '⚠️ Unexpected error: '), String(err?.message || err)]);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = '▶ Run';
      }
    }, 16);
  }

  // ---- inspector
  const inspBody = h('div', { class: 'bx-insp__body' });
  let sel = null;
  const inspector = {
    root: h('div', { class: 'bx-insp' }, inspBody),
    show(s) {
      sel = s;
      this.refresh();
    },
    refresh() {
      if (!sel || !current) {
        mount(inspBody, h('div', { class: 'faint small' }, rich(L('Click any **stack frame, scope, heap object, queue item or timer** — its full details show up here (for the current step).', 'Kisi bhi **stack frame, scope, heap object, queue item ya timer** pe click karo — uski poori detail yahan dikhegi (current step ke hisaab se).'))));
        return;
      }
      let node;
      if (sel.type === 'obj') node = objectDetails(current, sel.id, { onEnv: (id) => this.show({ type: 'env', id }) });
      else if (sel.type === 'env') node = envDetails(current, sel.id);
      else if (o.inspect) node = o.inspect(sel, current);
      mount(inspBody, h('div', { class: 'row between center' }, h('span', { class: 'tiny faint' }, `step ${currentIndex + 1}`), button('✕', () => this.show(null), { small: true, icon: true, variant: 'ghost', title: 'Clear' })), node || h('div', { class: 'faint' }, L('Not found at this step.', 'Is step pe nahi mila.')));
    },
  };
  const onRef = (ref) => {
    if (ref.startsWith('o')) inspector.show({ type: 'obj', id: Number(ref.slice(1)) });
    else if (ref.startsWith('e')) inspector.show({ type: 'env', id: Number(ref.slice(1)) });
  };

  const resetBtn = button('↺', () => {
    loadPreset(preset.id);
    store.del(`${o.key}:code:${preset.id}`);
    toast(L("The preset's original code is back", 'Preset ka original code wapas aa gaya'), 'ok');
  }, { small: true, icon: true, variant: 'ghost', title: L("Reset: bring back the preset's original code", 'Reset: preset ka original code wapas lao') });
  const toolbar = h('div', { class: 'bx-toolbar' }, presetSel, runBtn, ...(o.toolbar || []), h('span', { class: 'grow' }), resetBtn, stepsSel);
  const left = h('div', { class: 'col gap-8 bx-left' }, toolbar, presetNote, banner, editor.root, player.root, explain.root);

  // initial preset: after a language switch use the previous instance's state, else the last edited code
  const r = o.restore;
  const initial = r?.preset ?? store.get(`${o.key}:preset`, o.presets[0].id);
  loadPreset(o.presets.some((p) => p.id === initial) ? initial : o.presets[0].id);
  if (r && r.preset === preset.id) {
    // edited code is kept as-is; an untouched preset is loaded in the new language (comments/strings translated)
    if (r.modified && typeof r.code === 'string') editor.setValue(r.code);
    if (Array.isArray(r.breakpoints)) {
      editor.breakpoints = new Set(r.breakpoints.filter((n) => Number.isInteger(n)));
      editor.setValue(editor.getValue()); // re-render the gutter
    }
  } else {
    const saved = store.get(`${o.key}:code:${preset.id}`, null);
    if (saved && !isPresetCode(preset, saved)) editor.setValue(saved);
  }

  return {
    left,
    toolbar,
    editor,
    player,
    explain,
    consoleV,
    inspector,
    onRef,
    run,
    loadPreset,
    get result() {
      return result;
    },
    get step() {
      return current;
    },
    get index() {
      return currentIndex;
    },
    get preset() {
      return preset;
    },
    /** JSON-able state for a language switch (see docs/ARCHITECTURE.md "Language switch") */
    state() {
      const code = editor.getValue();
      return { preset: preset?.id, code, modified: !(preset && isPresetCode(preset, code)), step: currentIndex, breakpoints: [...editor.breakpoints] };
    },
    addCleanup(fn) {
      listeners.push(fn);
    },
    destroy() {
      player.destroy();
      listeners.forEach((f) => f());
    },
    /** plain-text context for "Ask Claude" */
    context(extra = '') {
      const s = current;
      const code = editor.getValue();
      let t = `Preset: ${T(preset?.label) || 'custom'}\n\nCode:\n\`\`\`js\n${code}\n\`\`\`\n`;
      if (result?.syntaxError) t += `\nSyntaxError: ${result.syntaxError.message} (line ${result.syntaxError.line})\n`;
      if (s) {
        t += `\nCurrent step ${currentIndex + 1}/${result.steps.length} (line ${s.line ?? '-'}, phase: ${s.phase}, virtual time ${fmtMs(s.time)}):\n${T(s.title)}\n${String(T(s.text)).replace(/\*\*/g, '')}\n`;
        t += `\nCall stack (top first): ${s.stack.length ? [...s.stack].reverse().map((f) => `${f.name}${f.line ? `@L${f.line}` : ''}`).join(' ← ') : '(empty)'}\n`;
        t += `Task queue: ${s.tasks.map((x) => x.label).join(' | ') || '(empty)'}\n`;
        t += `Microtask queue: ${s.microtasks.map((x) => x.label).join(' | ') || '(empty)'}\n`;
        if (s.timers.length) t += `Timers (Web APIs): ${s.timers.map((x) => `#${x.id} ${x.type} ${x.delay}ms fires@${fmtMs(x.fireAt)}`).join(', ')}\n`;
        const out = result.console.slice(0, s.consoleLen).map((l) => `[${l.kind}] ${T(l.text)}`);
        t += `Console so far:\n${out.join('\n') || '(nothing)'}\n`;
      }
      if (result?.stop) t += `\nSimulation stopped: ${String(T(result.stop.message)).replace(/\*\*/g, '')}\n`;
      return t + (extra ? `\n${extra}` : '');
    },
  };
}

/** small label/value stat tile */
export function stat(label, value, kind) {
  return h('div', { class: `bx-stat${kind ? ` k-${kind}` : ''}` }, h('div', { class: 'bx-stat__v' }, value), h('div', { class: 'bx-stat__l' }, label));
}

export { chip, badge };
