// Runtime Lab — Browser engine: simulated browser host (HTML event loop, Web APIs, DOM, rendering).
//
// Event loop model (HTML spec, simplified where noted):
//   1. run the oldest runnable task (the whole <script> is the first task)
//   2. microtask checkpoint after every task — and after every callback when the JS stack becomes empty
//   3. rendering opportunity at ~60 Hz vsync (virtual time): rAF callbacks → style → layout → paint → composite
//   4. if nothing is runnable, advance the virtual clock to the next timer / network / input / frame
import { JSObject, JSArray, JSFunction, JSPromise, JSThrow, Abort, isObject, isCallable } from './values.js';
import { Dom, DomNode, parseHTML, parseStyle, matches } from './dom.js';
import { Snapshotter, ser } from './snapshot.js';
import { preview, formatConsoleArgs } from './format.js';
import { envVersion } from './interpreter.js';
import { B, L, T, bi } from './lang.js';

export const FRAME_MS = 1000 / 60;
const STEP_COST = 0.01; // virtual ms per executed JS step (simplified)
const COST_KINDS = new Set(['stmt', 'call', 'return', 'await', 'resume', 'microtask', 'throw', 'yield']);

const fmt = (ms) => (Math.round(ms * 100) / 100).toString();

export class BrowserHost {
  constructor(opts = {}) {
    this.opts = opts;
    this.maxSteps = opts.maxSteps ?? 5000;
    this.maxTasks = opts.maxTasks ?? 400;
    this.maxTime = opts.maxTime ?? 60_000;
    this.maxMicrotasksPerCheckpoint = opts.maxMicrotasks ?? 600;
    this.time = 0;
    this.epochBase = opts.epochBase ?? Date.UTC(2026, 0, 15, 10, 30, 0);
    this.steps = [];
    this.console = [];
    this.timeline = [];
    this.frames = [];
    this.taskQueue = [];
    this.microtasks = [];
    this.timers = new Map();
    this.raf = [];
    this.fetches = [];
    this.listeners = [];
    this.userEvents = (opts.userEvents || []).map((e, i) => ({ ...e, id: i + 1, done: false }));
    this.pendingRejections = [];
    this.phase = 'script';
    this.curTask = null;
    this.curMicro = null;
    this.ids = { timer: 0, task: 0, micro: 0, raf: 0, fetch: 0, listener: 0 };
    this.rootsVer = 0;
    this.nextFrame = FRAME_MS;
    this.frameNo = 0;
    this.renderNeededSince = null;
    this.forcedLayouts = 0;
    this.timerNesting = 0;
    this.longTasks = 0;
    this.tasksRun = 0;
    this.dom = new Dom(opts.html ?? DEFAULT_HTML);
    this.dom.layout();
    this.dom.dirty = { style: false, layout: false, paint: false, composite: false };
    this.dom.layoutVer = 1;
    this.screen = Object.freeze({ tree: this.dom.serialize(), frame: 0, time: 0 });
    this.stopReason = null;
  }

  now() {
    return this.time;
  }
  epochNow() {
    return this.epochBase + this.time;
  }

  // ================================================================== recording
  record(kind, node, info = {}) {
    if (this.steps.length >= this.maxSteps) {
      throw new Abort(
        'steps',
        bi(
          `The trace grew longer than ${this.maxSteps} steps — an infinite loop or a very large loop? (To simulate long CPU work, use \`heavyWork(ms)\`.)`,
          `Trace ${this.maxSteps} steps se lamba ho gaya — kahin infinite loop / bahut bada loop toh nahi? (Long CPU kaam simulate karna ho toh \`heavyWork(ms)\` use karo.)`
        )
      );
    }
    const I = this.I;
    if (COST_KINDS.has(kind)) this.time += STEP_COST;
    let text = info.text || '';
    if (kind !== 'stmt' && I.notes.length) {
      const notes = I.importantNotes();
      const base = text;
      text = B(() => (T(base) ? T(base) + '\n' : '') + notes.map((n) => `• **${T(n.title)}** — ${T(n.text)}`).join('\n'));
    }
    const loc = node?.loc;
    const step = {
      i: this.steps.length,
      kind,
      line: info.line ?? loc?.start.line ?? null,
      col: loc?.start.column ?? null,
      endLine: loc?.end?.line ?? null,
      fnLine: info.fnLine ?? null,
      title: info.title || '',
      text,
      color: info.kind || kindColor(kind, this.phase),
      phase: info.phase === 'creation' ? this.phase : info.phaseOverride || this.phase,
      ecPhase: info.phase === 'creation' ? 'creation' : 'execution',
      time: this.time,
      debugger: !!info.debugger,
      short: !!info.short,
    };
    Object.assign(step, this.stateSnapshot());
    this.steps.push(Object.freeze(step));
    I.notes = [];
    return step;
  }

  stateSnapshot() {
    const I = this.I;
    const stack = I.stack.map((f) =>
      Object.freeze({
        id: f.id,
        name: f.kind === 'global' ? '(global)' : f.name,
        kind: f.kind,
        line: f.line ?? null,
        envId: f.env ? f.env.id : null,
        varEnvId: f.varEnv ? f.varEnv.id : null,
        thisV: f.kind === 'native' ? null : thisOf(f),
        thisReason: f.thisReason || '',
        ecPhase: f.phase || 'execution',
        reason: f.reason || '',
        async: !!f.isAsync,
        gen: !!f.isGenerator,
        callLine: f.callLine ?? null,
        fnId: f.fn && !f.fn.builtin ? f.fn.id : null,
        returning: f.returning ? ser(f.returning.value) : null,
      })
    );
    const roots = this.collectRoots();
    const key = `${I.realm.heapVer}|${envVersion()}|${I.stack.map((f) => `${f.id}:${f.env?.id}`).join(',')}|${[...I.suspended].map((f) => f.id).join(',')}|${this.rootsVer}`;
    const mem = this.snap.take(roots, key);
    const rootList = [];
    rootList.push({ type: 'env', id: I.globalEnv.id, label: 'Global scope' });
    for (const f of I.stack) if (f.env) rootList.push({ type: 'env', id: f.env.id, label: `stack: ${f.name}` });
    for (const f of I.suspended) if (f.env) rootList.push({ type: 'env', id: f.env.id, label: `suspended: ${f.name}` });
    for (const o of roots.objects) rootList.push({ type: 'obj', id: o.id, label: o.rootLabel || 'host' });
    for (const e of roots.envs) rootList.push({ type: 'env', id: e.id, label: 'host' });
    const suspended = [...I.suspended].map((f) =>
      Object.freeze({ id: f.id, name: f.name, line: f.awaiting?.node?.loc?.start.line ?? f.line, kind: f.isGenerator ? 'generator' : 'async', promiseId: f.awaiting?.promise?.id ?? null, envId: f.env?.id ?? null })
    );
    return {
      stack: Object.freeze(stack),
      envs: mem.envs,
      heap: mem.heap,
      roots: Object.freeze(rootList),
      timers: Object.freeze([...this.timers.values()].map((t) => Object.freeze({ id: t.id, type: t.type, delay: t.delay, fireAt: t.fireAt, registeredAt: t.registeredAt, cb: t.cbLabel, cbId: t.cb?.builtin ? null : t.cb?.id, line: t.line, state: t.state, clamped: !!t.clamped }))),
      fetches: Object.freeze(this.fetches.map((f) => Object.freeze({ id: f.id, url: f.url, startAt: f.startAt, doneAt: f.doneAt, state: f.state, line: f.line, kind: f.kind }))),
      listeners: Object.freeze(this.listeners.map((l) => Object.freeze({ id: l.id, target: l.targetLabel, type: l.type, cb: l.cbLabel, cbId: l.fn?.builtin ? null : l.fn?.id, line: l.line }))),
      raf: Object.freeze(this.raf.map((r) => Object.freeze({ id: r.id, cb: r.cbLabel, cbId: r.fn?.id, line: r.line }))),
      tasks: Object.freeze(this.taskQueue.map((t) => Object.freeze({ id: t.id, source: t.source, label: t.label, line: t.line ?? null, cbId: t.cbId ?? null, at: t.queuedAt }))),
      microtasks: Object.freeze(this.microtasks.map((m) => Object.freeze({ id: m.id, kind: m.kind, label: m.label, line: m.fnLine ?? null, fnName: m.fnName || '', promiseId: m.promiseId ?? null, handlerId: m.handlerId ?? null, at: m.queuedAt }))),
      current: Object.freeze({
        task: this.curTask ? Object.freeze({ id: this.curTask.id, source: this.curTask.source, label: this.curTask.label }) : null,
        micro: this.curMicro ? Object.freeze({ id: this.curMicro.id, kind: this.curMicro.kind, label: this.curMicro.label }) : null,
      }),
      suspended: Object.freeze(suspended),
      consoleLen: this.console.length,
      timelineLen: this.timeline.length,
      framesLen: this.frames.length,
      openTask: this.openEvent ? Object.freeze({ ...this.openEvent }) : null,
      dom: this.domTree(),
      screen: this.screen,
      render: Object.freeze({
        dirty: Object.freeze({ ...this.dom.dirty }),
        needsRender: this.needsRender(),
        frame: this.frameNo,
        nextFrame: this.nextFrame,
        forcedLayouts: this.forcedLayouts,
        layouts: this.dom.layoutCount,
        since: this.renderNeededSince,
      }),
    };
  }

  domTree() {
    const d = this.dom;
    if (this._domTree && this._domTreeKey === `${d.ver}:${d.layoutVer}`) return this._domTree;
    d._ser = null;
    this._domTree = d.serialize();
    this._domTreeKey = `${d.ver}:${d.layoutVer}`;
    return this._domTree;
  }

  collectRoots() {
    const objects = [];
    const envs = [];
    const add = (o, label) => {
      if (o instanceof JSObject && !o.builtin) {
        o.rootLabel = label;
        objects.push(o);
      }
    };
    for (const t of this.timers.values()) {
      add(t.cb, `timer #${t.id} callback`);
      t.args.forEach((a) => add(a, `timer #${t.id} arg`));
    }
    for (const t of this.taskQueue) {
      add(t.fn, `task ${t.id}`);
      if (t.cap) add(t.cap.promise, `task ${t.id}`);
    }
    for (const m of this.microtasks) {
      if (m.handlerId != null) add(this.I.realm.heap.get(m.handlerId), `microtask ${m.id}`);
      if (m.argument !== undefined) add(m.argument, `microtask ${m.id} value`);
    }
    for (const r of this.raf) add(r.fn, `rAF #${r.id}`);
    for (const l of this.listeners) {
      add(l.fn, `listener ${l.type}`);
      if (l.node?.wrapper) add(l.node.wrapper, 'DOM (listener target)');
    }
    for (const f of this.fetches) if (f.cap) add(f.cap.promise, `fetch #${f.id}`);
    // DOM wrappers of nodes still in the document are reachable from `document`
    for (const n of this.dom.document.walk()) if (n.wrapper) add(n.wrapper, 'document (DOM tree)');
    return { objects, envs };
  }

  touchRoots() {
    this.rootsVer++;
  }

  // ================================================================== console
  log(level, args, info, text) {
    const line = info?.node?.loc?.start.line ?? this.I.frame?.line ?? null;
    const entry = Object.freeze({ kind: level === 'debug' ? 'log' : level, text, tag: line ? `L${line}` : '', line, time: this.time, step: this.steps.length, plain: args.every((a) => !isObject(a)) });
    this.console.push(entry);
    const short = text.length > 80 ? text.slice(0, 79) + '…' : text;
    this.I.note(`console.${level} → "${short}"`, bi(`Printed to the console: \`${short}\`.`, `Console mein print hua: \`${short}\`.`), level === 'error' ? 'err' : level === 'warn' ? 'warn' : 'stack', { primary: false });
  }
  sys(text, kind = 'sys') {
    this.console.push(Object.freeze({ kind, text, tag: '', line: null, time: this.time, step: this.steps.length }));
  }

  // ================================================================== globals
  installGlobals(I) {
    this.I = I;
    this.snap = new Snapshotter(I, this);
    const G = I.globalObj;
    const X = I.intrinsics;
    const def = (name, v) => G.props.set(name, { value: v, writable: true, enumerable: false, configurable: true });
    const fn = (name, len, impl, opts) => I.fn(name, len, impl, opts);
    const self = this;
    const cbLabel = (f) => (isCallable(f) ? (f.name ? f.name : I.srcOf(f.node, 36) || 'anonymous') : preview(f, 0));
    const lineOf = (info) => info?.node?.loc?.start.line ?? I.frame?.line ?? null;
    const num = (v, d = 0) => {
      if (v === undefined) return d;
      const n = I.drive(I.toNumber(v));
      return Number.isFinite(n) ? n : d;
    };
    const str = (v) => (typeof v === 'string' ? v : I.drive(I.toString(v)));

    // ---------------------------------------------------------------- timers
    const setTimer = (type) => (_t, [cb, delay, ...args], info) => {
      if (!isCallable(cb)) I.throwError('TypeError', `Failed to execute '${type === 'interval' ? 'setInterval' : 'setTimeout'}' on 'Window': parameter 1 is not of type 'Function' (code strings are disabled in this lab).`, info?.node);
      let d = Math.max(0, num(delay));
      const nesting = self.timerNesting;
      let clamped = false;
      if (nesting > 5 && d < 4) {
        d = 4;
        clamped = true;
      }
      const id = ++self.ids.timer;
      const t = { id, type, cb, args, delay: d, requested: num(delay), registeredAt: self.time, fireAt: self.time + d, line: lineOf(info), cbLabel: cbLabel(cb), state: 'waiting', nesting: nesting + 1, clamped };
      self.timers.set(id, t);
      self.touchRoots();
      const name = type === 'interval' ? 'setInterval' : 'setTimeout';
      I.note(
        `${name}(${t.cbLabel}, ${fmt(d)}) → Web API (timer #${id})`,
        B(() =>
          L(
            `\`${name}\` is not part of the JS engine — it is the **browser's Timer Web API**. The browser started timer #${id} (${fmt(d)}ms${clamped ? ', **4ms clamp** because the nesting level is > 5' : ''}). The callback does **not** run now: when the timer expires it goes to the **task queue**, and it runs once the call stack is empty and the event loop picks it up.`,
            `\`${name}\` JS engine ka part nahi hai — ye **browser ka Timer Web API** hai. Browser ne timer #${id} start kiya (${fmt(d)}ms${clamped ? ', **4ms clamp** kyunki nesting level > 5' : ''}). Callback abhi **nahi** chalega: timer khatam hone pe ye **task queue** mein jayega, aur tab chalega jab call stack khaali ho aur event loop use uthaye.`
          ) + (d === 0 ? L(' (0ms does not mean "immediately" — it means "as soon as possible, but in a new task".)', ' (0ms ka matlab "turant" nahi — "jitna jaldi ho sake, lekin ek naye task mein".)') : '')
        ),
        'webapi',
        { primary: true }
      );
      return id;
    };
    const clearTimer = (_t, [id]) => {
      const n = num(id, -1);
      const t = self.timers.get(n);
      if (t) {
        self.timers.delete(n);
        const qi = self.taskQueue.findIndex((x) => x.timerId === n);
        if (qi >= 0) self.taskQueue.splice(qi, 1);
        self.touchRoots();
        I.note(
          `clear${t.type === 'interval' ? 'Interval' : 'Timeout'}(${n})`,
          bi(
            `Timer #${n} was cancelled${qi >= 0 ? ' (its task was already waiting in the task queue — that was removed too)' : ''} — the callback will never run.`,
            `Timer #${n} cancel ho gaya${qi >= 0 ? ' (uska task queue mein wait kar raha tha, woh bhi hata diya)' : ''} — callback kabhi nahi chalega.`
          ),
          'webapi',
          { primary: true }
        );
      }
      return undefined;
    };
    def('setTimeout', fn('setTimeout', 2, setTimer('timeout')));
    def('setInterval', fn('setInterval', 2, setTimer('interval')));
    def('clearTimeout', fn('clearTimeout', 1, clearTimer));
    def('clearInterval', fn('clearInterval', 1, clearTimer));

    // ---------------------------------------------------------------- microtasks
    def('queueMicrotask', fn('queueMicrotask', 1, (_t, [cb], info) => {
      if (!isCallable(cb)) I.throwError('TypeError', "Failed to execute 'queueMicrotask' on 'Window': The callback provided as parameter 1 is not a function.", info?.node);
      self.enqueueMicrotask({
        kind: 'microtask',
        label: `queueMicrotask: ${cbLabel(cb)}`,
        fnName: cb.name,
        fnLine: cb.node?.loc?.start.line,
        handlerId: cb.id,
        run() {
          self.invokeCallback(cb, undefined, [], 'microtask');
        },
      });
      I.note('queueMicrotask → microtask queue', bi('The callback went straight to the **microtask queue** — it runs as soon as the current task/script finishes (**before** rendering or the next task).', 'Callback seedha **microtask queue** mein gaya — current task/script khatam hote hi (render ya agle task se **pehle**) chalega.'), 'micro', { primary: true });
      return undefined;
    }));

    // ---------------------------------------------------------------- rAF
    def('requestAnimationFrame', fn('requestAnimationFrame', 1, (_t, [cb], info) => {
      if (!isCallable(cb)) I.throwError('TypeError', "Failed to execute 'requestAnimationFrame' on 'Window': The callback provided as parameter 1 is not a function.", info?.node);
      const id = ++self.ids.raf;
      self.raf.push({ id, fn: cb, cbLabel: cbLabel(cb), line: lineOf(info) });
      self.markRenderNeeded();
      self.touchRoots();
      I.note(
        `requestAnimationFrame → rAF list (#${id})`,
        bi(
          `The callback went into the list of **animation frame callbacks**. That is neither the task queue nor the microtask queue — it runs at the next **rendering opportunity** (next frame, ~${fmt(self.nextFrame)}ms), **right before style/layout/paint**.`,
          `Callback **animation frame callbacks** ki list mein gaya. Ye na task queue hai na microtask queue — ye agle **rendering opportunity** (next frame, ~${fmt(self.nextFrame)}ms) pe **style/layout/paint se theek pehle** chalega.`
        ),
        'render',
        { primary: true }
      );
      return id;
    }));
    def('cancelAnimationFrame', fn('cancelAnimationFrame', 1, (_t, [id]) => {
      const n = num(id, -1);
      const i = self.raf.findIndex((r) => r.id === n);
      if (i >= 0) {
        self.raf.splice(i, 1);
        self.touchRoots();
        I.note(`cancelAnimationFrame(${n})`, bi('Removed the rAF callback from the list.', 'rAF callback list se hata diya.'), 'render');
      }
      return undefined;
    }));

    // ---------------------------------------------------------------- performance / heavyWork / alert
    const perf = new JSObject(I.realm, X.ObjectPrototype, 'Performance');
    perf.props.set('now', { value: fn('now', 0, () => Math.round(self.time * 1000) / 1000), writable: true, enumerable: false, configurable: true });
    def('performance', perf);
    def('heavyWork', fn('heavyWork', 1, (_t, [ms], info) => {
      const d = Math.max(0, Math.min(10_000, num(ms, 0)));
      const start = self.time;
      self.time += d;
      self.timeline.push({ type: 'heavy', start, end: self.time, label: `heavyWork(${fmt(d)})`, line: lineOf(info), step: self.steps.length });
      I.note(
        `heavyWork(${fmt(d)}) — main thread ${fmt(d)}ms busy`,
        bi(
          `**Simulated CPU-heavy work** (like a big loop / JSON parse): the virtual clock jumped **${fmt(d)}ms** in a single step. Meanwhile the main thread is busy: no timer callbacks, no click handlers, no rendering — the page looks **frozen**.${d >= 50 ? ' This is a **long task** (>50ms).' : ''}`,
          `**Simulated CPU-heavy kaam** (jaise bada loop / JSON parse): virtual clock ek hi step mein **${fmt(d)}ms** aage gaya. Is dauraan main thread busy hai: na koi timer callback, na click handler, na rendering — page **freeze** dikhta hai.${d >= 50 ? ' Ye **long task** (>50ms) hai.' : ''}`
        ),
        'warn',
        { primary: true }
      );
      return undefined;
    }));
    def('alert', fn('alert', 1, (_t, [msg], info) => {
      self.log('warn', [], info, `[alert] ${msg === undefined ? '' : str(msg)}`);
      I.note('alert()', bi('In a real browser `alert()` **blocks** the main thread until the user presses OK (here it is only shown in the console).', '`alert()` real browser mein main thread ko **block** kar deta hai jab tak user OK na dabaye (yahan sirf console mein dikhaya).'), 'warn');
      return undefined;
    }));

    // ---------------------------------------------------------------- fetch (simulated network)
    const RespP = new JSObject(I.realm, X.ObjectPrototype, 'Response');
    const bodyMethod = (kind) => fn(kind, 0, (t, _a, info) => {
      if (!t?.fetchBody) I.throwError('TypeError', 'Illegal invocation', info?.node);
      const cap = I.newPromiseCapability();
      if (t.bodyUsed) {
        I.drive(I.call(cap.reject, undefined, [I.makeError('TypeError', `Failed to execute '${kind}' on 'Response': body stream already read`)]));
        return cap.promise;
      }
      t.bodyUsed = true;
      const f = t.fetchBody;
      const id = ++self.ids.fetch;
      self.fetches.push({ id, url: f.url, startAt: self.time, doneAt: self.time + 1, state: 'reading body', cap, kind: 'body', line: lineOf(info), run: () => {
        let v;
        if (kind === 'text') v = typeof f.data === 'string' ? f.data : JSON.stringify(f.data);
        else if (typeof f.data === 'string') {
          try {
            v = I.jsonToValue(JSON.parse(f.data));
          } catch (e) {
            I.drive(I.call(cap.reject, undefined, [I.makeError('SyntaxError', `Unexpected token in JSON: ${e.message}`)]));
            return;
          }
        } else v = I.jsonToValue(f.data);
        I.drive(I.call(cap.resolve, undefined, [v]));
      } });
      self.touchRoots();
      I.note(
        `response.${kind}() → body stream read`,
        bi(
          `The body is a **stream**, so \`${kind}()\` also returns a **promise**. Reading the body is network/stream work → when it completes (here ~1ms later) a task resolves the promise.`,
          `Body ek **stream** hai, isliye \`${kind}()\` bhi **promise** deta hai. Body padhna network/stream ka kaam hai → complete hone pe (yahan ~1ms baad) ek task promise resolve karega.`
        ),
        'webapi',
        { primary: true }
      );
      return cap.promise;
    });
    RespP.props.set('json', { value: bodyMethod('json'), writable: true, enumerable: false, configurable: true });
    RespP.props.set('text', { value: bodyMethod('text'), writable: true, enumerable: false, configurable: true });
    def('fetch', fn('fetch', 1, (_t, [url, opts], info) => {
      const u = url === undefined ? 'undefined' : str(url);
      const getOpt = (k) => (isObject(opts) ? I.drive(I.get(opts, k)) : undefined);
      const latency = Math.max(0, Math.min(30_000, num(getOpt('latency'), 150)));
      const status = num(getOpt('status'), 200);
      const fail = I.toBoolean(getOpt('fail'));
      let data = getOpt('data') ?? getOpt('response');
      if (data !== undefined) data = toPlain(I, data);
      else data = mockData(u);
      const cap = I.newPromiseCapability();
      const id = ++self.ids.fetch;
      self.fetches.push({ id, url: u, startAt: self.time, doneAt: self.time + latency, state: 'in flight', cap, line: lineOf(info), kind: 'request', run: () => {
        if (fail) {
          I.drive(I.call(cap.reject, undefined, [I.makeError('TypeError', 'Failed to fetch')]));
          return;
        }
        const r = new JSObject(I.realm, RespP, 'Response');
        r.fetchBody = { url: u, data };
        I.createDataProperty(r, 'ok', status >= 200 && status < 300);
        I.createDataProperty(r, 'status', status);
        I.createDataProperty(r, 'url', u);
        I.drive(I.call(cap.resolve, undefined, [r]));
      } });
      self.touchRoots();
      I.note(
        `fetch("${u}") → Network (Web API)`,
        bi(
          `The request was handed to the browser's **network stack** (~${fmt(latency)}ms latency, simulated). JS did not stop — \`fetch\` immediately returned a **pending promise** (#${cap.promise.id}). When the response arrives, a **task** resolves that promise, and then the \`.then\` callbacks become microtasks.`,
          `Request browser ke **network stack** ko diya gaya (~${fmt(latency)}ms latency, simulated). JS ruka nahi — \`fetch\` ne turant ek **pending promise** (#${cap.promise.id}) return kiya. Response aane pe ek **task** us promise ko resolve karega, phir \`.then\` callbacks microtasks banenge.`
        ),
        'webapi',
        { primary: true }
      );
      return cap.promise;
    }));

    // ---------------------------------------------------------------- DOM bindings
    installDom(I, this, { def, fn, cbLabel, lineOf, num, str });
  }

  markRenderNeeded() {
    if (this.renderNeededSince == null) this.renderNeededSince = this.time;
  }
  needsRender() {
    return this.raf.length > 0 || this.dom.needsRender;
  }

  // ================================================================== queues
  enqueueMicrotask(job) {
    job.id = `M${++this.ids.micro}`;
    job.queuedAt = this.time;
    this.microtasks.push(job);
    this.touchRoots();
  }

  enqueueTask(task) {
    task.id = `T${++this.ids.task}`;
    task.queuedAt = this.time;
    if (task.source === 'input') {
      // Chrome's scheduler gives user input priority over other task sources (implementation detail)
      const i = this.taskQueue.findIndex((t) => t.source !== 'input');
      if (i < 0) this.taskQueue.push(task);
      else this.taskQueue.splice(i, 0, task);
    } else this.taskQueue.push(task);
    this.touchRoots();
    return task;
  }

  trackRejection(p, op) {
    if (op === 'reject') this.pendingRejections.push(p);
    else {
      const i = this.pendingRejections.indexOf(p);
      if (i >= 0) this.pendingRejections.splice(i, 1);
      if (p.reportedUnhandled) {
        p.reportedUnhandled = false;
        this.sys(bi(`(rejectionhandled) a handler was attached to Promise #${p.id} later`, `(rejectionhandled) Promise #${p.id} ka handler baad mein laga`), 'sys');
      }
    }
  }

  /** invoke a host callback (timer, listener, rAF…). Runs a microtask checkpoint if the stack becomes empty. */
  invokeCallback(fn, thisArg, args, reason, label) {
    const I = this.I;
    let threw = null;
    try {
      I.drive(I.call(fn, thisArg, args, { reason, node: null }));
    } catch (e) {
      if (e instanceof JSThrow) threw = e;
      else throw e;
    } finally {
      I.stack.length = 0;
    }
    if (threw) this.reportUncaught(threw.value, label);
    if (I.stack.length === 0 && reason !== 'microtask') this.microtaskCheckpoint(bi(`callback ${label || ''} finished → call stack empty`, `callback ${label || ''} khatam → call stack khaali`));
  }

  reportUncaught(value, where) {
    const I = this.I;
    let text;
    text = `Uncaught ${preview(value, 1, false)}`;
    this.console.push(Object.freeze({ kind: 'error', text, tag: '', line: null, time: this.time, step: this.steps.length }));
    this.record('error', null, {
      title: `❌ Uncaught ${isObject(value) && value.errorData ? preview(value, 1, true) : preview(value, 1, true)}`,
      text: bi(
        `Nobody \`catch\`-ed the exception, so the browser **reported** it in the console and ${where === 'script' ? 'the **rest of the script was skipped**' : 'this callback stopped right there'}. But **the event loop does not stop** — timers / promises / listeners registered earlier still run.`,
        `Exception ko kisi ne \`catch\` nahi kiya, isliye browser ne use console mein **report** kiya aur ${where === 'script' ? 'script ka **baaki code skip** ho gaya' : 'ye callback wahin ruk gaya'}. Lekin **event loop nahi rukta** — pehle se registered timers / promises / listeners aage bhi chalenge.`
      ),
      kind: 'err',
    });
  }

  microtaskCheckpoint(why) {
    if (this.inCheckpoint) return;
    this.inCheckpoint = true;
    const prevPhase = this.phase;
    try {
      if (this.microtasks.length) {
        this.phase = 'microtasks';
        this.record('checkpoint', null, {
          title: `Microtask checkpoint (${this.microtasks.length} queued)`,
          text: B(() =>
            (why ? `${T(why)}. ` : '') +
            L(
              'Now the **microtask checkpoint**: the microtask queue is **drained completely** — new microtasks queued meanwhile also run in this same checkpoint. Only after that does the event loop look at the next task / render.',
              'Ab **microtask checkpoint**: microtask queue ko **poora khaali** kiya jayega — beech mein jo naye microtasks aayenge woh bhi isi checkpoint mein chalenge. Iske baad hi event loop agla task / render dekhega.'
            )
          ),
          kind: 'micro',
        });
      }
      let count = 0;
      while (this.microtasks.length) {
        if (++count > this.maxMicrotasksPerCheckpoint) {
          throw new Abort(
            'starve',
            bi(
              `Microtasks are **starving** the event loop: ${this.maxMicrotasksPerCheckpoint}+ microtasks ran in a single checkpoint and the queue never empties. A real browser page would **freeze** right here (no tasks, no rendering).`,
              `Microtasks event loop ko **starve** kar rahe hain: ek hi checkpoint mein ${this.maxMicrotasksPerCheckpoint}+ microtasks chal gaye aur queue khaali hi nahi ho rahi. Real browser mein page yahin **freeze** ho jata (na task, na render).`
            )
          );
        }
        const job = this.microtasks.shift();
        this.touchRoots();
        this.phase = 'microtasks';
        this.curMicro = job;
        const before = this.steps.length;
        const start = this.time;
        this.openEvent = { type: 'micro', start, label: job.label };
        try {
          job.run();
        } catch (e) {
          if (e instanceof JSThrow) {
            this.I.stack.length = 0;
            this.reportUncaught(e.value, 'microtask');
          } else throw e;
        }
        this.I.stack.length = 0;
        this.curMicro = null;
        if (this.steps.length === before) {
          this.record('microtask', null, { title: `Microtask: ${job.label}`, text: bi(`**${job.label}** ran from the microtask queue.`, `Microtask queue se **${job.label}** chala.`), kind: 'micro' });
        }
        this.time = Math.max(this.time, start + 0.005);
        this.timeline.push({ type: 'micro', start, end: this.time, label: job.label, step: before });
        this.openEvent = null;
      }
      this.notifyRejections();
    } finally {
      this.inCheckpoint = false;
      this.phase = prevPhase;
      this.curMicro = null;
    }
  }

  notifyRejections() {
    if (!this.pendingRejections.length) return;
    const list = this.pendingRejections.splice(0);
    for (const p of list) {
      if (p.isHandled) continue;
      p.reportedUnhandled = true;
      const ev = this.listeners.filter((l) => l.isWindow && l.type === 'unhandledrejection');
      if (ev.length) {
        const e = this.makeEvent('unhandledrejection', null, { promise: p, reason: p.result });
        for (const l of ev) this.invokeCallback(l.fn, this.I.globalObj, [e], 'event', 'unhandledrejection');
        if (e.defaultPrevented) continue;
      }
      const text = `Uncaught (in promise) ${preview(p.result, 1, false)}`;
      this.console.push(Object.freeze({ kind: 'error', text, tag: '', line: null, time: this.time, step: this.steps.length }));
      this.record('error', null, {
        title: '❌ Unhandled promise rejection',
        text: bi(
          `Promise #${p.id} was **rejected** and by the end of the microtask checkpoint no \`.catch\`/rejection handler was attached → the browser reported **"Uncaught (in promise)"** (and fires the \`unhandledrejection\` event). Fix: \`.catch(...)\` at the end of the chain, or \`try/await/catch\`.`,
          `Promise #${p.id} **reject** hua aur microtask checkpoint ke end tak uspe koi \`.catch\`/rejection handler nahi laga → browser ne **"Uncaught (in promise)"** report kiya (aur \`unhandledrejection\` event fire hota hai). Fix: chain ke end mein \`.catch(...)\` ya \`try/await/catch\`.`
        ),
        kind: 'err',
      });
    }
  }

  // ================================================================== event loop
  run(ast) {
    const I = this.I;
    let error = null;
    try {
      // Task 1: the script itself
      this.phase = 'script';
      const scriptTask = { id: `T${++this.ids.task}`, source: 'script', label: '<script>' };
      this.curTask = scriptTask;
      this.openEvent = { type: 'task', start: 0, label: '<script>' };
      let threw = null;
      try {
        I.drive(I.evalProgram(ast));
      } catch (e) {
        if (e instanceof JSThrow) threw = e;
        else throw e;
      }
      I.stack.length = 0;
      if (threw) this.reportUncaught(threw.value, 'script');
      else
        this.record('task-end', null, {
          title: bi('Script finished → call stack empty', 'Script khatam → call stack khaali'),
          text: bi(
            'The whole script (the first **task**) has run; the global execution context left the stack. Now the event loop first drains the **microtask queue**, then the next task / rendering.',
            'Poora script (pehla **task**) chal gaya; global execution context stack se hat gaya. Ab event loop pehle **microtask queue** khaali karega, phir agla task / rendering.'
          ),
          kind: 'stack',
        });
      this.microtaskCheckpoint(bi('Script task finished', 'Script task khatam'));
      this.endTask(scriptTask, 0);
      this.fireLoadEvents();
      this.loop();
    } catch (e) {
      if (e instanceof Abort) {
        this.stopReason = { code: e.code, message: e.text ?? e.message };
        error = null;
      } else if (e instanceof RangeError && /call stack/i.test(e.message)) {
        this.stopReason = { code: 'native-stack', message: bi("The interpreter's native stack overflowed (very deep recursion). Simulation stopped.", 'Interpreter ka native stack bhar gaya (bahut gehri recursion). Simulation roka gaya.') };
      } else {
        error = e;
      }
    }
    if (this.stopReason) {
      const msg = this.stopReason.message;
      this.sys(B(() => `⛔ ${stripMd(T(msg))}`), 'warn');
      try {
        this.steps.length = Math.min(this.steps.length, this.maxSteps - 1);
        I.stack.length = 0;
        this.phase = 'stopped';
        this.recordFinal('limit', bi('⛔ Simulation stopped', '⛔ Simulation roka gaya'), this.stopReason.message, 'err');
      } catch {}
    }
    return error;
  }

  recordFinal(kind, title, text, color) {
    const saved = this.maxSteps;
    this.maxSteps = Infinity;
    this.record(kind, null, { title, text, kind: color });
    this.maxSteps = saved;
  }

  endTask(task, start) {
    this.timeline.push({ type: task.source === 'script' ? 'script' : 'task', start, end: Math.max(this.time, start + 0.01), label: task.label, step: task.step ?? 0, long: this.time - start > 50 });
    if (this.time - start > 50) this.longTasks++;
    this.openEvent = null;
    this.curTask = null;
    this.tasksRun++;
  }

  fireLoadEvents() {
    for (const type of ['DOMContentLoaded', 'load']) {
      const ls = this.listeners.filter((l) => l.type === type);
      if (!ls.length) continue;
      this.enqueueTask({ source: 'event', label: `${type} event`, run: () => this.dispatch(type === 'load' ? null : this.dom.document, type, { trusted: true }) });
    }
  }

  loop() {
    const I = this.I;
    for (;;) {
      if (this.tasksRun > this.maxTasks) throw new Abort('tasks', bi(`${this.maxTasks}+ tasks have run — maybe a \`setInterval\` / rAF loop never stops. Simulation stopped here.`, `${this.maxTasks}+ tasks chal chuke — shayad \`setInterval\` / rAF loop kabhi band nahi hota. Simulation yahan roka.`));
      if (this.time > this.maxTime) throw new Abort('time', bi(`Virtual time went past ${this.maxTime / 1000}s — simulation stopped here.`, `Virtual time ${this.maxTime / 1000}s se aage chala gaya — simulation yahan roka.`));
      this.expire();
      if (this.renderDue()) {
        this.renderFrame();
        continue;
      }
      if (this.taskQueue.length) {
        this.runTask(this.taskQueue.shift());
        continue;
      }
      // idle → advance the clock to the next interesting moment
      const next = this.nextEventTime();
      if (next === Infinity) break;
      const from = this.time;
      this.time = Math.max(this.time, next);
      this.phase = 'idle';
      this.idleSince = from;
      this.timeline.push({ type: 'idle', start: from, end: this.time, label: 'idle' });
    }
    this.phase = 'done';
    const nl = this.listeners.length;
    const total = fmt(this.time);
    this.recordFinal(
      'done',
      bi('✅ Event loop idle — all done', '✅ Event loop idle — sab khatam'),
      bi(
        `Call stack empty, task queue empty, microtask queue empty, no timer/request pending${nl ? `. ${nl} event listener(s) are still registered — the event loop now **waits** for user input (try "Simulate click" above)` : ''}. Total virtual time: **${total}ms**.`,
        `Call stack khaali, task queue khaali, microtask queue khaali, koi timer/request pending nahi${nl ? `. ${nl} event listener(s) abhi bhi registered hain — event loop ab user input ka **wait** karega (upar "Simulate click" try karo)` : ''}. Total virtual time: **${total}ms**.`
      ),
      'ok'
    );
  }

  nextEventTime() {
    let next = Infinity;
    for (const t of this.timers.values()) if (t.state === 'waiting') next = Math.min(next, t.fireAt);
    for (const f of this.fetches) next = Math.min(next, f.doneAt);
    for (const u of this.userEvents) if (!u.done) next = Math.min(next, u.at);
    if (this.needsRender()) next = Math.min(next, Math.max(this.nextFrame, this.time));
    return next;
  }

  /** move expired timers / finished network requests / due input into the task queue */
  expire() {
    const I = this.I;
    const due = [];
    for (const t of this.timers.values()) if (t.state === 'waiting' && t.fireAt <= this.time + 1e-9) due.push({ at: t.fireAt, seq: t.id, kind: 'timer', t });
    for (const f of this.fetches) if (f.doneAt <= this.time + 1e-9) due.push({ at: f.doneAt, seq: 1e6 + f.id, kind: 'fetch', f });
    for (const u of this.userEvents) if (!u.done && u.at <= this.time + 1e-9) due.push({ at: u.at, seq: 2e6 + u.id, kind: 'input', u });
    if (!due.length) return;
    due.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const lines = [];
    for (const d of due) {
      if (d.kind === 'timer') {
        const t = d.t;
        t.state = 'queued';
        this.enqueueTask({ source: 'timer', timerId: t.id, label: `${t.type === 'interval' ? 'setInterval' : 'setTimeout'} cb: ${t.cbLabel}`, line: t.cb.node?.loc?.start.line, cbId: t.cb.id, fn: t.cb, run: () => this.runTimer(t) });
        lines.push(bi(`Timer #${t.id} (${fmt(t.delay)}ms) expired at ${fmt(t.fireAt)}ms → callback \`${t.cbLabel}\` went to the **task queue**.`, `Timer #${t.id} (${fmt(t.delay)}ms, ${fmt(t.fireAt)}ms pe) expire hua → callback \`${t.cbLabel}\` **task queue** mein gaya.`));
      } else if (d.kind === 'fetch') {
        const f = d.f;
        this.fetches.splice(this.fetches.indexOf(f), 1);
        this.enqueueTask({ source: 'network', label: f.kind === 'body' ? `body read: ${f.url}` : `fetch response: ${f.url}`, cap: f.cap, run: () => this.runFetchTask(f) });
        lines.push(
          f.kind === 'body'
            ? bi(`Response body (${f.url}) fully read → a **task** that resolves it was queued.`, `Response body (${f.url}) poora padh liya → resolve karne wala **task** queue hua.`)
            : bi(`The response for \`${f.url}\` arrived from the network → a **networking task** was queued (it will resolve fetch promise #${f.cap.promise.id}).`, `Network se \`${f.url}\` ka response aaya → **networking task** queue hua (ye fetch promise #${f.cap.promise.id} ko resolve karega).`)
        );
      } else {
        const u = d.u;
        u.done = true;
        this.enqueueTask({ source: 'input', label: `user ${u.type}: ${u.selector}`, run: () => this.runUserEvent(u) });
        const lag = this.time - u.at > 1 ? fmt(this.time - u.at) : null;
        lines.push(
          bi(
            `The user did a **${u.type}** on \`${u.selector}\` (${fmt(u.at)}ms) → the browser queued a **task** for the input event${lag ? ` — but the main thread was busy, so it is handled ${lag}ms **late** (input delay!)` : ''}.`,
            `User ne \`${u.selector}\` pe **${u.type}** kiya (${fmt(u.at)}ms) → browser ne input event ka **task** queue kiya${lag ? ` — lekin main thread busy tha, isliye ye ${lag}ms **late** handle hoga (input delay!)` : ''}.`
          )
        );
      }
    }
    this.touchRoots();
    this.phase = 'idle';
    this.record('enqueue', null, { title: due.length === 1 ? `${due[0].kind === 'timer' ? 'Timer expire' : due[0].kind === 'fetch' ? 'Network response' : 'User input'} → task queue` : `${due.length} items → task queue`, text: B(() => lines.map((x) => T(x)).join('\n')), kind: 'macro' });
  }

  runTask(task) {
    const I = this.I;
    this.phase = 'task';
    this.curTask = task;
    this.touchRoots();
    const start = this.time;
    task.step = this.steps.length;
    this.openEvent = { type: 'task', start, label: task.label };
    this.record('task', null, {
      title: bi(`Event loop → picked a task: ${task.label}`, `Event loop → task uthaya: ${task.label}`),
      text: bi(
        `The call stack is empty and so is the microtask queue, so the event loop took the oldest task (${task.source}) from the **task queue**: **${task.label}**. Only **one** task runs per iteration; then microtasks, then rendering (if a frame is due).`,
        `Call stack khaali hai aur microtask queue bhi, isliye event loop ne **task queue** se sabse purana task (${task.source}) uthaya: **${task.label}**. Ek iteration mein sirf **ek** task chalta hai; uske baad microtasks, phir (agar frame due ho) rendering.`
      ),
      kind: 'macro',
    });
    try {
      task.run();
    } finally {
      I.stack.length = 0;
    }
    this.microtaskCheckpoint(bi(`Task "${task.label}" finished → call stack empty`, `Task "${task.label}" khatam → call stack khaali`));
    this.endTask(task, start);
    this.phase = 'idle';
  }

  runTimer(t) {
    const isInterval = t.type === 'interval';
    if (!isInterval) this.timers.delete(t.id);
    this.touchRoots();
    const prevNesting = this.timerNesting;
    this.timerNesting = t.nesting;
    try {
      this.invokeCallback(t.cb, undefined, t.args, 'task', `timer #${t.id}`);
    } finally {
      this.timerNesting = prevNesting;
    }
    if (isInterval && this.timers.has(t.id)) {
      t.state = 'waiting';
      t.registeredAt = this.time;
      let d = t.delay;
      if (t.nesting > 5 && d < 4) d = 4;
      t.fireAt = this.time + d;
      t.nesting++;
      this.touchRoots();
      this.I.note('setInterval re-arm', bi(`Interval #${t.id} scheduled itself again: next fire at ~${fmt(t.fireAt)}ms.`, `Interval #${t.id} ne khud ko dobara schedule kiya: agla fire ~${fmt(t.fireAt)}ms pe.`), 'webapi');
    }
  }

  runFetchTask(f) {
    const I = this.I;
    try {
      f.run();
    } catch (e) {
      if (e instanceof JSThrow) this.reportUncaught(e.value, 'network');
      else throw e;
    }
    this.record('host', null, {
      title: f.kind === 'body' ? `Body ready → promise resolve` : `fetch response → promise #${f.cap.promise.id} ${f.cap.promise.state}`,
      text: bi(
        `The networking task made promise #${f.cap.promise.id} **${f.cap.promise.state}**. Its \`then\`/\`await\` reactions are now in the **microtask queue** — they run as soon as this task finishes.`,
        `Networking task ne promise #${f.cap.promise.id} ko **${f.cap.promise.state}** kiya. Iske \`then\`/\`await\` reactions ab **microtask queue** mein hain — task khatam hote hi chalenge.`
      ),
      kind: 'webapi',
    });
  }

  runUserEvent(u) {
    const nodes = this.dom.querySelectorAll(u.selector);
    if (!nodes.length) {
      this.sys(bi(`(simulated ${u.type}: "${u.selector}" matched nothing)`, `(simulated ${u.type}: "${u.selector}" match nahi hua)`), 'warn');
      return;
    }
    this.dispatch(nodes[0], u.type, { trusted: true });
  }

  // ================================================================== events
  makeEvent(type, targetNode, extra = {}) {
    const I = this.I;
    const e = new JSObject(I.realm, this.EventProto, type === 'click' ? 'PointerEvent' : 'Event');
    I.createDataProperty(e, 'type', type);
    I.createDataProperty(e, 'target', targetNode ? this.wrap(targetNode) : I.globalObj);
    I.createDataProperty(e, 'currentTarget', null);
    I.createDataProperty(e, 'timeStamp', Math.round(this.time * 1000) / 1000);
    I.createDataProperty(e, 'isTrusted', !!extra.trusted);
    I.createDataProperty(e, 'bubbles', extra.bubbles !== false);
    I.createDataProperty(e, 'defaultPrevented', false);
    if (extra.promise) I.createDataProperty(e, 'promise', extra.promise);
    if ('reason' in extra) I.createDataProperty(e, 'reason', extra.reason);
    if ('detail' in extra) I.createDataProperty(e, 'detail', extra.detail);
    e.eventState = { stopped: false, stoppedImmediate: false };
    return e;
  }

  /**
   * Dispatch an event. trusted (user/browser) dispatch → each listener is invoked with an empty JS stack,
   * so a microtask checkpoint runs after EACH listener. Synthetic dispatch (el.click() from script) runs
   * listeners synchronously inside the current stack (no checkpoint in between).
   */
  dispatch(node, type, { trusted = false, event = null } = {}) {
    const I = this.I;
    const e = event || this.makeEvent(type, node, { trusted });
    const path = [];
    for (let n = node; n; n = n.parent) path.push(n);
    path.push('window');
    let any = false;
    for (const target of path) {
      const ls = this.listeners.filter((l) => (target === 'window' ? l.isWindow : l.node === target) && l.type === type);
      for (const l of ls) {
        if (!this.listeners.includes(l)) continue;
        any = true;
        if (l.once) {
          this.listeners.splice(this.listeners.indexOf(l), 1);
          this.touchRoots();
        }
        const cur = target === 'window' ? I.globalObj : this.wrap(target);
        e.writeOwnData('currentTarget', cur);
        if (trusted) this.invokeCallback(l.fn, cur, [e], 'event', `${type} listener`);
        else I.drive(I.call(l.fn, cur, [e], { reason: 'event' }));
        if (e.eventState.stoppedImmediate) break;
      }
      if (e.eventState.stopped || !e.getOwn('bubbles').value) break;
    }
    e.writeOwnData('currentTarget', null);
    if (!any && trusted) {
      const where = node ? `<${node.tag}>` : 'window';
      this.sys(bi(`(${type} on ${where}: no listener)`, `(${type} on ${where}: koi listener nahi)`));
    }
    return !e.getOwn('defaultPrevented').value;
  }

  // ================================================================== rendering
  renderDue() {
    if (this.time + 1e-9 < this.nextFrame) return false;
    // a vsync has passed. Align to the most recent vsync ≤ now.
    const missed = Math.floor((this.time - this.nextFrame) / FRAME_MS);
    const vsync = this.nextFrame + missed * FRAME_MS;
    if (!this.needsRender()) {
      this.nextFrame = vsync + FRAME_MS;
      return false;
    }
    this.dueVsync = vsync;
    return true;
  }

  renderFrame() {
    const I = this.I;
    const dom = this.dom;
    const vsync = this.dueVsync ?? this.nextFrame;
    const n = ++this.frameNo;
    const start = this.time;
    const since = this.renderNeededSince ?? start;
    const dropped = Math.max(0, Math.floor((start - since) / FRAME_MS - 1e-9));
    const frame = { n, vsync, start, end: start, dropped, raf: this.raf.length, phases: [] };
    this.renderNeededSince = null;
    this.phase = 'render:raf';
    const late = start - vsync;
    this.record('render', null, {
      title: `🎞 Frame #${n} — rendering opportunity (${fmt(start)}ms)`,
      text: B(() =>
        L(
          'A vsync arrived and there is something to render, so the event loop started **update the rendering**: rAF callbacks → style → layout → paint → composite.',
          'Vsync aaya aur kuch render karna baaki hai, isliye event loop ne **update the rendering** shuru kiya: rAF callbacks → style → layout → paint → composite.'
        ) +
        (dropped > 0
          ? L(
              `\n⚠️ A render had been pending since ${fmt(since)}ms — **${dropped} frame(s) were dropped** in between (the main thread was busy) → the user saw **jank/freeze**.`,
              `\n⚠️ Render ${fmt(since)}ms se pending tha — beech ke **${dropped} frame(s) drop** hue (main thread busy tha) → user ko **jank/freeze** dikha.`
            )
          : '') +
        (late > 1 ? L(` The frame is ${fmt(late)}ms late vs. vsync.`, ` Frame vsync se ${fmt(late)}ms late hai.`) : '')
      ),
      kind: 'render',
    });
    // 1. animation frame callbacks (only those registered before this frame started)
    const cbs = this.raf.splice(0);
    this.touchRoots();
    for (const r of cbs) {
      const s = this.time;
      this.invokeCallback(r.fn, undefined, [Math.round(vsync * 1000) / 1000], 'raf', `rAF #${r.id}`);
      this.timeline.push({ type: 'raf', start: s, end: Math.max(this.time, s + 0.01), label: `rAF: ${r.cbLabel}`, frame: n });
      frame.phases.push({ type: 'raf', start: s, end: this.time });
    }
    const phase = (type, title, text, work) => {
      const s = this.time;
      this.phase = `render:${type}`;
      work?.();
      this.time += dom.cost(type);
      this.timeline.push({ type, start: s, end: this.time, label: type, frame: n });
      frame.phases.push({ type, start: s, end: this.time });
      this.record('render', null, { title, text, kind: 'render' });
    };
    if (dom.dirty.style || dom.dirty.layout) {
      phase('style', `Style recalc (frame #${n})`, bi('The browser computed the **computed style** of every element (by matching CSS rules + inline styles).', 'Browser ne har element ke liye **computed style** nikala (CSS rules + inline styles match karke).'), () => {
        dom.dirty.style = false;
      });
    }
    if (dom.dirty.layout) {
      phase('layout', `Layout / reflow (frame #${n})`, bi("The **size and position** of every element was calculated (geometry). The DOM's text/width/structure had changed, so layout was needed.", 'Har element ka **size aur position** calculate hua (geometry). DOM ke text/width/structure badle the, isliye layout zaroori tha.'), () => {
        dom.layout();
        dom.layoutVer++;
      });
    }
    if (dom.dirty.paint) {
      phase('paint', `Paint (frame #${n}) → screen update`, bi('**Paint records** for the pixels were created (text, colors, borders). Only now do the DOM changes **show up on screen** — no matter how many times the DOM changed before, the user saw nothing.', 'Pixels ki **paint records** bani (text, colors, borders). Ab jaake DOM ke changes **screen pe dikhenge** — usse pehle chahe DOM kitni baar bhi badla ho, user ko kuch nahi dikha.'), () => {
        dom.dirty.paint = false;
        if (dom.dirty.layout) dom.layout();
        this.screen = Object.freeze({ tree: this.domTree(), frame: n, time: this.time });
      });
    }
    if (dom.dirty.composite) {
      phase('composite', `Composite (frame #${n})`, bi('The layers were combined on the GPU and the final frame was displayed. (`transform`/`opacity` changes trigger only this step — that is why they are the cheapest for animations.)', 'Layers ko GPU pe jod ke final frame display hua. (`transform`/`opacity` changes sirf is step ko trigger karte hain — isliye animations ke liye sabse saste hain.)'), () => {
        dom.dirty.composite = false;
        this.screen = Object.freeze({ tree: this.domTree(), frame: n, time: this.time });
      });
    }
    dom.dirty = { style: false, layout: false, paint: false, composite: false };
    frame.end = this.time;
    this.frames.push(Object.freeze(frame));
    this.nextFrame = vsync + FRAME_MS;
    while (this.nextFrame <= this.time) this.nextFrame += FRAME_MS;
    if (this.raf.length) this.markRenderNeeded();
    this.phase = 'idle';
  }

  /** layout-dependent read from script → forced synchronous layout if dirty */
  forceLayout(what, info) {
    const dom = this.dom;
    if (!(dom.dirty.style || dom.dirty.layout)) {
      this.I.note(`${what} (layout clean)`, bi(`Layout was already up to date, so the value of \`${what}\` was available directly (no extra work).`, `Layout already up-to-date tha, isliye \`${what}\` ki value seedhi mil gayi (koi extra kaam nahi).`), 'render');
      return;
    }
    const s = this.time;
    const cost = dom.cost('style') + dom.cost('layout');
    dom.layout();
    dom.layoutVer++;
    this.time += cost;
    this.forcedLayouts++;
    this.timeline.push({ type: 'forced', start: s, end: this.time, label: `forced layout: ${what}`, line: info?.node?.loc?.start.line ?? this.I.frame?.line, step: this.steps.length });
    this.I.note(
      `⚠️ Forced synchronous layout (${what})`,
      bi(
        `The DOM was **dirty** after the previous write, and the script read \`${what}\` — to return a correct value the browser had to calculate style + layout **right now** (${fmt(cost)}ms, without waiting for the frame). write→read→write→read in a loop = **layout thrashing**. Fix: do all reads first, then all writes (or do the writes in rAF).`,
        `DOM pichhle write ke baad **dirty** tha, aur script ne \`${what}\` padha — browser ko sahi value dene ke liye **abhi isi waqt** style + layout calculate karna pada (${fmt(cost)}ms, frame ka wait kiye bina). Loop mein write→read→write→read = **layout thrashing**. Fix: pehle saare reads, phir saare writes (ya rAF mein writes).`
      ),
      'warn',
      { primary: true }
    );
  }

  /** JS wrapper object for a DOM node (created lazily, cached) */
  wrap(node) {
    if (!node) return null;
    if (node.wrapper) return node.wrapper;
    const I = this.I;
    const proto = node.type === 'text' ? this.TextProto : node.type === 'document' ? this.DocProto : this.ElemProto;
    const w = new JSObject(I.realm, proto, node.type === 'element' ? elementClass(node.tag) : node.type === 'text' ? 'Text' : 'HTMLDocument');
    w.domNode = node;
    node.wrapper = w;
    return w;
  }
}

// ==================================================================================================== DOM bindings
function installDom(I, host, { def, fn, cbLabel, lineOf, num, str }) {
  const X = I.intrinsics;
  const dom = host.dom;
  const NodeP = new JSObject(I.realm, X.ObjectPrototype, 'Node');
  const ElemP = new JSObject(I.realm, NodeP, 'HTMLElement');
  const TextP = new JSObject(I.realm, NodeP, 'Text');
  const DocP = new JSObject(I.realm, NodeP, 'Document');
  const EventP = new JSObject(I.realm, X.ObjectPrototype, 'Event');
  host.ElemProto = ElemP;
  host.TextProto = TextP;
  host.DocProto = DocP;
  host.EventProto = EventP;
  const nodeOf = (t, info) => {
    if (!t?.domNode) I.throwError('TypeError', 'Illegal invocation', info?.node);
    return t.domNode;
  };
  const method = (P, name, len, impl, opts) => P.props.set(name, { value: fn(name, len, impl, opts), writable: true, enumerable: false, configurable: true });
  const accessor = (P, name, get, set) =>
    P.props.set(name, { acc: true, get: fn(`get ${name}`, 0, get), set: set ? fn(`set ${name}`, 1, set) : undefined, enumerable: false, configurable: true });
  const changed = (what, msg, n) => {
    dom.invalidate(what);
    host.markRenderNeeded();
    I.note(
      msg.title,
      B(() => T(msg.text) + L(' **This is not on screen yet** — the DOM changed only in memory; the pixels update at the next **paint** (rendering step).', ' **Screen pe ye abhi nahi dikha** — DOM sirf memory mein badla hai; pixels agle **paint** (rendering step) mein update honge.')),
      'render',
      { primary: msg.primary !== false }
    );
  };
  const toNode = (v, info) => {
    if (!isObject(v) || !v.domNode) I.throwError('TypeError', `Failed to execute 'appendChild' on 'Node': parameter 1 is not of type 'Node'.`, info?.node);
    return v.domNode;
  };
  const detach = (n) => {
    if (n.parent) {
      const i = n.parent.children.indexOf(n);
      if (i >= 0) n.parent.children.splice(i, 1);
      n.parent = null;
    }
  };
  const label = (n) => (n.attrs?.id ? `#${n.attrs.id}` : `<${n.tag}>`);

  // ---------------------------------------------------------------- Node / Element
  accessor(NodeP, 'textContent', (t) => nodeOf(t).textContent(), (t, [v]) => {
    const n = nodeOf(t);
    const s = v === null || v === undefined ? '' : str(v);
    if (n.type === 'text') n.text = s;
    else {
      n.children.forEach((c) => (c.parent = null));
      n.children = [];
      if (s) {
        const tn = new DomNode('text');
        tn.text = s;
        tn.parent = n;
        n.children.push(tn);
      }
    }
    changed('text', { title: `${label(n)}.textContent = "${s.length > 30 ? s.slice(0, 29) + '…' : s}"`, text: bi(`The text of DOM node ${label(n)} changed → layout + paint are marked **dirty**.`, `DOM node ${label(n)} ka text badla → layout + paint **dirty** mark hue.`) }, n);
  });
  for (const name of ['innerText', 'nodeValue']) NodeP.props.set(name, NodeP.props.get('textContent'));
  accessor(NodeP, 'parentNode', (t) => host.wrap(nodeOf(t).parent?.type === 'document' ? null : nodeOf(t).parent));
  accessor(NodeP, 'parentElement', (t) => {
    const p = nodeOf(t).parent;
    return p && p.type === 'element' ? host.wrap(p) : null;
  });
  accessor(NodeP, 'childNodes', (t) => I.newArray(nodeOf(t).children.map((c) => host.wrap(c))));
  accessor(NodeP, 'firstChild', (t) => host.wrap(nodeOf(t).children[0] || null));
  accessor(NodeP, 'nodeName', (t) => (nodeOf(t).type === 'text' ? '#text' : nodeOf(t).tag.toUpperCase()));
  const append = (parent, child, info, before = null) => {
    if (child === parent || [...child.walk()].includes(parent)) I.throwError('DOMException' in X ? 'DOMException' : 'Error', "Failed to execute 'appendChild' on 'Node': The new child element contains the parent.", info?.node);
    detach(child);
    child.parent = parent;
    const i = before ? parent.children.indexOf(before) : -1;
    if (i >= 0) parent.children.splice(i, 0, child);
    else parent.children.push(child);
    changed('structure', { title: `${label(parent)}.appendChild(${label(child)})`, text: bi('A new node joined the DOM tree → style + layout + paint **dirty**.', 'Naya node DOM tree mein juda → style + layout + paint **dirty**.') }, parent);
  };
  method(NodeP, 'appendChild', 1, (t, [c], info) => {
    append(nodeOf(t, info), toNode(c, info), info);
    return c;
  });
  method(NodeP, 'insertBefore', 2, (t, [c, ref], info) => {
    append(nodeOf(t, info), toNode(c, info), info, ref?.domNode || null);
    return c;
  });
  method(NodeP, 'removeChild', 1, (t, [c], info) => {
    const n = toNode(c, info);
    if (n.parent !== nodeOf(t, info)) I.throwError('Error', "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.", info?.node);
    detach(n);
    changed('structure', { title: `removeChild(${label(n)})`, text: bi('The node left the DOM (but if JS still holds a reference, the object stays in memory — a **detached DOM node**).', 'Node DOM se hata (lekin agar JS mein reference bacha hai toh object memory mein rahega — **detached DOM node**).') }, n);
    return c;
  });
  method(NodeP, 'contains', 1, (t, [o]) => !!o?.domNode && [...nodeOf(t).walk()].includes(o.domNode));
  method(ElemP, 'remove', 0, (t, _a, info) => {
    const n = nodeOf(t, info);
    if (!n.parent) return undefined;
    detach(n);
    changed('structure', { title: `${label(n)}.remove()`, text: bi('The element left the DOM. If a JS variable still points to it, it stays in memory as a **detached DOM node** (a common leak).', 'Element DOM se hata. Agar JS variable abhi bhi isko point kar raha hai toh ye **detached DOM node** ban ke memory mein rahega (common leak).') }, n);
    return undefined;
  });
  const appendMany = (prepend) => (t, nodes, info) => {
    const p = nodeOf(t, info);
    const list = nodes.map((x) => {
      if (isObject(x) && x.domNode) return x.domNode;
      const tn = new DomNode('text');
      tn.text = str(x);
      return tn;
    });
    for (const c of prepend ? list.reverse() : list) append(p, c, info, prepend ? p.children[0] || null : null);
    return undefined;
  };
  method(ElemP, 'append', 1, appendMany(false));
  method(ElemP, 'prepend', 1, appendMany(true));
  method(ElemP, 'replaceChildren', 0, (t, nodes, info) => {
    const p = nodeOf(t, info);
    p.children.forEach((c) => (c.parent = null));
    p.children = [];
    appendMany(false)(t, nodes, info);
    if (!nodes.length) changed('structure', { title: `${label(p)}.replaceChildren()`, text: bi('Removed all children.', 'Saare children hata diye.') }, p);
    return undefined;
  });
  method(NodeP, 'cloneNode', 1, (t, [deep]) => {
    const clone = (n) => {
      const c = new DomNode(n.type, n.tag);
      c.attrs = { ...n.attrs };
      c.style = { ...n.style };
      c.text = n.text;
      if (deep) c.children = n.children.map((x) => {
        const cc = clone(x);
        cc.parent = c;
        return cc;
      });
      return c;
    };
    return host.wrap(clone(nodeOf(t)));
  });

  accessor(ElemP, 'id', (t) => nodeOf(t).attrs.id || '', (t, [v]) => {
    nodeOf(t).attrs.id = str(v);
    dom.ver++;
  });
  accessor(ElemP, 'className', (t) => nodeOf(t).attrs.class || '', (t, [v]) => {
    const n = nodeOf(t);
    n.attrs.class = str(v);
    changed('class', { title: `${label(n)}.className = "${str(v)}"`, text: bi('The class changed → style recalc (and maybe layout/paint) needed.', 'Class badli → style recalc (aur shayad layout/paint) zaroori.') }, n);
  });
  accessor(ElemP, 'tagName', (t) => nodeOf(t).tag.toUpperCase());
  accessor(ElemP, 'children', (t) => I.newArray(nodeOf(t).elementChildren().map((c) => host.wrap(c))));
  accessor(ElemP, 'childElementCount', (t) => nodeOf(t).elementChildren().length);
  accessor(ElemP, 'firstElementChild', (t) => host.wrap(nodeOf(t).elementChildren()[0] || null));
  accessor(ElemP, 'lastElementChild', (t) => host.wrap(nodeOf(t).elementChildren().at(-1) || null));
  const sibling = (dir) => (t) => {
    const n = nodeOf(t);
    if (!n.parent) return null;
    const sibs = n.parent.elementChildren();
    return host.wrap(sibs[sibs.indexOf(n) + dir] || null);
  };
  accessor(ElemP, 'nextElementSibling', sibling(1));
  accessor(ElemP, 'previousElementSibling', sibling(-1));
  accessor(ElemP, 'innerHTML', (t) => serializeHTML(nodeOf(t)), (t, [v]) => {
    const n = nodeOf(t);
    n.children.forEach((c) => (c.parent = null));
    n.children = [];
    parseHTML(str(v), n);
    changed('structure', { title: `${label(n)}.innerHTML = …`, text: bi('The browser **parsed** the HTML string and created new nodes (simplified parser) → style + layout + paint dirty.', 'Browser ne HTML string **parse** karke naye nodes banaye (simplified parser) → style + layout + paint dirty.') }, n);
  });
  accessor(ElemP, 'hidden', (t) => nodeOf(t).style.display === 'none', (t, [v]) => {
    const n = nodeOf(t);
    if (I.toBoolean(v)) n.style.display = 'none';
    else delete n.style.display;
    changed('style:display', { title: `${label(n)}.hidden = ${I.toBoolean(v)}`, text: bi('display changed → layout dirty.', 'display badla → layout dirty.') }, n);
  });
  accessor(ElemP, 'value', (t) => nodeOf(t).attrs.value ?? '', (t, [v]) => {
    nodeOf(t).attrs.value = str(v);
    changed('attr', { title: 'value set', text: bi('The input value changed.', 'Input value badli.') }, nodeOf(t));
  });
  accessor(ElemP, 'disabled', (t) => 'disabled' in nodeOf(t).attrs, (t, [v]) => {
    const n = nodeOf(t);
    if (I.toBoolean(v)) n.attrs.disabled = '';
    else delete n.attrs.disabled;
    changed('style:color', { title: `disabled = ${I.toBoolean(v)}`, text: bi('The disabled state changed (paint).', 'Disabled state badli (paint).') }, n);
  });
  method(ElemP, 'setAttribute', 2, (t, [k, v]) => {
    const n = nodeOf(t);
    const key = str(k).toLowerCase();
    if (key === 'style') n.style = parseStyle(str(v));
    else n.attrs[key] = str(v);
    changed(key === 'style' ? 'structure' : 'attr', { title: `setAttribute('${key}', …)`, text: bi('Attribute changed → style recalc.', 'Attribute badla → style recalc.') }, n);
    return undefined;
  });
  method(ElemP, 'getAttribute', 1, (t, [k]) => {
    const n = nodeOf(t);
    const key = str(k).toLowerCase();
    return key in n.attrs ? n.attrs[key] : null;
  });
  method(ElemP, 'hasAttribute', 1, (t, [k]) => str(k).toLowerCase() in nodeOf(t).attrs);
  method(ElemP, 'removeAttribute', 1, (t, [k]) => {
    delete nodeOf(t).attrs[str(k).toLowerCase()];
    changed('attr', { title: 'removeAttribute', text: bi('Attribute removed.', 'Attribute hata.') }, nodeOf(t));
    return undefined;
  });
  method(ElemP, 'matches', 1, (t, [s]) => matches(nodeOf(t), str(s)));
  method(ElemP, 'closest', 1, (t, [s]) => {
    for (let n = nodeOf(t); n && n.isElement; n = n.parent) if (matches(n, str(s))) return host.wrap(n);
    return null;
  });
  method(ElemP, 'focus', 0, () => undefined);
  method(ElemP, 'blur', 0, () => undefined);

  // style (CSSStyleDeclaration with get/set hooks)
  accessor(ElemP, 'style', (t) => {
    const n = nodeOf(t);
    if (n.styleObj) return n.styleObj;
    const so = new JSObject(I.realm, X.ObjectPrototype, 'CSSStyleDeclaration');
    so.internal = true;
    so.getHook = (key) => {
      if (typeof key !== 'string') return undefined;
      if (key === 'setProperty' || key === 'getPropertyValue' || key === 'removeProperty') return undefined;
      if (key === 'cssText') return { value: Object.entries(n.style).map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}: ${v}`).join('; ') };
      return { value: n.style[key] ?? '' };
    };
    const setStyle = (key, v) => {
      const val = v === null || v === undefined ? '' : str(v);
      if (val === '') delete n.style[key];
      else n.style[key] = val;
      const comp = key === 'transform' || key === 'opacity';
      const paintOnly = ['color', 'background', 'backgroundColor', 'borderColor', 'boxShadow', 'visibility'].includes(key);
      changed(`style:${key}`, {
        title: `${label(n)}.style.${key} = "${val}"`,
        text: comp
          ? bi(`\`${key}\` triggers only the **composite** step (layout/paint skipped) — the cheapest property to animate.`, `\`${key}\` sirf **composite** step trigger karta hai (layout/paint skip) — animation ke liye sabse sasta property.`)
          : paintOnly
            ? bi(`\`${key}\` does not change geometry → **layout skipped**, only style + paint + composite.`, `\`${key}\` geometry nahi badalta → **layout skip**, sirf style + paint + composite.`)
            : bi(`\`${key}\` can change geometry (size/position) → style + **layout** + paint all dirty.`, `\`${key}\` geometry (size/position) badal sakta hai → style + **layout** + paint sab dirty.`),
      }, n);
    };
    so.setHook = (key, v) => {
      if (typeof key !== 'string') return undefined;
      if (key === 'cssText') {
        n.style = parseStyle(str(v));
        changed('structure', { title: 'style.cssText = …', text: bi('The whole inline style was replaced.', 'Poori inline style replace hui.') }, n);
        return true;
      }
      setStyle(key, v);
      return true;
    };
    so.props.set('setProperty', { value: fn('setProperty', 2, (_t, [k, v]) => setStyle(str(k).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v)), writable: true, enumerable: false, configurable: true });
    so.props.set('getPropertyValue', { value: fn('getPropertyValue', 1, (_t, [k]) => n.style[str(k).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] ?? ''), writable: true, enumerable: false, configurable: true });
    so.props.set('removeProperty', { value: fn('removeProperty', 1, (_t, [k]) => setStyle(str(k).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), '')), writable: true, enumerable: false, configurable: true });
    n.styleObj = so;
    return so;
  });
  // classList
  const ClassListP = new JSObject(I.realm, X.ObjectPrototype, 'DOMTokenList');
  const clsOp = (name, op) => method(ClassListP, name, 1, (t, args) => {
    const n = t.domNode;
    const set = n.classes();
    let r;
    if (op === 'contains') return set.includes(str(args[0]));
    for (const a of op === 'toggle' ? [args[0]] : args) {
      const c = str(a);
      const has = set.includes(c);
      if (op === 'add' && !has) set.push(c);
      if (op === 'remove' && has) set.splice(set.indexOf(c), 1);
      if (op === 'toggle') {
        const force = args.length > 1 ? I.toBoolean(args[1]) : !has;
        if (force && !has) set.push(c);
        if (!force && has) set.splice(set.indexOf(c), 1);
        r = force;
      }
    }
    n.attrs.class = set.join(' ');
    changed('class', { title: `classList.${name}(${args.map((a) => `'${str(a)}'`).join(', ')})`, text: bi(`The class list of ${label(n)} changed → **style recalc** (CSS rules matched again) + layout/paint.`, `${label(n)} ki class list badli → **style recalc** (CSS rules dobara match) + layout/paint.`) }, n);
    return r;
  });
  clsOp('add', 'add');
  clsOp('remove', 'remove');
  clsOp('toggle', 'toggle');
  clsOp('contains', 'contains');
  accessor(ElemP, 'classList', (t) => {
    const n = nodeOf(t);
    if (n.classListObj) return n.classListObj;
    const o = new JSObject(I.realm, ClassListP, 'DOMTokenList');
    o.internal = true;
    o.domNode = n;
    n.classListObj = o;
    return o;
  });

  // geometry → forced layout
  const geo = (name, pick) => accessor(ElemP, name, (t, _a, info) => {
    const n = nodeOf(t);
    host.forceLayout(`${label(n)}.${name}`, info);
    return n.box ? Math.round(pick(n.box)) : 0;
  });
  geo('offsetWidth', (b) => b.w);
  geo('offsetHeight', (b) => b.h);
  geo('offsetTop', (b) => b.y);
  geo('offsetLeft', (b) => b.x);
  geo('clientWidth', (b) => b.w);
  geo('clientHeight', (b) => b.h);
  geo('scrollHeight', (b) => b.h);
  method(ElemP, 'getBoundingClientRect', 0, (t, _a, info) => {
    const n = nodeOf(t);
    host.forceLayout(`${label(n)}.getBoundingClientRect()`, info);
    const b = n.box || { x: 0, y: 0, w: 0, h: 0 };
    const r = I.newObject();
    r.cls = 'DOMRect';
    for (const [k, v] of Object.entries({ x: b.x, y: b.y, width: b.w, height: b.h, top: b.y, left: b.x, right: b.x + b.w, bottom: b.y + b.h })) I.createDataProperty(r, k, Math.round(v));
    return r;
  });
  def('getComputedStyle', fn('getComputedStyle', 1, (_t, [el], info) => {
    const n = nodeOf(el, info);
    host.forceLayout(`getComputedStyle(${label(n)})`, info);
    const r = I.newObject();
    r.cls = 'CSSStyleDeclaration';
    for (const [k, v] of Object.entries(n.style)) I.createDataProperty(r, k, v);
    I.createDataProperty(r, 'width', `${Math.round(n.box?.w ?? 0)}px`);
    I.createDataProperty(r, 'height', `${Math.round(n.box?.h ?? 0)}px`);
    return r;
  }));

  // events
  const addListener = (targetNode, isWindow) => (t, [type, cb, opts], info) => {
    if (cb === null || cb === undefined) return undefined;
    if (!isCallable(cb)) I.throwError('TypeError', "Failed to execute 'addEventListener': parameter 2 is not of type 'Object'.", info?.node);
    const node = isWindow ? null : targetNode ? targetNode : nodeOf(t, info);
    const ty = str(type);
    if (host.listeners.some((l) => l.node === node && l.isWindow === isWindow && l.type === ty && l.fn === cb)) return undefined;
    const once = isObject(opts) ? I.toBoolean(I.drive(I.get(opts, 'once'))) : false;
    const id = ++host.ids.listener;
    const targetLabel = isWindow ? 'window' : node.type === 'document' ? 'document' : label(node);
    host.listeners.push({ id, node, isWindow, type: ty, fn: cb, once, line: lineOf(info), cbLabel: cbLabel(cb), targetLabel });
    if (node) dom.ver++;
    host.touchRoots();
    I.note(
      `addEventListener('${ty}') on ${targetLabel}`,
      bi(
        `The listener is registered with the browser (Web API / DOM). The callback does not run now — when a \`${ty}\` event happens the browser queues a **task** (user click), or it runs immediately when the script calls \`dispatch\`/\`click()\`.`,
        `Listener browser (Web API / DOM) ke paas register hua. Callback abhi nahi chalega — jab \`${ty}\` event hoga tab browser ek **task** queue karega (user click) ya script se \`dispatch\`/\`click()\` hone pe turant chalega.`
      ),
      'webapi',
      { primary: true }
    );
    return undefined;
  };
  const removeListener = (targetNode, isWindow) => (t, [type, cb]) => {
    const node = isWindow ? null : targetNode ? targetNode : nodeOf(t);
    const i = host.listeners.findIndex((l) => l.node === node && l.isWindow === isWindow && l.type === str(type) && l.fn === cb);
    if (i >= 0) {
      host.listeners.splice(i, 1);
      host.touchRoots();
      I.note('removeEventListener', bi('Listener removed — the callback (and any closure it was holding) can now be garbage collected.', 'Listener hata — ab callback (aur jo closure woh pakde hue tha) garbage collect ho sakta hai.'), 'webapi');
    }
    return undefined;
  };
  method(NodeP, 'addEventListener', 2, addListener(null, false));
  method(NodeP, 'removeEventListener', 2, removeListener(null, false));
  I.globalObj.props.set('addEventListener', { value: fn('addEventListener', 2, addListener(null, true)), writable: true, enumerable: false, configurable: true });
  I.globalObj.props.set('removeEventListener', { value: fn('removeEventListener', 2, removeListener(null, true)), writable: true, enumerable: false, configurable: true });
  accessor(ElemP, 'onclick', (t) => host.listeners.find((l) => l.node === nodeOf(t) && l.type === 'click' && l.prop)?.fn ?? null, (t, [cb], info) => {
    const n = nodeOf(t);
    const i = host.listeners.findIndex((l) => l.node === n && l.type === 'click' && l.prop);
    if (i >= 0) host.listeners.splice(i, 1);
    if (isCallable(cb)) host.listeners.push({ id: ++host.ids.listener, node: n, isWindow: false, type: 'click', fn: cb, prop: true, line: lineOf(info), cbLabel: cbLabel(cb), targetLabel: label(n) });
    host.touchRoots();
  });
  method(ElemP, 'click', 0, (t, _a, info) => {
    const n = nodeOf(t, info);
    I.note(
      `${label(n)}.click() — synthetic event`,
      bi(
        'When the script calls `click()`, the listeners run **right now, synchronously** (inside the current call stack) — unlike a real user click no separate task is created, and **no microtasks run between** listeners.',
        'Script se `click()` call karne pe listeners **isi waqt synchronously** chalte hain (current call stack ke andar) — real user click ki tarah alag task nahi banta, aur listeners ke **beech microtasks nahi chalte**.'
      ),
      'stack',
      { primary: true }
    );
    host.dispatch(n, 'click', { trusted: false });
    return undefined;
  });
  method(NodeP, 'dispatchEvent', 1, (t, [ev], info) => {
    const n = nodeOf(t, info);
    if (!isObject(ev) || !ev.eventState) I.throwError('TypeError', "Failed to execute 'dispatchEvent': parameter 1 is not of type 'Event'.", info?.node);
    const ty = I.drive(I.get(ev, 'type'));
    I.createDataProperty(ev, 'target', t);
    return host.dispatch(n, str(ty), { trusted: false, event: ev });
  });
  method(EventP, 'preventDefault', 0, (t) => {
    t.writeOwnData('defaultPrevented', true);
    return undefined;
  });
  method(EventP, 'stopPropagation', 0, (t) => {
    t.eventState.stopped = true;
    return undefined;
  });
  method(EventP, 'stopImmediatePropagation', 0, (t) => {
    t.eventState.stopped = t.eventState.stoppedImmediate = true;
    return undefined;
  });
  const eventCtor = (name) => {
    const C = fn(name, 1, () => I.throwError('TypeError', `Failed to construct '${name}': Please use the 'new' operator`), {
      construct: (args) => {
        const init = args[1];
        const get = (k) => (isObject(init) ? I.drive(I.get(init, k)) : undefined);
        const e = host.makeEvent(str(args[0]), null, { bubbles: I.toBoolean(get('bubbles')), detail: get('detail') });
        e.cls = name;
        return e;
      },
    });
    C.props.set('prototype', { value: EventP, writable: false, enumerable: false, configurable: false });
    def(name, C);
  };
  eventCtor('Event');
  eventCtor('CustomEvent');

  // ---------------------------------------------------------------- document
  const docW = new JSObject(I.realm, DocP, 'HTMLDocument');
  docW.domNode = dom.document;
  dom.document.wrapper = docW;
  method(DocP, 'getElementById', 1, (_t, [id]) => host.wrap(dom.getElementById(str(id))));
  const qs = (all) => (t, [sel]) => {
    const root = t?.domNode || dom.document;
    const list = dom.querySelectorAll(str(sel), root);
    return all ? I.newArray(list.map((n) => host.wrap(n))) : host.wrap(list[0] || null);
  };
  method(DocP, 'querySelector', 1, qs(false));
  method(DocP, 'querySelectorAll', 1, qs(true));
  method(ElemP, 'querySelector', 1, qs(false));
  method(ElemP, 'querySelectorAll', 1, qs(true));
  method(DocP, 'getElementsByClassName', 1, (_t, [c]) => I.newArray(dom.querySelectorAll('.' + str(c)).map((n) => host.wrap(n))));
  method(DocP, 'getElementsByTagName', 1, (_t, [c]) => I.newArray(dom.querySelectorAll(str(c)).map((n) => host.wrap(n))));
  method(DocP, 'createElement', 1, (_t, [tag], info) => {
    const n = new DomNode('element', str(tag));
    const w = host.wrap(n);
    I.note(`createElement('${n.tag}')`, bi('A new element was created **in memory** — it is not in the DOM tree yet (detached), so it does not affect the screen/layout until it is appended.', 'Naya element **memory mein** bana — abhi DOM tree mein nahi hai (detached), isliye screen/layout pe koi asar nahi jab tak append na ho.'), 'stack');
    return w;
  });
  method(DocP, 'createTextNode', 1, (_t, [s]) => {
    const n = new DomNode('text');
    n.text = str(s);
    return host.wrap(n);
  });
  accessor(DocP, 'body', () => host.wrap(dom.body));
  accessor(DocP, 'documentElement', () => host.wrap(dom.htmlEl));
  accessor(DocP, 'visibilityState', () => 'visible');
  let title = 'Runtime Lab sandbox';
  accessor(DocP, 'title', () => title, (_t, [v]) => {
    title = str(v);
  });
  def('document', docW);
  I.globalObj.props.set('innerWidth', { value: dom.viewportWidth, writable: true, enumerable: false, configurable: true });
  I.globalObj.props.set('innerHeight', { value: 480, writable: true, enumerable: false, configurable: true });
}

function serializeHTML(n) {
  return n.children
    .map((c) => {
      if (c.type === 'text') return c.text;
      const attrs = Object.entries(c.attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
      return `<${c.tag}${attrs}>${serializeHTML(c)}</${c.tag}>`;
    })
    .join('');
}

function elementClass(tag) {
  const map = { div: 'HTMLDivElement', span: 'HTMLSpanElement', p: 'HTMLParagraphElement', button: 'HTMLButtonElement', ul: 'HTMLUListElement', li: 'HTMLLIElement', input: 'HTMLInputElement', a: 'HTMLAnchorElement', img: 'HTMLImageElement', body: 'HTMLBodyElement', html: 'HTMLHtmlElement', section: 'HTMLElement' };
  if (/^h[1-6]$/.test(tag)) return 'HTMLHeadingElement';
  return map[tag] || 'HTMLElement';
}

function thisOf(f) {
  let e = f.env;
  while (e && !e.hasThis) e = e.outer;
  if (!e) return ser(undefined);
  if (e.kind === 'global') return Object.freeze({ t: 'native', v: 'Window (global object)' });
  return e.thisInit ? ser(e.thisValue) : Object.freeze({ t: 'tdz', v: '<uninitialized>' });
}

function kindColor(kind, phase) {
  switch (kind) {
    case 'call': case 'return': case 'stmt': return 'stack';
    case 'await': case 'resume': case 'microtask': case 'checkpoint': return 'micro';
    case 'task': case 'enqueue': return 'macro';
    case 'render': return 'render';
    case 'error': case 'throw': case 'limit': return 'err';
    case 'done': return 'ok';
  }
  return phase?.startsWith('render') ? 'render' : 'stack';
}

function stripMd(s) {
  return String(s).replace(/\*\*|`/g, '');
}

/** convert an interpreted value to plain JSON-ish data (for fetch mocks) */
function toPlain(I, v, depth = 0) {
  if (depth > 6) return null;
  if (v instanceof JSArray) return v.arr.map((x) => toPlain(I, x, depth + 1));
  if (isObject(v)) {
    const o = {};
    for (const k of I.ownEnumKeys(v)) o[k] = toPlain(I, v.getOwn(k).value, depth + 1);
    return o;
  }
  return v;
}

function mockData(url) {
  const u = url.toLowerCase();
  if (/users?\/?\d*$|\/me\b|user/.test(u)) return { id: 1, name: 'Asha', role: 'admin' };
  if (/posts?/.test(u)) return [{ id: 1, title: L('Understand the event loop', 'Event loop samjho') }, { id: 2, title: 'Microtasks vs tasks' }];
  if (/todos?/.test(u)) return [{ id: 1, title: 'Learn JS runtime', done: false }];
  return { url, ok: true, message: 'simulated response' };
}

export const DEFAULT_HTML = `<div id="app"><h1 id="title">Hello Runtime Lab</h1><p id="status">Ready</p><div id="box" style="width: 120px; height: 40px; background: #4f8cff"></div><button id="btn">Click me</button><ul id="list"></ul></div>`;
