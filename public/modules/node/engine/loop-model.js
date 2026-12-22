// Event-loop model: turns the RAW trace recorded in a real Node child process (async_hooks + console +
// emit + handle.close events, see server/node-lab/tracer.cjs) into Player steps.
//
// What is FACT vs INFERENCE:
//   fact      — order of callbacks, which resource each callback belongs to, timestamps, console order,
//               scheduling call sites (stack at init), nextTick/microtask callbacks running between others.
//   inferred  — the libuv PHASE of I/O callbacks (by resource type), the close phase (handle.close() was
//               requested before the callback), loop ITERATION boundaries (phase order + "scheduled during the
//               current phase batch" rule), microtask enqueue time (parent promise resolve), idle waiting time.
// Pure module (no DOM) — also used by tests/node/*.test.mjs.

export const PHASES = [
  { id: 'timers', label: 'timers', kind: 'macro', short: 'timers' },
  { id: 'pending', label: 'pending callbacks', kind: 'pending', short: 'pending' },
  { id: 'idle', label: 'idle, prepare', kind: 'heap', short: 'idle/prep' },
  { id: 'poll', label: 'poll (I/O)', kind: 'io', short: 'poll' },
  { id: 'check', label: 'check', kind: 'check', short: 'check' },
  { id: 'close', label: 'close callbacks', kind: 'close', short: 'close' },
];
const PHASE_IDX = Object.fromEntries(PHASES.map((p, i) => [p.id, i]));
export const PHASE_KIND = { ...Object.fromEntries(PHASES.map((p) => [p.id, p.kind])), tick: 'tick', micro: 'micro', main: 'stack' };

const HANDLE_TYPES = new Set(['TCPWRAP', 'TCPSERVERWRAP', 'PIPEWRAP', 'PIPESERVERWRAP', 'UDPWRAP', 'TTYWRAP', 'PROCESSWRAP', 'FSEVENTWRAP', 'SIGNALWRAP', 'STATWATCHER', 'WORKER', 'MESSAGEPORT', 'ZLIB']);
const POOL_RE = /^(FSREQCALLBACK|FSREQPROMISE|FILEHANDLECLOSEREQ|GETADDRINFOREQWRAP|GETNAMEINFOREQWRAP|ZLIB|[A-Z0-9]+REQUEST)$/;
const isPool = (type) => POOL_RE.test(type) && type !== 'HTTPCLIENTREQUEST';
const REQ_RE = /(REQ|REQUEST|CONNECTWRAP|WRITEWRAP|SHUTDOWNWRAP|SENDWRAP|QUERYWRAP|REQWRAP)$/;
const isRequest = (type) => (REQ_RE.test(type) || isPool(type)) && type !== 'HTTPCLIENTREQUEST' && type !== 'ZLIB';

const API_NAMES = {
  FSREQCALLBACK: 'fs',
  FSREQPROMISE: 'fs.promises',
  GETADDRINFOREQWRAP: 'dns.lookup',
  GETNAMEINFOREQWRAP: 'dns.lookupService',
  QUERYWRAP: 'dns.resolve',
  PBKDF2REQUEST: 'crypto.pbkdf2',
  SCRYPTREQUEST: 'crypto.scrypt',
  RANDOMBYTESREQUEST: 'crypto.randomBytes',
  ZLIB: 'zlib',
  TCPSERVERWRAP: 'TCP server handle',
  TCPWRAP: 'TCP socket handle',
  TCPCONNECTWRAP: 'TCP connect request',
  WRITEWRAP: 'socket write request',
  SHUTDOWNWRAP: 'socket shutdown (end)',
  PIPEWRAP: 'pipe handle',
  HTTPINCOMINGMESSAGE: 'HTTP parser (server side)',
  HTTPCLIENTREQUEST: 'HTTP parser (client side)',
  DNSCHANNEL: 'c-ares DNS channel',
  SIGNALWRAP: 'signal handle',
  PROCESSWRAP: 'child process handle',
  FSEVENTWRAP: 'fs.watch handle',
  STATWATCHER: 'fs.watchFile handle',
  WORKER: 'worker thread',
  MESSAGEPORT: 'MessagePort',
};

/* ------------------------------------------------------------------ helpers */
function codeLines(code) {
  return String(code || '').split('\n');
}

function describe(r, lines) {
  const at = r.line ? ` (line ${r.line})` : '';
  const src = r.line ? (lines[r.line - 1] || '').slice(Math.max(0, (r.col || 1) - 1)) : '';
  switch (r.type) {
    case 'Timeout': {
      const fn = r.rep ? 'setInterval' : 'setTimeout';
      return { short: `${fn} ${r.ms}ms`, label: `${fn}(cb, ${r.ms})${at}`, api: fn };
    }
    case 'Immediate':
      return { short: 'setImmediate', label: `setImmediate(cb)${at}`, api: 'setImmediate' };
    case 'TickObject':
      if (r.api === 'nextTick') return { short: 'nextTick', label: `process.nextTick(cb)${at}`, api: 'nextTick' };
      return { short: 'nextTick (internal)', label: `internal nextTick${r.api ? ` ← ${r.api}()` : ''}${at}`, api: 'nextTick', internal: true };
    case 'Microtask':
      return { short: 'queueMicrotask', label: `queueMicrotask(cb)${at}`, api: 'queueMicrotask' };
    case 'PROMISE': {
      if (r.api === 'then' || r.api === 'catch' || r.api === 'finally') return { short: `.${r.api}()`, label: `.${r.api}(cb)${at}`, api: r.api };
      if (r.api === 'all' || r.api === 'allSettled' || r.api === 'race' || r.api === 'any') return { short: `Promise.${r.api} elem`, label: `Promise.${r.api} → input reaction${at}`, api: `Promise.${r.api}`, combinator: true };
      // V8 reports the position of the awaited expression (e.g. the call in \`await sleep(1)\`), so look for
      // an \`await\` keyword on the same line up to that column.
      const lineText = r.line ? lines[r.line - 1] || '' : '';
      const upto = lineText.slice(0, Math.max(0, (r.col || 1) - 1) + 5);
      if (/\bawait\b/.test(upto) || /^await\b/.test(src)) return { short: 'await', label: `await → resume${at}`, api: 'await', isAwait: true };
      if (r.api) return { short: `Promise.${r.api}`, label: `Promise (${r.api})${at}`, api: r.api };
      return { short: 'Promise', label: `Promise${at}`, api: 'Promise' };
    }
    case 'FSREQCALLBACK':
    case 'FSREQPROMISE': {
      const base = r.type === 'FSREQPROMISE' ? 'fs.promises' : 'fs';
      return { short: `${base}.${r.api || 'op'}`, label: `${base}.${r.api || 'op'}()${at}`, api: `${base}.${r.api || 'op'}` };
    }
    default: {
      const nice = API_NAMES[r.type] || r.type;
      const via = r.api ? ` ← ${r.api}()` : '';
      return { short: nice, label: `${nice}${via}${at}`, api: nice };
    }
  }
}

/** Queue / kind classification of a resource. */
function classify(r) {
  switch (r.type) {
    case 'TickObject':
      return { queue: 'tick', kind: 'tick' };
    case 'PROMISE':
    case 'Microtask':
      return { queue: 'micro', kind: 'micro' };
    case 'Timeout':
      return { queue: 'timers', kind: 'macro' };
    case 'Immediate':
      return { queue: 'check', kind: 'check' };
  }
  if (HANDLE_TYPES.has(r.type)) return { queue: 'handle', kind: isPool(r.type) ? 'thread' : 'io', pool: isPool(r.type) };
  if (isRequest(r.type)) return { queue: 'io', kind: isPool(r.type) ? 'thread' : 'io', pool: isPool(r.type) };
  return { queue: 'other', kind: 'heap' };
}

const fmt = (ms) => (ms == null ? '?' : ms >= 100 ? `${Math.round(ms)} ms` : ms >= 1 ? `${ms.toFixed(2)} ms` : `${Math.round(ms * 1000)} µs`);

/* ------------------------------------------------------------------ main builder */
/**
 * @param {any[]} events raw trace events
 * @param {{code?:string, file?:string, internals?:boolean, maxSteps?:number}} opts
 */
export function buildModel(events, opts = {}) {
  const file = opts.file || 'main.js';
  const lines = codeLines(opts.code);
  const internals = !!opts.internals;
  const maxSteps = opts.maxSteps || 4000;
  const meta = { node: null, platform: null, exitCode: null, capped: false, error: null, mainMs: null, totalMs: null, iterations: 0, warnings: [] };

  /* ---------------- pass 1: resources, callback instances, activity ---------------- */
  const res = new Map();
  const runs = []; // callback instances in order
  const stack1 = [];
  for (const ev of events) {
    if (ev.e === 'start') {
      meta.node = ev.node;
      meta.platform = ev.platform;
      meta.pool = ev.pool;
    } else if (ev.e === 'init') {
      const r = {
        id: ev.id, type: ev.type, trig: ev.trig, x: ev.x, t0: ev.t, u: ev.u || 0,
        line: ev.f === file ? ev.l : null, col: ev.c, file: ev.f, fn: ev.fn, api: ev.api, pd: ev.pd, ms: ev.ms, rep: !!ev.rep,
        runs: [], resolvedAt: null, destroyedAt: null, hclose: null, activity: 0, enqAt: null, cbLine: null, cbEnd: null,
      };
      Object.assign(r, classify(r));
      res.set(ev.id, r);
    } else if (ev.e === 'b') {
      const r = res.get(ev.id);
      const run = { idx: runs.length, id: ev.id, t0: ev.t, t1: null, depth: stack1.length, parent: stack1.length ? stack1[stack1.length - 1] : null, activity: 0 };
      runs.push(run);
      if (r) {
        r.runs.push(run);
        if (ev.cl && ev.cf === file) {
          r.cbLine = ev.cl;
          r.cbEnd = ev.ce;
        }
      }
      stack1.push(run);
    } else if (ev.e === 'a') {
      const run = stack1.pop();
      if (run) run.t1 = ev.t;
    } else if (ev.e === 'r') {
      const r = res.get(ev.id);
      if (r && r.resolvedAt == null) r.resolvedAt = ev.t;
    } else if (ev.e === 'd') {
      const r = res.get(ev.id);
      if (r) r.destroyedAt = ev.t;
    } else if (ev.e === 'hclose') {
      const r = res.get(ev.id);
      if (r) r.hclose = { t: ev.t, cb: !!ev.cb };
    } else if (ev.e === 'exit') {
      meta.exitCode = ev.code;
      meta.totalMs = ev.t;
    } else if (ev.e === 'cap') meta.capped = true;
    else if (ev.e === 'err') meta.error = ev;
    // user activity inside callbacks
    if ((ev.e === 'log' && ev.l) || ev.e === 'emit' || (ev.e === 'init' && ev.u === 1)) {
      for (const run of stack1) run.activity++;
    }
  }
  for (const r of res.values()) {
    r.activity = r.runs.reduce((a, x) => a + x.activity, 0);
    Object.assign(r, describe(r, lines));
    // root = nearest ancestor created directly by user code (for "internal step of fs.readFile" labels)
    let p = r;
    let guard = 0;
    while (p && p.u !== 1 && guard++ < 50) p = res.get(p.trig);
    r.root = p && p !== r && p.u === 1 ? p.id : null;
    if (r.u !== 1 && r.root != null) {
      const root = res.get(r.root);
      if (root && root.type === r.type) {
        r.short = root.short;
        r.label = `${root.short} (internal step)`;
        r.api = root.api;
      }
    }
    // callbacks that ARE the user's function (vs Node-internal callbacks that may call user listeners)
    r.userCb = r.type === 'Timeout' || r.type === 'Immediate' || r.type === 'Microtask' || (r.type === 'TickObject' && !r.internal) || (r.type === 'PROMISE' && !!r.pd);
    // promise reactions: is this promise ever run as a microtask? when was its job enqueued?
    if (r.type === 'PROMISE') {
      r.reaction = r.runs.length > 0;
      if (r.reaction) {
        const parent = res.get(r.trig);
        const pr = parent && parent.type === 'PROMISE' ? parent.resolvedAt : null;
        r.enqAt = pr != null && pr > r.t0 ? pr : r.t0;
        if (r.enqAt > r.runs[0].t0) r.enqAt = r.t0;
      }
    } else if (r.type === 'Microtask') {
      r.reaction = true;
      r.enqAt = r.t0;
    }
  }

  const NOISE = new Set(['DNSCHANNEL', 'HTTPINCOMINGMESSAGE', 'HTTPCLIENTREQUEST', 'SIGNALWRAP', 'TTYWRAP', 'ELDHISTOGRAM', 'PerformanceObserver']);
  const visibleRes = (r) => {
    if (!r || !r.u) return false;
    if (r.type === 'PROMISE') return r.reaction && (internals || !!r.pd || r.activity > 0);
    if (r.type === 'TickObject' && r.internal) return internals || r.activity > 0;
    if (NOISE.has(r.type)) return internals || (r.u === 1 && r.activity > 0);
    if (r.u === 1) return true;
    return internals || r.activity > 0;
  };
  for (const r of res.values()) r.visible = visibleRes(r);

  /* ---------------- pass 2: walk events → steps ---------------- */
  const steps = [];
  const logs = [];
  const timeline = []; // top-level callback runs (+ idle gaps)
  const stack = []; // {run, r, frames:[]}
  let phase = 'main';
  let iter = 0;
  let batchStart = -Infinity;
  let lastTopEnd = null;
  let mainEnded = false;
  let tickStreak = 0;
  let line = null;
  let cur = null; // current top-level callback info for explanations
  let truncated = false;
  const status = new Map(); // id → 'queued'|'running'|'done'|'cancelled'|'closing'|'closingRun'|'closed'|'open'
  const live = new Set(); // visible resources that can still appear in a queue (keeps snapshots O(live))
  const setSt = (id, st) => {
    status.set(id, st);
    if (st === 'done' || st === 'cancelled' || st === 'closed') live.delete(id);
    else if (res.get(id)?.visible) live.add(id);
  };
  const reactionsOf = new Map(); // parent promise id → reaction promises
  for (const r of res.values()) {
    if (r.type === 'PROMISE' && r.reaction && r.visible) {
      if (!reactionsOf.has(r.trig)) reactionsOf.set(r.trig, []);
      reactionsOf.get(r.trig).push(r);
    }
  }
  let mainHasImmediate = false;
  for (const r of res.values()) if (r.type === 'Immediate' && r.x === 1 && r.visible) mainHasImmediate = true;
  const lastRunEnd = new Map();
  const lastRunStart = new Map(); // setInterval re-arms from the START of its previous run (Node: insert(timer, repeat, start))
  const schedOf = (r) => (r.rep && lastRunStart.has(r.id) ? lastRunStart.get(r.id) : r.t0);
  let runPtr = 0;
  let hiddenRuns = 0;
  let shownIter = 0;

  const phaseOfRun = (r) => {
    if (!r) return 'poll';
    if (r.queue === 'tick') return 'tick';
    if (r.queue === 'micro') return 'micro';
    if (r.type === 'Timeout') return 'timers';
    if (r.type === 'Immediate') return 'check';
    if (status.get(r.id) === 'closing') return 'close';
    if (r.type === 'WRITEWRAP') return 'pending';
    return 'poll';
  };

  const QCAP = 40; // snapshots keep at most this many ids per queue (+ the true count in q.n)
  const queuesNow = (t) => {
    const q = { tick: [], micro: [], microWait: [], timers: [], check: [], io: [], handles: [], close: [] };
    const microK = [];
    const timerK = [];
    for (const id of live) {
      const r = res.get(id);
      if (!r || r.t0 > t) continue;
      const st = status.get(id);
      if (st === 'done' || st === 'cancelled') continue;
      if (r.queue === 'tick') {
        if (st === 'queued') q.tick.push(id);
      } else if (r.queue === 'micro') {
        if (r.reaction && st === 'queued') {
          if (r.enqAt != null && r.enqAt <= t) microK.push(r.enqAt, id);
          else q.microWait.push(id);
        }
      } else if (r.queue === 'timers') {
        if (st === 'queued') timerK.push(schedOf(r) + (r.ms || 0), id);
      } else if (r.queue === 'check') {
        if (st === 'queued') q.check.push(id);
      } else if (r.queue === 'io') {
        if (st === 'queued') q.io.push(id);
      } else if (r.queue === 'handle') {
        if (st === 'closing' || st === 'closingRun') q.close.push(id);
        else if (st !== 'closed') q.handles.push(id);
      }
    }
    const sorted = (flat) => {
      const pairs = [];
      for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
      pairs.sort((a, b) => a[0] - b[0]);
      return pairs.map((p) => p[1]);
    };
    q.micro = sorted(microK);
    q.timers = sorted(timerK);
    q.n = {};
    for (const k of Object.keys(q)) {
      if (k === 'n') continue;
      q.n[k] = q[k].length;
      if (q[k].length > QCAP) q[k] = q[k].slice(0, QCAP);
    }
    return q;
  };

  const frames = () =>
    stack.map((f) => ({ id: f.r?.id ?? null, label: f.label, kind: f.kind, line: f.line, sub: f.sub }));

  const push = (st) => {
    const top = stack[0];
    if (top && top.hidden && !top.announced && !st.announce) {
      // something visible happens inside an internal callback → show that callback first
      top.announced = true;
      hiddenRuns = Math.max(0, hiddenRuns - 1);
      const iterChanged = iter !== shownIter;
      shownIter = iter;
      push({
        announce: true,
        t: top.t0,
        kind: top.kind,
        icon: '▶',
        title: `${iterChanged ? `🔁 Iteration ${iter} · ` : ''}internal callback — ${top.r ? top.r.short : '?'}`,
        text: `Node ka internal callback (\`${top.r ? top.r.type : '?'}\`, ${PHASES[PHASE_IDX[top.ph]]?.label || (top.ph === 'tick' ? 'nextTick queue' : top.ph === 'micro' ? 'microtask queue' : top.ph)}) chala — tumhara code isme seedha nahi chal raha, par iske andar kuch dikhne layak hua.`,
        active: top.r?.id ?? null,
        line: null,
      });
    }
    if (steps.length >= maxSteps) {
      truncated = true;
      return;
    }
    const t = st.t ?? 0;
    steps.push({
      i: steps.length,
      line: st.line !== undefined ? st.line : line,
      phase,
      iter,
      t,
      q: queuesNow(t),
      stack: frames(),
      logN: logs.length,
      ...st,
    });
  };

  const iterFor = (r, ph, t) => {
    if (ph === 'tick' || ph === 'micro') return { newIter: false };
    const pi = PHASE_IDX[ph];
    const ci = PHASE_IDX[phase];
    if (iter === 0 || ci == null) return { newIter: true, reason: 'loop start' };
    if (pi < ci) return { newIter: true, reason: `${ph} phase ${phase} phase ke baad aaya → loop wrap hua` };
    if (pi === ci) {
      const sched = r.type === 'Timeout' ? schedOf(r) : isRequest(r.type) || r.type === 'Immediate' ? r.t0 : null;
      if (sched != null && sched > batchStart) return { newIter: true, reason: `ye callback current ${ph} batch shuru hone ke BAAD schedule hua tha → is batch mein nahi, agli iteration mein` };
    }
    return { newIter: false };
  };

  const explainRun = (r, ph, info) => {
    const L = r.cbLine || (r.userCb ? r.line : null);
    const where = L ? ` (line ${L})` : r.line ? ` (created @ line ${r.line})` : '';
    const late = r.type === 'Timeout' ? info.t - (schedOf(r) + r.ms) : null;
    switch (ph) {
      case 'tick':
        return {
          title: `nextTick callback${where}`,
          text:
            (r.internal ? `Ye Node ka **internal** \`process.nextTick\` hai (\`${r.api || '?'}()\` ne schedule kiya). ` : '') +
            'Pichla operation khatam hote hi Node **poori nextTick queue** drain karta hai — Promise microtasks se bhi pehle, aur loop ke agle phase se pehle.' +
            (tickStreak > 30 ? `\n⚠️ Lagatar **${tickStreak}** nextTicks — recursive nextTick event loop ko aage badhne hi nahi deta (**starvation**). Timers/I/O sab ruke hue hain.` : ''),
        };
      case 'micro':
        if (r.isAwait)
          return { title: `async function resume — await ke baad${where}`, text: '`await` wala promise settle ho chuka tha → continuation ek **microtask** bana. nextTick queue khaali hone ke baad V8 microtask queue drain karta hai — usi mein ye function aage chala.' };
        if (r.combinator)
          return { title: `${r.api}: ek input settle hua${where}`, text: `\`${r.api}\` har input promise pe internally ek reaction lagata hai. Ye input fulfill hua → microtask mein uska result record hua. Jab **saare** inputs ho jayenge tab \`${r.api}\` ka promise resolve hoga.` };
        return {
          title: `${r.type === 'Microtask' ? 'queueMicrotask' : `Promise ${r.short}`} callback${where}`,
          text: 'Microtask queue: nextTick queue ke baad V8 saare microtasks chalata hai. Agar ek microtask naya microtask add kare, wo bhi **isi drain** mein chalega — queue poori khaali hone tak loop aage nahi badhta.',
        };
      case 'timers':
        return {
          title: `${r.rep ? 'setInterval' : 'setTimeout'} callback${where}`,
          text:
            `**Timers phase**: loop ne timer heap check kiya — ye timer due tha (delay ${r.ms}ms; ${r.rep && lastRunStart.has(r.id) ? 'pichle run ke shuru se' : 'schedule hone se'} ${fmt(info.t - schedOf(r))} beete — timer clock ms-granularity ka hai, isliye thoda kam/zyada ho sakta hai). ` +
            (late != null && late > 2 ? `Ye **${fmt(late)} late** chala — setTimeout sirf "kam se kam itna wait" ki guarantee deta hai; loop busy tha ya poll mein wait kar raha tha. ` : '') +
            (r.ms === 1 && info.mainRace ? '\n`setTimeout(cb, 0)` asal mein 1ms hai. Main script ke baad pehli iteration mein agar loop start hone tak 1ms beet chuka ho toh timeout pehle chalta hai, warna setImmediate — isi liye ye order **non-deterministic** hai (Run ×20 se dekho).' : ''),
        };
      case 'check':
        return {
          title: `setImmediate callback${where}`,
          text:
            '**Check phase**: poll phase ke turant baad. `setImmediate` ke saare callbacks (jo is phase ke shuru hone se pehle queue mein the) yahin chalte hain.' +
            (info.fromIo ? '\nYe immediate ek **I/O callback (poll phase)** ke andar schedule hua tha → poll ke baad seedha check aata hai, timers ke liye loop ko wrap karna padta hai. Isliye I/O ke andar `setImmediate` hamesha `setTimeout(…,0)` se pehle — **deterministic**.' : '') +
            (info.pendingTimer ? '\nNotice: ek `setTimeout` abhi bhi timer heap mein hai — is iteration ke timers phase mein woh due nahi tha.' : ''),
        };
      case 'close':
        return { title: `close callback — ${r.short}${where}`, text: '**Close callbacks phase**: `close()`/`destroy()` ke baad libuv handle band karta hai (`uv_close`) aur uska close callback **isi phase** mein chalta hai → Node yahan `\'close\'` event emit karta hai.' };
      case 'pending':
        return { title: `pending callback — ${r.short}`, text: '**Pending callbacks phase** (inferred): libuv kuch I/O completions (jaise socket write complete) ko pichli iteration se defer karke yahan chalata hai. Exact phase sirf libuv ke andar pata hota hai — ye resource type se andaza hai.' };
      default: {
        const internalStep = !info.runActivity && r.queue === 'io';
        const root = r.root != null ? res.get(r.root) : r;
        return {
          title: `${internalStep ? 'internal I/O step' : 'I/O callback'} — ${r.short}${where}`,
          text:
            `**Poll phase**: ${r.pool ? '**libuv thread pool** ne kaam khatam kiya' : 'OS (epoll/kqueue/IOCP) ne bataya ki I/O ready hai'} → libuv ne completion poll phase mein deliver ki aur Node ne JS callback chalaya.` +
            (internalStep && root ? `\nYe \`${root.short}\` ka **internal step** hai (tumhara code nahi chala). Jaise \`fs.readFile\` = open → fstat → read → close: har step alag thread-pool request + alag callback, aksar alag loop iteration mein.` : '') +
            (!internalStep && !info.runActivity ? '\nIs callback mein tumhara koi code nahi chala — Node ne internally handle kiya (jaise EOF → `end`, ya buffer management).' : '') +
            (r.queue === 'handle' && !r.pool ? `\n\`${r.short}\` ek **handle** hai (long-lived) — jab tak open hai, loop ko zinda rakhta hai.` : ''),
        };
      }
    }
  };

  for (let ei = 0; ei < events.length && !truncated; ei++) {
    const ev = events[ei];
    switch (ev.e) {
      case 'mod': {
        if (!ev.main) break;
        phase = 'main';
        line = 1;
        stack.push({ r: null, label: `main: ${ev.f}`, kind: 'stack', line: 1, sub: 'top-level code' });
        push({ t: ev.t, kind: 'stack', icon: '▶', title: 'main.js run shuru', text: 'Poora file ek bade **synchronous task** ki tarah chalta hai — call stack pe `main` hai. Is dauran jo bhi async kaam schedule hoga (timers, I/O, promises) wo **queues** mein jayega; koi bhi callback abhi nahi chalega.', line: 1 });
        break;
      }
      case 'modEnd': {
        if (!ev.main) break;
        stack.length = 0;
        mainEnded = true;
        meta.mainMs = ev.t;
        lastTopEnd = ev.t;
        push({
          t: ev.t,
          kind: 'stack',
          icon: '🏁',
          title: ev.ok ? 'main.js khatam — call stack khaali' : 'main.js error ke saath ruka',
          text: 'Ab Node **event loop** mein enter karega. Usse pehle: pehle poori **nextTick queue**, phir **microtask (Promise) queue** drain hogi. Phir loop phases: timers → pending → idle/prepare → poll → check → close.',
          line: null,
        });
        break;
      }
      case 'init': {
        const r = res.get(ev.id);
        if (!r) break;
        setSt(r.id, 'queued');
        if (!r.visible || ev.u !== 1 || (r.type === 'PROMISE' && !r.reaction)) {
          // derived / internal resources: no own step (queues still update in the next snapshot)
          if (r.visible && ev.u === 2 && internals) push({ t: ev.t, kind: r.kind, icon: '·', title: `internal: ${r.short} scheduled`, text: `Node ke internal code ne \`${r.type}\` resource banaya (user code ki wajah se).`, active: r.id, line: undefined });
          break;
        }
        if (r.line) line = r.line;
        let title;
        let text;
        switch (r.type) {
          case 'Timeout':
            title = `${r.rep ? 'setInterval' : 'setTimeout'}(cb, ${r.ms}) → timer heap`;
            text = `Callback abhi nahi chalega. libuv/Node ne timer **heap** mein daala: due ≈ ${r.ms}ms baad. **Timers phase** har iteration ke shuru mein check karega ki due hua ya nahi.${r.ms === 1 && /setTimeout\([^)]*,\s*0\s*\)|setTimeout\([^,]*\)\s*;?\s*$/.test(lines[(r.line || 1) - 1] || '') ? ' (`0` diya tha → Node ise **1ms** bana deta hai.)' : ''}`;
            break;
          case 'Immediate':
            title = 'setImmediate(cb) → check queue';
            text = 'Callback **check phase** mein chalega — yaani poll (I/O) phase ke turant baad.';
            break;
          case 'TickObject':
            title = r.internal ? `internal nextTick ← ${r.api || '?'}()` : 'process.nextTick(cb) → nextTick queue';
            text = r.internal
              ? `\`${r.api || '?'}()\` ne andar se \`process.nextTick\` use kiya (Node ka internal code; jaise events ko async emit karna).`
              : 'nextTick queue Node ki apni queue hai: current operation khatam hote hi chalegi — **Promise microtasks se bhi pehle**, aur loop ke kisi bhi phase pe jaane se pehle.';
            break;
          case 'Microtask':
            title = 'queueMicrotask(cb) → microtask queue';
            text = 'Seedha V8 ki **microtask queue** mein. nextTick queue ke baad chalega.';
            break;
          case 'PROMISE': {
            const parent = res.get(r.trig);
            const ready = r.enqAt != null && r.enqAt <= ev.t;
            if (r.isAwait) {
              title = 'await → function yahin pause';
              text = `async function \`${r.fn || 'anonymous'}\` yahan **ruk gaya** aur caller ko control wapas mila. ${ready ? 'Awaited value already ready hai → continuation abhi **microtask queue** mein chala gaya.' : 'Awaited promise abhi pending hai → settle hone pe continuation microtask queue mein jayega.'}`;
            } else if (r.combinator) {
              title = `${r.api}() → input promise pe reaction`;
              text = `\`${r.api}\` ne ek input promise pe internal \`.then\` lagaya. ${ready ? 'Input already settled → job microtask queue mein.' : 'Input abhi pending → settle hone pe microtask queue mein aayega.'}`;
            } else {
              title = `${r.short} → ${ready ? 'microtask queue' : 'waiting (promise pending)'}`;
              text = ready
                ? `Promise pehle se resolved hai → reaction job turant **microtask queue** mein. (Callback abhi nahi chala — sync code khatam hone ka wait.)`
                : `Callback register hua, par parent promise${parent ? ` (#${parent.id})` : ''} abhi **pending** hai. Jab woh resolve hoga tab ye job microtask queue mein jayega.`;
            }
            break;
          }
          default:
            title = `${r.short} → ${r.pool ? 'thread pool' : r.queue === 'handle' ? 'new handle' : 'OS async I/O'}`;
            text = r.pool
              ? `Kaam **libuv thread pool** (default 4 threads) ko diya gaya — main thread free hai. Result aane pe callback **poll phase** mein chalega.`
              : r.queue === 'handle'
                ? `Naya libuv **handle** (\`${r.type}\`) bana. Handles long-lived hote hain — jab tak open/ref'd hain, event loop exit nahi karta.`
                : `OS ka async I/O (epoll/kqueue/IOCP) use hoga — koi thread block nahi hota. Completion **poll phase** mein aayegi.`;
        }
        push({ t: ev.t, kind: r.kind, icon: '➕', title, text, active: r.id, line: r.line ?? line });
        break;
      }
      case 'b': {
        const r = res.get(ev.id);
        const run = runs[runPtr++];
        const depth = stack.length;
        const visible = !!(r && r.visible && (r.userCb || internals || !run || run.activity > 0));
        let ph = phase;
        const info = { t: ev.t };
        if (depth === 0) {
          ph = phaseOfRun(r);
          if (ph === 'tick') tickStreak++;
          else if (ph !== 'micro') tickStreak = 0;
          if (ph !== 'tick' && ph !== 'micro') {
            // idle gap → the loop was waiting (in poll) for the next timer / I/O
            if (lastTopEnd != null && ev.t - lastTopEnd >= 1 && visible) {
              const gap = ev.t - lastTopEnd;
              const savePhase = phase;
              phase = 'poll';
              if (iter === 0) {
                phase = savePhase;
                push({ t: lastTopEnd + 0.001, kind: 'stack', icon: '⏳', title: `Main ke baad loop start hone mein ~${fmt(gap)}`, text: 'Main script ke baad Node ne apna kaam kiya (bootstrap, `uv_run()` start, timers check…) — is dauran koi JS callback nahi chala. **Yahi gap** decide karta hai ki pehli iteration ke timers phase tak `setTimeout(…, 0)` (1ms) due ho chuka hoga ya nahi.', line: null, idle: gap, preLoop: true });
              } else
                push({ t: lastTopEnd + 0.001, kind: 'io', icon: '⏳', title: `Loop idle ~${fmt(gap)} — poll phase mein wait (inferred)`, text: 'Is beech koi JS callback nahi chala. Sabse sambhavit: koi callback ready nahi tha, isliye libuv **poll phase** mein OS se block hokar wait karta raha (max utna jitna agla timer due hone mein bacha tha, ya I/O aane tak). CPU free tha.', line: null, idle: gap });
              timeline.push({ idle: true, preLoop: iter === 0, t0: lastTopEnd, t1: ev.t, iter, stepIndex: steps.length - 1 });
              // after a real wait the loop was sitting in poll → a following timers callback is a NEW iteration
              phase = iter === 0 ? savePhase : PHASE_IDX[savePhase] != null && PHASE_IDX[savePhase] > PHASE_IDX.poll ? savePhase : 'poll';
            }
            const it = iterFor(r || {}, ph, ev.t);
            if (it.newIter) {
              iter++;
              meta.iterations = iter;
            }
            if (it.newIter || PHASE_IDX[ph] !== PHASE_IDX[phase]) batchStart = ev.t;
            phase = ph;
            info.newIter = it.newIter;
            info.iterReason = it.reason;
          }
          // context for explanations
          if (r && r.type === 'Immediate') {
            const sched = res.get(r.x) || null;
            info.fromIo = !!(sched && (sched.queue === 'io' || sched.queue === 'handle') && sched.runs.length);
            info.pendingTimer = false;
            for (const id of live) {
              const x = res.get(id);
              if (x.type === 'Timeout' && status.get(id) === 'queued' && x.t0 <= r.t0 + 0.5 && x.ms <= 1) {
                info.pendingTimer = true;
                break;
              }
            }
          }
          info.runActivity = run ? run.activity : 0;
          if (r && r.type === 'Timeout') info.mainRace = r.x === 1 && mainHasImmediate && !r.rep && iter <= 1 && r.runs[0] === run;
          if (!visible) hiddenRuns++;
          cur = { r, ph };
        }
        if (r) setSt(r.id, status.get(r.id) === 'closing' ? 'closingRun' : 'running');
        const label = r ? (r.cbLine ? `${r.short} cb` : r.short) : `#${ev.id}`;
        const L = r ? r.cbLine || (r.userCb ? r.line : null) : null;
        stack.push({ r, run, label, kind: r ? (depth === 0 ? PHASE_KIND[ph] || r.kind : r.kind) : 'heap', line: L, sub: depth === 0 ? (PHASES[PHASE_IDX[ph]]?.label || ph) : 'nested', hidden: depth === 0 && !visible, t0: ev.t, ph });
        if (!visible) break;
        if (L) line = L;
        const ex = depth === 0 ? explainRun(r, ph, info) : { title: `↳ nested: ${r.short}`, text: `Ek callback ke **andar** se synchronously doosra async-context callback chala (\`${r.type}\`). Phase wahi hai: ${PHASES[PHASE_IDX[phase]]?.label || phase}.` };
        const iterChanged = depth === 0 && iter !== shownIter && ph !== 'tick' && ph !== 'micro';
        if (depth === 0 && ph !== 'tick' && ph !== 'micro') shownIter = iter;
        const itPrefix = iterChanged ? `🔁 Iteration ${iter} · ` : '';
        const hiddenNote = depth === 0 && hiddenRuns ? ` _(Beech mein ${hiddenRuns} internal callback${hiddenRuns > 1 ? 's' : ''} bhi chale — "Node internals" toggle on karke dekho.)_` : '';
        if (depth === 0) hiddenRuns = 0;
        push({
          t: ev.t,
          kind: depth === 0 ? PHASE_KIND[ph] || r.kind : r.kind,
          icon: '▶',
          title: itPrefix + ex.title,
          text: (depth === 0 && info.newIter && info.iterReason && iter > 1 ? `Nayi loop iteration (${info.iterReason}). ` : '') + ex.text + hiddenNote,
          active: r.id,
          line: L,
          run: true,
          phaseNow: depth === 0 ? ph : null,
        });
        if (depth === 0) timeline.push({ id: r.id, phase: ph, iter, t0: ev.t, t1: null, label: r.short, line: L, kind: PHASE_KIND[ph] || r.kind, stepIndex: steps.length - 1, internal: !r.activity });
        break;
      }
      case 'a': {
        const f = stack.pop();
        const r = f?.r;
        if (r) {
          lastRunEnd.set(r.id, ev.t);
          if (r.type === 'Timeout' && f.t0 != null) lastRunStart.set(r.id, f.t0);
          const st = status.get(r.id);
          if (r.type === 'Timeout' && r.rep && (r.destroyedAt == null || r.destroyedAt > ev.t)) setSt(r.id, 'queued');
          else if (r.queue === 'handle') setSt(r.id, st === 'closingRun' ? 'closed' : st === 'closing' || st === 'closed' ? st : 'open');
          else setSt(r.id, 'done');
        }
        if (stack.length === 0) {
          lastTopEnd = ev.t;
          const tl = timeline.length ? timeline[timeline.length - 1] : null;
          if (tl && tl.id === r?.id && tl.t1 == null) tl.t1 = ev.t;
          if (r && r.visible && cur && cur.ph !== 'tick' && cur.ph !== 'micro') {
            const q = queuesNow(ev.t);
            if (q.tick.length || q.micro.length)
              push({
                t: ev.t,
                kind: q.tick.length ? 'tick' : 'micro',
                icon: '✓',
                title: `callback done → ab ${q.tick.length ? 'nextTick queue' : ''}${q.tick.length && q.micro.length ? ' + ' : ''}${q.micro.length ? 'microtasks' : ''} drain`,
                text: '**Node ≥ 11 rule**: har ek macrotask callback (har timer, har immediate, har I/O callback) ke baad Node **pehle nextTick queue, phir microtask queue** poori khaali karta hai — tab hi agla callback chalta hai.',
                line: null,
              });
          }
        }
        break;
      }
      case 'r': {
        const r = res.get(ev.id);
        if (!r) break;
        const woken = (reactionsOf.get(r.id) || []).filter((x) => x.enqAt === ev.t && x.t0 < ev.t);
        if (woken.length) {
          push({
            t: ev.t,
            kind: 'micro',
            icon: '✅',
            title: `Promise resolve → ${woken.length} reaction${woken.length > 1 ? 's' : ''} microtask queue mein`,
            text: `Is promise pe registered ${woken.map((w) => `\`${w.short}\`${w.line ? ` (line ${w.line})` : ''}`).join(', ')} ab **runnable** ho gaye → microtask queue ke end mein.`,
            line: undefined,
          });
        }
        break;
      }
      case 'd': {
        const r = res.get(ev.id);
        if (!r) break;
        const st = status.get(r.id);
        if (st === 'queued' && (r.type === 'Timeout' || r.type === 'Immediate')) {
          setSt(r.id, 'cancelled');
          if (r.visible) push({ t: ev.t, kind: r.kind, icon: '✖', title: `${r.type === 'Timeout' ? (r.rep ? 'clearInterval' : 'clearTimeout') : 'clearImmediate'} → ${r.short} hataya`, text: r.runs.length ? 'Interval band — ab ye dobara schedule nahi hoga, aur loop ko zinda nahi rakhega.' : 'Callback kabhi nahi chalega — resource queue se nikal gaya.', active: r.id });
        } else if (r.queue === 'handle') setSt(r.id, 'closed');
        else if (st === 'queued' && r.queue === 'io') setSt(r.id, 'done');
        break;
      }
      case 'hclose': {
        const r = res.get(ev.id);
        if (!r) break;
        const L = ev.f === file ? ev.l : null;
        if (r.visible || r.u)
          push({
            t: ev.t,
            kind: 'close',
            icon: '🔒',
            title: `${ev.api ? `${ev.api}() → ` : ''}${r.short} close → ${ev.cb ? 'close callbacks queue' : 'handle closed'}${L ? ` (line ${L})` : ''}`,
            text: ev.cb ? '`uv_close()` call hua. Handle turant band nahi hota — uska **close callback** loop ke **close callbacks phase** mein chalega (isi iteration ke end mein).' : 'Handle band kiya (bina JS close-callback ke). Ab ye loop ko zinda nahi rakhega.',
            active: r.id,
            line: L,
          });
        if (ev.cb) setSt(r.id, 'closing');
        else setSt(r.id, 'closed');
        if (steps.length) steps[steps.length - 1].q = queuesNow(ev.t);
        break;
      }
      case 'emit': {
        const r = stack.length ? stack[stack.length - 1].r : null;
        const L = ev.f === file ? ev.ls?.[0] : null;
        if (L) line = L;
        const where = stack.length ? '' : ' (sync)';
        const nm = ev.name;
        const extra =
          nm === 'close'
            ? phase === 'close'
              ? ' Ye **close callbacks phase** mein aaya (handle ka close callback).'
              : stack.some((f) => f.r && f.r.type === 'TickObject')
                ? ' Dhyaan do: ye `close` **nextTick** se emit hua (jaise `server.close()` ka), close phase se nahi.'
                : ''
            : nm === 'listening'
              ? ' `listen()` ke baad Node `\'listening\'` ko nextTick se emit karta hai.'
              : nm === 'beforeExit'
                ? ' Loop khaali ho gaya tha — `beforeExit` mein naya kaam schedule karo toh loop phir chalega.'
                : '';
        push({
          t: ev.t,
          kind: phase === 'close' && nm === 'close' ? 'close' : stack.length ? stack[stack.length - 1].kind : 'stack',
          icon: '📣',
          title: `${ev.ctor} '${nm}' event → your listener${L ? ` (line ${L})` : ''}${where}`,
          text: `\`${ev.ctor}\` ne \`'${nm}'\` emit kiya → EventEmitter tumhare listener(s) ko **synchronously** isi callback ke andar call karta hai.${extra}`,
          active: r?.id ?? null,
          line: L ?? line,
          emit: nm,
        });
        if (stack.length) stack[stack.length - 1].sub = `'${nm}' listener`;
        break;
      }
      case 'log': {
        if (ev.l && ev.f === file) line = ev.l;
        const ph = stack.length === 0 ? (mainEnded ? phase : 'main') : stack[0].r ? stack[0].ph || phase : 'main';
        logs.push({ kind: ev.lv === 'warn' ? 'warn' : ev.lv === 'error' ? 'error' : ev.lv === 'info' ? 'info' : 'log', text: ev.text, line: ev.l, file: ev.f, t: ev.t, phase: ph, tag: `${ph === 'main' ? 'main' : PHASES[PHASE_IDX[ph]]?.short || ph}${ev.l ? ` · L${ev.l}` : ''}` });
        push({ t: ev.t, kind: 'stack', icon: '🖨', title: `console.${ev.lv === 'log' ? 'log' : ev.lv}: ${ev.text.length > 60 ? ev.text.slice(0, 60) + '…' : ev.text}`, text: `Output print hua${ev.l ? ` (line ${ev.l})` : ''}. ${ph === 'main' ? 'Abhi **main script** (synchronous) chal raha hai.' : `Ye **${PHASES[PHASE_IDX[ph]]?.label || (ph === 'tick' ? 'nextTick queue' : ph === 'micro' ? 'microtask queue' : ph)}** ke callback ke andar se aaya.`}`, line: ev.l && ev.f === file ? ev.l : line, log: true });
        break;
      }
      case 'err': {
        const fr = ev.frames?.find((f) => f.f === file);
        if (fr) line = fr.l;
        push({ t: ev.t, kind: 'err', icon: '💥', title: `${ev.origin === 'unhandledRejection' ? 'Unhandled rejection' : 'Uncaught exception'}: ${ev.name}`, text: `\`${ev.msg}\`${fr ? ` (line ${fr.l})` : ''}\nKisi ne catch nahi kiya → Node error print karke process ko **exit code 1** ke saath band kar deta hai. Queue mein bache callbacks kabhi nahi chalenge.`, line: fr ? fr.l : line, error: true });
        break;
      }
      case 'cap':
        push({ t: ev.t, kind: 'warn', icon: '✂', title: 'Trace limit hit — program roka gaya', text: 'Bahut zyada events (shayad infinite recursion). Lab ne process rok diya taaki browser hang na ho.', line: null });
        break;
      case 'exit': {
        stack.length = 0;
        phase = 'exit';
        push({ t: ev.t, kind: ev.code ? 'err' : 'ok', icon: '⏹', title: `process exit (code ${ev.code})`, text: ev.code ? 'Process non-zero code ke saath band hua.' : 'Loop mein koi **active handle** (server, socket, timer) ya **pending request** nahi bacha → loop khatam → `\'exit\'` event → process band.', line: null });
        break;
      }
      default:
        break;
    }
  }

  const callbacks = timeline;
  return { steps, res, logs, timeline: callbacks, meta: { ...meta, truncated, events: events.length } };
}

/** Compact plain-text summary of a step (for "Ask Claude" context). */
export function stepSummary(model, step) {
  if (!step) return '';
  const name = (id) => {
    const r = model.res.get(id);
    return r ? `${r.short}${r.line ? `@L${r.line}` : ''}` : `#${id}`;
  };
  const q = step.q || {};
  const parts = [
    `Step ${step.i + 1}/${model.steps.length}: ${step.title}`,
    `Phase: ${step.phase}${step.iter ? ` (iteration ${step.iter})` : ''}${step.line ? `, line ${step.line}` : ''}`,
    `Call stack: ${step.stack.map((f) => f.label).join(' → ') || '(empty)'}`,
    `nextTick queue: [${(q.tick || []).map(name).join(', ')}]`,
    `microtask queue: [${(q.micro || []).map(name).join(', ')}]${q.microWait?.length ? ` (waiting: ${q.microWait.map(name).join(', ')})` : ''}`,
    `timers heap: [${(q.timers || []).map(name).join(', ')}]`,
    `check (setImmediate) queue: [${(q.check || []).map(name).join(', ')}]`,
    `pending I/O: [${(q.io || []).map(name).join(', ')}]`,
    `close callbacks: [${(q.close || []).map(name).join(', ')}]`,
    `active handles: [${(q.handles || []).map(name).join(', ')}]`,
  ];
  return parts.join('\n');
}
