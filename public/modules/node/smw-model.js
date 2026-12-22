// Streams, Modules & Workers — pure trace → steps models (no DOM; imported by the page AND by tests).
// Input: raw NDJSON events recorded in the real child process (see server/node-lab/experiments/*).
// Output: steps for the Player (each with an immutable snapshot) + chart/series data + summary.

const MAX_STEPS = 4000;
const kb = (n) => (n == null ? '—' : n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(n % 1024 ? 1 : 0)} KB` : `${n} B`);
const ms = (x) => (x == null ? '—' : x >= 100 ? `${Math.round(x)} ms` : x >= 1 ? `${x.toFixed(1)} ms` : `${Math.round(x * 1000)} µs`);

function logEntry(ev) {
  return { kind: ev.lv === 'warn' ? 'warn' : ev.lv === 'error' ? 'error' : ev.lv === 'info' ? 'info' : 'log', text: ev.text, tag: ev.f ? `${ev.f}:${ev.l}` : null, f: ev.f, l: ev.l, t: ev.t };
}

/* ================================================================== STREAMS */
/**
 * @param {any[]} events
 * @param {{keyOnly?: boolean, maxSteps?: number}} [opts]
 */
export function buildStreamModel(events, { keyOnly = false, maxSteps = MAX_STEPS } = {}) {
  const streams = new Map();
  const S = (id) => {
    if (!streams.has(id)) {
      streams.set(id, {
        id, kind: 'stream', ctor: 'Stream', name: null, rhwm: null, whwm: null, user: false,
        readFn: null, writeFn: null, pipeLine: null, pipedFrom: null,
        // dynamic
        rl: 0, wl: 0, flowing: null, pushes: [], pushHead: 0, writes: [], writeHead: 0, proc: null, done: 0,
        nPush: 0, nWrite: 0, nFalse: 0, nPushFalse: 0, nDrain: 0, nPause: 0, ended: false, finished: false, closed: false, errored: null,
        peakWl: 0, peakRl: 0, lastRet: null, bytesIn: 0, bytesOut: 0,
      });
    }
    return streams.get(id);
  };
  const label = (id) => {
    const s = streams.get(id);
    return s ? s.name || `${s.ctor}#${s.id}` : `stream#${id}`;
  };

  // pair push/write with their 'ret' events
  const retOf = new Map();
  const open = new Map();
  events.forEach((ev, i) => {
    if (ev.e === 'push' || ev.e === 'write') {
      const k = `${ev.e}:${ev.s}`;
      if (!open.has(k)) open.set(k, []);
      open.get(k).push(i);
    } else if (ev.e === 'ret') {
      const st = open.get(`${ev.k}:${ev.s}`);
      if (st && st.length) retOf.set(st.pop(), ev);
    }
  });

  const logs = [];
  const steps = [];
  const series = new Map(); // `${id}:w` / `${id}:r` → [[t, bytes]]
  const mem = [];
  const procSegs = [];
  const pausedSegs = [];
  const drains = [];
  const openProc = new Map();
  const openPause = new Map();
  let synth = 0;
  let truncated = false;
  let t0 = null;
  let tEnd = 0;
  let mainLine = null;
  let error = null;

  const point = (id, side, t, v) => {
    if (v == null) return;
    const k = `${id}:${side}`;
    if (!series.has(k)) series.set(k, []);
    series.get(k).push([t, v]);
  };
  const snap = () => ({
    streams: [...streams.values()].filter((s) => s.kind !== 'stream' || s.nPush || s.nWrite).map((s) => ({
      id: s.id, rl: s.rl, wl: s.wl, flowing: s.flowing, rq: [s.pushHead, s.pushes.length], wq: [s.writeHead, s.writes.length], proc: s.proc, done: s.done,
      nPush: s.nPush, nWrite: s.nWrite, nFalse: s.nFalse, nPushFalse: s.nPushFalse, nDrain: s.nDrain, nPause: s.nPause, ended: s.ended, finished: s.finished, closed: s.closed, errored: s.errored, lastRet: s.lastRet,
    })),
    logCount: logs.length,
  });
  const step = (o) => {
    if (keyOnly && !o.key) return;
    if (steps.length >= maxSteps) {
      truncated = true;
      return;
    }
    steps.push({ ...o, snap: snap() });
  };
  const userLine = (ev) => (ev.f === 'main.js' && ev.l ? ev.l : null);

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.t != null) {
      if (t0 == null && ev.e !== 'start') t0 = ev.t;
      tEnd = Math.max(tEnd, ev.t);
    }
    switch (ev.e) {
      case 'stream': {
        const s = S(ev.s);
        Object.assign(s, { kind: ev.kind, ctor: ev.ctor, rhwm: ev.rhwm, whwm: ev.whwm, robj: ev.robj, wobj: ev.wobj });
        break;
      }
      case 'user':
        S(ev.s).user = true;
        break;
      case 'name':
        S(ev.s).name = ev.name;
        break;
      case 'fn':
        if (ev.f === 'main.js') S(ev.s)[ev.k === 'read' ? 'readFn' : 'writeFn'] = ev.l;
        break;
      case 'read': {
        const s = S(ev.s);
        s.rl = ev.rl ?? s.rl;
        step({ t: ev.t, kind: 'pending', icon: '🙋', s: s.id, line: s.readFn, title: `${label(s.id)}._read() — "aur data do"`,
          text: `Stream ka buffer **${kb(s.rl)}** hai jo highWaterMark (**${kb(s.rhwm)}**) se kam hai, isliye stream ne khud tumhara \`read()\` call kiya: "producer, aur chunk push karo". Ye **pull** model hai — producer tabhi chalta hai jab buffer mein jagah ho.` });
        break;
      }
      case 'push': {
        const s = S(ev.s);
        const r = retOf.get(i);
        if (ev.eof) {
          s.ended = true;
          step({ t: ev.t, kind: 'close', icon: '🏁', s: s.id, line: userLine(ev), key: true, title: `${label(s.id)}.push(null) — data khatam`,
            text: '`push(null)` = "ab aur data nahi aayega" (EOF). Buffer mein jo bacha hai wo consume hoga, phir `\'end\'` event fire hoga.' });
          break;
        }
        const c = ev.c ?? `x${++synth}`;
        s.pushes.push({ c, size: ev.size, t: ev.t });
        s.nPush++;
        s.bytesIn += ev.size || 0;
        s.rl = r ? r.rl ?? s.rl : (s.rl || 0) + (ev.size || 0);
        s.peakRl = Math.max(s.peakRl, s.rl || 0);
        s.lastRet = r ? r.ret : null;
        if (r && !r.ret) s.nPushFalse++;
        point(s.id, 'r', ev.t, ev.rl);
        if (r) point(s.id, 'r', r.t, r.rl);
        step({ t: ev.t, kind: r && !r.ret ? 'warn' : 'io', icon: '📥', s: s.id, c, line: userLine(ev), key: !!(r && !r.ret),
          title: `${label(s.id)}.push(chunk #${c}, ${kb(ev.size)}) → ${r ? r.ret : '?'}`,
          text: r && !r.ret
            ? `Chunk readable buffer mein gaya, ab buffer **${kb(s.rl)}** ≥ highWaterMark **${kb(s.rhwm)}** → \`push()\` ne **false** return kiya = "ruk jao, buffer full". Stream ab \`read()\` dobara tab tak call nahi karega jab tak consumer data na le le.`
            : `Chunk **#${c}** readable ke internal buffer mein gaya (ab **${kb(s.rl)}** / hwm ${kb(s.rhwm)}). \`push()\` ne **true** diya → "aur bhej sakte ho".` });
        break;
      }
      case 'write': {
        const s = S(ev.s);
        const r = retOf.get(i);
        const c = ev.c ?? `x${++synth}`;
        s.writes.push({ c, size: ev.size, t: ev.t });
        s.nWrite++;
        s.bytesOut += ev.size || 0;
        s.wl = r ? r.wl ?? s.wl : (s.wl || 0) + (ev.size || 0);
        s.peakWl = Math.max(s.peakWl, s.wl || 0);
        s.lastRet = r ? r.ret : null;
        if (r && !r.ret) s.nFalse++;
        point(s.id, 'w', ev.t, ev.wl);
        if (r) point(s.id, 'w', r.t, r.wl);
        const viaPipe = !userLine(ev) && s.pipedFrom != null;
        const who = viaPipe ? `\`pipe()\` ne internally (line ${s.pipeLine})` : 'Tumhare code ne';
        const over = s.whwm ? s.wl / s.whwm : 0;
        step({ t: ev.t, kind: r && !r.ret ? 'warn' : 'macro', icon: r && !r.ret ? '🛑' : '📤', s: s.id, c, line: userLine(ev) || (viaPipe ? s.pipeLine : null), key: !!(r && !r.ret),
          title: `${label(s.id)}.write(chunk #${c}) → ${r ? r.ret : '?'}`,
          text: r && !r.ret
            ? `${who} \`write()\` kiya. Writable buffer ab **${kb(s.wl)}** hai (highWaterMark **${kb(s.whwm)}**${over > 2 ? `, yaani **${over.toFixed(1)}×**!` : ''}) → \`write()\` ne **false** return kiya = **backpressure signal**: "ruko, jab tak \`'drain'\` na aaye". ${s.nFalse > 1 && over > 1.5 ? 'Lekin koi ruk nahi raha — buffer badhta ja raha hai (memory!).' : 'Sahi code yahan producer ko pause karta hai.'}`
            : `${who} \`write()\` kiya → chunk **#${c}** writable buffer mein (ab **${kb(s.wl)}** / hwm ${kb(s.whwm)}). Return **true** → abhi aur likh sakte ho.` });
        break;
      }
      case 'wstart': {
        const s = S(ev.s);
        if (s.writeHead < s.writes.length) s.writeHead++;
        s.proc = ev.c ?? s.writes[s.writeHead - 1]?.c ?? null;
        s.wl = ev.wl ?? s.wl;
        point(s.id, 'w', ev.t, ev.wl);
        openProc.set(s.id, { s: s.id, c: s.proc, n: ev.n, size: ev.size, t0: ev.t, step: steps.length });
        step({ t: ev.t, kind: 'stack', icon: '⚙️', s: s.id, c: s.proc, line: s.writeFn,
          title: `${label(s.id)}: tumhara write() chunk #${s.proc} process kar raha hai`,
          text: `Writable ne buffer se agla chunk nikaal ke tumhare \`write(chunk, enc, callback)\` ko diya. Jab tak tum **callback** call nahi karte, agla chunk shuru nahi hoga (ek time pe ek). \`writableLength\` = buffer + ye in-progress chunk = **${kb(s.wl)}**.` });
        break;
      }
      case 'wdone': {
        const s = S(ev.s);
        s.done++;
        const p = openProc.get(s.id);
        if (p) {
          procSegs.push({ ...p, t1: ev.t, err: ev.err || null });
          openProc.delete(s.id);
        }
        s.proc = null;
        s.wl = ev.wl ?? s.wl;
        point(s.id, 'w', ev.t, ev.wl);
        step({ t: ev.t, kind: ev.err ? 'err' : 'stack', icon: ev.err ? '💥' : '✅', s: s.id, c: ev.c, line: s.writeFn,
          title: `${label(s.id)}: chunk #${ev.c ?? '?'} done (callback called)`,
          text: ev.err ? `Callback error ke saath call hua: \`${ev.err}\`.` : `Tumne callback call kiya → chunk consume ho gaya${p ? ` (${ms(ev.t - p.t0)} laga)` : ''}. Ab buffer mein **${kb(Math.max(0, (s.wl || 0) - (p?.size || 0)))}** baaki — agla chunk (agar hai) process hoga.` });
        break;
      }
      case 'ret':
        break;
      case 'endcall': {
        const s = S(ev.s);
        step({ t: ev.t, kind: 'close', icon: '🔚', s: s.id, line: userLine(ev), key: true, title: `${label(s.id)}.end()`,
          text: '`end()` = "ab aur write nahi karunga". Buffer mein bache chunks consume hone ke baad `\'finish\'` event aayega.' });
        break;
      }
      case 'ev': {
        const s = S(ev.s);
        if (ev.wl != null) s.wl = ev.wl;
        if (ev.rl != null) s.rl = ev.rl;
        const name = ev.name;
        if (name === 'data') {
          if (s.pushHead < s.pushes.length) s.pushHead++;
          point(s.id, 'r', ev.t, ev.rl);
          step({ t: ev.t, kind: 'check', icon: '📨', s: s.id, c: ev.c, title: `${label(s.id)} emit('data', chunk #${ev.c ?? '?'})`,
            text: `Flowing mode: readable ne buffer se chunk nikaala aur \`'data'\` listeners ko diya (buffer ab **${kb(s.rl)}**). Listener (ya \`pipe()\`) ab ise destination ko \`write()\` karega.` });
        } else if (name === 'drain') {
          s.nDrain++;
          drains.push({ s: s.id, t: ev.t });
          point(s.id, 'w', ev.t, ev.wl);
          step({ t: ev.t, kind: 'ok', icon: '💧', s: s.id, key: true, title: `${label(s.id)} emit('drain')`,
            text: `Writable ka buffer **khaali** ho gaya (writableLength = ${kb(ev.wl)}). \`'drain'\` = "ab phir se likh sakte ho" → jo producer ruka tha (pause), wo ab \`resume()\` karega.` });
        } else if (name === 'pause' || name === 'resume') {
          const paused = name === 'pause';
          s.flowing = !paused;
          if (paused) {
            s.nPause++;
            openPause.set(s.id, { s: s.id, t0: ev.t, step: steps.length, line: userLine(ev) });
          } else if (openPause.has(s.id)) {
            pausedSegs.push({ ...openPause.get(s.id), t1: ev.t });
            openPause.delete(s.id);
          }
          step({ t: ev.t, kind: paused ? 'warn' : 'ok', icon: paused ? '⏸' : '▶', s: s.id, line: userLine(ev), key: true, title: `${label(s.id)} ${paused ? 'paused' : 'resumed (flowing)'}`,
            text: paused
              ? `Readable **paused** — ab \`'data'\` events nahi aayenge. ${userLine(ev) ? 'Tumhare code ne' : '`pipe()` ne khud'} \`pause()\` kiya kyunki destination ka \`write()\` false aaya tha. Producer ka buffer bharega, phir \`push()\` false dega aur \`read()\` call hona band — poori chain ruk jaati hai. **Yahi backpressure hai.**`
              : `Readable **flowing** — \`'data'\` events phir se aayenge${s.nPause ? ' (drain ke baad resume)' : ''}.` });
        } else if (name === 'pipe') {
          const src = ev.src;
          s.pipedFrom = src;
          s.pipeLine = userLine(ev);
          if (!mainLine) mainLine = s.pipeLine;
          step({ t: ev.t, kind: 'io', icon: '🔗', s: s.id, line: userLine(ev), key: true, title: `${label(src)}.pipe(${label(s.id)})`,
            text: '`pipe()` ne dono ko joda: source ke har `\'data\'` pe `dest.write(chunk)`, aur agar `write()` **false** de to `src.pause()`, phir `\'drain\'` pe `src.resume()`. Backpressure apne aap handle hota hai.' });
        } else if (name === 'end' || name === 'finish' || name === 'close') {
          if (name === 'end') s.ended = true;
          if (name === 'finish') s.finished = true;
          if (name === 'close') s.closed = true;
          const txt = {
            end: 'Readable ka saara data consume ho gaya (`push(null)` + buffer khaali) → `\'end\'`.',
            finish: 'Writable: `end()` call hua aur saare chunks process ho gaye → `\'finish\'`.',
            close: 'Stream ke resources release ho gaye → `\'close\'` (ye last event hai).',
          }[name];
          step({ t: ev.t, kind: 'close', icon: '🏁', s: s.id, key: true, title: `${label(s.id)} emit('${name}')`, text: txt });
        } else if (name === 'error') {
          s.errored = ev.msg || 'error';
          step({ t: ev.t, kind: 'err', icon: '💥', s: s.id, key: true, title: `${label(s.id)} emit('error')`, text: `Stream error: \`${ev.msg}\`. \`pipe()\` error pe doosre streams ko destroy NAHI karta (leak!) — \`pipeline()\` karta hai.` });
        } else if (name === 'unpipe') {
          step({ t: ev.t, kind: 'pending', icon: '✂', s: s.id, key: true, title: `${label(ev.src)} unpipe → ${label(s.id)}`, text: 'Pipe connection hata diya gaya.' });
        }
        break;
      }
      case 'sample': {
        mem.push({ t: ev.t, ab: ev.ab, heap: ev.heap, rss: ev.rss });
        for (const [id, wl, rl] of ev.st || []) {
          const s = streams.get(id);
          if (!s) continue;
          if (s.kind !== 'readable' && wl != null) point(id, 'w', ev.t, wl);
          if (s.kind !== 'writable' && rl != null) point(id, 'r', ev.t, rl);
        }
        break;
      }
      case 'log': {
        logs.push(logEntry(ev));
        step({ t: ev.t, kind: 'stack', icon: '🖨', line: userLine(ev), key: true, title: 'console output', text: `\`${String(ev.text).slice(0, 160)}\`` });
        break;
      }
      case 'err': {
        error = ev;
        logs.push({ kind: 'error', text: `${ev.name}: ${ev.msg}`, tag: ev.frames?.[0] ? `${ev.frames[0].f}:${ev.frames[0].l}` : null });
        step({ t: ev.t, kind: 'err', icon: '💥', line: ev.frames?.find((f) => f.f === 'main.js')?.l ?? null, key: true, title: `Uncaught ${ev.name}`, text: `\`${ev.msg}\`` });
        break;
      }
      default:
        break;
    }
  }
  for (const p of openProc.values()) procSegs.push({ ...p, t1: tEnd, open: true });
  for (const p of openPause.values()) pausedSegs.push({ ...p, t1: tEnd, open: true });

  const list = [...streams.values()].filter((s) => s.nPush || s.nWrite || s.name);
  const summary = list.map((s) => ({
    id: s.id, name: label(s.id), kind: s.kind, rhwm: s.rhwm, whwm: s.whwm, peakWl: s.peakWl, peakRl: s.peakRl, nPush: s.nPush, nWrite: s.nWrite,
    nFalse: s.nFalse, nPushFalse: s.nPushFalse, nDrain: s.nDrain, nPause: s.nPause, bytesIn: s.bytesIn, bytesOut: s.bytesOut,
  }));
  const peakAb = mem.reduce((m, x) => Math.max(m, x.ab || 0), 0);
  const baseAb = mem.length ? mem[0].ab : 0;
  return {
    streams: list.map((s) => ({ id: s.id, name: label(s.id), kind: s.kind, ctor: s.ctor, rhwm: s.rhwm, whwm: s.whwm, pushes: s.pushes, writes: s.writes, readFn: s.readFn, writeFn: s.writeFn, pipedFrom: s.pipedFrom, user: s.user })),
    steps, logs, series: Object.fromEntries([...series.entries()].map(([k, pts]) => [k, pts.sort((a, b) => a[0] - b[0])])), mem, procSegs, pausedSegs, drains,
    summary, peakAb, baseAb, t0: t0 ?? 0, tEnd, truncated, error,
  };
}

/* ================================================================== MODULES */
export function buildModuleModel(events, { maxSteps = MAX_STEPS } = {}) {
  const files = new Map(); // name → {name, kind, status, depth, exp, partialSeen}
  const edges = new Map(); // key → {from, to, kinds:Set, count, lines:[]}
  const reqs = new Map(); // id → {id, req, from, f, l, to, depth, resolved, phase}
  const stack = []; // active require ids
  const cache = []; // [{name, loaded}]
  const logs = [];
  const steps = [];
  let wrapper = null;
  let truncated = false;
  let error = null;
  let executing = null;
  const order = []; // execution order of module bodies

  const F = (name, kind) => {
    if (!files.has(name)) files.set(name, { name, kind: kind || kindOf(name), status: 'none', depth: null, exp: null, partialSeen: false, firstStep: null, timesRequired: 0 });
    return files.get(name);
  };
  function kindOf(n) {
    if (!n) return 'user';
    if (/^node:|^[a-z_]+$/.test(n) && !/\.(js|cjs|json)$/.test(n)) return 'core';
    if (/\.json$/.test(n)) return 'json';
    if (n.startsWith('node_modules/')) return 'pkg';
    return 'user';
  }
  const edgeKey = (a, b) => `${a}→${b}`;
  const addEdge = (from, to, kind, line) => {
    if (!from || !to) return;
    const k = edgeKey(from, to);
    if (!edges.has(k)) edges.set(k, { key: k, from, to, kinds: [], count: 0, lines: [] });
    const e = edges.get(k);
    e.count++;
    if (!e.kinds.includes(kind)) e.kinds.push(kind);
    if (line && !e.lines.includes(line)) e.lines.push(line);
    return k;
  };
  const snap = (extra = {}) => ({
    status: Object.fromEntries([...files.values()].map((f) => [f.name, f.status])),
    stack: stack.map((id) => {
      const r = reqs.get(id);
      return { id, req: r.req, from: r.from, to: r.to, f: r.f, l: r.l, phase: r.phase };
    }),
    cache: cache.map((c) => ({ ...c })),
    edges: [...edges.values()].map((e) => ({ key: e.key, kinds: [...e.kinds], count: e.count })),
    executing,
    logCount: logs.length,
    ...extra,
  });
  const step = (o) => {
    if (steps.length >= maxSteps) {
      truncated = true;
      return;
    }
    steps.push({ ...o, snap: snap(o.extra) });
  };
  const exText = (exp) => {
    if (!exp) return '?';
    if (exp.type === 'function') return `ƒ ${exp.fn}${exp.n ? ` (+${exp.n} props)` : ''}`;
    if (exp.type !== 'object') return exp.value;
    if (!exp.n) return '{}';
    return `{ ${exp.keys.map(([k, v]) => `${k}: ${v}`).join(', ')}${exp.n > exp.keys.length ? ', …' : ''} }`;
  };

  for (const ev of events) {
    switch (ev.e) {
      case 'wrapper':
        wrapper = ev.text;
        break;
      case 'require': {
        const r = { id: ev.id, req: ev.req, from: ev.from, f: ev.f, l: ev.l, depth: ev.depth, main: !!ev.main, to: null, resolved: false, phase: 'require' };
        reqs.set(ev.id, r);
        stack.push(ev.id);
        if (r.main) {
          step({ kind: 'stack', icon: '🚀', file: null, line: null, req: r.id, title: `node ${ev.req} — main module load`,
            text: `Node ne entry file ko \`Module._load(\'${ev.req}\', null, isMain = true)\` se load kiya. Har module isi function se guzarta hai: **resolve → cache check → load (wrap + execute) → \`module.exports\` return**.` });
        } else {
          step({ kind: 'webapi', icon: '📦', file: ev.f, line: ev.l, req: r.id, title: `require('${ev.req}')  ←  ${ev.from}:${ev.l ?? '?'}`,
            text: `\`${ev.from}\` ne \`require('${ev.req}')\` call kiya. Ye **synchronous** hai: jab tak ye module poora load + execute nahi hota, \`${ev.from}\` ki agli line nahi chalegi.` });
        }
        break;
      }
      case 'resolve': {
        if (ev.id == null) {
          const at = [...stack].reverse().map((id) => reqs.get(id)).find((x) => x && x.to);
          step({ kind: 'webapi', icon: '🔎', file: at?.to, line: null, title: `require.resolve('${ev.req}') → ${ev.to || ev.err}`,
            text: ev.err ? `\`require.resolve()\` ko \`'${ev.req}'\` nahi mila (${ev.err}).` : `\`require.resolve()\` sirf **path dhoondhta** hai (\`${ev.to}\`) — module load/execute nahi karta. Ye wahi filename hai jo \`require.cache\` ki key hoti hai.`,
            extra: { resolve: { req: ev.req, to: ev.to, kind: ev.kind, paths: ev.paths, builtin: !!ev.builtin } } });
          break;
        }
        const r = reqs.get(ev.id);
        if (r) {
          r.resolved = true;
          r.to = ev.to || r.to;
        }
        if (r?.main) break;
        if (ev.err) {
          const miss = F(ev.req, 'missing');
          miss.status = 'error';
          const ek = r && r.from ? addEdge(r.from, ev.req, 'error', r.l) : null;
          step({ kind: 'err', icon: '❓', file: r?.f, line: r?.l, req: ev.id, edge: ek, title: `resolve('${ev.req}') → ${ev.err}`,
            text: `Node ko \`'${ev.req}'\` nahi mila. ${ev.kind === 'package' ? `Bare name hai (na \`./\` na core module) → Node in folders mein \`node_modules/${ev.req}\` dhoondhta hai: ${(ev.paths || []).map((p) => `\`${p}\``).join(' → ')}. Kahin nahi mila → \`MODULE_NOT_FOUND\`.` : 'Path galat hai — Node ne exact naam, phir `.js`, `.json`, `.node` extensions aur `index.js` try kiye.'}`,
            extra: { resolve: { req: ev.req, err: ev.err, paths: ev.paths, kind: ev.kind } } });
          break;
        }
        const how = ev.builtin
          ? `**Core module** hai → disk pe dhoondhna hi nahi, Node binary ke andar pehle se compiled hai.`
          : ev.kind === 'package'
            ? `**Bare specifier** (package) → Node parent folder se upar tak \`node_modules\` folders check karta hai: ${(ev.paths || []).slice(0, 3).map((p) => `\`${p}\``).join(' → ')}… Mila: \`${ev.to}\` (package.json ka \`main\` ya \`index.js\`).`
            : `**Relative path** → \`${ev.from || '.'}\` ke folder ke hisaab se. Agar extension nahi diya to Node \`.js\` → \`.json\` → \`.node\` → \`/index.js\` try karta hai.`;
        step({ kind: 'webapi', icon: '🔎', file: r?.f, line: r?.l, req: ev.id, title: `resolve: '${ev.req}' → ${ev.to}`,
          text: `\`Module._resolveFilename\`: request string ko absolute filename mein badla. ${how}`, extra: { resolve: { req: ev.req, to: ev.to, kind: ev.kind, paths: ev.paths, builtin: !!ev.builtin } } });
        break;
      }
      case 'exec':
      case 'json': {
        const r = reqs.get(ev.id);
        if (r) {
          r.to = ev.f;
          r.phase = 'exec';
        }
        const f = F(ev.f, ev.e === 'json' ? 'json' : undefined);
        const reExec = f.status === 'loaded' || f.status === 'error';
        f.status = 'loading';
        f.depth = f.depth ?? (r ? r.depth - 1 : 0);
        f.timesRequired++;
        if (f.firstStep == null) f.firstStep = steps.length;
        if (!cache.find((c) => c.name === ev.f)) cache.push({ name: ev.f, loaded: false });
        const prev = executing;
        if (ev.e === 'exec') {
          executing = ev.f;
          order.push(ev.f);
        }
        if (r && r.from) addEdge(r.from, ev.f, 'fresh', r.l);
        const skipped = (r && !r.resolved && !r.main ? ' (Resolve step dikha nahi kyunki Node ne same folder + same request pehle resolve kiya tha — internal `relativeResolveCache` se seedha filename mil gaya.)' : '') +
          (reExec ? `\n⚠ ${ev.f} **pehle bhi** execute ho chuki thi, phir bhi dobara chal rahi hai → iski cache entry hata di gayi thi (\`delete require.cache[…]\` ya pichhli baar load fail hua tha).` : '');
        if (ev.e === 'json') {
          step({ kind: 'io', icon: '🧾', file: ev.f, line: 1, req: ev.id, title: `${ev.f}: JSON load`,
            text: `\`.json\` file: Node \`fs.readFileSync\` + \`JSON.parse\` karta hai — **koi wrapper nahi, koi code execute nahi**. Result \`module.exports\` ban jaata hai aur cache ho jaata hai.${skipped}` });
        } else {
          step({ kind: 'stack', icon: '▶', file: ev.f, line: 1, req: ev.id, title: `${ev.f} execute ho raha hai (wrapper function call)`,
            text: `Cache mein ${ev.f} **pehle hi** daal diya gaya (\`loaded: false\`) — isi wajah se circular require ko adha-bana exports milta hai. Phir file ka code is wrapper function mein chala:\n\`(function (exports, require, module, __filename, __dirname) { … })\`${prev ? `\n${prev} abhi **ruka hua** hai (uska require call pending hai).` : ''}${skipped}`,
            extra: { wrapFile: ev.f } });
        }
        break;
      }
      case 'execEnd': {
        const f = F(ev.f);
        f.exp = ev.exp;
        f.replaced = !!ev.replaced;
        break;
      }
      case 'requireEnd': {
        const r = reqs.get(ev.id);
        const idx = stack.lastIndexOf(ev.id);
        if (idx >= 0) stack.splice(idx, 1);
        const to = ev.to || r?.to;
        if (r) r.to = to;
        if (ev.builtin) {
          const f = F(to, 'core');
          f.status = 'loaded';
          f.timesRequired++;
          const k = r && r.from ? addEdge(r.from, to, 'core', r.l) : null;
          step({ kind: 'pending', icon: '🧩', file: r?.f, line: r?.l, req: ev.id, edge: k, title: `require('${ev.req}') → core module`,
            text: `\`${ev.req}\` Node ka built-in module hai (\`node:\` prefix optional, par clear hai). Ye already memory mein hai — file read/execute nahi hota. Exports: ${ev.exp?.n ?? '?'} functions/props.`, extra: { exp: ev.exp, expOf: to } });
        } else if (ev.fresh) {
          const f = F(to);
          f.status = 'loaded';
          f.exp = ev.exp;
          const c = cache.find((x) => x.name === to);
          if (c) c.loaded = true;
          executing = stack.length ? reqs.get(stack[stack.length - 1])?.to ?? null : null;
          const k = r && r.from ? edgeKey(r.from, to) : null;
          step({ kind: 'ok', icon: '✅', file: r?.f || to, line: r?.l || null, req: ev.id, edge: k, title: `${to} loaded → module.exports return`,
            text: `${to} ka code poora chal gaya → \`module.loaded = true\`. \`require()\` ne **\`module.exports\`** return kiya: \`${exText(ev.exp)}\`${f.replaced ? ' (module.exports ko naya object assign kiya gaya tha).' : ev.exp && ev.exp.type === 'object' && !ev.exp.n ? '\n⚠ Exports **khaali** `{}` hai! Agar file mein `exports = …` likha hai to wo sirf local variable badalta hai — `module.exports` wahi purana object rehta hai.' : '.'}${r?.from ? ` Ab \`${r.from}\` line ${r.l} se aage chalega.` : ''}`,
            extra: { exp: ev.exp, expOf: to } });
        } else {
          const f = F(to);
          f.timesRequired++;
          if (ev.partial) f.partialSeen = true;
          const k = r && r.from ? addEdge(r.from, to, ev.partial ? 'partial' : 'cached', r.l) : null;
          step({ kind: ev.partial ? 'close' : 'micro', icon: ev.partial ? '🔁' : '♻️', file: r?.f, line: r?.l, req: ev.id, edge: k,
            title: ev.partial ? `CIRCULAR: require('${ev.req}') → ${to} (partial exports!)` : `require('${ev.req}') → cache hit (${to})`,
            text: ev.partial
              ? `**Cycle!** \`${to}\` abhi khud load ho raha hai (wo bhi kisi \`require\` pe ruka hai), par cache mein \`loaded: false\` ke saath maujood hai. Node infinite loop se bachne ke liye wahi **adha-bana \`module.exports\`** de deta hai jo is moment tak set hua hai: \`${exText(ev.exp)}\`. Baad mein set hone wale exports yahan dikhenge nahi (agar object ko replace kiya to kabhi nahi).`
              : `\`${to}\` pehle hi \`require.cache\` mein hai (\`loaded: true\`) → **dobara execute nahi hua**, wahi same object return hua: \`${exText(ev.exp)}\`. Isliye modules effectively **singletons** hain.`,
            extra: { exp: ev.exp, expOf: to } });
        }
        break;
      }
      case 'requireErr': {
        const r = reqs.get(ev.id);
        const idx = stack.lastIndexOf(ev.id);
        if (idx >= 0) stack.splice(idx, 1);
        executing = stack.length ? reqs.get(stack[stack.length - 1])?.to ?? null : null;
        if (r?.to) {
          const f = F(r.to);
          if (f.status === 'loading') f.status = 'error';
          const ci = cache.findIndex((c) => c.name === r.to);
          if (ci >= 0) cache.splice(ci, 1); // Node deletes the half-loaded module from the cache when it throws
        }
        step({ kind: 'err', icon: '💥', file: r?.f, line: r?.l, req: ev.id, title: `require('${r?.req ?? '?'}') threw ${ev.code || ''}`,
          text: `\`${ev.msg}\`${r?.to ? `\nLoad ke beech error aaya → Node ne \`${r.to}\` ko cache se **hata diya** (agla require phir se try karega).` : ''}` });
        break;
      }
      case 'log': {
        logs.push(logEntry(ev));
        step({ kind: 'stack', icon: '🖨', file: ev.f, line: ev.l, title: `${ev.f}:${ev.l}  console output`, text: `\`${String(ev.text).slice(0, 200)}\`` });
        break;
      }
      case 'err': {
        error = ev;
        const fr = ev.frames?.[0];
        logs.push({ kind: 'error', text: `${ev.name}: ${ev.msg}`, tag: fr ? `${fr.f}:${fr.l}` : null });
        step({ kind: 'err', icon: '💥', file: fr?.f, line: fr?.l, title: `Uncaught ${ev.name}${fr ? ` (${fr.f}:${fr.l})` : ''}`, text: `\`${ev.msg}\`` });
        break;
      }
      case 'cache': {
        // final truth from Module._cache at exit
        break;
      }
      default:
        break;
    }
  }
  return {
    files: [...files.values()], edges: [...edges.values()], steps, logs, wrapper, truncated, error, order,
    finalCache: events.find((e) => e.e === 'cache') || null,
  };
}

/* ================================================================== WORKERS */
export function buildWorkerModel(events, exp, { maxSteps = MAX_STEPS } = {}) {
  const cfg = events.find((e) => e.e === 'cfg') || {};
  exp = exp || cfg.exp || 'block';
  const logs = [];
  const errors = [];
  const items = [];
  const add = (t, o) => items.push({ t, ...o });
  const hb = [];
  const phases = {};
  const works = {};
  const workers = {}; // block/message: by mode; atomics: by `${mode}:${k}`
  const msgs = [];
  const counts = {};
  let go = {};

  for (const ev of events) {
    switch (ev.e) {
      case 'hb':
        hb.push([ev.t, ev.lag, ev.gap]);
        add(ev.t, { kind: ev.lag > 5 ? 'warn' : 'check', ev, hb: true });
        break;
      case 'phase':
        phases[ev.mode] = phases[ev.mode] || {};
        phases[ev.mode][ev.k] = ev.t;
        if (ev.loop) phases[ev.mode].loop = ev.loop;
        add(ev.t, { kind: 'pending', ev });
        break;
      case 'work':
        works[ev.mode] = ev;
        add(ev.t0, { kind: ev.where === 'main' ? 'stack' : 'thread', ev, sub: 'start' });
        add(ev.t1, { kind: ev.where === 'main' ? 'stack' : 'thread', ev, sub: 'end' });
        break;
      case 'wspawn': case 'wonline': case 'wboot': case 'wstart': case 'wready': case 'wexit': {
        const key = exp === 'atomics' ? `${ev.mode}:${ev.k}` : ev.mode || 'w';
        workers[key] = workers[key] || { key, mode: ev.mode, k: ev.k, tid: ev.tid };
        workers[key][ev.e] = ev.t;
        if (ev.e === 'wexit') workers[key].code = ev.code;
        add(ev.t, { kind: 'thread', ev });
        break;
      }
      case 'wdone': {
        const key = `${ev.mode}:${ev.k}`;
        workers[key] = workers[key] || { key, mode: ev.mode, k: ev.k, tid: ev.tid };
        Object.assign(workers[key], { t0: ev.t0, t1: ev.t1, doneMsg: ev.t });
        add(ev.t0, { kind: 'thread', ev, sub: 'start' });
        add(ev.t1, { kind: 'thread', ev, sub: 'end' });
        break;
      }
      case 'go':
        go[ev.mode] = ev.t;
        add(ev.t, { kind: 'stack', ev });
        break;
      case 'count':
        counts[ev.mode] = ev;
        add(ev.t, { kind: ev.lost > 0 ? 'err' : 'ok', ev });
        break;
      case 'msg':
        msgs.push(ev);
        add(ev.t0, { kind: 'stack', ev, sub: 'send' });
        add(ev.t1, { kind: 'stack', ev, sub: 'sent' });
        add(ev.tr, { kind: 'thread', ev, sub: 'recv' });
        add(ev.tb, { kind: 'micro', ev, sub: 'ack' });
        break;
      case 'log':
        logs.push(logEntry(ev));
        add(ev.t, { kind: 'stack', ev, log: logs.length });
        break;
      case 'werr':
      case 'err':
        errors.push(ev);
        logs.push({ kind: 'error', text: `${ev.name}: ${ev.msg}`, tag: ev.frames?.[0] ? `${ev.frames[0].f}:${ev.frames[0].l}` : null });
        add(ev.t ?? 0, { kind: 'err', ev, log: logs.length });
        break;
      default:
        break;
    }
  }
  items.sort((a, b) => a.t - b.t);
  const t0 = items.length ? items[0].t : 0;
  const tEnd = items.length ? items[items.length - 1].t : 0;

  // --- steps
  const steps = [];
  let truncated = false;
  let logCount = 0;
  let maxLagSoFar = 0;
  const hbMs = cfg.hbMs || 10;
  for (const it of items) {
    if (it.log) logCount = it.log;
    const ev = it.ev;
    let title = '';
    let text = '';
    let icon = '•';
    let line = null;
    switch (ev.e) {
      case 'hb': {
        maxLagSoFar = Math.max(maxLagSoFar, ev.lag);
        const blocked = ev.lag > 5;
        if (!blocked && ev.i % 5 !== 0) continue; // on-time ticks: one step per 5 (the charts still show all)
        icon = blocked ? '🐢' : '💓';
        title = `heartbeat #${ev.i}: ${ms(ev.gap)} baad aaya (lag ${ms(ev.lag)})`;
        text = blocked
          ? `\`setInterval(${hbMs}ms)\` ko **${ms(ev.gap)}** lag gaye (expected ~${hbMs} ms) → main thread **${ms(ev.lag)}** tak block tha. Is dauraan koi bhi request, timer, I/O callback nahi chal sakta tha — event loop atka hua tha.`
          : `Heartbeat time pe aaya (${ms(ev.gap)}) → main event loop free hai, responsive hai.`;
        break;
      }
      case 'phase':
        icon = ev.k === 'start' ? '🏁' : '⏹';
        title = `${ev.mode === 'main' ? 'Main-thread' : ev.mode === 'worker' ? 'Worker' : ev.mode} experiment ${ev.k}`;
        text = ev.k === 'start'
          ? ev.mode === 'main' ? 'Ab CPU-heavy `work(n)` **main thread** pe chalega — dekho heartbeat ka kya hota hai.' : ev.mode === 'worker' ? 'Ab wahi `work(n)` ek **Worker thread** mein chalega — main thread sirf message ka wait karega.' : `Mode: **${ev.mode}**.`
          : ev.loop ? `monitorEventLoopDelay (is phase ka): max **${ms(ev.loop.max)}**, p99 ${ms(ev.loop.p99)} (ye timer-interval hai, ~10 ms resolution included).` : 'Phase khatam.';
        break;
      case 'work':
        if (ev.where === 'main') {
          icon = it.sub === 'start' ? '🔥' : '✔';
          line = 1;
          title = it.sub === 'start' ? 'work(n) shuru — MAIN thread pe (synchronous)' : `work(n) khatam — ${ms(ev.t1 - ev.t0)} tak main thread busy tha`;
          text = it.sub === 'start' ? 'Ye synchronous JS hai: jab tak ye return nahi karta, event loop **agle phase mein ja hi nahi sakta**. Timers, I/O callbacks, incoming requests — sab queue mein wait karenge.' : `Result: \`${ev.result}\`. Ab event loop phir chalega — jo heartbeat ruka hua tha wo ab (bahut late) fire hoga.`;
        } else {
          icon = it.sub === 'start' ? '🧵' : '📬';
          line = 1;
          title = it.sub === 'start' ? 'Worker ne work(n) shuru kiya (alag thread)' : `Worker ka kaam khatam (${ms(ev.t1 - ev.t0)}) → postMessage(result)`;
          text = it.sub === 'start' ? 'Worker ka **apna V8 isolate + apna event loop** hai, OS pe alag thread. Main thread free hai — heartbeats time pe aate rahenge.' : `Result \`${ev.result}\` message ke through main thread ko mila (${ms(ev.tr - ev.t1)} baad 'message' event).`;
        }
        break;
      case 'wspawn':
        icon = '🐣';
        title = `new Worker() — thread #${ev.tid ?? '?'} spawn`;
        text = 'Naya OS thread + naya V8 isolate + Node bootstrap. Ye **sasta nahi** hai (dekho online hone mein kitna time laga) — isliye real apps worker **pool** reuse karte hain.';
        break;
      case 'wonline':
        icon = '🟢';
        title = `worker 'online'${workers[ev.mode || 'w']?.wspawn != null ? ` (${ms(ev.t - workers[ev.mode || 'w'].wspawn)} after spawn)` : ''}`;
        text = 'Worker thread ne JS execute karna shuru kar diya.';
        break;
      case 'wboot':
        icon = '⚙';
        title = 'worker script chalne laga';
        text = 'Worker ne apna code chalana shuru kiya (require(work.js) ab hoga).';
        break;
      case 'wstart':
        icon = '🧵';
        title = 'worker: work.js loaded';
        text = 'Worker ne tumhara `work.js` require kiya (har worker ka **apna** module cache hota hai).';
        break;
      case 'wready':
        icon = '✋';
        title = `worker ${ev.k} ready — Atomics.wait() pe ruka`;
        text = 'Worker `Atomics.wait()` pe so raha hai taaki saare workers **ek saath** shuru hon (race zyada clearly dikhe).';
        break;
      case 'go':
        icon = '🚦';
        title = `GO! Atomics.notify() — ${ev.mode === 'atomic' ? 'Atomics.add' : 'plain arr[0]++'}`;
        text = 'Main thread ne shared flag set karke `Atomics.notify()` kiya → saare workers jaag gaye aur **ek hi shared memory** counter badhane lage.';
        break;
      case 'wdone':
        icon = it.sub === 'start' ? '▶' : '⏹';
        title = `worker ${ev.k} (${ev.mode}) ${it.sub === 'start' ? 'counting start' : `done (${ms(ev.t1 - ev.t0)})`}`;
        text = ev.mode === 'atomic' ? '`Atomics.add(arr, 0, 1)` = **ek indivisible** read-modify-write (CPU ka lock-prefixed instruction). Koi update khota nahi, par thoda slow.' : '`arr[0]++` = read → add → write (3 alag steps). Do threads ek hi value padh ke dono +1 likhen to **ek update kho jaata hai** (data race).';
        break;
      case 'count': {
        icon = ev.lost > 0 ? '💥' : '✅';
        title = `${ev.mode}: expected ${ev.expected.toLocaleString()}, mila ${ev.actual.toLocaleString()}${ev.lost > 0 ? ` → ${ev.lost.toLocaleString()} updates LOST` : ' ✔'}`;
        text = ev.lost > 0 ? `**${((ev.lost / ev.expected) * 100).toFixed(1)}%** increments gayab! SharedArrayBuffer real shared memory hai, aur bina Atomics ke concurrent writes ek doosre ko overwrite karte hain.` : 'Har increment count hua — Atomics ne race condition hata di.';
        break;
      }
      case 'msg': {
        const m = ev;
        const tr = m.mode === 'transfer';
        if (it.sub === 'send') {
          icon = '✉';
          title = `#${m.i} postMessage(${kbOr(m)} ${m.payload}${tr ? ', [transfer]' : ''})`;
          text = tr ? 'Transfer list mein ArrayBuffer diya → **copy nahi hota**, sirf ownership worker ko chali jaati hai.' : '**Structured clone** shuru: sender thread pe payload serialize/copy hota hai — ye main thread ko block karta hai.';
        } else if (it.sub === 'sent') {
          icon = '📤';
          title = `#${m.i} postMessage() returned — sender ${ms(m.t1 - m.t0)} busy raha`;
          text = tr ? `Sirf ${ms(m.t1 - m.t0)}! Aur ab sender ka buffer **detached** hai (byteLength = 0${m.detached ? ' ✔ verified' : ''}) — use dobara use nahi kar sakte.` : `${ms(m.t1 - m.t0)} tak main thread copy/serialize karta raha (${kbOr(m)}). Bada payload = lamba block.`;
        } else if (it.sub === 'recv') {
          icon = '📥';
          title = `#${m.i} worker ko mila — ${ms(m.tr - m.t0)} after send`;
          text = tr ? 'Worker ko same memory mil gayi (zero-copy), deserialize ka kaam lagbhag zero.' : 'Worker thread pe deserialize hua (naya copy bana), phir `\'message\'` event fire hua.';
        } else {
          icon = '↩';
          title = `#${m.i} ack wapas — round trip ${ms(m.tb - m.t0)}`;
          text = 'Worker ka chhota reply main thread ke event loop pe `\'message\'` event bana (poll phase mein, MessagePort ke through).';
        }
        break;
      }
      case 'log':
        icon = '🖨';
        title = 'console output';
        text = `\`${String(ev.text).slice(0, 160)}\``;
        line = ev.f === 'work.js' ? ev.l : null;
        break;
      case 'werr':
      case 'err':
        icon = '💥';
        title = `${ev.name}: ${ev.msg}`.slice(0, 120);
        text = `Error${ev.mode ? ` (${ev.mode} mode)` : ''}: \`${ev.msg}\`${ev.frames?.[0] ? ` — ${ev.frames[0].f}:${ev.frames[0].l}` : ''}`;
        line = ev.frames?.find((f) => f.f === 'work.js')?.l ?? null;
        break;
      default:
        continue;
    }
    if (steps.length >= maxSteps) {
      truncated = true;
      break;
    }
    steps.push({ t: it.t, kind: it.kind, icon, title, text, line, ev, sub: it.sub || null, logCount, maxLag: maxLagSoFar });
  }
  return { exp, cfg, steps, logs, errors, hb, phases, works, workers: Object.values(workers), msgs, counts, go, t0, tEnd, truncated };
}

function kbOr(m) {
  return m.payload === 'object' ? `~${kb(m.bytes)}` : kb(m.bytes);
}

export const fmt = { kb, ms };
