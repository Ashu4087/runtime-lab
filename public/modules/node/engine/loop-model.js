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
//
// Language: step titles / texts are bilingual { en, hi } values (resolved at render time with T()), so a
// model built once can be shown in English or Hinglish. Use both() to write one template for both languages.
import { isBi, T } from '../../../shared/i18n.js';

/**
 * Build a bilingual { en, hi } value from ONE template: f(l) is called once per language, where
 * l('English', 'Hinglish') picks the text (l(biValue) picks from an existing { en, hi } value).
 */
export function both(f) {
  const pick = (lang) => (en, hi) => (isBi(en) ? (lang === 'hi' ? en.hi ?? en.en : en.en) : lang === 'hi' ? hi ?? en : en);
  return { en: f(pick('en')), hi: f(pick('hi')) };
}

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
        text: both((l) => {
          const where = `\`${top.r ? top.r.type : '?'}\`, ${PHASES[PHASE_IDX[top.ph]]?.label || (top.ph === 'tick' ? 'nextTick queue' : top.ph === 'micro' ? 'microtask queue' : top.ph)}`;
          return l(
            `A Node-internal callback (${where}) ran — your code does not run in it directly, but something visible happened inside it.`,
            `Node ka internal callback (${where}) chala — tumhara code isme seedha nahi chal raha, par iske andar kuch dikhne layak hua.`
          );
        }),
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
    if (pi < ci) return { newIter: true, reason: both((l) => l(`the ${ph} phase came after the ${phase} phase → the loop wrapped around`, `${ph} phase ${phase} phase ke baad aaya → loop wrap hua`)) };
    if (pi === ci) {
      const sched = r.type === 'Timeout' ? schedOf(r) : isRequest(r.type) || r.type === 'Immediate' ? r.t0 : null;
      if (sched != null && sched > batchStart)
        return {
          newIter: true,
          reason: both((l) => l(`this callback was scheduled AFTER the current ${ph} batch started → not in this batch, in the next iteration`, `ye callback current ${ph} batch shuru hone ke BAAD schedule hua tha → is batch mein nahi, agli iteration mein`)),
        };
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
          text: both(
            (l) =>
              (r.internal ? l(`This is a Node-**internal** \`process.nextTick\` (scheduled by \`${r.api || '?'}()\`). `, `Ye Node ka **internal** \`process.nextTick\` hai (\`${r.api || '?'}()\` ne schedule kiya). `) : '') +
              l(
                'As soon as the previous operation finishes, Node drains the **whole nextTick queue** — even before Promise microtasks, and before the next phase of the loop.',
                'Pichla operation khatam hote hi Node **poori nextTick queue** drain karta hai — Promise microtasks se bhi pehle, aur loop ke agle phase se pehle.'
              ) +
              (tickStreak > 30
                ? l(
                    `\n⚠️ **${tickStreak}** nextTicks in a row — a recursive nextTick never lets the event loop move on (**starvation**). Timers and I/O are all stuck.`,
                    `\n⚠️ Lagatar **${tickStreak}** nextTicks — recursive nextTick event loop ko aage badhne hi nahi deta (**starvation**). Timers/I/O sab ruke hue hain.`
                  )
                : '')
          ),
        };
      case 'micro':
        if (r.isAwait)
          return {
            title: both((l) => l(`async function resumes — after await${where}`, `async function resume — await ke baad${where}`)),
            text: both((l) =>
              l(
                'The awaited promise had settled → the continuation became a **microtask**. Once the nextTick queue is empty, V8 drains the microtask queue — that is where this function continued.',
                '`await` wala promise settle ho chuka tha → continuation ek **microtask** bana. nextTick queue khaali hone ke baad V8 microtask queue drain karta hai — usi mein ye function aage chala.'
              )
            ),
          };
        if (r.combinator)
          return {
            title: both((l) => l(`${r.api}: one input settled${where}`, `${r.api}: ek input settle hua${where}`)),
            text: both((l) =>
              l(
                `\`${r.api}\` internally attaches a reaction to every input promise. This input fulfilled → its result was recorded in a microtask. When **all** inputs are done, the \`${r.api}\` promise resolves.`,
                `\`${r.api}\` har input promise pe internally ek reaction lagata hai. Ye input fulfill hua → microtask mein uska result record hua. Jab **saare** inputs ho jayenge tab \`${r.api}\` ka promise resolve hoga.`
              )
            ),
          };
        return {
          title: `${r.type === 'Microtask' ? 'queueMicrotask' : `Promise ${r.short}`} callback${where}`,
          text: both((l) =>
            l(
              'Microtask queue: after the nextTick queue, V8 runs all microtasks. If a microtask adds a new microtask, that one also runs **in this same drain** — the loop does not move on until the queue is completely empty.',
              'Microtask queue: nextTick queue ke baad V8 saare microtasks chalata hai. Agar ek microtask naya microtask add kare, wo bhi **isi drain** mein chalega — queue poori khaali hone tak loop aage nahi badhta.'
            )
          ),
        };
      case 'timers':
        return {
          title: `${r.rep ? 'setInterval' : 'setTimeout'} callback${where}`,
          text: both((l) => {
            const fromRun = r.rep && lastRunStart.has(r.id);
            const passed = fmt(info.t - schedOf(r));
            return (
              l(
                `**Timers phase**: the loop checked the timer heap — this timer was due (delay ${r.ms}ms; ${passed} passed ${fromRun ? 'since the start of its previous run' : 'since it was scheduled'} — the timer clock has ms granularity, so this can be slightly less or more). `,
                `**Timers phase**: loop ne timer heap check kiya — ye timer due tha (delay ${r.ms}ms; ${fromRun ? 'pichle run ke shuru se' : 'schedule hone se'} ${passed} beete — timer clock ms-granularity ka hai, isliye thoda kam/zyada ho sakta hai). `
              ) +
              (late != null && late > 2
                ? l(
                    `It ran **${fmt(late)} late** — setTimeout only guarantees "wait at least this long"; the loop was busy or waiting in poll. `,
                    `Ye **${fmt(late)} late** chala — setTimeout sirf "kam se kam itna wait" ki guarantee deta hai; loop busy tha ya poll mein wait kar raha tha. `
                  )
                : '') +
              (r.ms === 1 && info.mainRace
                ? l(
                    '\n`setTimeout(cb, 0)` is really 1ms. In the first iteration after the main script, if 1ms has already passed when the loop starts, the timeout runs first, otherwise setImmediate does — that is why this order is **non-deterministic** (check it with Run ×20).',
                    '\n`setTimeout(cb, 0)` asal mein 1ms hai. Main script ke baad pehli iteration mein agar loop start hone tak 1ms beet chuka ho toh timeout pehle chalta hai, warna setImmediate — isi liye ye order **non-deterministic** hai (Run ×20 se dekho).'
                  )
                : '')
            );
          }),
        };
      case 'check':
        return {
          title: `setImmediate callback${where}`,
          text: both(
            (l) =>
              l(
                '**Check phase**: right after the poll phase. All `setImmediate` callbacks that were queued before this phase started run here.',
                '**Check phase**: poll phase ke turant baad. `setImmediate` ke saare callbacks (jo is phase ke shuru hone se pehle queue mein the) yahin chalte hain.'
              ) +
              (info.fromIo
                ? l(
                    '\nThis immediate was scheduled inside an **I/O callback (poll phase)** → check comes right after poll, while timers need the loop to wrap around. So inside I/O, `setImmediate` always runs before `setTimeout(…,0)` — **deterministic**.',
                    '\nYe immediate ek **I/O callback (poll phase)** ke andar schedule hua tha → poll ke baad seedha check aata hai, timers ke liye loop ko wrap karna padta hai. Isliye I/O ke andar `setImmediate` hamesha `setTimeout(…,0)` se pehle — **deterministic**.'
                  )
                : '') +
              (info.pendingTimer
                ? l(
                    "\nNotice: a `setTimeout` is still in the timer heap — it was not due yet in this iteration's timers phase.",
                    '\nNotice: ek `setTimeout` abhi bhi timer heap mein hai — is iteration ke timers phase mein woh due nahi tha.'
                  )
                : '')
          ),
        };
      case 'close':
        return {
          title: `close callback — ${r.short}${where}`,
          text: both((l) =>
            l(
              "**Close callbacks phase**: after `close()`/`destroy()` libuv closes the handle (`uv_close`) and its close callback runs **in this phase** → this is where Node emits the `'close'` event.",
              '**Close callbacks phase**: `close()`/`destroy()` ke baad libuv handle band karta hai (`uv_close`) aur uska close callback **isi phase** mein chalta hai → Node yahan `\'close\'` event emit karta hai.'
            )
          ),
        };
      case 'pending':
        return {
          title: `pending callback — ${r.short}`,
          text: both((l) =>
            l(
              '**Pending callbacks phase** (inferred): libuv defers some I/O completions (like a finished socket write) from the previous iteration and runs them here. The exact phase is only known inside libuv — this is a guess based on the resource type.',
              '**Pending callbacks phase** (inferred): libuv kuch I/O completions (jaise socket write complete) ko pichli iteration se defer karke yahan chalata hai. Exact phase sirf libuv ke andar pata hota hai — ye resource type se andaza hai.'
            )
          ),
        };
      default: {
        const internalStep = !info.runActivity && r.queue === 'io';
        const root = r.root != null ? res.get(r.root) : r;
        return {
          title: `${internalStep ? 'internal I/O step' : 'I/O callback'} — ${r.short}${where}`,
          text: both(
            (l) =>
              l(
                `**Poll phase**: ${r.pool ? 'the **libuv thread pool** finished the work' : 'the OS (epoll/kqueue/IOCP) reported that the I/O is ready'} → libuv delivered the completion in the poll phase and Node ran the JS callback.`,
                `**Poll phase**: ${r.pool ? '**libuv thread pool** ne kaam khatam kiya' : 'OS (epoll/kqueue/IOCP) ne bataya ki I/O ready hai'} → libuv ne completion poll phase mein deliver ki aur Node ne JS callback chalaya.`
              ) +
              (internalStep && root
                ? l(
                    `\nThis is an **internal step** of \`${root.short}\` (your code did not run). For example \`fs.readFile\` = open → fstat → read → close: every step is a separate thread-pool request + a separate callback, often in a different loop iteration.`,
                    `\nYe \`${root.short}\` ka **internal step** hai (tumhara code nahi chala). Jaise \`fs.readFile\` = open → fstat → read → close: har step alag thread-pool request + alag callback, aksar alag loop iteration mein.`
                  )
                : '') +
              (!internalStep && !info.runActivity
                ? l(
                    '\nNone of your code ran in this callback — Node handled it internally (e.g. EOF → `end`, or buffer management).',
                    '\nIs callback mein tumhara koi code nahi chala — Node ne internally handle kiya (jaise EOF → `end`, ya buffer management).'
                  )
                : '') +
              (r.queue === 'handle' && !r.pool
                ? l(`\n\`${r.short}\` is a **handle** (long-lived) — while it is open, it keeps the loop alive.`, `\n\`${r.short}\` ek **handle** hai (long-lived) — jab tak open hai, loop ko zinda rakhta hai.`)
                : '')
          ),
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
        push({
          t: ev.t,
          kind: 'stack',
          icon: '▶',
          title: both((l) => l('main.js starts running', 'main.js run shuru')),
          text: both((l) =>
            l(
              'The whole file runs as one big **synchronous task** — `main` is on the call stack. Any async work scheduled meanwhile (timers, I/O, promises) goes into **queues**; no callback runs yet.',
              'Poora file ek bade **synchronous task** ki tarah chalta hai — call stack pe `main` hai. Is dauran jo bhi async kaam schedule hoga (timers, I/O, promises) wo **queues** mein jayega; koi bhi callback abhi nahi chalega.'
            )
          ),
          line: 1,
        });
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
          title: both((l) => (ev.ok ? l('main.js finished — the call stack is empty', 'main.js khatam — call stack khaali') : l('main.js stopped with an error', 'main.js error ke saath ruka'))),
          text: both((l) =>
            l(
              'Now Node enters the **event loop**. Before that, the whole **nextTick queue** is drained first, then the **microtask (Promise) queue**. Then the loop phases: timers → pending → idle/prepare → poll → check → close.',
              'Ab Node **event loop** mein enter karega. Usse pehle: pehle poori **nextTick queue**, phir **microtask (Promise) queue** drain hogi. Phir loop phases: timers → pending → idle/prepare → poll → check → close.'
            )
          ),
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
          if (r.visible && ev.u === 2 && internals)
            push({
              t: ev.t,
              kind: r.kind,
              icon: '·',
              title: `internal: ${r.short} scheduled`,
              text: both((l) => l(`Node's internal code created a \`${r.type}\` resource (because of your code).`, `Node ke internal code ne \`${r.type}\` resource banaya (user code ki wajah se).`)),
              active: r.id,
              line: undefined,
            });
          break;
        }
        if (r.line) line = r.line;
        let title;
        let text;
        switch (r.type) {
          case 'Timeout':
            title = `${r.rep ? 'setInterval' : 'setTimeout'}(cb, ${r.ms}) → timer heap`;
            {
              const zero = r.ms === 1 && /setTimeout\([^)]*,\s*0\s*\)|setTimeout\([^,]*\)\s*;?\s*$/.test(lines[(r.line || 1) - 1] || '');
              text = both((l) =>
                l(
                  `The callback does not run yet. libuv/Node put the timer into the **heap**: due in ≈ ${r.ms}ms. At the start of every iteration the **timers phase** checks whether it is due.${zero ? ' (You passed `0` → Node turns it into **1ms**.)' : ''}`,
                  `Callback abhi nahi chalega. libuv/Node ne timer **heap** mein daala: due ≈ ${r.ms}ms baad. **Timers phase** har iteration ke shuru mein check karega ki due hua ya nahi.${zero ? ' (`0` diya tha → Node ise **1ms** bana deta hai.)' : ''}`
                )
              );
            }
            break;
          case 'Immediate':
            title = 'setImmediate(cb) → check queue';
            text = both((l) => l('The callback runs in the **check phase** — right after the poll (I/O) phase.', 'Callback **check phase** mein chalega — yaani poll (I/O) phase ke turant baad.'));
            break;
          case 'TickObject':
            title = r.internal ? `internal nextTick ← ${r.api || '?'}()` : 'process.nextTick(cb) → nextTick queue';
            text = r.internal
              ? both((l) =>
                  l(
                    `\`${r.api || '?'}()\` used \`process.nextTick\` internally (Node's internal code; e.g. to emit events asynchronously).`,
                    `\`${r.api || '?'}()\` ne andar se \`process.nextTick\` use kiya (Node ka internal code; jaise events ko async emit karna).`
                  )
                )
              : both((l) =>
                  l(
                    "The nextTick queue is Node's own queue: it runs as soon as the current operation finishes — **even before Promise microtasks**, and before the loop moves on to any phase.",
                    'nextTick queue Node ki apni queue hai: current operation khatam hote hi chalegi — **Promise microtasks se bhi pehle**, aur loop ke kisi bhi phase pe jaane se pehle.'
                  )
                );
            break;
          case 'Microtask':
            title = 'queueMicrotask(cb) → microtask queue';
            text = both((l) => l("Straight into V8's **microtask queue**. It runs after the nextTick queue.", 'Seedha V8 ki **microtask queue** mein. nextTick queue ke baad chalega.'));
            break;
          case 'PROMISE': {
            const parent = res.get(r.trig);
            const ready = r.enqAt != null && r.enqAt <= ev.t;
            if (r.isAwait) {
              title = both((l) => l('await → the function pauses here', 'await → function yahin pause'));
              text = both(
                (l) =>
                  l(
                    `async function \`${r.fn || 'anonymous'}\` **paused** here and control went back to the caller. `,
                    `async function \`${r.fn || 'anonymous'}\` yahan **ruk gaya** aur caller ko control wapas mila. `
                  ) +
                  (ready
                    ? l('The awaited value is already ready → the continuation went into the **microtask queue** right away.', 'Awaited value already ready hai → continuation abhi **microtask queue** mein chala gaya.')
                    : l('The awaited promise is still pending → when it settles, the continuation goes into the microtask queue.', 'Awaited promise abhi pending hai → settle hone pe continuation microtask queue mein jayega.'))
              );
            } else if (r.combinator) {
              title = both((l) => l(`${r.api}() → reaction on an input promise`, `${r.api}() → input promise pe reaction`));
              text = both(
                (l) =>
                  l(`\`${r.api}\` attached an internal \`.then\` to an input promise. `, `\`${r.api}\` ne ek input promise pe internal \`.then\` lagaya. `) +
                  (ready
                    ? l('The input has already settled → the job is in the microtask queue.', 'Input already settled → job microtask queue mein.')
                    : l('The input is still pending → the job enters the microtask queue when it settles.', 'Input abhi pending → settle hone pe microtask queue mein aayega.'))
              );
            } else {
              title = `${r.short} → ${ready ? 'microtask queue' : 'waiting (promise pending)'}`;
              text = ready
                ? both((l) =>
                    l(
                      'The promise is already resolved → the reaction job goes into the **microtask queue** right away. (The callback has not run yet — it waits for the sync code to finish.)',
                      `Promise pehle se resolved hai → reaction job turant **microtask queue** mein. (Callback abhi nahi chala — sync code khatam hone ka wait.)`
                    )
                  )
                : both((l) =>
                    l(
                      `The callback is registered, but the parent promise${parent ? ` (#${parent.id})` : ''} is still **pending**. When it resolves, this job goes into the microtask queue.`,
                      `Callback register hua, par parent promise${parent ? ` (#${parent.id})` : ''} abhi **pending** hai. Jab woh resolve hoga tab ye job microtask queue mein jayega.`
                    )
                  );
            }
            break;
          }
          default:
            title = `${r.short} → ${r.pool ? 'thread pool' : r.queue === 'handle' ? 'new handle' : 'OS async I/O'}`;
            text = both((l) =>
              r.pool
                ? l(
                    'The work was handed to the **libuv thread pool** (4 threads by default) — the main thread stays free. When the result arrives, the callback runs in the **poll phase**.',
                    `Kaam **libuv thread pool** (default 4 threads) ko diya gaya — main thread free hai. Result aane pe callback **poll phase** mein chalega.`
                  )
                : r.queue === 'handle'
                  ? l(
                      `A new libuv **handle** (\`${r.type}\`) was created. Handles are long-lived — while they are open/ref'd, the event loop does not exit.`,
                      `Naya libuv **handle** (\`${r.type}\`) bana. Handles long-lived hote hain — jab tak open/ref'd hain, event loop exit nahi karta.`
                    )
                  : l(
                      'This uses the OS async I/O (epoll/kqueue/IOCP) — no thread is blocked. The completion arrives in the **poll phase**.',
                      `OS ka async I/O (epoll/kqueue/IOCP) use hoga — koi thread block nahi hota. Completion **poll phase** mein aayegi.`
                    )
            );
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
                push({
                  t: lastTopEnd + 0.001,
                  kind: 'stack',
                  icon: '⏳',
                  title: both((l) => l(`~${fmt(gap)} from the end of main to the loop start`, `Main ke baad loop start hone mein ~${fmt(gap)}`)),
                  text: both((l) =>
                    l(
                      'After the main script Node did its own work (bootstrap, starting `uv_run()`, checking timers…) — no JS callback ran meanwhile. **This gap** decides whether `setTimeout(…, 0)` (1ms) is already due by the timers phase of the first iteration.',
                      'Main script ke baad Node ne apna kaam kiya (bootstrap, `uv_run()` start, timers check…) — is dauran koi JS callback nahi chala. **Yahi gap** decide karta hai ki pehli iteration ke timers phase tak `setTimeout(…, 0)` (1ms) due ho chuka hoga ya nahi.'
                    )
                  ),
                  line: null,
                  idle: gap,
                  preLoop: true,
                });
              } else
                push({
                  t: lastTopEnd + 0.001,
                  kind: 'io',
                  icon: '⏳',
                  title: both((l) => l(`Loop idle ~${fmt(gap)} — waiting in the poll phase (inferred)`, `Loop idle ~${fmt(gap)} — poll phase mein wait (inferred)`)),
                  text: both((l) =>
                    l(
                      'No JS callback ran during this time. Most likely nothing was ready, so libuv blocked in the **poll phase**, waiting on the OS (at most until the next timer was due, or until I/O arrived). The CPU was free.',
                      'Is beech koi JS callback nahi chala. Sabse sambhavit: koi callback ready nahi tha, isliye libuv **poll phase** mein OS se block hokar wait karta raha (max utna jitna agla timer due hone mein bacha tha, ya I/O aane tak). CPU free tha.'
                    )
                  ),
                  line: null,
                  idle: gap,
                });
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
        const ex =
          depth === 0
            ? explainRun(r, ph, info)
            : {
                title: `↳ nested: ${r.short}`,
                text: both((l) =>
                  l(
                    `Another async-context callback (\`${r.type}\`) ran synchronously **inside** a callback. The phase stays the same: ${PHASES[PHASE_IDX[phase]]?.label || phase}.`,
                    `Ek callback ke **andar** se synchronously doosra async-context callback chala (\`${r.type}\`). Phase wahi hai: ${PHASES[PHASE_IDX[phase]]?.label || phase}.`
                  )
                ),
              };
        const iterChanged = depth === 0 && iter !== shownIter && ph !== 'tick' && ph !== 'micro';
        if (depth === 0 && ph !== 'tick' && ph !== 'micro') shownIter = iter;
        const itPrefix = iterChanged ? `🔁 Iteration ${iter} · ` : '';
        const nHidden = hiddenRuns;
        const hiddenNote =
          depth === 0 && nHidden
            ? both((l) =>
                l(
                  ` (${nHidden} internal callback${nHidden > 1 ? 's' : ''} also ran in between — turn on the "Node internals" toggle to see them.)`,
                  ` (Beech mein ${nHidden} internal callback${nHidden > 1 ? 's' : ''} bhi chale — "Node internals" toggle on karke dekho.)`
                )
              )
            : '';
        if (depth === 0) hiddenRuns = 0;
        push({
          t: ev.t,
          kind: depth === 0 ? PHASE_KIND[ph] || r.kind : r.kind,
          icon: '▶',
          title: itPrefix ? both((l) => itPrefix + l(ex.title)) : ex.title,
          text: both(
            (l) =>
              (depth === 0 && info.newIter && info.iterReason && iter > 1 ? l(`New loop iteration (${l(info.iterReason)}). `, `Nayi loop iteration (${l(info.iterReason)}). `) : '') +
              l(ex.text) +
              (hiddenNote ? l(hiddenNote) : '')
          ),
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
                title: both((l) => {
                  const what = `${q.tick.length ? 'nextTick queue' : ''}${q.tick.length && q.micro.length ? ' + ' : ''}${q.micro.length ? 'microtasks' : ''}`;
                  return l(`callback done → now drain ${what}`, `callback done → ab ${what} drain`);
                }),
                text: both((l) =>
                  l(
                    '**Node ≥ 11 rule**: after every single macrotask callback (every timer, every immediate, every I/O callback) Node completely empties **first the nextTick queue, then the microtask queue** — only then does the next callback run.',
                    '**Node ≥ 11 rule**: har ek macrotask callback (har timer, har immediate, har I/O callback) ke baad Node **pehle nextTick queue, phir microtask queue** poori khaali karta hai — tab hi agla callback chalta hai.'
                  )
                ),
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
            title: both((l) => {
              const n = `${woken.length} reaction${woken.length > 1 ? 's' : ''}`;
              return l(`Promise resolved → ${n} into the microtask queue`, `Promise resolve → ${n} microtask queue mein`);
            }),
            text: both((l) => {
              const list = woken.map((w) => `\`${w.short}\`${w.line ? ` (line ${w.line})` : ''}`).join(', ');
              return l(
                `The reactions registered on this promise (${list}) are now **runnable** → added to the end of the microtask queue.`,
                `Is promise pe registered ${list} ab **runnable** ho gaye → microtask queue ke end mein.`
              );
            }),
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
          if (r.visible) {
            const fn = r.type === 'Timeout' ? (r.rep ? 'clearInterval' : 'clearTimeout') : 'clearImmediate';
            push({
              t: ev.t,
              kind: r.kind,
              icon: '✖',
              title: both((l) => l(`${fn} → ${r.short} removed`, `${fn} → ${r.short} hataya`)),
              text: both((l) =>
                r.runs.length
                  ? l('The interval is stopped — it will not be scheduled again and no longer keeps the loop alive.', 'Interval band — ab ye dobara schedule nahi hoga, aur loop ko zinda nahi rakhega.')
                  : l('The callback will never run — the resource left the queue.', 'Callback kabhi nahi chalega — resource queue se nikal gaya.')
              ),
              active: r.id,
            });
          }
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
            text: both((l) =>
              ev.cb
                ? l(
                    "`uv_close()` was called. The handle does not close immediately — its **close callback** runs in the loop's **close callbacks phase** (at the end of this iteration).",
                    '`uv_close()` call hua. Handle turant band nahi hota — uska **close callback** loop ke **close callbacks phase** mein chalega (isi iteration ke end mein).'
                  )
                : l('The handle was closed (without a JS close callback). It no longer keeps the loop alive.', 'Handle band kiya (bina JS close-callback ke). Ab ye loop ko zinda nahi rakhega.')
            ),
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
        const fromTick = stack.some((f) => f.r && f.r.type === 'TickObject');
        const extra = (l) =>
          nm === 'close'
            ? phase === 'close'
              ? l(" It came in the **close callbacks phase** (the handle's close callback).", ' Ye **close callbacks phase** mein aaya (handle ka close callback).')
              : fromTick
                ? l(' Note: this `close` was emitted from a **nextTick** (like the one of `server.close()`), not from the close phase.', ' Dhyaan do: ye `close` **nextTick** se emit hua (jaise `server.close()` ka), close phase se nahi.')
                : ''
            : nm === 'listening'
              ? l(" After `listen()` Node emits `'listening'` from a nextTick.", ' `listen()` ke baad Node `\'listening\'` ko nextTick se emit karta hai.')
              : nm === 'beforeExit'
                ? l(' The loop had become empty — if you schedule new work in `beforeExit`, the loop runs again.', ' Loop khaali ho gaya tha — `beforeExit` mein naya kaam schedule karo toh loop phir chalega.')
                : '';
        push({
          t: ev.t,
          kind: phase === 'close' && nm === 'close' ? 'close' : stack.length ? stack[stack.length - 1].kind : 'stack',
          icon: '📣',
          title: `${ev.ctor} '${nm}' event → your listener${L ? ` (line ${L})` : ''}${where}`,
          text: both(
            (l) =>
              l(
                `\`${ev.ctor}\` emitted \`'${nm}'\` → the EventEmitter calls your listener(s) **synchronously**, inside this same callback.`,
                `\`${ev.ctor}\` ne \`'${nm}'\` emit kiya → EventEmitter tumhare listener(s) ko **synchronously** isi callback ke andar call karta hai.`
              ) + extra(l)
          ),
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
        const phName = PHASES[PHASE_IDX[ph]]?.label || (ph === 'tick' ? 'nextTick queue' : ph === 'micro' ? 'microtask queue' : ph);
        const at = ev.l ? ` (line ${ev.l})` : '';
        push({
          t: ev.t,
          kind: 'stack',
          icon: '🖨',
          title: `console.${ev.lv === 'log' ? 'log' : ev.lv}: ${ev.text.length > 60 ? ev.text.slice(0, 60) + '…' : ev.text}`,
          text: both((l) =>
            ph === 'main'
              ? l(`Output printed${at}. The **main script** (synchronous) is running right now.`, `Output print hua${at}. Abhi **main script** (synchronous) chal raha hai.`)
              : l(`Output printed${at}. It came from inside a **${phName}** callback.`, `Output print hua${at}. Ye **${phName}** ke callback ke andar se aaya.`)
          ),
          line: ev.l && ev.f === file ? ev.l : line,
          log: true,
        });
        break;
      }
      case 'err': {
        const fr = ev.frames?.find((f) => f.f === file);
        if (fr) line = fr.l;
        const head = `\`${ev.msg}\`${fr ? ` (line ${fr.l})` : ''}\n`;
        push({
          t: ev.t,
          kind: 'err',
          icon: '💥',
          title: `${ev.origin === 'unhandledRejection' ? 'Unhandled rejection' : 'Uncaught exception'}: ${ev.name}`,
          text: both((l) =>
            l(
              `${head}Nobody caught it → Node prints the error and ends the process with **exit code 1**. Callbacks left in the queues will never run.`,
              `${head}Kisi ne catch nahi kiya → Node error print karke process ko **exit code 1** ke saath band kar deta hai. Queue mein bache callbacks kabhi nahi chalenge.`
            )
          ),
          line: fr ? fr.l : line,
          error: true,
        });
        break;
      }
      case 'cap':
        push({
          t: ev.t,
          kind: 'warn',
          icon: '✂',
          title: both((l) => l('Trace limit hit — the program was stopped', 'Trace limit hit — program roka gaya')),
          text: both((l) => l('Too many events (maybe infinite recursion). The lab stopped the process so the browser does not hang.', 'Bahut zyada events (shayad infinite recursion). Lab ne process rok diya taaki browser hang na ho.')),
          line: null,
        });
        break;
      case 'exit': {
        stack.length = 0;
        phase = 'exit';
        push({
          t: ev.t,
          kind: ev.code ? 'err' : 'ok',
          icon: '⏹',
          title: `process exit (code ${ev.code})`,
          text: both((l) =>
            ev.code
              ? l('The process ended with a non-zero exit code.', 'Process non-zero code ke saath band hua.')
              : l(
                  "No **active handle** (server, socket, timer) or **pending request** is left in the loop → the loop ends → `'exit'` event → the process ends.",
                  'Loop mein koi **active handle** (server, socket, timer) ya **pending request** nahi bacha → loop khatam → `\'exit\'` event → process band.'
                )
          ),
          line: null,
        });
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
    `Step ${step.i + 1}/${model.steps.length}: ${T(step.title)}`,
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
