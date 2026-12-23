// Runtime: compile the learner's JSX, wire virtual browser + Scheduler + reconciler + tracer + host,
// run it, and keep it "live" (preview clicks / scripted input append new trace steps).
import { transformJSX } from './jsx.js';
import { VirtualBrowser } from './vm.js';
import { createScheduler } from './scheduler.js';
import { createReconciler, short, resetFiberIds } from './reconciler.js';
import { Tracer, elementTree } from './trace.js';
import { createEventSystem, eventPriorityOf, DELEGATED_EVENTS } from './hosts.js';
import * as R from './react.js';
import { DefaultEventPriority, REACT_ELEMENT_TYPE } from './constants.js';
import { bi, L, T, bcat } from './text.js';

/* ------------------------------------------------------------------ stack → user line */
const STACK_PATTERNS = [/<anonymous>:(\d+):(\d+)/, /> Function:(\d+):(\d+)/, /Function:(\d+):(\d+)/, /eval code:(\d+):(\d+)/];
let lineOffset = null;
let linePattern = null;
function calibrate() {
  if (lineOffset !== null) return;
  try {
    // eslint-disable-next-line no-new-func
    const stack = new Function('return new Error("probe").stack')();
    for (const re of STACK_PATTERNS) {
      const m = re.exec(String(stack));
      if (m) {
        linePattern = re;
        lineOffset = Number(m[1]) - 1;
        return;
      }
    }
  } catch {}
  lineOffset = 0;
}
export function userLineFromError(err) {
  calibrate();
  if (!linePattern || !err?.stack) return null;
  const m = linePattern.exec(String(err.stack));
  if (!m) return null;
  const n = Number(m[1]) - lineOffset;
  return n > 0 ? n : null;
}

function fmtArgs(args) {
  return args
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return `${a.name}: ${a.message}`;
      if (a && a.$$typeof === REACT_ELEMENT_TYPE) return short(a);
      try {
        if (typeof a === 'object' && a !== null) {
          const s = JSON.stringify(a, (k, v) => (typeof v === 'function' ? `ƒ ${v.name || 'anonymous'}` : v && v.$$typeof === REACT_ELEMENT_TYPE ? short(v) : v));
          if (s && s.length < 400) return s;
        }
      } catch {}
      return short(a);
    })
    .join(' ');
}

/**
 * Create a lab instance.
 * @param {{code:string, host:any, container:any, level?:number, maxSteps?:number, horizon?:number, liveHorizon?:number}} o
 */
export function createLab({ code, host, container, level = 2, maxSteps = 4000, horizon = 3000, liveHorizon = 1200 }) {
  const compiled = transformJSX(code);
  if (!compiled.ok) return { ok: false, error: compiled.error, compiled };
  // fiber ids restart per lab → the same program gets the same fiber ids on every run (selections survive a
  // language-switch re-run). Only one lab is alive at a time in the UI.
  resetFiberIds();

  const rt = { line: null };
  const componentLines = new Map(compiled.components.map((c) => [c.name, c.line]));
  const tracer = new Tracer({ level, maxSteps, getLine: () => rt.line });
  const vm = new VirtualBrowser({ trace: tracer, onError: (err, info) => reportError(err, info) });
  const scheduler = createScheduler(vm, {});
  const errors = [];

  function reportError(err, info = {}) {
    const line = userLineFromError(err) ?? rt.line;
    const msg = err && err.message !== undefined ? `${err.name || 'Error'}: ${err.message}` : String(err);
    errors.push({ message: msg, line, where: info.where });
    tracer.log('error', `Uncaught ${msg}${info.where ? `  (${info.where})` : ''}`, { line, source: 'runtime' });
    if (tracer.want(1)) tracer.step(1, 'error', { title: `Uncaught error${info.where ? ` — ${info.where}` : ''}`, text: `\`${msg}\``, kind: 'err', line });
  }

  const env = {
    now: () => vm.now,
    cost: (ms) => vm.cost(ms),
    scheduler,
    scheduleMicrotask: (fn, label) => vm.queueMicrotask(fn, label),
    getCurrentEventPriority: () => (vm.currentEvent ? vm.currentEvent.priority : DefaultEventPriority),
    currentEventName: () => vm.currentEvent?.type ?? null,
    line: () => rt.line,
    trace: tracer,
    componentLine: (type) => (type ? componentLines.get(type.displayName || type.name) ?? null : null),
    reactError: (text) => tracer.log('error', text, { source: 'react', line: rt.line }),
    abort: (reason) => vm.abort(reason),
    onUncaughtError: (error, info) => {
      const line = userLineFromError(error) ?? rt.line;
      const msg = error && error.message !== undefined ? `${error.name || 'Error'}: ${error.message}` : String(error);
      errors.push({ message: msg, line, component: info?.componentName });
      tracer.log('error', `Uncaught ${msg}`, { line, source: 'react' });
      tracer.log(
        'error',
        bcat(
          `The above error occurred in the <${info?.componentName || 'Unknown'}> component:\n${info?.stack || ''}\n\nConsider adding an error boundary to your tree to customize error handling behavior. `,
          bi('(React unmounted the whole root.)', '(React ne poora root unmount kar diya.)')
        ),
        { source: 'react', line }
      );
    },
  };
  const reconciler = createReconciler(host, env);
  tracer.attach({ reconciler, scheduler, vm, host, container });
  const events = createEventSystem({ host, reconciler, onHandlerError: (err) => reportError(err, { where: 'event handler' }) });

  /* ---------------------------------------------------------------- user scope */
  const warnedKeyOwners = new Set();
  const currentFiberGetter = () => reconciler.getCurrentFiber();
  function __jsx(line, type, config, ...children) {
    if (type === undefined || type === null) {
      rt.line = line;
    }
    for (const c of children) {
      if (Array.isArray(c)) {
        for (const e of c) {
          if (e && e.$$typeof === REACT_ELEMENT_TYPE && e.key === null) {
            const f = currentFiberGetter();
            const owner = f ? f.type?.displayName || f.type?.name || 'Component' : 'App';
            if (!warnedKeyOwners.has(owner)) {
              warnedKeyOwners.add(owner);
              tracer.log('error', `Warning: Each child in a list should have a unique "key" prop.\n\nCheck the render method of \`${owner}\`. See https://reactjs.org/link/warning-keys for more information.`, { source: 'react', line });
            }
            break;
          }
        }
      }
    }
    const f = currentFiberGetter();
    return R.createElementWithMeta({ line, owner: f ? f.type?.name : null }, type, config, children);
  }
  const loopLimit = 2e7;
  const userConsole = {};
  for (const kind of ['log', 'info', 'warn', 'error', 'debug']) {
    userConsole[kind] = (...args) => tracer.log(kind === 'debug' ? 'log' : kind, fmtArgs(args), { line: rt.line });
  }
  userConsole.table = (d) => tracer.log('log', fmtArgs([d]), { line: rt.line });
  userConsole.dir = userConsole.log;
  userConsole.group = userConsole.log;
  userConsole.groupEnd = () => {};
  userConsole.time = () => {};
  userConsole.timeEnd = () => {};
  userConsole.count = (l = 'default') => tracer.log('log', `${l}: (count)`, { line: rt.line });
  userConsole.clear = () => {};
  userConsole.assert = (cond, ...args) => !cond && tracer.log('error', 'Assertion failed: ' + fmtArgs(args), { line: rt.line });

  let rootHandle = null;
  let userRendered = false;
  function makeRoot() {
    if (!rootHandle) {
      const root = reconciler.createContainer(container);
      rootHandle = {
        _root: root,
        render(el) {
          userRendered = true;
          reconciler.updateContainer(el, root);
        },
        unmount() {
          reconciler.updateContainer(null, root);
        },
      };
    }
    return rootHandle;
  }
  const createRoot = () => makeRoot();
  const H = reconciler.hooks;
  const ReactAPI = {
    createElement: R.createElement,
    cloneElement: R.cloneElement,
    isValidElement: R.isValidElement,
    createContext: R.createContext,
    memo: R.memo,
    lazy: R.lazy,
    Fragment: R.Fragment,
    Suspense: R.Suspense,
    StrictMode: R.StrictMode,
    Children: R.Children,
    startTransition: (fn) => reconciler.startTransition(fn),
    flushSync: (fn) => reconciler.flushSync(fn),
    ...H,
    version: '18.3-mini',
  };
  const fakeFetch = (data, ms = 1000) =>
    new Promise((resolve) => {
      vm.setTimeout(() => resolve(typeof data === 'function' ? data() : data), ms);
    });
  const scope = {
    React: ReactAPI,
    __React: ReactAPI,
    ReactDOM: { createRoot, flushSync: ReactAPI.flushSync, render: (el) => makeRoot().render(el) },
    createRoot,
    __jsx,
    __L: (n) => {
      rt.line = n;
    },
    __G: () => {
      if (++vm.loops > loopLimit) throw new Error(L('A loop ran 20M+ times — infinite loop? (lab safety guard)', 'Loop 20M+ baar chala — infinite loop? (lab ka safety guard)'));
    },
    ...H,
    createContext: R.createContext,
    memo: R.memo,
    lazy: R.lazy,
    Suspense: R.Suspense,
    Fragment: R.Fragment,
    StrictMode: R.StrictMode,
    createElement: R.createElement,
    cloneElement: R.cloneElement,
    isValidElement: R.isValidElement,
    Children: R.Children,
    startTransition: ReactAPI.startTransition,
    flushSync: ReactAPI.flushSync,
    console: userConsole,
    setTimeout: vm.setTimeout.bind(vm),
    clearTimeout: vm.clearTimeout.bind(vm),
    setInterval: vm.setInterval.bind(vm),
    clearInterval: vm.clearInterval.bind(vm),
    requestAnimationFrame: vm.requestAnimationFrame.bind(vm),
    cancelAnimationFrame: vm.cancelAnimationFrame.bind(vm),
    slow: (ms) => vm.cost(Number(ms) || 0),
    sleep: (ms) => fakeFetch(undefined, ms),
    fakeFetch,
    now: () => vm.now,
  };
  const names = Object.keys(scope);
  const dflt = compiled.defaultExport;
  const compNames = [...new Set(compiled.components.map((c) => c.name))].filter((n) => /^[A-Z][\w$]*$/.test(n));
  const tail = `\n;return { __default: ${dflt ? `(typeof ${dflt} !== 'undefined' ? ${dflt} : undefined)` : 'undefined'}, App: (typeof App !== 'undefined' ? App : undefined), __components: { ${compNames.map((n) => `${n}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`).join(', ')} } };`;
  let factory;
  try {
    // eslint-disable-next-line no-new-func
    factory = new Function(...names, '"use strict";' + compiled.code + tail);
  } catch (err) {
    return { ok: false, error: { message: `SyntaxError: ${err.message}`, line: null }, compiled };
  }

  /* ---------------------------------------------------------------- lifecycle */
  let liveAttached = false;
  const listeners = [];
  let onUpdate = null;
  let onLive = null;
  let destroyed = false;

  async function start() {
    vm.addTask({
      kind: 'script',
      time: 0,
      label: '<script> (module evaluate + root.render)',
      fn: () => {
        tracer.step(1, 'script', {
          title: bi('Script start: your module is being evaluated', 'Script start: tumhara module evaluate ho raha hai'),
          text: bi(
            'The browser ran the `<script>` as a **macrotask**. Components get defined (nothing renders yet). Next, `createRoot(container).render(<App />)` is called.',
            'Browser ne `<script>` ko ek **macrotask** ki tarah chalaya. Components define hue (abhi koi render nahi). Ab `createRoot(container).render(<App />)` call hoga.'
          ),
          kind: 'stack',
          line: 1,
        });
        const exportsObj = factory(...names.map((n) => scope[n]));
        // name contexts after their variable (like setting displayName) so the UI says "UserCtx.Provider"
        for (const [n, v] of Object.entries(exportsObj.__components)) {
          if (v && v.$$typeof === Symbol.for('react.context') && !v.displayName) v._name = n;
        }
        if (!userRendered) {
          // default export → App → the last top-level component defined in the file
          const App =
            exportsObj.__default ||
            exportsObj.App ||
            Object.values(exportsObj.__components)
              .reverse()
              .find((c) => typeof c === 'function' || (c && c.$$typeof === Symbol.for('react.memo')));
          if (typeof App !== 'function' && !(App && typeof App === 'object' && App.$$typeof)) {
            throw new Error(L('No component found. Write `function App() { … }` or `export default function …`.', 'Koi component nahi mila. `function App() { … }` ya `export default function …` likho.'));
          }
          rt.line = componentLines.get(App.name ?? App.type?.name) ?? null;
          if (!exportsObj.__default && !exportsObj.App) {
            const nm = App.name || App.type?.name || 'Component';
            tracer.log('info', bi(`No App / default export found — rendering the last component <${nm} /> at the root.`, `Koi App / default export nahi mila — last component <${nm} /> ko root pe render kar rahe hain.`), { source: 'runtime' });
          }
          makeRoot().render(R.createElementWithMeta({ line: rt.line }, App, null, []));
        }
      },
    });
    await vm.run({ until: horizon });
    attachLive();
    return lab;
  }

  function findTarget(spec) {
    if (!spec) return null;
    if (typeof spec !== 'string' && typeof spec === 'object' && (spec.nodeType || spec.type)) {
      if (spec.selector === undefined && spec.text === undefined) return spec;
    }
    const { selector = '*', index = 0 } = typeof spec === 'string' ? { selector: spec } : spec;
    const text = typeof spec === 'string' ? undefined : T(spec.text); // may be bi({ en, hi }) → current language
    let matches = [];
    if (host.kind === 'dom') matches = [...container.querySelectorAll(selector)];
    else {
      const all = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.type !== '#text') all.push(c);
          walk(c);
        }
      };
      walk(container);
      const [tag, id] = selector.split('#');
      matches = all.filter((n) => (tag === '*' || !tag || n.type === tag) && (!id || n.props.id === id));
    }
    if (text != null) matches = matches.filter((n) => (host.kind === 'dom' ? n.textContent : host.textContent(n)).includes(text));
    return matches[index] || null;
  }

  function dispatchNow(type, target, nativeEvent, { live = false } = {}) {
    const priority = eventPriorityOf(type) || DefaultEventPriority;
    vm.currentEvent = { type, priority };
    const handlers = events.collect(target, type);
    const names = handlers.map((h) => `\`${h.name}\``).join(', ');
    const pri = priority === 1 ? 'DiscreteEventPriority → SyncLane' : priority === 4 ? 'ContinuousEventPriority' : 'Default';
    tracer.step(1, 'event', {
      title: `${live ? '🖱 Live' : '⌨ Scripted'} event: ${type} on ${host.describe(target)}`,
      text: bi(
        `The browser dispatched the \`${type}\` event. React has **a single listener on the root container** (event delegation): it walks the **fiber tree** up from the target, collects ${handlers.length ? names : 'no handlers'} and runs them with one **SyntheticEvent**. Priority: **${pri}**. All setState calls inside the handler are **batched**.`,
        `Browser ne \`${type}\` event dispatch kiya. React ka **ek hi listener root container pe** hai (event delegation): woh target se upar **fiber tree** walk karke ${handlers.length ? names : 'koi handler nahi'} ikatthe karta hai aur unhe ek **SyntheticEvent** ke saath chalata hai. Priority: **${pri}**. Handler ke andar ke saare setState **batch** honge.`
      ),
      kind: 'macro',
      line: handlers[0] ? rt.line : null,
    });
    try {
      return events.dispatch(type, target, nativeEvent);
    } finally {
      vm.currentEvent = null;
    }
  }

  /* ---------------------------------------------------------------- live input (+ record / replay) */
  // Every live interaction is reported through onLive(record) so the UI can replay it deterministically
  // after re-running the program (e.g. after a language switch re-mounts the page).
  const kidsOf = (n) => (host.kind === 'dom' ? n.childNodes : n.children) || [];
  /** child-index path from the container down to `node` (null if outside the container) */
  function pathOf(node) {
    const path = [];
    let n = node;
    let guard = 0;
    while (n && n !== container && guard++ < 500) {
      const parent = host.kind === 'dom' ? n.parentNode : n.parent;
      if (!parent) return null;
      path.unshift(Array.prototype.indexOf.call(kidsOf(parent), n));
      n = parent;
    }
    return n === container ? path : null;
  }
  function nodeAtPath(path) {
    let n = container;
    for (const i of path || []) {
      n = kidsOf(n)[i];
      if (!n) return null;
    }
    return n;
  }
  const NATIVE_FIELDS = ['key', 'code', 'clientX', 'clientY', 'shiftKey', 'ctrlKey', 'metaKey', 'altKey', 'timeStamp'];
  function recordOf(type, target, nativeEvent, dispatched) {
    const rec = { type, path: pathOf(target), dispatched };
    if (target && 'value' in target && typeof target.value === 'string') rec.value = target.value;
    if (target && typeof target.checked === 'boolean') rec.checked = target.checked;
    const native = {};
    for (const k of NATIVE_FIELDS) if (nativeEvent?.[k] !== undefined) native[k] = nativeEvent[k];
    rec.native = native;
    return rec;
  }

  /** run one live event: new macrotask → dispatch → drain the event loop for `liveHorizon` ms */
  async function liveEvent(type, target, nativeEvent) {
    const before = tracer.steps.length;
    if (!vm.tasks.some((t) => t.time <= vm.now + 40)) vm.now += 40;
    const task = vm.beginExternalTask('live', `${type} (live click/type)`, { inputAt: vm.now });
    try {
      dispatchNow(type, target, nativeEvent, { live: true });
    } catch (err) {
      reportError(err, { where: 'event' });
    }
    vm.busy = true;
    try {
      await vm.endExternalTask(task);
      await vm.run({ until: vm.now + liveHorizon });
    } finally {
      vm.busy = false;
    }
    return before;
  }

  /** live DOM event from the preview */
  function onDomEvent(e) {
    if (destroyed || !liveAttached) return;
    const type = e.type;
    const handlers = events.collect(e.target, type);
    const props = host.propsOf?.(e.target);
    const controlled = props && ('value' in props || 'checked' in props);
    if (type === 'submit') e.preventDefault();
    if (e.type === 'click' && e.target.closest?.('a[href]')) e.preventDefault();
    if (!handlers.length && !controlled) {
      // no React work, but the DOM state changed (typing into an uncontrolled <input>): remember it
      if ((type === 'input' || type === 'change') && !vm.busy) onLive?.(recordOf(type, e.target, e, false));
      return;
    }
    if (vm.busy) {
      onUpdate?.({ busy: true });
      return;
    }
    onLive?.(recordOf(type, e.target, e, true));
    const before = tracer.steps.length;
    liveEvent(type, e.target, e).finally(() => onUpdate?.({ from: before }));
  }

  /**
   * Replay a record produced by onLive (same program + same earlier interactions → same DOM, so the
   * child-index path finds the same element). Resolves when the simulation has drained.
   */
  async function replayLive(rec) {
    if (destroyed || !rec) return false;
    const target = nodeAtPath(rec.path);
    if (!target) return false;
    if (rec.value !== undefined && 'value' in target) target.value = rec.value;
    if (rec.checked !== undefined && typeof target.checked === 'boolean') target.checked = rec.checked;
    if (!rec.dispatched) return true;
    const nativeEvent = { type: rec.type, target, ...(rec.native || {}), preventDefault() {}, stopPropagation() {} };
    await liveEvent(rec.type, target, nativeEvent);
    return true;
  }

  function attachLive() {
    if (host.kind !== 'dom' || liveAttached || destroyed) return;
    liveAttached = true;
    for (const type of DELEGATED_EVENTS) {
      if (type === 'mousemove' || type === 'pointermove' || type === 'mouseover' || type === 'mouseout' || type === 'wheel' || type === 'scroll') continue;
      const fn = (e) => onDomEvent(e);
      container.addEventListener(type, fn);
      listeners.push([type, fn]);
    }
  }

  /** schedule scripted events (virtual time) then drain */
  async function runScript(script = [], { startAt } = {}) {
    if (!script.length) return;
    const before = tracer.steps.length;
    const t0 = startAt ?? vm.now + 50;
    for (const ev of script) {
      const time = t0 + (ev.at || 0);
      if (ev.type === 'type') {
        const text = String(ev.text || '');
        const every = ev.every ?? 60;
        for (let i = 0; i < text.length; i++) {
          const at = time + i * every;
          vm.scheduleEvent(at, `input "${text.slice(0, i + 1)}"`, () => {
            const target = findTarget(ev.target || 'input');
            if (!target) return;
            const prev = host.kind === 'dom' ? target.value : target.value ?? '';
            const next = (ev.replace && i === 0 ? '' : prev) + text[i];
            target.value = next;
            dispatchNow('input', target, { type: 'input', target, preventDefault() {}, stopPropagation() {} });
          }, { inputAt: at });
        }
      } else {
        vm.scheduleEvent(time, `${ev.type} (scripted)`, () => {
          const target = findTarget(ev.target);
          if (!target) {
            tracer.log('warn', bi(`Script: target not found (${JSON.stringify(ev.target)})`, `Script: target nahi mila (${JSON.stringify(ev.target)})`), { source: 'runtime' });
            return;
          }
          dispatchNow(ev.type, target, { type: ev.type, target, preventDefault() {}, stopPropagation() {} });
        }, { inputAt: time });
      }
    }
    const last = Math.max(...script.map((e) => (e.at || 0) + (e.type === 'type' ? String(e.text || '').length * (e.every ?? 60) : 0)));
    vm.busy = true;
    try {
      await vm.run({ until: t0 + last + liveHorizon });
    } finally {
      vm.busy = false;
    }
    return before;
  }

  async function advance(ms) {
    const before = tracer.steps.length;
    const until = vm.now + ms;
    vm.busy = true;
    try {
      await vm.run({ until });
    } finally {
      vm.busy = false;
    }
    if (vm.now < until) vm.now = until;
    return before;
  }

  function destroy() {
    destroyed = true;
    vm.abort('destroyed');
    for (const [type, fn] of listeners) container.removeEventListener?.(type, fn);
    listeners.length = 0;
  }

  const lab = {
    ok: true,
    compiled,
    tracer,
    vm,
    scheduler,
    reconciler,
    host,
    container,
    errors,
    rt,
    componentLines,
    start,
    runScript,
    advance,
    destroy,
    dispatch: (type, target, nativeEvent) => dispatchNow(type, target, nativeEvent || { type, target, preventDefault() {}, stopPropagation() {} }),
    findTarget,
    elementTree,
    set onUpdate(fn) {
      onUpdate = fn;
    },
    /** called with a JSON-able record for every live preview interaction (see replayLive) */
    set onLive(fn) {
      onLive = fn;
    },
    replayLive,
    pathOf,
    get steps() {
      return tracer.steps;
    },
    get root() {
      return rootHandle?._root ?? null;
    },
  };
  return lab;
}

export { elementTree };
