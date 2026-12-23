// Runtime Lab — V8 "Explained model" (SIMPLIFIED) — DOM-free, runs in the browser and in Node tests.
//
// A small interpreter over acorn's AST for a teaching subset of JS that records, step by step:
//   • hidden classes (Maps): roots, transition tree, in-object vs backing-store slots, dictionary mode
//   • elements kinds for arrays (PACKED_SMI → PACKED_DOUBLE → PACKED_ELEMENTS, HOLEY_*) — one-way
//   • inline caches per site: uninitialized → monomorphic → polymorphic (2–4) → megamorphic
//   • binary-op type feedback: None → SignedSmall → Number → NumberOrOddball / String → Any
//   • tiering: lazy compile → Ignition → feedback vector (~8 calls) → Sparkplug → Maglev (~400) → TurboFan (~3000)
//   • deopts when optimized code's assumptions break ("wrong map", "not a Smi", "Insufficient type feedback …")
//
// Numbers are V8 12.x defaults (--invocation-count-for-feedback-allocation=8, …-for-maglev=400,
// …-for-turbofan=3000, --minimum-invocations-after-ic-update=500). Real V8 counts a *budget*
// (≈ bytecode size × invocations, loops too, OSR …) — this model counts calls. It is a simplified model.
import { Parser } from '../../../vendor/acorn.mjs';
import { maskNatives } from './source.js';
import { L, T as tr, bi, withLang } from '../../../shared/i18n.js';

// Language: step titles/texts are recorded as bi(en, hi) values (resolved at render time with T()).
// `both(fn)` runs a text builder that uses L() once per language → bi(en, hi). Builders must be pure.
const both = (fn) => bi(withLang('en', fn), withLang('hi', fn));

export const T = Object.freeze({ FEEDBACK: 8, MAGLEV: 400, TURBOFAN: 3000, AFTER_IC: 500, POLY_MAX: 4, TOPLEVEL_FEEDBACK_ITERS: 8 });
export const SMI_MIN = -(2 ** 30);
export const SMI_MAX = 2 ** 30 - 1;
export const isSmi = (v) => typeof v === 'number' && Number.isInteger(v) && v >= SMI_MIN && v <= SMI_MAX && !Object.is(v, -0);

const HOLE = Symbol('hole');
const SLACK = 8; // JSFunction initial-map in-object slack (V8: expected properties + 8)
const SLACK_CONSTRUCTIONS = 7; // Map::kSlackTrackingCounterStart
const KINDS = ['PACKED_SMI_ELEMENTS', 'HOLEY_SMI_ELEMENTS', 'PACKED_DOUBLE_ELEMENTS', 'HOLEY_DOUBLE_ELEMENTS', 'PACKED_ELEMENTS', 'HOLEY_ELEMENTS'];
const KIND_RANK = { SMI: 0, DOUBLE: 1, ELEMENTS: 2 };

class ModelError extends Error {
  /** @param {string|{en:string,hi?:string}} message  bilingual text for the UI (bi()) */
  constructor(message, node, kind = 'unsupported') {
    super(typeof message === 'string' ? message : message.en);
    this.text = message;
    this.node = node;
    this.kind = kind;
  }
}
class JSThrow {
  constructor(value, node) {
    this.value = value;
    this.node = node;
  }
}

/* ================================================================== runtime values */

class MObj {
  constructor(sim, map, kind = 'object') {
    this.id = ++sim.objSeq;
    this.kind = kind; // object | array | function | proto | builtin | error | arguments
    this.map = null;
    this.props = new Map();
    this.indexed = null; // integer keys on plain objects (elements store, no map change)
    this.elements = null; // arrays
    this.proto = null;
    this.dict = false;
    this.label = null;
    if (map) sim.maps.setMap(this, map);
  }
}

class MFunc extends MObj {
  constructor(sim, opts) {
    super(sim, sim.maps.hidden('Function'), 'function');
    Object.assign(this, opts); // name, node, scope, isArrow, thisVal, isClass, native, fs, protoObj, fields
  }
}

class Scope {
  constructor(parent, isFn = false) {
    this.vars = new Map();
    this.parent = parent;
    this.isFn = isFn;
  }
  declare(name, kind, value, init = true) {
    this.vars.set(name, { value, kind, init });
  }
  find(name) {
    let s = this;
    while (s) {
      const b = s.vars.get(name);
      if (b) return b;
      s = s.parent;
    }
    return null;
  }
}

/* ================================================================== hidden classes */

class MapRegistry {
  constructor(sim) {
    this.sim = sim;
    this.list = []; // visible maps (objects & arrays) — ids 1, 2, 3 …
    this.byId = new Map();
    this.hiddenSeq = 1000; // builtin/prototype/function maps — not drawn in the tree
    this.roots = new Map();
    this.dictCache = new Map();
    this.dirty = true;
  }
  get(id) {
    return this.byId.get(id);
  }
  create(o) {
    const m = {
      id: o.hidden ? this.hiddenSeq++ : this.list.length + 1,
      label: o.label || '',
      rootKey: o.rootKey || null,
      rootLabel: o.rootLabel || null,
      props: o.props || [],
      inobject: o.inobject ?? 0,
      parent: o.parent ?? null,
      via: o.via ?? null,
      transitions: new Map(),
      dict: !!o.dict,
      isArray: !!o.isArray,
      elementsKind: o.elementsKind || null,
      hidden: !!o.hidden,
      line: o.line ?? null,
      count: 0,
      note: o.note || null,
    };
    if (!m.hidden) this.list.push(m);
    this.byId.set(m.id, m);
    this.dirty = true;
    return m;
  }
  root(key, label, inobject, extra = {}) {
    let m = this.roots.get(key);
    if (!m) {
      m = this.create({ rootKey: key, rootLabel: label, label, inobject, ...extra });
      this.roots.set(key, m);
    }
    return m;
  }
  hidden(name) {
    return this.root(`hidden:${name}`, name, 0, { hidden: true });
  }
  arrayMap(kind) {
    return this.root(`array:${kind}`, `JSArray ${kind}`, 0, { isArray: true, elementsKind: kind });
  }
  /** add a named property: follow/create a transition */
  transition(from, name, line) {
    let to = from.transitions.get(name);
    if (to != null) return { map: this.get(to), created: false };
    const idx = from.props.length;
    const loc = idx < from.inobject ? 'in-object' : `properties[${idx - from.inobject}]`;
    const m = this.create({
      rootKey: from.rootKey,
      rootLabel: from.rootLabel,
      props: [...from.props, { name, field: idx, location: loc }],
      inobject: from.inobject,
      parent: from.id,
      via: name,
      isArray: from.isArray,
      elementsKind: from.elementsKind,
      hidden: from.hidden,
      line,
    });
    from.transitions.set(name, m.id);
    return { map: m, created: true };
  }
  dictFrom(from) {
    let m = this.dictCache.get(from.id);
    if (!m) {
      m = this.create({ rootKey: from.rootKey, rootLabel: from.rootLabel, props: [], inobject: from.inobject, parent: null, via: null, dict: true, isArray: from.isArray, elementsKind: from.elementsKind, hidden: from.hidden, note: `normalized from M${from.id}` });
      m.normalizedFrom = from.id;
      this.dictCache.set(from.id, m);
    }
    return m;
  }
  setMap(obj, m) {
    if (obj.map === m) return;
    if (obj.map) obj.map.count--;
    obj.map = m;
    m.count++;
    this.dirty = true;
  }
  snapshot() {
    if (!this.dirty && this._snap) return this._snap;
    this.dirty = false;
    this._snap = Object.freeze(
      [...this.byId.values()].map((m) =>
        Object.freeze({
          id: m.id,
          label: m.label,
          rootKey: m.rootKey,
          rootLabel: m.rootLabel,
          props: m.props.map((p) => ({ ...p })),
          inobject: m.inobject,
          parent: m.parent,
          via: m.via,
          transitions: [...m.transitions].map(([name, to]) => ({ name, to })),
          dict: m.dict,
          isArray: m.isArray,
          elementsKind: m.elementsKind,
          hidden: m.hidden,
          count: m.count,
          note: m.note,
          normalizedFrom: m.normalizedFrom ?? null,
          line: m.line,
        })
      )
    );
    return this._snap;
  }
}

/* ================================================================== feedback lattices */

const BIN = { None: 0, SignedSmall: 1, Number: 7, NumberOrOddball: 15, String: 16, Any: 127 };
export function hintName(bits) {
  if (!bits) return 'None';
  if (bits === 1) return 'SignedSmall';
  if ((bits & ~7) === 0) return 'Number';
  if ((bits & ~15) === 0) return 'NumberOrOddball';
  if (bits === 16) return 'String';
  return 'Any';
}
const isOddball = (v) => v === undefined || v === null || typeof v === 'boolean';
const ARITH = new Set(['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>']);
const COMPARE = new Set(['<', '>', '<=', '>=', '==', '!=', '===', '!==']);

function binHint(op, a, b, r) {
  if (ARITH.has(op)) {
    if (op === '+' && (typeof a === 'string' || typeof b === 'string')) return typeof a === 'string' && typeof b === 'string' ? BIN.String : BIN.Any;
    if (typeof a === 'number' && typeof b === 'number') return isSmi(a) && isSmi(b) && isSmi(r) ? BIN.SignedSmall : BIN.Number;
    if ((typeof a === 'number' || isOddball(a)) && (typeof b === 'number' || isOddball(b))) return BIN.NumberOrOddball;
    return BIN.Any;
  }
  // compare
  if (typeof a === 'number' && typeof b === 'number') return isSmi(a) && isSmi(b) ? BIN.SignedSmall : BIN.Number;
  if ((typeof a === 'number' || isOddball(a)) && (typeof b === 'number' || isOddball(b))) return BIN.NumberOrOddball;
  if (typeof a === 'string' && typeof b === 'string') return BIN.String;
  return BIN.Any;
}

export function icState(site) {
  if (site.mega) return 'megamorphic';
  const n = site.maps.length;
  return n === 0 ? 'uninitialized' : n === 1 ? 'monomorphic' : 'polymorphic';
}
export const IC_KIND = { uninitialized: 'pending', monomorphic: 'ok', polymorphic: 'warn', megamorphic: 'err' };

/* ================================================================== simulator */

/**
 * @param {string} code
 * @param {{maglev?:boolean, sparkplug?:boolean, maxSteps?:number, maxOps?:number}} [opts]
 */
export function simulate(code, opts = {}) {
  const sim = new Sim(code, opts);
  return sim.run();
}

class Sim {
  constructor(code, opts) {
    this.code = code;
    this.opts = { maglev: true, sparkplug: true, maxSteps: 1500, maxOps: 4_000_000, ...opts };
    this.objSeq = 0;
    this.maps = new MapRegistry(this);
    this.steps = [];
    this.events = [];
    this.console = [];
    this.ops = 0;
    this.depth = 0;
    this.frames = [];
    this.fnStates = new Map(); // AST node → FunctionState
    this.fsList = [];
    this.sites = new Map();
    this.once = new Set();
    this.stmtSeen = new Map();
    this.capped = false;
    this.bindingsTop = null;
  }

  /* ---------------------------------------------------------------- driver */
  run() {
    const { masked, natives } = maskNatives(this.code);
    this.nativeStarts = new Set(natives.map((n) => n.start));
    let ast;
    try {
      ast = Parser.parse(masked, { ecmaVersion: 'latest', sourceType: 'script', locations: true, ranges: true, allowReturnOutsideFunction: true });
    } catch (err) {
      return { ok: false, error: { kind: 'syntax', message: String(err.message).replace(/\s*\(\d+:\d+\)$/, ''), line: err.loc?.line ?? null }, steps: [], events: [], console: [] };
    }
    this.ast = ast;
    this.setupBuiltins();
    // a FunctionState for every function in the source, so "lazy (never compiled)" is visible
    this.top = this.newFS({ name: '(top-level script)', node: ast, line: 1, top: true });
    this.top.compiled = true;
    this.top.calls = 1;
    this.top.tier = 'IGNITION';
    const pife = [];
    walkFns(ast, (node, name, isPife) => {
      const fs = this.fsFor(node, name);
      if (isPife) {
        // V8 PIFE heuristic: "(function" → probably an IIFE → compile eagerly with the script
        fs.compiled = true;
        fs.tier = 'IGNITION';
        fs.pife = true;
        pife.push(fs.name);
      }
    }, this.code);
    const global = new Scope(null, true);
    this.globalScope = global;
    for (const [k, v] of this.builtins) global.declare(k, 'builtin', v);
    const scope = new Scope(global, true);
    this.bindingsTop = scope;
    const frame = { fs: this.top, opt: null, thisVal: undefined, fn: null };
    this.frames.push(frame);
    const fnCount = this.fsList.length - 1;
    this.step(ast.body[0] || ast, {
      title: 'Program start: script compile → Ignition bytecode',
      text: both(
        () =>
          L(
            'V8 **scanned + parsed** the whole script. The top-level code got its **bytecode** right away, but the ' +
              `${fnCount - pife.length} inner function(s) were only **pre-parsed** (lazy parsing) — their bytecode is built on the first call.\n`,
            'V8 ne poora script **scan + parse** kiya. Top-level code ka **bytecode** turant bana, lekin andar ke ' +
              `${fnCount - pife.length} function(s) sirf **pre-parse** hue (lazy parsing) — unka bytecode pehli call pe banega.\n`
          ) +
          (pife.length
            ? L(
                `\`${pife.join('`, `')}\` is inside \`(function …)\` → **PIFE heuristic** → compiled **eagerly** together with the script (the bytecode exists whether it is called or not).\n`,
                `\`${pife.join('`, `')}\` \`(function …)\` mein hai → **PIFE heuristic** → script ke saath hi **eagerly** compile (bytecode ban gaya, call ho ya na ho).\n`
              )
            : '') +
          L('Right side: keep an eye on the Maps (hidden classes), ICs (feedback) and tiers.', 'Right side: Maps (hidden classes), ICs (feedback), aur tiers dekhte raho.')
      ),
      kind: 'stack',
      icon: '🚀',
    });
    let error = null;
    try {
      this.hoist(ast.body, scope, scope);
      for (const st of ast.body) {
        const before = this.steps.length;
        const c = this.exec(st, scope);
        if (c && c.t === 'return') break;
        this.afterTopStatement(st, before);
      }
      this.step(null, { title: bi('Program finished ✓', 'Program khatam ✓'), text: this.finalSummary(), kind: 'ok', icon: '🏁' }, true);
    } catch (err) {
      if (err instanceof JSThrow) {
        const msg = this.errorText(err.value);
        error = { kind: 'runtime', message: `Uncaught ${msg}`, line: err.node?.loc?.start.line ?? this.lastLine ?? null };
        this.step(
          err.node,
          {
            title: `Uncaught ${msg}`,
            text: bi('The program stopped here (uncaught exception). You can still inspect the state in the earlier steps.', 'Program yahin ruk gaya (uncaught exception). Pichhle steps mein state dekh sakte ho.'),
            kind: 'err',
            icon: '💥',
          },
          true
        );
      } else if (err instanceof ModelError) {
        // message is bi(en, hi) → resolve with T() in the UI
        error = { kind: err.kind, message: err.text, line: err.node?.loc?.start.line ?? null };
        this.step(err.node, { title: err.kind === 'limit' ? 'Simulation limit' : bi('Not supported by the model', 'Model mein supported nahi'), text: err.text, kind: 'warn', icon: '🚧' }, true);
      } else throw err;
    }
    return { ok: !error, error, steps: this.steps, events: this.events, console: this.console, capped: this.capped, thresholds: T, options: { ...this.opts } };
  }

  finalSummary() {
    const objMaps = this.maps.list.filter((m) => !m.hidden && !m.isArray).length;
    const arrMaps = this.maps.list.filter((m) => m.isArray).length;
    return both(() => {
      const lines = [];
      for (const fs of this.fsList) {
        if (fs.top) continue;
        const t = fs.calls
          ? `${fs.calls} calls → **${tierLabel(fs.tier)}**`
          : fs.pife
            ? L('never called, but still **eagerly compiled** (PIFE heuristic)', 'kabhi call nahi hua, phir bhi **eagerly compiled** (PIFE heuristic)')
            : L('never called → no bytecode was ever built (lazy)', 'kabhi call nahi hua → bytecode bana hi nahi (lazy)');
        lines.push(`\`${fs.name}\`: ${t}${fs.deopts.length ? ` (deopts: ${fs.deopts.map((d) => d.reason).join(', ')})` : ''}`);
      }
      const arr = arrMaps ? ` + ${arrMaps} array Map(s) (elements kinds)` : '';
      lines.push(L(`Hidden classes created: ${objMaps} object Map(s)${arr}.`, `Hidden classes bane: ${objMaps} object Map(s)${arr}.`));
      return lines.join('\n');
    });
  }

  /* ---------------------------------------------------------------- steps & events */
  step(node, info, force = false) {
    if (this.steps.length >= this.opts.maxSteps && !force) {
      this.capped = true;
      return;
    }
    if (this.steps.length >= this.opts.maxSteps + 5) return;
    const line = node?.loc?.start.line ?? info.line ?? this.lastLine ?? 1;
    this.steps.push({
      line,
      title: info.title,
      text: info.text,
      kind: info.kind || 'stack',
      icon: info.icon || '💡',
      focus: info.focus || {},
      ev: info.ev || null,
      maps: this.maps.snapshot(),
      functions: this.snapFunctions(),
      objects: this.snapObjects(),
      eventsCount: this.events.length,
      consoleCount: this.console.length,
    });
  }

  event(node, ev, info) {
    const line = node?.loc?.start.line ?? this.lastLine ?? null;
    this.events.push(Object.freeze({ ev, line, step: this.steps.length, title: info.title, kind: info.kind || 'stack', fn: info.fnName ?? null, focus: info.focus || {} }));
    this.step(node, { ...info, ev });
  }

  snapFunctions() {
    return this.fsList.map((fs) => ({
      id: fs.id,
      name: fs.name,
      line: fs.line,
      top: !!fs.top,
      calls: fs.calls,
      tier: fs.tier,
      compiled: fs.compiled,
      feedback: fs.feedback,
      baseline: fs.baseline,
      optimized: fs.optimized ? { tier: fs.optimized.tier, atCall: fs.optimized.atCall } : null,
      deopts: fs.deopts.slice(),
      neverOpt: fs.neverOpt,
      pife: !!fs.pife,
      tierBase: fs.tierBase,
      nextCheck: fs.nextCheck,
      loopIters: fs.loopIters,
      sites: [...fs.sites.values()].map((s) => ({
        key: s.key,
        kind: s.kind,
        label: s.label,
        line: s.line,
        state: s.kind === 'binop' || s.kind === 'compare' ? null : icState(s),
        maps: s.maps.slice(),
        targets: s.targets ? s.targets.slice() : null,
        hint: s.kind === 'binop' || s.kind === 'compare' ? hintName(s.hint) : null,
        count: s.count,
        executed: s.executed,
        noFeedback: s.noFeedback,
        oob: s.oob,
      })),
    }));
  }

  snapObjects() {
    const out = [];
    const scope = this.bindingsTop;
    if (!scope) return out;
    for (const [name, b] of scope.vars) {
      const v = b.value;
      if (!(v instanceof MObj) || v instanceof MFunc || !b.init) continue;
      out.push({
        name,
        id: v.id,
        map: v.map?.id ?? null,
        kind: v.kind,
        dict: v.dict,
        elementsKind: v.kind === 'array' || v.kind === 'arguments' ? v.map?.elementsKind ?? null : null,
        length: v.elements ? v.elements.length : null,
        props: v.dict ? [...v.props.keys()] : null,
        preview: this.fmt(v, 1).slice(0, 80),
      });
      if (out.length >= 40) break;
    }
    return out;
  }

  afterTopStatement(st, before) {
    const isLoop = /^(For|ForOf|ForIn|While|DoWhile)Statement$/.test(st.type);
    if (isLoop) {
      const hot = this.fsList.filter((f) => !f.top && f.calls > 0);
      const iters = this.lastLoopIters ?? '?';
      const hotText = hot.length ? hot.map((f) => `\`${f.name}\`: ${f.calls} calls → ${tierLabel(f.tier)}`).join(' · ') : '';
      this.step(st, {
        title: bi(`Loop finished (line ${st.loc.start.line}–${st.loc.end.line})`, `Loop khatam (line ${st.loc.start.line}–${st.loc.end.line})`),
        text: both(
          () =>
            L(`The top-level loop ran ${iters} iterations. `, `Top-level loop ne ${iters} iterations chalaye. `) +
            hotText +
            L(
              '\n(The model does not optimize loops with OSR; real V8 switches a hot top-level loop to TurboFan with **OSR** — look for "OSR" in the Real tab timeline.)',
              '\n(Model loops ko OSR se optimize nahi karta; real V8 hot top-level loop ko **OSR** se TurboFan kar deta hai — Real tab ke timeline mein "OSR" dekho.)'
            )
        ),
        kind: 'stack',
        icon: '🔁',
      });
      return;
    }
    if (this.steps.length !== before) return;
    let text = bi('This line caused no new hidden class / IC / tier event.', 'Is line se koi naya hidden class / IC / tier event nahi hua.');
    let title = bi(`Line ${st.loc.start.line} executed`, `Line ${st.loc.start.line} execute hui`);
    if (st.type === 'FunctionDeclaration') {
      title = bi(`function ${st.id.name} — hoisted, still lazy`, `function ${st.id.name} — hoisted, abhi lazy`);
      text = bi(
        'The function declaration was already **hoisted** (at the start of the scope). Its body is only **pre-parsed** so far — the bytecode is built on the first call (lazy compilation).',
        `Function declaration **hoist** ho chuki thi (scope ke start pe). Iski body abhi sirf **pre-parsed** hai — bytecode pehli call pe banega (lazy compilation).`
      );
    } else if (st.type === 'ClassDeclaration') {
      title = bi(`class ${st.id.name} — prototype + methods created`, `class ${st.id.name} — prototype + methods bane`);
      text = bi(
        'The class constructor function and the prototype object were created. Methods are compiled lazily too (on their first call).',
        'Class ka constructor function aur prototype object bana. Methods bhi lazy compile honge (pehli call pe).'
      );
    } else if (st.type === 'VariableDeclaration') {
      const vals = [];
      for (const d of st.declarations) {
        if (d.id.type !== 'Identifier') continue;
        const b = this.bindingsTop.vars.get(d.id.name);
        if (!b) continue;
        vals.push([d.id.name, b.value]);
      }
      if (vals.length) text = both(() => vals.map(([n, v]) => `\`${n}\` = ${this.fmt(v, 1).slice(0, 40)} → ${valueRepr(v)}`).join('\n'));
    }
    this.step(st, { title, text, kind: 'stack', icon: '➡️' });
  }

  /* ---------------------------------------------------------------- function states & tiering */
  newFS({ name, node, line, top = false }) {
    const fs = {
      id: this.fsList.length,
      name,
      node,
      line,
      top,
      calls: 0,
      tier: 'lazy',
      compiled: false,
      feedback: false,
      baseline: false,
      optimized: null,
      deopts: [],
      neverOpt: false,
      manualNext: false,
      tierBase: 0,
      nextCheck: 0,
      lastIC: -Infinity,
      loopIters: 0,
      sites: new Map(),
    };
    this.fsList.push(fs);
    return fs;
  }
  fsFor(node, name) {
    let fs = this.fnStates.get(node);
    if (!fs) {
      fs = this.newFS({ name: name || inferName(node) || `(anonymous @${node.loc.start.line})`, node, line: node.loc.start.line });
      this.fnStates.set(node, fs);
    }
    return fs;
  }

  enter(fs, callNode) {
    fs.calls++;
    const nm = fs.name;
    const focus = { fn: fs.id };
    if (!fs.compiled) {
      fs.compiled = true;
      fs.tier = 'IGNITION';
      this.event(fs.node, 'compile', {
        title: `Lazy compile: \`${nm}\` → Ignition bytecode`,
        text: bi(
          `\`${nm}\` was called for the **first time** (line ${callNode?.loc?.start.line ?? '?'}). Until now it was only pre-parsed; now V8 did the **full parse → AST → Ignition bytecode** for its body. Ignition is a register machine with one **accumulator** register.\nSee the real bytecode of \`${nm}\` in Real tab → **Bytecode**.`,
          `\`${nm}\` **pehli baar** call hua (line ${callNode?.loc?.start.line ?? '?'}). Ab tak ye sirf pre-parsed tha; ab V8 ne iski body ka **full parse → AST → Ignition bytecode** banaya. Ignition ek register machine hai jismein ek **accumulator** register hota hai.\nReal tab → **Bytecode** mein \`${nm}\` ka asli bytecode dekho.`
        ),
        kind: 'stack',
        icon: '🧩',
        focus,
        fnName: nm,
      });
    }
    if (!fs.feedback && fs.calls >= T.FEEDBACK) this.allocateFeedback(fs, `${T.FEEDBACK} calls`);
    if (fs.calls >= T.FEEDBACK) this.maybeSparkplug(fs);
    // tier-up decisions happen on entry (simplified: synchronous compile)
    if (fs.manualNext) {
      fs.manualNext = false;
      this.optimize(fs, 'TURBOFAN', 'manual (%OptimizeFunctionOnNextCall)');
    } else if (fs.feedback && !fs.neverOpt && fs.calls >= fs.nextCheck) {
      const since = fs.calls - fs.tierBase;
      if (this.opts.maglev && fs.tier !== 'MAGLEV' && fs.tier !== 'TURBOFAN' && since >= T.MAGLEV) this.optimize(fs, 'MAGLEV', 'hot and stable');
      else if (fs.tier !== 'TURBOFAN' && since >= T.TURBOFAN) this.optimize(fs, 'TURBOFAN', 'hot and stable');
    }
  }

  /** @param {string|{en:string,hi:string}} why */
  allocateFeedback(fs, why) {
    fs.feedback = true;
    const nm = fs.name;
    this.event(fs.node, 'feedback', {
      title: bi(`Feedback vector allocated: \`${nm}\``, `Feedback vector allocate hua: \`${nm}\``),
      text: both(() =>
        L(
          `After ${tr(why)}, V8 created a **feedback vector** for \`${nm}\` (lazy feedback allocation, \`--invocation-count-for-feedback-allocation=8\`). From now on every property access, operator and call records type/shape feedback in its own **slot**. Runs before this point recorded no feedback!`,
          `${tr(why)} ke baad V8 ne \`${nm}\` ke liye **feedback vector** banaya (lazy feedback allocation, \`--invocation-count-for-feedback-allocation=8\`). Ab har property access, operator aur call apne **slot** mein type/shape feedback record karega. Isse pehle ke runs ka feedback record nahi hua!`
        )
      ),
      kind: 'stack',
      icon: '📒',
      focus: { fn: fs.id },
      fnName: nm,
    });
  }

  maybeSparkplug(fs) {
    if (this.opts.sparkplug && !fs.top && fs.compiled && fs.feedback && !fs.baseline) {
      const nm = fs.name;
      fs.baseline = true;
      if (fs.tier === 'IGNITION') fs.tier = 'SPARKPLUG';
      this.event(fs.node, 'sparkplug', {
        title: `Sparkplug: \`${nm}\` → baseline machine code`,
        text: bi(
          `**Sparkplug** (the baseline compiler) translated the bytecode straight into machine code **without optimization** — the interpreter's dispatch overhead is gone, feedback collection stays the same. (Simplified: real V8 compiles functions in **batches** once the batch budget fills up — turn on \`--trace-baseline-batch-compilation\` in the Real tab to see it.)`,
          `**Sparkplug** (baseline compiler) ne bytecode ko **bina optimization** seedha machine code mein translate kiya — interpreter ka dispatch overhead khatam, feedback collection same. (Simplified: real V8 functions ko **batch** mein compile karta hai jab batch budget bhar jaye — Real tab mein \`--trace-baseline-batch-compilation\` on karke dekho.)`
        ),
        kind: 'stack',
        icon: '⚡',
        focus: { fn: fs.id },
        fnName: nm,
      });
    }
  }

  optimize(fs, tier, reason) {
    const assumptions = new Map();
    const lines = [];
    for (const s of fs.sites.values()) {
      assumptions.set(s.key, { maps: s.maps.slice(), mega: s.mega, hint: s.hint, executed: s.executed, targets: s.targets ? s.targets.slice() : null, oob: s.oob });
      if (lines.length < 6) lines.push(both(() => describeAssumption(s, this)));
    }
    fs.optimized = { tier, assumptions, atCall: fs.calls };
    fs.tier = tier;
    const nm = fs.name;
    const isTF = tier === 'TURBOFAN';
    this.event(fs.node, isTF ? 'turbofan' : 'maglev', {
      title: bi(`${isTF ? 'TurboFan' : 'Maglev'} optimized \`${nm}\` (${reason})`, `${isTF ? 'TurboFan' : 'Maglev'} ne \`${nm}\` optimize kiya (${reason})`),
      text: both(
        () =>
          L(
            `\`${nm}\` after ${fs.calls} calls: **${reason}** → ${isTF ? '**TurboFan** (top-tier optimizing JIT: inlining, escape analysis, type specialization)' : "**Maglev** (mid-tier optimizing JIT — ON in Chrome; this lab's Node 22 build does not even include Maglev)"} turned the feedback into **assumptions** and generated fast machine code:\n`,
            `\`${nm}\` ${fs.calls} calls ke baad **${reason}** → ${isTF ? '**TurboFan** (top-tier optimizing JIT: inlining, escape analysis, type specialization)' : '**Maglev** (mid-tier optimizing JIT — Chrome mein ON; is lab ke Node 22 build mein Maglev compiled hi nahi hai)'} ne feedback ko **assumptions** bana ke fast machine code banaya:\n`
          ) +
          (lines.length ? lines.map((l) => `• ${tr(l)}`).join('\n') : L('• (no IC sites)', '• (koi IC site nahi)')) +
          L(
            `\nIf an assumption breaks → **deopt**. ${isTF ? 'Real tab → look for `marking … for optimization to TURBOFAN, reason: hot and stable` in the timeline.' : ''}`,
            `\nAssumption tooti → **deopt**. ${isTF ? 'Real tab → timeline mein `marking … for optimization to TURBOFAN, reason: hot and stable` dekho.' : ''}`
          )
      ),
      kind: 'ok',
      icon: isTF ? '🚀' : '🛠️',
      focus: { fn: fs.id },
      fnName: nm,
    });
  }

  deopt(frame, node, site, reason, soft = false) {
    const fs = frame.fs;
    const from = fs.optimized?.tier || frame.opt?.tier || 'TURBOFAN';
    fs.deopts.push({ reason, line: node?.loc?.start.line ?? null, from, atCall: fs.calls, kind: 'eager' });
    fs.optimized = null;
    fs.tier = fs.top ? 'IGNITION' : fs.baseline ? 'SPARKPLUG' : 'IGNITION';
    fs.tierBase = fs.calls;
    fs.nextCheck = fs.calls;
    frame.opt = null;
    const nm = fs.name;
    this.event(node, 'deopt', {
      title: `⚠️ Deopt: \`${nm}\` — ${reason}`,
      text: both(() => {
        const tierName = from === 'MAGLEV' ? 'Maglev' : 'TurboFan';
        return (
          L(
            `The optimized (${tierName}) code's assumption at \`${site.label}\` (line ${site.line}) **broke**: **${reason}**.\n`,
            `\`${site.label}\` (line ${site.line}) pe optimized (${tierName}) code ki assumption **tooti**: **${reason}**.\n`
          ) +
          `${deoptWhy(reason, site, this)}\n` +
          L(
            'V8 translated the optimized frame into an interpreter frame (**deopt-eager**); execution continues in **Ignition/Sparkplug**. The feedback is updated now, and later (once it is hot again) the function can be re-optimized with the new, more general feedback.\n' +
              'In the Real tab, `--trace-deopt` prints exactly this `[bailout (kind: deopt-eager, reason: …)]` line.',
            `V8 ne optimized frame ko interpreter frame mein translate kiya (**deopt-eager**), execution **Ignition/Sparkplug** mein continue. Feedback ab update hoga aur baad mein (hot hone pe) naye, zyada general feedback ke saath re-optimize ho sakta hai.\n` +
              'Real tab mein `--trace-deopt` ke saath yahi `[bailout (kind: deopt-eager, reason: …)]` line dikhegi.'
          )
        );
      }),
      kind: 'err',
      icon: '💥',
      focus: { fn: fs.id, site: site.key },
      fnName: nm,
    });
  }

  /* ---------------------------------------------------------------- IC sites */
  site(fs, node, kind) {
    const id = `${node.start}-${node.end}-${kind}`; // a call and its callee load (or a + and its left operand) share start offsets
    let s = fs.sites.get(id);
    if (!s) {
      const label = this.code.slice(node.start, node.end).replace(/\s+/g, ' ');
      s = { key: `${fs.id}:${id}`, kind, label: label.length > 34 ? label.slice(0, 32) + '…' : label, line: node.loc.start.line, maps: [], mega: false, hint: 0, executed: false, count: 0, noFeedback: 0, targets: kind === 'call' ? [] : null, oob: false, fsName: fs.name };
      fs.sites.set(id, s);
    }
    return s;
  }

  frame() {
    const f = this.frames[this.frames.length - 1];
    if (f.opt && f.opt !== f.fs.optimized) f.opt = null; // code was thrown away by a deopt elsewhere
    return f;
  }

  /** property access IC (named/keyed load/store) */
  recordMap(node, kind, map, extra = {}) {
    const frame = this.frame();
    const fs = frame.fs;
    const s = this.site(fs, node, kind);
    s.count++;
    if (frame.opt) {
      const a = frame.opt.assumptions.get(s.key);
      if (!a || !a.executed) this.deopt(frame, node, s, kind.startsWith('keyed') ? 'Insufficient type feedback for generic keyed access' : 'Insufficient type feedback for generic named access', true);
      else if (!a.mega && !a.maps.includes(map.id)) this.deopt(frame, node, s, 'wrong map');
      else if (extra.oob && !a.oob && kind === 'keyed-load') this.deopt(frame, node, s, 'out of bounds');
      else return;
    }
    if (!fs.feedback) {
      s.noFeedback++;
      return;
    }
    s.executed = true;
    if (extra.oob) s.oob = true;
    if (s.mega || s.maps.includes(map.id)) return;
    const before = icState(s);
    s.maps.push(map.id);
    if (s.maps.length > T.POLY_MAX) s.mega = true;
    const after = icState(s);
    fs.lastIC = fs.calls;
    fs.nextCheck = Math.max(fs.nextCheck, fs.calls + T.AFTER_IC);
    this.event(node, 'ic', {
      title: `IC \`${s.label}\`: ${before} → ${after}${after === 'polymorphic' ? ` (${s.maps.length} maps)` : ''}`,
      text: both(() => icText(s, before, after, map, this)),
      kind: IC_KIND[after],
      icon: after === 'megamorphic' ? '🌀' : after === 'polymorphic' ? '🔀' : '🎯',
      focus: { site: s.key, map: map.id, fn: fs.id },
      fnName: fs.name,
    });
  }

  recordBin(node, op, a, b, r) {
    const frame = this.frame();
    const fs = frame.fs;
    const kind = COMPARE.has(op) ? 'compare' : 'binop';
    const s = this.site(fs, node, kind);
    s.count++;
    if (frame.opt) {
      const as = frame.opt.assumptions.get(s.key);
      const reason = binDeoptReason(as, op, a, b, r, kind);
      if (reason) this.deopt(frame, node, s, reason.text, reason.soft);
      else return;
    }
    if (!fs.feedback) {
      s.noFeedback++;
      return;
    }
    s.executed = true;
    const bits = binHint(op, a, b, r);
    const before = hintName(s.hint);
    const nb = s.hint | bits;
    if (nb === s.hint) return;
    s.hint = nb;
    const after = hintName(nb);
    if (before === after) return;
    fs.lastIC = fs.calls;
    fs.nextCheck = Math.max(fs.nextCheck, fs.calls + T.AFTER_IC);
    this.event(node, 'binop', {
      title: `Type feedback \`${s.label}\`: ${before} → ${after}`,
      text: both(() => binText(s, before, after, a, b, op)),
      kind: after === 'SignedSmall' ? 'ok' : after === 'Any' ? 'err' : 'warn',
      icon: '🔢',
      focus: { site: s.key, fn: fs.id },
      fnName: fs.name,
    });
  }

  recordCall(node, callee, what = 'call') {
    const frame = this.frame();
    const fs = frame.fs;
    const s = this.site(fs, node, 'call');
    s.count++;
    const target = callee instanceof MFunc ? (callee.fs ? callee.fs.name : callee.name || 'builtin') : '?';
    if (frame.opt) {
      const a = frame.opt.assumptions.get(s.key);
      if (!a || !a.executed) this.deopt(frame, node, s, `Insufficient type feedback for ${what}`, true);
      else if (a.targets && a.targets.length === 1 && a.targets[0] !== target && !a.mega) this.deopt(frame, node, s, 'wrong call target');
      else return;
    }
    if (!fs.feedback) {
      s.noFeedback++;
      return;
    }
    s.executed = true;
    if (!s.targets.includes(target)) {
      if (s.targets.length >= 1) s.mega = true; // CallIC: monomorphic target or megamorphic
      s.targets.push(target);
    }
  }

  /* ---------------------------------------------------------------- object model ops */
  newObjectLiteral(node, scope) {
    const keys = [];
    for (const p of node.properties) {
      if (p.type !== 'Property' || p.computed) throw new ModelError(bi('The model only supports simple object literal keys (no spread / computed keys). Use the Real V8 tab.', 'Model sirf simple object literal keys support karta hai (no spread / computed keys). Real V8 tab use karo.'), p);
      if (p.kind !== 'init') throw new ModelError(bi('Getters/setters are not supported by the model.', 'Getters/setters model mein supported nahi.'), p);
      keys.push(keyName(p.key));
    }
    const named = keys.filter((k) => !isIndexKey(k));
    const rootIsNew = !this.maps.roots.has(named.length === 0 ? 'Object' : `literal:${named.length}`);
    const root = named.length === 0 ? this.maps.root('Object', 'Object root: `{}` (4 in-object slots)', 4) : this.maps.root(`literal:${named.length}`, `Literal root (${named.length} in-object slot${named.length > 1 ? 's' : ''})`, named.length);
    let map = root;
    const created = [];
    const seen = new Set();
    for (const k of named) {
      if (seen.has(k)) continue;
      seen.add(k);
      const t = this.maps.transition(map, k, node.loc.start.line);
      if (t.created) created.push(t.map.id);
      map = t.map;
    }
    const obj = new MObj(this, map, 'object');
    obj.proto = this.ObjectPrototype;
    for (const p of node.properties) {
      const k = keyName(p.key);
      let v;
      if (p.value.type === 'FunctionExpression' || p.value.type === 'ArrowFunctionExpression') v = this.makeFunction(p.value, scope, k);
      else v = this.eval(p.value, scope);
      if (isIndexKey(k)) (obj.indexed ||= new Map()).set(k, v);
      else obj.props.set(k, v);
    }
    const key = `lit:${node.start}`;
    if (!this.once.has(key)) {
      this.once.add(key);
      const others = map.count - 1;
      const chain = chainText(map, this.maps);
      if (!named.length) {
        this.event(node, rootIsNew ? 'map-new' : 'map-reuse', {
          title: `Empty literal {} → Object root Map M${map.id}`,
          text: bi(
            `The Map of \`{}\` = **the Object function's initial map** (root, no properties) — it reserves **4 in-object slots** up front, so the first 4 properties added later still fit inside the object. ${rootIsNew ? '' : `This root Map already existed (${map.count - 1} other object(s) started from it too).`}`,
            `\`{}\` ka Map = **Object function ka initial map** (root, koi property nahi) — isme **4 in-object slots** pehle se reserve hote hain, taaki baad mein add hone wali pehli 4 properties object ke andar hi fit ho jaayein. ${rootIsNew ? '' : `Ye root Map pehle se bana hua tha (${map.count - 1} aur object(s) bhi isse shuru hue).`}`
          ),
          kind: 'heap',
          icon: '🧱',
          focus: { map: map.id, obj: obj.id },
        });
      } else if (created.length) {
        this.event(node, 'map-new', {
          title: bi(`Object literal → new hidden class M${map.id}`, `Object literal → naya hidden class M${map.id}`),
          text: bi(
            `\`${this.src(node, 40)}\` ran for the first time. V8 created transitions from **${root.rootLabel}**: ${chain}.\nEvery object with this shape (same properties, **same order**) will now share **M${map.id}**. The property values are not in the Map but in the object's **in-object slots**; the Map only describes the *layout* (x → field 0, …).`,
            `\`${this.src(node, 40)}\` pehli baar chala. V8 ne **${root.rootLabel}** se transitions banaye: ${chain}.\nIs shape (same properties, **same order**) wala har object ab **M${map.id}** share karega. Properties map mein nahi, object ke **in-object slots** mein hain; Map sirf *layout* batata hai (x → field 0, …).`
          ),
          kind: 'heap',
          icon: '🧱',
          focus: { map: map.id, obj: obj.id },
        });
      } else {
        this.event(node, 'map-reuse', {
          title: `Object literal → existing Map M${map.id} reuse`,
          text: bi(
            `\`${this.src(node, 40)}\` has the same shape as earlier objects (${chain}) → no new Map, straight to **M${map.id}** (${others} other object(s) are on this Map too). Same Map = ICs can stay monomorphic. Real tab → Shapes: \`%HaveSameMap\` = true.`,
            `\`${this.src(node, 40)}\` ka shape pehle bane objects jaisa hai (${chain}) → koi naya Map nahi, seedha **M${map.id}** (${others} aur object(s) bhi isi Map pe). Same Map = ICs monomorphic reh sakte hain. Real tab → Shapes: \`%HaveSameMap\` = true.`
          ),
          kind: 'heap',
          icon: '♻️',
          focus: { map: map.id, obj: obj.id },
        });
      }
    }
    return obj;
  }

  newArrayLiteral(node, scope) {
    const els = [];
    for (const e of node.elements) {
      if (e === null) els.push(HOLE);
      else if (e.type === 'SpreadElement') {
        const v = this.eval(e.argument, scope);
        if (!(v instanceof MObj) || !v.elements) throw new ModelError(bi('The model supports spread only with arrays.', 'Spread sirf arrays ke saath supported hai (model).'), e);
        for (const x of v.elements) els.push(x === HOLE ? undefined : x);
      } else els.push(this.eval(e, scope));
    }
    const arr = this.makeArray(els);
    const key = `arr:${node.start}`;
    if (!this.once.has(key)) {
      this.once.add(key);
      const k = arr.map.elementsKind;
      this.event(node, 'elements', {
        title: `Array literal → ${k}`,
        text: both(() =>
          L(
            `\`${this.src(node, 40)}\` → elements kind **${k}**. ${kindExplain(k)}\nAll arrays with the same kind share one Array Map (the elements kind is encoded in the Map).`,
            `\`${this.src(node, 40)}\` → elements kind **${k}**. ${kindExplain(k)}\nSabhi arrays jinka kind same hai woh ek hi Array Map share karte hain (elements kind Map mein encoded hai).`
          )
        ),
        kind: 'heap',
        icon: '📦',
        focus: { map: arr.map.id, obj: arr.id },
      });
    }
    return arr;
  }

  makeArray(els, kindOverride) {
    let kind = kindOverride;
    if (!kind) {
      let rank = 0;
      let holey = false;
      for (const v of els) {
        if (v === HOLE) holey = true;
        else rank = Math.max(rank, KIND_RANK[valueKind(v)]);
      }
      kind = kindName(rank, holey);
    }
    const arr = new MObj(this, this.maps.arrayMap(kind), 'array');
    arr.elements = els;
    arr.proto = this.ArrayPrototype;
    return arr;
  }

  /** write an element; may transition elements kind (one-way) */
  storeElement(arr, index, value, node) {
    const from = arr.map.elementsKind;
    const len = arr.elements.length;
    if (index > len + 1024) throw new ModelError(bi('Very sparse arrays (dictionary elements) are not supported by the model.', 'Bahut sparse array (dictionary elements) model mein supported nahi.'), node);
    let holey = from.startsWith('HOLEY');
    if (index > len) {
      for (let i = len; i < index; i++) arr.elements.push(HOLE);
      holey = true;
    }
    arr.elements[index] = value;
    const rank = Math.max(KIND_RANK[baseOf(from)], KIND_RANK[valueKind(value)]);
    const to = kindName(rank, holey);
    if (to !== from)
      this.elementsTransition(
        arr,
        from,
        to,
        node,
        both(() =>
          index > len
            ? L(`wrote index ${index} while the length was ${len} → **holes** in between`, `index ${index} pe likha jabki length ${len} thi → beech mein **holes**`)
            : L(`stored \`${this.fmt(value, 1)}\` (${valueRepr(value)})`, `\`${this.fmt(value, 1)}\` (${valueRepr(value)}) store hua`)
        )
      );
  }

  /** @param {string|{en:string,hi:string}} why */
  elementsTransition(arr, from, to, node, why) {
    this.maps.setMap(arr, this.maps.arrayMap(to));
    const key = `ek:${node?.start}:${from}:${to}`;
    if (this.once.has(key)) return;
    this.once.add(key);
    this.event(node, 'elements', {
      title: `Elements kind: ${from} → ${to}`,
      text: both(() =>
        L(
          `${tr(why)} → the array's elements kind changed **${from} → ${to}** (new Array Map). ${kindExplain(to)}\nThis transition is **one-way**: the array never goes back to a more specific kind (e.g. SMI), even if you remove the value.`,
          `${tr(why)} → array ka elements kind **${from} → ${to}** ho gaya (naya Array Map). ${kindExplain(to)}\nYe transition **one-way** hai: array kabhi wapas zyada specific kind (e.g. SMI) mein nahi jaata, chahe value hata do.`
        )
      ),
      kind: to.startsWith('HOLEY') ? 'warn' : 'heap',
      icon: '📦',
      focus: { map: arr.map.id, obj: arr.id },
    });
  }

  addProperty(obj, name, value, node) {
    if (obj.dict || obj.map.hidden) {
      obj.props.set(name, value);
      return;
    }
    const from = obj.map;
    const t = this.maps.transition(from, name, node.loc.start.line);
    this.maps.setMap(obj, t.map);
    obj.props.set(name, value);
    const prop = t.map.props[t.map.props.length - 1];
    const key = `tr:${node.start}:${from.id}:${t.created}`;
    if (this.once.has(key)) return;
    this.once.add(key);
    const backing = prop.location !== 'in-object';
    this.event(node, t.created ? 'transition-new' : 'transition-reuse', {
      title: t.created ? bi(`+${name}: transition M${from.id} → M${t.map.id} (new)`, `+${name}: transition M${from.id} → M${t.map.id} (naya)`) : `+${name}: existing transition M${from.id} → M${t.map.id}`,
      text: both(
        () =>
          (t.created
            ? L(
                `A new property \`${name}\` was added → V8 created a new Map **M${t.map.id}** from **M${from.id}** (back pointer → M${from.id}) and recorded the transition \`+${name}\`.`,
                `Object mein naya property \`${name}\` add hua → V8 ne **M${from.id}** se naya Map **M${t.map.id}** banaya (back pointer → M${from.id}) aur transition \`+${name}\` record kiya.`
              )
            : L(
                `\`${name}\` was added — but M${from.id} **already had** a \`+${name}\` transition, so the object moved straight to **M${t.map.id}**. Same properties in the same order = **the same hidden class** (sharing).`,
                `\`${name}\` add hua — par M${from.id} pe \`+${name}\` ka transition **pehle se tha**, isliye object seedha **M${t.map.id}** pe chala gaya. Same order mein same properties = **same hidden class** (sharing).`
              )) +
          (backing
            ? L(
                `\n⚠️ The in-object slots (${from.inobject}) were full → \`${name}\` went to **${prop.location}** (the out-of-object **backing store**): one extra pointer hop on every access.`,
                `\n⚠️ In-object slots (${from.inobject}) bhar chuke the → \`${name}\` **${prop.location}** (out-of-object **backing store**) mein gaya: access mein ek extra pointer hop.`
              )
            : L(`\n\`${name}\` → field ${prop.field}, an **in-object** slot (fastest access).`, `\n\`${name}\` → field ${prop.field}, **in-object** slot (sabse fast access).`))
      ),
      kind: 'heap',
      icon: '➕',
      focus: { map: t.map.id, obj: obj.id },
    });
  }

  deleteProperty(obj, name, node) {
    if (!(obj instanceof MObj)) return true;
    if (obj.kind === 'array' && isIndexKey(name)) {
      const i = Number(name);
      if (i < obj.elements.length) {
        obj.elements[i] = HOLE;
        const from = obj.map.elementsKind;
        const to = kindName(KIND_RANK[baseOf(from)], true);
        if (to !== from) this.elementsTransition(obj, from, to, node, bi(`\`delete arr[${i}]\` → created a hole`, `\`delete arr[${i}]\` → hole bana`));
      }
      return true;
    }
    if (obj.indexed?.has(name)) {
      obj.indexed.delete(name);
      return true;
    }
    if (!obj.props.has(name)) return true;
    obj.props.delete(name);
    if (obj.dict || obj.map.hidden) return true;
    const from = obj.map;
    const dm = this.maps.dictFrom(from);
    this.maps.setMap(obj, dm);
    obj.dict = true;
    this.event(node, 'dict', {
      title: `delete → dictionary mode (M${from.id} → M${dm.id} dictionary)`,
      text: bi(
        `\`${this.src(node, 30)}\` put the object into **dictionary (slow) mode**: the properties now live in a hash table (**NameDictionary**), not at fixed offsets. The Map no longer describes the layout → ICs cannot use the "load from a field offset" fast path, and TurboFan's shape-based optimizations mostly go away.\n` +
          `Verified: on Node 22/24 (V8 12/13) \`%HasFastProperties\` → false **even when the last-added property is deleted**. (In Node 18 / V8 10.2 deleting the last property **rolled back** the map.)\n` +
          'Tip: use `obj.z = undefined` instead of `delete` — the Map stays the same. Real tab → Shapes: look for "DictionaryProperties".',
        `\`${this.src(node, 30)}\` ne object ko **dictionary (slow) mode** mein daal diya: properties ab ek hash table (**NameDictionary**) mein hain, fixed offsets nahi. Map ab layout describe nahi karta → ICs "field offset se load" wala fast path use nahi kar sakte, aur TurboFan ki shape-based optimizations kam ho jaati hain.\n` +
          `Verified: Node 22/24 (V8 12/13) pe **last-added property delete karne pe bhi** \`%HasFastProperties\` → false. (Node 18 / V8 10.2 mein last property ka map **rollback** ho jaata tha.)\n` +
          'Tip: `delete` ki jagah `obj.z = undefined` karo — Map same rehta hai. Real tab → Shapes mein "DictionaryProperties" dekho.'
      ),
      kind: 'warn',
      icon: '🐢',
      focus: { map: dm.id, obj: obj.id },
    });
    return true;
  }

  /* ---------------------------------------------------------------- property get / set */
  receiverMap(v) {
    if (v instanceof MObj) return v.map;
    if (typeof v === 'string') return this.maps.hidden('String');
    if (typeof v === 'number') return this.maps.hidden('HeapNumber');
    if (typeof v === 'boolean') return this.maps.hidden('Boolean');
    return null;
  }

  shouldTrack(v) {
    if (v instanceof MObj) return !v.builtin;
    return typeof v === 'string';
  }

  getProp(obj, key, node, keyed) {
    if (obj === undefined || obj === null) this.throwError('TypeError', `Cannot read properties of ${obj} (reading '${String(key)}')`, node);
    if (this.shouldTrack(obj)) {
      let oob = false;
      if (keyed && obj instanceof MObj && obj.elements && isIndexKey(key) && Number(key) >= obj.elements.length) oob = true;
      this.recordMap(node, keyed ? 'keyed-load' : 'load', this.receiverMap(obj), { oob });
    }
    return this.rawGet(obj, key, node);
  }

  rawGet(obj, key, node) {
    key = String(key);
    if (typeof obj === 'string') {
      if (key === 'length') return obj.length;
      if (isIndexKey(key)) return obj[Number(key)];
      const m = this.StringProto.props.get(key);
      return m;
    }
    if (typeof obj === 'number' || typeof obj === 'boolean') return this.NumberProto.props.get(key);
    let o = obj;
    while (o) {
      if (o.elements) {
        if (key === 'length') return o.elements.length;
        if (isIndexKey(key)) {
          const v = o.elements[Number(key)];
          return v === HOLE ? undefined : v;
        }
      }
      if (o.indexed?.has(key)) return o.indexed.get(key);
      if (o.props.has(key)) return o.props.get(key);
      if (o instanceof MFunc) {
        if (key === 'prototype' && !o.isArrow && !o.native) return this.protoOf(o);
        if (key === 'name') return o.name || '';
        if (key === 'length') return o.node ? o.node.params.length : 0;
      }
      o = o.proto;
    }
    return undefined;
  }

  setProp(obj, key, value, node, keyed) {
    if (obj === undefined || obj === null) this.throwError('TypeError', `Cannot set properties of ${obj} (setting '${String(key)}')`, node);
    if (!(obj instanceof MObj)) return value; // primitives: silently ignored (sloppy) / model
    key = String(key);
    if (this.shouldTrack(obj)) this.recordMap(node, keyed ? 'keyed-store' : 'store', obj.map);
    if (obj.elements) {
      if (isIndexKey(key)) {
        this.storeElement(obj, Number(key), value, node);
        return value;
      }
      if (key === 'length') {
        const n = Number(value);
        if (n < obj.elements.length) obj.elements.length = n;
        else if (n > obj.elements.length) {
          for (let i = obj.elements.length; i < n; i++) obj.elements.push(HOLE);
          const from = obj.map.elementsKind;
          const to = kindName(KIND_RANK[baseOf(from)], true);
          if (to !== from) this.elementsTransition(obj, from, to, node, bi(`increased \`length\` to ${n} → holes`, `\`length\` badha ke ${n} kiya → holes`));
        }
        return value;
      }
    }
    if (isIndexKey(key) && obj.kind === 'object') {
      (obj.indexed ||= new Map()).set(key, value);
      return value;
    }
    if (obj.props.has(key)) {
      obj.props.set(key, value);
      return value;
    }
    this.addProperty(obj, key, value, node);
    return value;
  }

  protoOf(fn) {
    if (!fn.protoObj) {
      const p = new MObj(this, this.maps.hidden(`${fn.name || 'anonymous'}.prototype`), 'proto');
      p.proto = this.ObjectPrototype;
      p.props.set('constructor', fn);
      fn.protoObj = p;
    }
    return fn.protoObj;
  }

  /* ---------------------------------------------------------------- errors */
  makeError(type, message) {
    const e = new MObj(this, this.maps.hidden('Error'), 'error');
    e.props.set('message', message);
    e.props.set('name', type);
    e.proto = this.ErrorPrototype;
    return e;
  }
  throwError(type, message, node) {
    throw new JSThrow(this.makeError(type, message), node);
  }
  errorText(v) {
    if (v instanceof MObj && v.kind === 'error') return `${v.props.get('name')}: ${v.props.get('message')}`;
    return this.fmt(v, 1);
  }

  /* ---------------------------------------------------------------- functions */
  makeFunction(node, scope, name, extra = {}) {
    const fs = this.fsFor(node, name);
    const isArrow = node.type === 'ArrowFunctionExpression';
    const f = new MFunc(this, { name: name || node.id?.name || fs.name, node, scope, isArrow, fs, thisVal: undefined, ...extra });
    if (isArrow) f.thisFrame = this.frames[this.frames.length - 1]?.thisVal;
    f.proto = this.FunctionPrototype;
    return f;
  }

  makeClass(node, scope) {
    if (node.superClass) throw new ModelError(bi('`class … extends` is not supported by the model (use the Real V8 tab).', '`class … extends` model mein supported nahi (Real V8 tab use karo).'), node);
    const name = node.id?.name || '(anonymous class)';
    let ctorNode = null;
    const methods = [];
    const fields = [];
    const statics = [];
    for (const el of node.body.body) {
      if (el.type === 'MethodDefinition') {
        if (el.computed || el.key.type !== 'Identifier') throw new ModelError(bi('Computed method names are not supported by the model.', 'Computed method names model mein supported nahi.'), el);
        if (el.kind === 'constructor') ctorNode = el.value;
        else if (el.kind === 'method') (el.static ? statics : methods).push(el);
        else throw new ModelError(bi('Class getters/setters are not supported by the model.', 'Class getters/setters model mein supported nahi.'), el);
      } else if (el.type === 'PropertyDefinition') {
        if (el.static || el.computed || el.key.type !== 'Identifier') throw new ModelError(bi('Only simple instance fields (`x = 1`) are supported.', 'Sirf simple instance fields (`x = 1`) supported hain.'), el);
        fields.push(el);
      } else throw new ModelError(bi(`Class element ${el.type} is not supported by the model.`, `Class element ${el.type} model mein supported nahi.`), el);
    }
    const fs = ctorNode ? this.fsFor(ctorNode, name) : this.fsFor(node, name);
    const cls = new MFunc(this, { name, node: ctorNode, classNode: node, scope, isArrow: false, isClass: true, fs, fields, thisVal: undefined });
    cls.proto = this.FunctionPrototype;
    const proto = this.protoOf(cls);
    for (const m of methods) proto.props.set(m.key.name, this.makeFunction(m.value, scope, m.key.name, { isMethod: true }));
    for (const m of statics) cls.props.set(m.key.name, this.makeFunction(m.value, scope, m.key.name, { isMethod: true }));
    return cls;
  }

  /** initial map for `new F()` — in-object slots ≈ expected properties (simplified slack tracking) */
  ctorRootMap(fn) {
    if (!fn.ctorMap) {
      const names = new Set();
      for (const f of fn.fields || []) names.add(f.key.name);
      if (fn.node) walkNoFns(fn.node.body, (n) => {
        if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && n.left.object.type === 'ThisExpression' && !n.left.computed) names.add(n.left.property.name);
      });
      // V8: expected_nof_properties (parser counts `this.x =`) + 8 slack, shrunk after 7 constructions
      const slots = names.size + SLACK;
      fn.ctorMap = this.maps.root(`ctor:${fn.fs?.id}`, `${fn.name} initial map (slack tracking: ${slots} in-object slots)`, slots);
      fn.ctorMap.slack = { expected: names.size, constructions: 0, done: false };
    }
    return fn.ctorMap;
  }

  /** after SLACK_CONSTRUCTIONS `new F()` calls V8 shrinks the instance size of the whole transition tree */
  slackTrack(fn, node) {
    const root = fn.ctorMap;
    const sl = root?.slack;
    if (!sl || sl.done) return;
    sl.constructions++;
    if (sl.constructions < SLACK_CONSTRUCTIONS) return;
    sl.done = true;
    const tree = [...this.maps.byId.values()].filter((m) => m.rootKey === root.rootKey && !m.dict);
    const used = Math.max(0, ...tree.map((m) => m.props.length));
    const before = root.inobject;
    for (const m of tree) m.inobject = used;
    root.rootLabel = `${fn.name} initial map (${used} in-object slot${used === 1 ? '' : 's'} after slack tracking)`;
    root.label = root.rootLabel;
    for (const m of tree) m.rootLabel = root.rootLabel;
    this.maps.dirty = true;
    this.event(node, 'slack', {
      title: `Slack tracking complete: ${fn.name} → ${used} in-object slots`,
      text: bi(
        `\`new ${fn.name}()\` has run ${SLACK_CONSTRUCTIONS} times → V8 finished **in-object slack tracking**: it reserved ${before} slots at first (expected ${sl.expected} + 8 slack) and now shrank the instance size to the **${used}** slots actually used (for the whole transition tree). New properties now go to the out-of-object backing store.`,
        `\`new ${fn.name}()\` ${SLACK_CONSTRUCTIONS} baar chal chuka → V8 ne **in-object slack tracking** khatam ki: shuru mein ${before} slots reserve the (expected ${sl.expected} + 8 slack), ab instance size ko actually use hue **${used}** slots tak shrink kar diya (poore transition tree ke liye). Ab naye properties out-of-object backing store mein jaayengi.`
      ),
      kind: 'heap',
      icon: '📏',
      focus: { map: root.id },
    });
  }

  construct(fn, args, node) {
    if (!(fn instanceof MFunc)) this.throwError('TypeError', `${this.src(node.callee, 20)} is not a constructor`, node);
    if (fn.native) {
      if (!fn.ctor) this.throwError('TypeError', `${fn.name} is not a constructor`, node);
      return fn.ctor(args, node);
    }
    if (fn.isArrow || fn.isMethod) this.throwError('TypeError', `${fn.name} is not a constructor`, node);
    const map = this.ctorRootMap(fn);
    const obj = new MObj(this, map, 'object');
    obj.proto = this.protoOf(fn);
    const key = `new:${node.start}`;
    if (!this.once.has(key)) {
      this.once.add(key);
      this.event(node, map.count > 1 ? 'map-reuse' : 'map-new', {
        title: `new ${fn.name}() → initial map M${map.id}`,
        text: bi(
          `\`new ${fn.name}(…)\`: the object starts from **${fn.name}**'s **initial map** M${map.id} — ${map.inobject} in-object slots (${map.slack && !map.slack.done ? `**slack tracking**: the parser counted ${map.slack.expected} \`this.x = …\` + 8 extra; after ${SLACK_CONSTRUCTIONS} constructions the unused slots are removed` : 'slack tracking already finished'}). Every \`this.prop = …\` is a transition; same constructor → same transitions → **the same Map**.`,
          `\`new ${fn.name}(…)\`: object **${fn.name}** ke **initial map** M${map.id} se shuru hota hai — ${map.inobject} in-object slots (${map.slack && !map.slack.done ? `**slack tracking**: parser ne ${map.slack.expected} \`this.x = …\` gine + 8 extra; ${SLACK_CONSTRUCTIONS} constructions ke baad unused slots hata diye jaate hain` : 'slack tracking ho chuki'}). Har \`this.prop = …\` ek transition hai; same constructor → same transitions → **same Map**.`
        ),
        kind: 'heap',
        icon: '🏗️',
        focus: { map: map.id, obj: obj.id },
      });
    }
    const r = this.callFunction(fn, obj, args, node, true);
    this.slackTrack(fn, node);
    return r instanceof MObj ? r : obj;
  }

  callFunction(fn, thisVal, args, node, isNew = false) {
    if (!(fn instanceof MFunc)) this.throwError('TypeError', `${this.src(node?.callee || node, 30)} is not a function`, node);
    if (fn.native) return fn.native(thisVal, args, node);
    if (fn.isClass && !isNew) this.throwError('TypeError', `Class constructor ${fn.name} cannot be invoked without 'new'`, node);
    if (++this.depth > 300) {
      this.depth = 0;
      this.throwError('RangeError', 'Maximum call stack size exceeded (model limit 300)', node);
    }
    const fs = fn.fs;
    this.enter(fs, node);
    const frame = { fs, opt: fs.optimized, thisVal: fn.isArrow ? fn.thisFrame : thisVal, fn };
    this.frames.push(frame);
    try {
      const scope = new Scope(fn.scope, true);
      if (fn.isClass) {
        for (const f of fn.fields || []) this.setProp(thisVal, f.key.name, f.value ? this.evalIn(f.value, scope, frame) : undefined, f, false);
        if (!fn.node) return undefined;
      }
      const fnode = fn.node;
      fnode.params.forEach((p, i) => this.bindParam(p, args, i, scope));
      if (!fn.isArrow && usesArguments(fnode)) {
        const a = this.makeArray(args.slice(), null);
        a.kind = 'arguments';
        scope.declare('arguments', 'var', a);
      }
      if (fnode.expression) return this.eval(fnode.body, scope);
      this.hoist(fnode.body.body, scope, scope);
      for (const st of fnode.body.body) {
        const c = this.exec(st, scope);
        if (c) {
          if (c.t === 'return') return c.v;
          break;
        }
      }
      return undefined;
    } finally {
      this.frames.pop();
      this.depth--;
    }
  }

  evalIn(node, scope) {
    return this.eval(node, scope);
  }

  bindParam(p, args, i, scope) {
    if (p.type === 'Identifier') scope.declare(p.name, 'let', args[i]);
    else if (p.type === 'AssignmentPattern' && p.left.type === 'Identifier') scope.declare(p.left.name, 'let', args[i] === undefined ? this.eval(p.right, scope) : args[i]);
    else if (p.type === 'RestElement' && p.argument.type === 'Identifier') scope.declare(p.argument.name, 'let', this.makeArray(args.slice(i)));
    else throw new ModelError(bi('Destructuring parameters are not supported by the model.', 'Destructuring parameters model mein supported nahi.'), p);
  }

  /* ---------------------------------------------------------------- hoisting */
  hoist(body, scope, fnScope) {
    const vars = new Set();
    for (const st of body) collectVarNames(st, vars);
    for (const n of vars) if (!fnScope.vars.has(n)) fnScope.declare(n, 'var', undefined);
    for (const st of body) {
      if (st.type === 'FunctionDeclaration') scope.declare(st.id.name, 'function', this.makeFunction(st, scope, st.id.name));
      else if (st.type === 'VariableDeclaration' && st.kind !== 'var') {
        for (const d of st.declarations) for (const n of patternNames(d.id)) scope.declare(n, st.kind, undefined, false);
      } else if (st.type === 'ClassDeclaration') scope.declare(st.id.name, 'class', undefined, false);
    }
  }

  /* ---------------------------------------------------------------- statements */
  tick(node) {
    if (++this.ops > this.opts.maxOps) throw new ModelError(bi(`Simulation stopped after ${this.opts.maxOps.toLocaleString()} operations — infinite loop? (model limit). Make the loop smaller.`, `Simulation ${this.opts.maxOps.toLocaleString()} operations ke baad roki — infinite loop? (model limit). Loop chhota karo.`), node, 'limit');
  }

  exec(node, scope) {
    this.tick(node);
    if (node.loc) this.lastLine = node.loc.start.line;
    switch (node.type) {
      case 'ExpressionStatement':
        this.eval(node.expression, scope);
        return;
      case 'VariableDeclaration':
        for (const d of node.declarations) {
          if (d.id.type !== 'Identifier') throw new ModelError(bi('Destructuring is not supported by the model.', 'Destructuring model mein supported nahi.'), d);
          const name = d.id.name;
          let v;
          if (d.init) v = isFnNode(d.init) ? this.makeFunction(d.init, scope, name) : d.init.type === 'ClassExpression' ? this.makeClass(d.init, scope) : this.eval(d.init, scope);
          if (node.kind === 'var') {
            if (d.init) this.assignName(name, v, scope, d);
          } else {
            const b = scope.vars.get(name);
            if (b) {
              b.value = v;
              b.init = true;
            } else scope.declare(name, node.kind, v);
          }
        }
        return;
      case 'FunctionDeclaration':
        return; // hoisted
      case 'ClassDeclaration': {
        const cls = this.makeClass(node, scope);
        const b = scope.vars.get(node.id.name);
        if (b) {
          b.value = cls;
          b.init = true;
        } else scope.declare(node.id.name, 'class', cls);
        return;
      }
      case 'EmptyStatement':
        return;
      case 'BlockStatement': {
        const s = new Scope(scope);
        this.hoist(node.body, s, nearestFn(scope));
        for (const st of node.body) {
          const c = this.exec(st, s);
          if (c) return c;
        }
        return;
      }
      case 'IfStatement':
        if (truthy(this.eval(node.test, scope))) return this.exec(node.consequent, scope);
        if (node.alternate) return this.exec(node.alternate, scope);
        return;
      case 'ForStatement':
        return this.execFor(node, scope);
      case 'WhileStatement':
      case 'DoWhileStatement': {
        let n = 0;
        if (node.type === 'DoWhileStatement') {
          do {
            n++;
            const c = this.exec(node.body, scope);
            if (c) {
              if (c.t === 'break' && !c.label) break;
              if (c.t === 'continue' && !c.label) continue;
              return c;
            }
            this.backEdge(node);
          } while (truthy(this.eval(node.test, scope)));
        } else {
          while (truthy(this.eval(node.test, scope))) {
            n++;
            const c = this.exec(node.body, scope);
            if (c) {
              if (c.t === 'break' && !c.label) break;
              if (c.t === 'continue' && !c.label) {
                this.backEdge(node);
                continue;
              }
              return c;
            }
            this.backEdge(node);
          }
        }
        this.lastLoopIters = n;
        return;
      }
      case 'ForOfStatement':
      case 'ForInStatement': {
        const it = this.eval(node.right, scope);
        let items;
        if (node.type === 'ForOfStatement') {
          if (it instanceof MObj && it.elements) items = it.elements.map((x) => (x === HOLE ? undefined : x));
          else if (typeof it === 'string') items = [...it];
          else this.throwError('TypeError', `${this.src(node.right, 20)} is not iterable (model: only arrays/strings)`, node);
        } else {
          if (!(it instanceof MObj)) items = [];
          else items = [...(it.elements ? it.elements.map((_, i) => String(i)) : []), ...(it.indexed ? [...it.indexed.keys()] : []), ...it.props.keys()];
        }
        let n = 0;
        for (const x of items) {
          n++;
          const s = new Scope(scope);
          const decl = node.left;
          if (decl.type === 'VariableDeclaration') {
            const id = decl.declarations[0].id;
            if (id.type !== 'Identifier') throw new ModelError(bi('Destructuring is not supported by the model.', 'Destructuring model mein supported nahi.'), id);
            s.declare(id.name, decl.kind, x);
          } else if (decl.type === 'Identifier') this.assignName(decl.name, x, scope, decl);
          else throw new ModelError(bi('This for-of/in target is not supported.', 'for-of/in target supported nahi.'), decl);
          const c = this.exec(node.body, s);
          if (c) {
            if (c.t === 'break' && !c.label) break;
            if (c.t === 'continue' && !c.label) {
              this.backEdge(node);
              continue;
            }
            return c;
          }
          this.backEdge(node);
        }
        this.lastLoopIters = n;
        return;
      }
      case 'ReturnStatement':
        return { t: 'return', v: node.argument ? this.eval(node.argument, scope) : undefined };
      case 'BreakStatement':
        return { t: 'break', label: node.label?.name };
      case 'ContinueStatement':
        return { t: 'continue', label: node.label?.name };
      case 'ThrowStatement':
        throw new JSThrow(this.eval(node.argument, scope), node);
      case 'TryStatement':
        return this.execTry(node, scope);
      case 'SwitchStatement': {
        const d = this.eval(node.discriminant, scope);
        const s = new Scope(scope);
        for (const c of node.cases) this.hoist(c.consequent, s, nearestFn(scope));
        let matched = false;
        const run = (from) => {
          for (let i = from; i < node.cases.length; i++) {
            for (const st of node.cases[i].consequent) {
              const c = this.exec(st, s);
              if (c) return c;
            }
          }
          return null;
        };
        for (let i = 0; i < node.cases.length && !matched; i++) {
          const c = node.cases[i];
          if (c.test && strictEq(this.eval(c.test, s), d)) {
            matched = true;
            const r = run(i);
            if (r && !(r.t === 'break' && !r.label)) return r;
          }
        }
        if (!matched) {
          const di = node.cases.findIndex((c) => !c.test);
          if (di !== -1) {
            const r = run(di);
            if (r && !(r.t === 'break' && !r.label)) return r;
          }
        }
        return;
      }
      default:
        throw new ModelError(bi(`\`${node.type}\` statements are not supported by the model — run it in the Real V8 tab.`, `\`${node.type}\` statement model mein supported nahi — Real V8 tab mein chalao.`), node);
    }
  }

  backEdge(node) {
    const fs = this.frame().fs;
    fs.loopIters++;
    if (fs.top && !fs.feedback && fs.loopIters >= T.TOPLEVEL_FEEDBACK_ITERS) this.allocateFeedback(fs, bi(`${T.TOPLEVEL_FEEDBACK_ITERS} iterations of the top-level loop (loop back-edges use up budget too)`, `Top-level loop ke ${T.TOPLEVEL_FEEDBACK_ITERS} iterations (loop back-edges bhi budget khaate hain)`));
  }

  execFor(node, scope) {
    let loopScope = new Scope(scope);
    const perIter = node.init && node.init.type === 'VariableDeclaration' && node.init.kind !== 'var';
    if (node.init) {
      if (node.init.type === 'VariableDeclaration') this.exec(node.init, loopScope);
      else this.eval(node.init, loopScope);
    }
    let n = 0;
    for (;;) {
      if (node.test && !truthy(this.eval(node.test, loopScope))) break;
      n++;
      const c = this.exec(node.body, loopScope);
      if (c) {
        if (c.t === 'break' && !c.label) break;
        if (!(c.t === 'continue' && !c.label)) {
          this.lastLoopIters = n;
          return c;
        }
      }
      if (perIter) {
        const next = new Scope(scope);
        for (const [k, b] of loopScope.vars) next.vars.set(k, { ...b });
        loopScope = next;
      }
      if (node.update) this.eval(node.update, loopScope);
      this.backEdge(node);
    }
    this.lastLoopIters = n;
  }

  execTry(node, scope) {
    let result;
    try {
      result = this.exec(node.block, scope);
    } catch (err) {
      if (!(err instanceof JSThrow) || !node.handler) throw err;
      const s = new Scope(scope);
      if (node.handler.param) {
        if (node.handler.param.type !== 'Identifier') throw new ModelError(bi('Destructuring in catch is not supported.', 'catch destructuring supported nahi.'), node.handler.param);
        s.declare(node.handler.param.name, 'let', err.value);
      }
      result = this.exec(node.handler.body, s);
    } finally {
      if (node.finalizer) {
        const f = this.exec(node.finalizer, scope);
        if (f) return f;
      }
    }
    return result;
  }

  /* ---------------------------------------------------------------- expressions */
  eval(node, scope) {
    this.tick(node);
    switch (node.type) {
      case 'Literal':
        if (node.regex) throw new ModelError(bi('RegExp literals are not supported by the model.', 'RegExp literals model mein supported nahi.'), node);
        if (typeof node.value === 'bigint') throw new ModelError(bi('BigInt is not supported by the model.', 'BigInt model mein supported nahi.'), node);
        return node.value;
      case 'Identifier':
        return this.lookup(node, scope);
      case 'ThisExpression':
        return this.frame().thisVal;
      case 'TemplateLiteral': {
        let s = node.quasis[0].value.cooked;
        for (let i = 0; i < node.expressions.length; i++) s += this.toStr(this.eval(node.expressions[i], scope)) + node.quasis[i + 1].value.cooked;
        return s;
      }
      case 'ArrayExpression':
        return this.newArrayLiteral(node, scope);
      case 'ObjectExpression':
        return this.newObjectLiteral(node, scope);
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.makeFunction(node, scope, node.id?.name);
      case 'ClassExpression':
        return this.makeClass(node, scope);
      case 'SequenceExpression': {
        let v;
        for (const e of node.expressions) v = this.eval(e, scope);
        return v;
      }
      case 'UnaryExpression':
        return this.evalUnary(node, scope);
      case 'UpdateExpression': {
        const old = this.toNum(this.evalRef(node.argument, scope));
        const nv = node.operator === '++' ? old + 1 : old - 1;
        this.recordBin(node, node.operator === '++' ? '+' : '-', old, 1, nv);
        this.assignTo(node.argument, nv, scope);
        return node.prefix ? nv : old;
      }
      case 'BinaryExpression': {
        const a = this.eval(node.left, scope);
        const b = this.eval(node.right, scope);
        return this.binary(node, node.operator, a, b);
      }
      case 'LogicalExpression': {
        const a = this.eval(node.left, scope);
        if (node.operator === '&&') return truthy(a) ? this.eval(node.right, scope) : a;
        if (node.operator === '||') return truthy(a) ? a : this.eval(node.right, scope);
        return a === null || a === undefined ? this.eval(node.right, scope) : a;
      }
      case 'ConditionalExpression':
        return truthy(this.eval(node.test, scope)) ? this.eval(node.consequent, scope) : this.eval(node.alternate, scope);
      case 'AssignmentExpression':
        return this.evalAssign(node, scope);
      case 'MemberExpression': {
        if (node.optional) throw new ModelError(bi('Optional chaining is not supported by the model.', 'Optional chaining model mein supported nahi.'), node);
        const obj = this.eval(node.object, scope);
        const key = node.computed ? this.toKey(this.eval(node.property, scope)) : node.property.name;
        return this.getProp(obj, key, node, node.computed);
      }
      case 'CallExpression':
        return this.evalCall(node, scope);
      case 'NewExpression': {
        const fn = this.eval(node.callee, scope);
        const args = this.evalArgs(node.arguments, scope);
        if (fn instanceof MFunc) this.recordCall(node, fn, 'construct');
        return this.construct(fn, args, node);
      }
      case 'ParenthesizedExpression':
        return this.eval(node.expression, scope);
      case 'ChainExpression':
        throw new ModelError(bi('Optional chaining (`?.`) is not supported by the model.', 'Optional chaining (`?.`) model mein supported nahi.'), node);
      default:
        throw new ModelError(bi(`\`${node.type}\` expressions are not supported by the model — run it in the Real V8 tab.`, `\`${node.type}\` expression model mein supported nahi — Real V8 tab mein chalao.`), node);
    }
  }

  lookup(node, scope) {
    const b = scope.find(node.name);
    if (!b) {
      if (node.name === 'undefined') return undefined;
      if (node.name === 'NaN') return NaN;
      if (node.name === 'Infinity') return Infinity;
      this.throwError('ReferenceError', `${node.name} is not defined`, node);
    }
    if (!b.init) this.throwError('ReferenceError', `Cannot access '${node.name}' before initialization`, node);
    return b.value;
  }

  evalRef(node, scope) {
    if (node.type === 'Identifier') return this.lookup(node, scope);
    if (node.type === 'MemberExpression') return this.eval(node, scope);
    throw new ModelError('Invalid assignment target', node);
  }

  assignName(name, v, scope, node) {
    const b = scope.find(name);
    if (!b) {
      // sloppy-mode implicit global
      this.bindingsTop.declare(name, 'var', v);
      return v;
    }
    if (b.kind === 'const') this.throwError('TypeError', 'Assignment to constant variable.', node);
    if (!b.init && b.kind !== 'var') this.throwError('ReferenceError', `Cannot access '${name}' before initialization`, node);
    b.value = v;
    return v;
  }

  assignTo(target, v, scope) {
    if (target.type === 'Identifier') return this.assignName(target.name, v, scope, target);
    if (target.type === 'MemberExpression') {
      const obj = this.eval(target.object, scope);
      const key = target.computed ? this.toKey(this.eval(target.property, scope)) : target.property.name;
      return this.setProp(obj, key, v, target, target.computed);
    }
    throw new ModelError(bi('Destructuring assignment is not supported by the model.', 'Destructuring assignment model mein supported nahi.'), target);
  }

  evalAssign(node, scope) {
    const op = node.operator;
    if (op === '=') {
      if (node.left.type === 'MemberExpression') {
        const obj = this.eval(node.left.object, scope);
        const key = node.left.computed ? this.toKey(this.eval(node.left.property, scope)) : node.left.property.name;
        const v = isFnNode(node.right) ? this.makeFunction(node.right, scope, key) : this.eval(node.right, scope);
        return this.setProp(obj, key, v, node.left, node.left.computed);
      }
      const v = isFnNode(node.right) && node.left.type === 'Identifier' ? this.makeFunction(node.right, scope, node.left.name) : this.eval(node.right, scope);
      return this.assignTo(node.left, v, scope);
    }
    if (op === '&&=' || op === '||=' || op === '??=') {
      const cur = this.evalRef(node.left, scope);
      const go = op === '&&=' ? truthy(cur) : op === '||=' ? !truthy(cur) : cur == null;
      return go ? this.assignTo(node.left, this.eval(node.right, scope), scope) : cur;
    }
    const bop = op.slice(0, -1);
    if (node.left.type === 'MemberExpression') {
      const obj = this.eval(node.left.object, scope);
      const key = node.left.computed ? this.toKey(this.eval(node.left.property, scope)) : node.left.property.name;
      const cur = this.getProp(obj, key, node.left, node.left.computed);
      const v = this.binary(node, bop, cur, this.eval(node.right, scope));
      return this.setProp(obj, key, v, node.left, node.left.computed);
    }
    const cur = this.evalRef(node.left, scope);
    const v = this.binary(node, bop, cur, this.eval(node.right, scope));
    return this.assignTo(node.left, v, scope);
  }

  evalUnary(node, scope) {
    const op = node.operator;
    if (op === 'typeof') {
      if (node.argument.type === 'Identifier' && !scope.find(node.argument.name)) return 'undefined';
      return this.typeOf(this.eval(node.argument, scope));
    }
    if (op === 'delete') {
      const a = node.argument;
      if (a.type !== 'MemberExpression') return true;
      const obj = this.eval(a.object, scope);
      const key = a.computed ? this.toKey(this.eval(a.property, scope)) : a.property.name;
      return this.deleteProperty(obj, key, node);
    }
    const v = this.eval(node.argument, scope);
    switch (op) {
      case '!':
        return !truthy(v);
      case '-': {
        const r = -this.toNum(v);
        this.recordBin(node, '*', this.toNum(v), -1, r);
        return r;
      }
      case '+':
        return this.toNum(v);
      case '~':
        return ~this.toNum(v);
      case 'void':
        return undefined;
    }
    throw new ModelError(bi(`Unary ${op} is not supported.`, `Unary ${op} supported nahi.`), node);
  }

  binary(node, op, a, b) {
    let r;
    if (op === 'instanceof') {
      if (!(b instanceof MFunc)) this.throwError('TypeError', "Right-hand side of 'instanceof' is not callable", node);
      const p = this.rawGet(b, 'prototype');
      let o = a instanceof MObj ? a.proto : null;
      while (o) {
        if (o === p) return true;
        o = o.proto;
      }
      return false;
    }
    if (op === 'in') {
      if (!(b instanceof MObj)) this.throwError('TypeError', "Cannot use 'in' operator", node);
      return this.rawGet(b, this.toKey(a)) !== undefined || b.props.has(this.toKey(a));
    }
    const A = a instanceof MObj ? this.toPrim(a) : a;
    const B = b instanceof MObj ? this.toPrim(b) : b;
    switch (op) {
      case '+':
        r = typeof A === 'string' || typeof B === 'string' ? this.toStr(A) + this.toStr(B) : this.toNum(A) + this.toNum(B);
        break;
      case '-':
        r = this.toNum(A) - this.toNum(B);
        break;
      case '*':
        r = this.toNum(A) * this.toNum(B);
        break;
      case '/':
        r = this.toNum(A) / this.toNum(B);
        break;
      case '%':
        r = this.toNum(A) % this.toNum(B);
        break;
      case '**':
        r = this.toNum(A) ** this.toNum(B);
        break;
      case '&':
        r = this.toNum(A) & this.toNum(B);
        break;
      case '|':
        r = this.toNum(A) | this.toNum(B);
        break;
      case '^':
        r = this.toNum(A) ^ this.toNum(B);
        break;
      case '<<':
        r = this.toNum(A) << this.toNum(B);
        break;
      case '>>':
        r = this.toNum(A) >> this.toNum(B);
        break;
      case '>>>':
        r = this.toNum(A) >>> this.toNum(B);
        break;
      case '<':
        r = A < B;
        break;
      case '>':
        r = A > B;
        break;
      case '<=':
        r = A <= B;
        break;
      case '>=':
        r = A >= B;
        break;
      case '===':
        r = strictEq(a, b);
        break;
      case '!==':
        r = !strictEq(a, b);
        break;
      case '==':
        r = a instanceof MObj || b instanceof MObj ? a === b : A == B; // eslint-disable-line eqeqeq
        break;
      case '!=':
        r = a instanceof MObj || b instanceof MObj ? a !== b : A != B; // eslint-disable-line eqeqeq
        break;
      default:
        throw new ModelError(bi(`Operator ${op} is not supported.`, `Operator ${op} supported nahi.`), node);
    }
    if (ARITH.has(op) || COMPARE.has(op)) this.recordBin(node, op, a, b, r);
    return r;
  }

  evalArgs(args, scope) {
    const out = [];
    for (const a of args) {
      if (a.type === 'SpreadElement') {
        const v = this.eval(a.argument, scope);
        if (!(v instanceof MObj) || !v.elements) throw new ModelError(bi('The model supports spread only with arrays.', 'Spread sirf arrays ke saath (model).'), a);
        for (const x of v.elements) out.push(x === HOLE ? undefined : x);
      } else out.push(this.eval(a, scope));
    }
    return out;
  }

  evalCall(node, scope) {
    const c = node.callee;
    if (node.optional) throw new ModelError(bi('Optional calls are not supported.', 'Optional call supported nahi.'), node);
    if (c.type === 'Identifier' && this.nativeStarts.has(c.start)) return this.callNative(node, c.name.slice(1), scope);
    let fn;
    let thisVal;
    if (c.type === 'MemberExpression') {
      thisVal = this.eval(c.object, scope);
      const key = c.computed ? this.toKey(this.eval(c.property, scope)) : c.property.name;
      fn = this.getProp(thisVal, key, c, c.computed);
      if (!(fn instanceof MFunc)) this.throwError('TypeError', `${this.src(c, 30)} is not a function`, node);
    } else {
      fn = this.eval(c, scope);
      thisVal = undefined;
    }
    const args = this.evalArgs(node.arguments, scope);
    if (!(fn instanceof MFunc)) this.throwError('TypeError', `${this.src(c, 30)} is not a function`, node);
    this.recordCall(node, fn);
    return this.callFunction(fn, thisVal, args, node);
  }

  /* ---------------------------------------------------------------- V8 natives (%Foo) emulated in the model */
  callNative(node, name, scope) {
    const args = node.arguments.map((a) => this.eval(a, scope));
    const f = args[0];
    const fsOf = (x) => (x instanceof MFunc && x.fs ? x.fs : null);
    const note = (title, text, kind = 'stack') => this.event(node, 'native', { title, text, kind, icon: '🧪' });
    switch (name) {
      case 'PrepareFunctionForOptimization': {
        const fs = fsOf(f);
        if (fs && !fs.feedback) this.allocateFeedback(fs, '%PrepareFunctionForOptimization');
        return undefined;
      }
      case 'OptimizeFunctionOnNextCall': {
        const fs = fsOf(f);
        if (fs) {
          fs.manualNext = true;
          note(
            `%OptimizeFunctionOnNextCall(${fs.name})`,
            bi(
              `Testing natives: the **next call** of \`${fs.name}\` forces a TurboFan compile ("manually marking"). In real V8 this only works with \`--allow-natives-syntax\`.`,
              `Testing natives: \`${fs.name}\` ki **agli call** pe TurboFan compile force hoga ("manually marking"). Real V8 mein ye \`--allow-natives-syntax\` se hi chalta hai.`
            )
          );
        }
        return undefined;
      }
      case 'NeverOptimizeFunction': {
        const fs = fsOf(f);
        if (fs) fs.neverOpt = true;
        return undefined;
      }
      case 'GetOptimizationStatus': {
        const fs = fsOf(f);
        if (!fs) return 0;
        let v = 1;
        if (!fs.compiled) v |= 1 << 18;
        else if (fs.tier === 'TURBOFAN') v |= (1 << 4) | (1 << 6);
        else if (fs.tier === 'MAGLEV') v |= (1 << 4) | (1 << 5);
        else if (fs.tier === 'SPARKPLUG') v |= 1 << 15;
        else v |= 1 << 7;
        if (fs.neverOpt) v |= 1 << 1;
        return v;
      }
      case 'HaveSameMap':
        return args[0] instanceof MObj && args[1] instanceof MObj && args[0].map === args[1].map;
      case 'HasFastProperties':
        return args[0] instanceof MObj ? !args[0].dict : true;
      case 'IsSmi':
        return isSmi(args[0]);
      case 'DebugPrint': {
        const v = args[0];
        const describe = () => (v instanceof MObj ? `${this.fmt(v, 1)} → map M${v.map.id}${v.dict ? ' (dictionary)' : ''}${v.elements ? ` · ${v.map.elementsKind}` : ''}` : `${this.fmt(v, 1)} → ${valueRepr(v)}`);
        // console text may be bi(en, hi) (valueRepr is bilingual); the UI resolves it
        this.console.push({ kind: 'info', text: both(() => `[model %DebugPrint] ${describe()}`), line: node.loc.start.line });
        note(
          '%DebugPrint (model version)',
          both(() =>
            L(
              `The model's short DebugPrint: ${describe()}\nSee the full real V8 DebugPrint (map address, descriptors, back pointer…) in **Real tab → Shapes**.`,
              `Model ka short DebugPrint: ${describe()}\nReal V8 ka poora DebugPrint (map address, descriptors, back pointer…) **Real tab → Shapes** mein dekho.`
            )
          ),
          'heap'
        );
        return v;
      }
      case 'HasSmiElements':
      case 'HasDoubleElements':
      case 'HasObjectElements':
      case 'HasHoleyElements': {
        const k = args[0] instanceof MObj && args[0].map.elementsKind;
        if (!k) return false;
        return name === 'HasSmiElements' ? k.includes('SMI') : name === 'HasDoubleElements' ? k.includes('DOUBLE') : name === 'HasHoleyElements' ? k.startsWith('HOLEY') : !k.includes('SMI') && !k.includes('DOUBLE');
      }
      default:
        note(
          bi(`%${name} — not emulated by the model`, `%${name} — model mein emulate nahi hota`),
          bi(
            `The model ignores the natives call \`%${name}\` (returns undefined). In the Real tab it runs on real V8.`,
            `Natives call \`%${name}\` ko model ignore karta hai (undefined return). Real tab mein ye asli V8 pe chalega.`
          ),
          'warn'
        );
        return undefined;
    }
  }

  /* ---------------------------------------------------------------- conversions & formatting */
  typeOf(v) {
    if (v instanceof MFunc) return 'function';
    if (v instanceof MObj) return 'object';
    if (v === null) return 'object';
    return typeof v;
  }
  toPrim(v) {
    if (!(v instanceof MObj)) return v;
    if (v.elements) return v.elements.map((x) => (x === HOLE || x == null ? '' : this.toStr(x))).join(',');
    if (v.kind === 'error') return `${v.props.get('name')}: ${v.props.get('message')}`;
    if (v instanceof MFunc) return `function ${v.name}() { [code] }`;
    return '[object Object]';
  }
  toNum(v) {
    return Number(v instanceof MObj ? this.toPrim(v) : v);
  }
  toStr(v) {
    if (v instanceof MObj) return this.toPrim(v);
    return String(v);
  }
  toKey(v) {
    if (typeof v === 'symbol') throw new ModelError(bi('Symbols are not supported by the model.', 'Symbols model mein supported nahi.'), null);
    return this.toStr(v);
  }
  src(node, max = 40) {
    if (!node) return '';
    const s = this.code.slice(node.start, node.end).replace(/\s+/g, ' ');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  fmt(v, depth = 0) {
    if (typeof v === 'string') return depth ? JSON.stringify(v).replace(/^"|"$/g, "'") : v;
    if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
    if (v === undefined) return 'undefined';
    if (v === null || typeof v === 'boolean') return String(v);
    if (v instanceof MFunc) return v.isClass ? `[class ${v.name}]` : `[Function: ${v.name || '(anonymous)'}]`;
    if (v instanceof MObj) {
      if (depth > 2) return v.elements ? '[Array]' : '[Object]';
      if (v.kind === 'error') return `${v.props.get('name')}: ${v.props.get('message')}`;
      if (v.elements) {
        const parts = [];
        let holes = 0;
        for (const x of v.elements.slice(0, 30)) {
          if (x === HOLE) holes++;
          else {
            if (holes) parts.push(`<${holes} empty item${holes > 1 ? 's' : ''}>`);
            holes = 0;
            parts.push(this.fmt(x, depth + 1));
          }
        }
        if (holes) parts.push(`<${holes} empty item${holes > 1 ? 's' : ''}>`);
        if (v.elements.length > 30) parts.push(`... ${v.elements.length - 30} more`);
        return `[ ${parts.join(', ')} ]`.replace('[  ]', '[]');
      }
      const parts = [];
      for (const [k, x] of v.indexed || []) parts.push(`'${k}': ${this.fmt(x, depth + 1)}`);
      for (const [k, x] of v.props) parts.push(`${k}: ${this.fmt(x, depth + 1)}`);
      const name = v.proto && v.proto.kind === 'proto' && v.proto.props.get('constructor') instanceof MFunc ? v.proto.props.get('constructor').name + ' ' : '';
      return parts.length ? `${name}{ ${parts.slice(0, 12).join(', ')}${parts.length > 12 ? ', …' : ''} }` : `${name}{}`;
    }
    return String(v);
  }

  /* ---------------------------------------------------------------- builtins */
  setupBuiltins() {
    const B = new Map();
    this.builtins = B;
    const sim = this;
    const nf = (name, fn, extra = {}) => {
      const f = new MFunc(this, { name, native: fn, builtinQuiet: true, ...extra });
      f.builtin = true;
      return f;
    };
    const obj = (name, props) => {
      const o = new MObj(this, this.maps.hidden(name), 'builtin');
      o.builtin = true;
      for (const [k, v] of Object.entries(props)) o.props.set(k, v);
      return o;
    };
    this.ObjectPrototype = obj('Object.prototype', {
      hasOwnProperty: nf('hasOwnProperty', (t, [k]) => t instanceof MObj && (t.props.has(String(k)) || !!t.indexed?.has(String(k)))),
      toString: nf('toString', (t) => (t instanceof MObj ? sim.toPrim(t) : String(t))),
    });
    this.FunctionPrototype = obj('Function.prototype', {});
    this.FunctionPrototype.proto = this.ObjectPrototype;
    this.ErrorPrototype = obj('Error.prototype', { name: 'Error', message: '' });
    this.ErrorPrototype.proto = this.ObjectPrototype;
    const arrFn = (name, fn) => nf(name, (t, args, node) => {
      if (!(t instanceof MObj) || !t.elements) sim.throwError('TypeError', `Array.prototype.${name} called on non-array`, node);
      return fn(t, args, node);
    });
    const callback = (f, node) => {
      if (!(f instanceof MFunc)) sim.throwError('TypeError', `${sim.fmt(f, 1)} is not a function`, node);
      return f;
    };
    const plain = (a) => a.elements.map((x) => (x === HOLE ? undefined : x));
    this.ArrayPrototype = obj('Array.prototype', {
      push: arrFn('push', (a, args, node) => {
        for (const v of args) sim.storeElement(a, a.elements.length, v, node);
        return a.elements.length;
      }),
      pop: arrFn('pop', (a) => {
        const v = a.elements.pop();
        return v === HOLE ? undefined : v;
      }),
      join: arrFn('join', (a, [sep]) => a.elements.map((x) => (x === HOLE || x == null ? '' : sim.toStr(x))).join(sep === undefined ? ',' : sim.toStr(sep))),
      indexOf: arrFn('indexOf', (a, [x]) => plain(a).findIndex((y) => strictEq(x, y))),
      includes: arrFn('includes', (a, [x]) => plain(a).some((y) => strictEq(x, y) || (Number.isNaN(x) && Number.isNaN(y)))),
      slice: arrFn('slice', (a, [s, e]) => sim.makeArray(a.elements.slice(s, e).map((x) => x))),
      fill: arrFn('fill', (a, [v, s = 0, e = a.elements.length], node) => {
        for (let i = s; i < e; i++) sim.storeElement(a, i, v, node);
        return a;
      }),
      forEach: arrFn('forEach', (a, [f], node) => {
        callback(f, node);
        plain(a).forEach((x, i) => sim.callFunction(f, undefined, [x, i, a], node));
        return undefined;
      }),
      map: arrFn('map', (a, [f], node) => {
        callback(f, node);
        return sim.makeArray(plain(a).map((x, i) => sim.callFunction(f, undefined, [x, i, a], node)));
      }),
      filter: arrFn('filter', (a, [f], node) => {
        callback(f, node);
        return sim.makeArray(plain(a).filter((x, i) => truthy(sim.callFunction(f, undefined, [x, i, a], node))));
      }),
      reduce: arrFn('reduce', (a, args, node) => {
        const f = callback(args[0], node);
        const items = plain(a);
        let acc;
        let i = 0;
        if (args.length > 1) acc = args[1];
        else {
          if (!items.length) sim.throwError('TypeError', 'Reduce of empty array with no initial value', node);
          acc = items[0];
          i = 1;
        }
        for (; i < items.length; i++) acc = sim.callFunction(f, undefined, [acc, items[i], i, a], node);
        return acc;
      }),
    });
    this.ArrayPrototype.proto = this.ObjectPrototype;
    this.StringProto = obj('String.prototype', {
      toUpperCase: nf('toUpperCase', (t) => String(t).toUpperCase()),
      toLowerCase: nf('toLowerCase', (t) => String(t).toLowerCase()),
      slice: nf('slice', (t, [s, e]) => String(t).slice(s, e)),
      charCodeAt: nf('charCodeAt', (t, [i]) => String(t).charCodeAt(i)),
      repeat: nf('repeat', (t, [n]) => String(t).repeat(Math.min(1000, Number(n) || 0))),
      includes: nf('includes', (t, [x]) => String(t).includes(sim.toStr(x))),
      concat: nf('concat', (t, args) => String(t) + args.map((a) => sim.toStr(a)).join('')),
    });
    this.NumberProto = obj('Number.prototype', {
      toFixed: nf('toFixed', (t, [d]) => Number(t).toFixed(d)),
      toString: nf('toString', (t, [r]) => Number(t).toString(r)),
    });
    const log = (kind) =>
      nf(kind, (t, args, node) => {
        const text = args.map((a) => sim.fmt(a, 0)).join(' ');
        sim.console.push({ kind: kind === 'warn' ? 'warn' : kind === 'error' ? 'error' : 'log', text, line: node?.loc?.start.line ?? null });
        if (sim.console.length <= 200) sim.step(node, { title: `console.${kind} → ${text.slice(0, 60)}`, text: `Output: \`${text.slice(0, 200)}\``, kind: 'stack', icon: '🖨️' });
        return undefined;
      });
    B.set('console', obj('console', { log: log('log'), info: log('info'), warn: log('warn'), error: log('error') }));
    const M = {};
    for (const k of ['floor', 'ceil', 'round', 'abs', 'sqrt', 'trunc', 'sign', 'log2', 'sin', 'cos']) M[k] = nf(k, (t, [x]) => Math[k](sim.toNum(x)));
    M.max = nf('max', (t, a) => Math.max(...a.map((x) => sim.toNum(x))));
    M.min = nf('min', (t, a) => Math.min(...a.map((x) => sim.toNum(x))));
    M.pow = nf('pow', (t, [a, b]) => Math.pow(sim.toNum(a), sim.toNum(b)));
    M.random = nf('random', () => Math.random());
    M.PI = Math.PI;
    B.set('Math', obj('Math', M));
    const ArrayCtor = nf(
      'Array',
      (t, args, node) => ArrayCtor.ctor(args, node),
      {
        ctor: (args, node) => {
          if (args.length === 1 && typeof args[0] === 'number') {
            const n = args[0];
            if (!Number.isInteger(n) || n < 0 || n > 100000) sim.throwError('RangeError', 'Invalid array length (model max 100000)', node);
            const a = sim.makeArray(new Array(n).fill(HOLE), n > 0 ? 'HOLEY_SMI_ELEMENTS' : 'PACKED_SMI_ELEMENTS');
            const key = `newarr:${node.start}`;
            if (!sim.once.has(key) && n > 0) {
              sim.once.add(key);
              sim.event(node, 'elements', { title: `new Array(${n}) → HOLEY_SMI_ELEMENTS`, text: bi(`\`new Array(${n})\` is created with ${n} **holes** → kind **HOLEY_SMI_ELEMENTS** from the start. Even if you fill every slot later it stays HOLEY (one-way). Tip: \`[]\` + \`push\` stays PACKED.`, `\`new Array(${n})\` ${n} **holes** ke saath banta hai → kind **HOLEY_SMI_ELEMENTS** shuru se hi. Baad mein sab slots bhar bhi do, tab bhi HOLEY hi rahega (one-way). Tip: \`[]\` + \`push\` se PACKED rehta hai.`), kind: 'warn', icon: '📦', focus: { map: a.map.id, obj: a.id } });
            }
            return a;
          }
          return sim.makeArray(args.slice());
        },
      }
    );
    ArrayCtor.props.set('isArray', nf('isArray', (t, [x]) => x instanceof MObj && x.kind === 'array'));
    ArrayCtor.protoObj = this.ArrayPrototype;
    B.set('Array', ArrayCtor);
    B.set('Object', obj('Object', { keys: nf('keys', (t, [o]) => sim.makeArray(o instanceof MObj ? [...(o.elements ? o.elements.map((_, i) => String(i)) : []), ...(o.indexed ? o.indexed.keys() : []), ...o.props.keys()] : [])) }));
    B.set('Number', nf('Number', (t, [x]) => sim.toNum(x)));
    B.get('Number').props.set('isInteger', nf('isInteger', (t, [x]) => Number.isInteger(x)));
    B.set('String', nf('String', (t, [x]) => sim.toStr(x)));
    B.set('Boolean', nf('Boolean', (t, [x]) => truthy(x)));
    B.set('parseInt', nf('parseInt', (t, [x, r]) => parseInt(sim.toStr(x), r)));
    B.set('parseFloat', nf('parseFloat', (t, [x]) => parseFloat(sim.toStr(x))));
    B.set('isNaN', nf('isNaN', (t, [x]) => Number.isNaN(sim.toNum(x))));
    for (const type of ['Error', 'TypeError', 'RangeError']) {
      const E = nf(type, (t, [m]) => sim.makeError(type, m === undefined ? '' : sim.toStr(m)), { ctor: ([m]) => sim.makeError(type, m === undefined ? '' : sim.toStr(m)) });
      E.protoObj = this.ErrorPrototype;
      B.set(type, E);
    }
    B.set('JSON', obj('JSON', { stringify: nf('stringify', (t, [v]) => sim.jsonStr(v)) }));
    B.set('Date', obj('Date', { now: nf('now', () => Date.now()) }));
    B.set('globalThis', obj('globalThis', {}));
  }

  jsonStr(v, depth = 0) {
    if (depth > 20) return 'null';
    if (v instanceof MFunc || v === undefined) return undefined;
    if (v instanceof MObj) {
      if (v.elements) return `[${v.elements.map((x) => (x === HOLE || x === undefined || x instanceof MFunc ? 'null' : this.jsonStr(x, depth + 1))).join(',')}]`;
      const parts = [];
      for (const [k, x] of v.props) {
        const s = this.jsonStr(x, depth + 1);
        if (s !== undefined) parts.push(`${JSON.stringify(k)}:${s}`);
      }
      return `{${parts.join(',')}}`;
    }
    return JSON.stringify(v);
  }
}

/* ================================================================== helpers */

function truthy(v) {
  if (v instanceof MObj) return true;
  return !!v;
}
function strictEq(a, b) {
  return a === b;
}
function isFnNode(n) {
  return n && (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression');
}
function keyName(k) {
  return k.type === 'Identifier' ? k.name : String(k.value);
}
function isIndexKey(k) {
  return /^(0|[1-9]\d{0,8})$/.test(String(k));
}
function valueKind(v) {
  if (isSmi(v)) return 'SMI';
  if (typeof v === 'number') return 'DOUBLE';
  return 'ELEMENTS';
}
function baseOf(kind) {
  return kind.includes('SMI') ? 'SMI' : kind.includes('DOUBLE') ? 'DOUBLE' : 'ELEMENTS';
}
function kindName(rank, holey) {
  const base = ['SMI_ELEMENTS', 'DOUBLE_ELEMENTS', 'ELEMENTS'][rank];
  return `${holey ? 'HOLEY' : 'PACKED'}_${base}`;
}
/** Short explanation of an elements kind in the current language (call at render time or inside both()). */
export function kindExplain(k) {
  const m = {
    PACKED_SMI_ELEMENTS: L('Only small integers (Smi), no holes — the **fastest** kind.', 'Sab small integers (Smi), koi hole nahi — **sabse fast** kind.'),
    HOLEY_SMI_ELEMENTS: L('Smis + **holes**: every read risks a hole check + a prototype chain lookup.', 'Smis + **holes**: har read pe hole-check + prototype chain lookup ka risk.'),
    PACKED_DOUBLE_ELEMENTS: L('An array of unboxed **doubles** (8-byte floats, no separate HeapNumber objects).', 'Unboxed **doubles** ka array (8-byte floats, alag HeapNumber objects nahi).'),
    HOLEY_DOUBLE_ELEMENTS: L('Doubles + holes (a hole is marked with a special NaN bit pattern).', 'Doubles + holes (hole ek special NaN bit-pattern se mark hota hai).'),
    PACKED_ELEMENTS: L('Generic: any JS value (tagged pointers) — the most general, least specialized kind.', 'Generic: koi bhi JS value (tagged pointers) — sabse general, kam specialized.'),
    HOLEY_ELEMENTS: L('Generic + holes — the slowest fast-elements kind.', 'Generic + holes — sabse slow fast-elements kind.'),
  };
  return m[k] || '';
}
function valueRepr(v) {
  if (isSmi(v)) return L('Smi (tagged small integer, no heap allocation)', 'Smi (tagged small integer, heap allocation nahi)');
  if (typeof v === 'number') return Object.is(v, -0) ? L('HeapNumber (-0 cannot be a Smi)', 'HeapNumber (-0 Smi nahi ho sakta)') : 'HeapNumber (boxed double)';
  if (typeof v === 'string') return 'String (heap object)';
  if (typeof v === 'boolean' || v === null || v === undefined) return 'Oddball (true/false/null/undefined — read-only singletons)';
  if (v instanceof MFunc) return 'JSFunction (closure)';
  if (v instanceof MObj) return v.elements ? `JSArray (${v.map.elementsKind})` : `JSObject (Map M${v.map.id})`;
  return typeof v;
}
function tierLabel(t) {
  return { lazy: 'lazy (never compiled)', IGNITION: 'Ignition', SPARKPLUG: 'Sparkplug', MAGLEV: 'Maglev', TURBOFAN: 'TurboFan' }[t] || t;
}
export { tierLabel };

function chainText(map, maps) {
  const parts = [];
  let m = map;
  while (m && m.parent != null) {
    parts.unshift(`+${m.via}`);
    m = maps.get(m.parent);
  }
  return `${m ? m.rootLabel : '?'} → ${parts.join(' → ')} = **M${map.id}**`;
}

// The text helpers below use L(): call them inside both() (or at render time).
function describeAssumption(s, sim) {
  if (s.kind === 'binop' || s.kind === 'compare') {
    const h = hintName(s.hint);
    const what = {
      None: L('no feedback → soft deopt on this path', 'koi feedback nahi → is path pe soft deopt'),
      SignedSmall: 'Smi (int32) fast path + overflow check',
      Number: 'float64 math',
      NumberOrOddball: 'float64 (undefined/null/bool → number conversion)',
      String: 'string concat/compare fast path',
      Any: L('generic (slow) stub — no deopt', 'generic (slow) stub — koi deopt nahi'),
    }[h];
    return `\`${s.label}\` → **${h}**: ${what}`;
  }
  if (s.kind === 'call') return `\`${s.label}\` → call target ${s.targets?.length ? s.targets.join(', ') : L('(never ran)', '(kabhi chala nahi)')}`;
  const st = icState(s);
  if (st === 'uninitialized') return L(`\`${s.label}\` → **uninitialized** (never ran) → soft deopt if it ever runs`, `\`${s.label}\` → **uninitialized** (kabhi chala nahi) → agar chala toh soft deopt`);
  if (st === 'megamorphic') return L(`\`${s.label}\` → **megamorphic** → generic lookup (stub cache), no deopt`, `\`${s.label}\` → **megamorphic** → generic lookup (stub cache), deopt nahi`);
  const ms = s.maps.map((id) => `M${id}`).join(', ');
  const m0 = sim.maps.get(s.maps[0]);
  const prop = s.kind === 'load' || s.kind === 'store' ? s.label.split('.').pop() : null;
  const f = prop && m0 ? m0.props.find((p) => p.name === prop) : null;
  return `\`${s.label}\` → **${st}** [${ms}] → map check${s.maps.length > 1 ? 's' : ''}${f ? ` + direct load from field ${f.field} (${f.location})` : ''}`;
}

function binDeoptReason(as, op, a, b, r, kind) {
  const soft = { text: kind === 'compare' ? 'Insufficient type feedback for compare operation' : 'Insufficient type feedback for binary operation', soft: true };
  if (!as || !as.executed || !as.hint) return soft;
  const h = hintName(as.hint);
  if (h === 'Any') return null;
  if (h === 'SignedSmall') {
    if (!isSmi(a) || !isSmi(b)) return { text: 'not a Smi' };
    if (kind === 'binop') {
      if (op === '/' || op === '%') {
        if (b === 0) return { text: 'division by zero' };
        if (op === '/' && !Number.isInteger(r)) return { text: 'lost precision' };
      }
      if (Object.is(r, -0)) return { text: 'minus zero' };
      if (!isSmi(r) && Number.isInteger(r)) return { text: 'overflow' };
    }
    return null;
  }
  if (h === 'Number') return typeof a === 'number' && typeof b === 'number' ? null : { text: 'not a Number or Oddball' };
  if (h === 'NumberOrOddball') return (typeof a === 'number' || isOddball(a)) && (typeof b === 'number' || isOddball(b)) ? null : { text: 'not a Number or Oddball' };
  if (h === 'String') return typeof a === 'string' && typeof b === 'string' ? null : { text: 'not a String' };
  return null;
}

function deoptWhy(reason, site, sim) {
  const maps = site.maps.map((id) => `M${id}`).join(', ');
  if (reason === 'wrong map') return L(`The optimized code only had map checks for these shapes: [${maps}] — the new object has a different Map.`, `Optimized code ne sirf in shapes ke liye map-check lagaya tha: [${maps}] — naya object kisi aur Map ka nikla.`);
  if (reason === 'not a Smi') return L('The feedback was **SignedSmall**, so TurboFan generated an int32 add/compare; now an operand is not a Smi (a double/string arrived).', 'Feedback **SignedSmall** tha, isliye TurboFan ne int32 add/compare banaya; ab operand Smi nahi hai (double/string aaya).');
  if (reason === 'overflow') return L('The result of Smi + Smi left the Smi range (the int32 overflow check failed).', 'Smi + Smi ka result Smi range se bahar gaya (int32 overflow check fail).');
  if (reason === 'not a Number or Oddball') return L('The feedback was **Number** (float64 math); now a non-number (e.g. a string/object) arrived.', 'Feedback **Number** tha (float64 math), ab ek non-number (e.g. string/object) aaya.');
  if (reason === 'not a String') return L('The feedback was **String**; now a non-string arrived.', 'Feedback **String** tha, ab non-string aaya.');
  if (/Insufficient type feedback/.test(reason)) return L('This code path **never ran** before optimization (no feedback), so the compiler only put a deopt point here.', 'Ye code path optimization ke waqt **kabhi chala hi nahi tha** (koi feedback nahi), isliye compiler ne yahan sirf ek deopt point rakha tha.');
  if (reason === 'wrong call target') return L('The call site was monomorphic (a single function); now a different function was called.', 'Call site monomorphic tha (ek hi function), ab koi aur function call hua.');
  if (reason === 'out of bounds') return L('The optimized code assumed the index is always inside the array; now a read went past `length`.', 'Optimized code ne maan liya tha ki index hamesha array ke andar hoga; ab `length` se bahar read hua.');
  if (reason === 'lost precision' || reason === 'division by zero' || reason === 'minus zero') return L('The Smi division result is no longer an integer / is -0 / divides by zero.', 'Smi division ka result integer nahi raha / -0 / divide-by-zero.');
  return '';
}

function icText(s, before, after, map, sim) {
  const kindWord = { load: 'property load', store: 'property store', 'keyed-load': 'keyed (element) load', 'keyed-store': 'keyed (element) store' }[s.kind] || s.kind;
  const ms = s.maps.map((id) => `M${id}`).join(', ');
  const mLabel = map.hidden ? map.label : `M${map.id}`;
  if (after === 'monomorphic')
    return L(
      `\`${s.label}\` (${kindWord}, \`${s.fsName}\` line ${s.line}) saw its first shape: **${mLabel}** → **monomorphic** IC. This site can now run with a single map check + a fixed-offset load — **the fastest**. The optimizing compiler will rely on this feedback.`,
      `\`${s.label}\` (${kindWord}, \`${s.fsName}\` line ${s.line}) ne pehla shape dekha: **${mLabel}** → **monomorphic** IC. Ab ye site sirf ek map-check + fixed-offset load se chal sakti hai — **sabse fast**. Optimizing compiler isi feedback pe bharosa karega.`
    );
  if (after === 'polymorphic')
    return L(
      `A new shape **${mLabel}** arrived → the IC is now **polymorphic** (${s.maps.length} maps: ${ms}). Every access checks a short list of maps (max ${T.POLY_MAX}). A bit slower, but still optimizable.`,
      `Naya shape **${mLabel}** aaya → IC ab **polymorphic** (${s.maps.length} maps: ${ms}). Har access pe maps ki chhoti list check hoti hai (max ${T.POLY_MAX}). Thoda slow, par abhi bhi optimize ho sakta hai.`
    );
  if (after === 'megamorphic')
    return L(
      `More than ${T.POLY_MAX} shapes → **megamorphic**! V8 no longer tracks maps per site; it uses the global **megamorphic stub cache** (hash lookup) — slow, and TurboFan cannot specialize here (but it does not deopt either). Fix: give your objects one consistent shape.`,
      `${T.POLY_MAX} se zyada shapes → **megamorphic**! V8 ab per-site maps track nahi karta; global **megamorphic stub cache** (hash lookup) use hota hai — slow, aur TurboFan yahan specialization nahi kar sakta (par deopt bhi nahi hota). Fix: objects ko ek consistent shape do.`
    );
  return `${before} → ${after}`;
}

function binText(s, before, after, a, b, op) {
  const types = `${valueRepr(a).split(' ')[0]} ${op} ${valueRepr(b).split(' ')[0]}`;
  const m = {
    SignedSmall: L(
      'both operands are **Smis** (small integers) → TurboFan can turn this into a plain **int32 machine instruction** (+ an overflow check for arithmetic).',
      'dono operands **Smi** (small integers) → TurboFan isko seedha **int32 machine instruction** (+ arithmetic pe overflow check) bana sakta hai.'
    ),
    Number: L('now **doubles** arrived too (or a Smi overflow) → float64 math is needed; code optimized for SignedSmall will now deopt with "not a Smi".', 'ab **doubles** bhi aaye (ya Smi overflow) → float64 math chahiye; SignedSmall pe optimized code ab "not a Smi" pe deopt hoga.'),
    NumberOrOddball: L('`undefined`/`null`/booleans arrived too → float64 with number conversion.', '`undefined`/`null`/boolean bhi aaye → number conversion ke saath float64.'),
    String: L('both are **strings** → string concatenation fast path.', 'dono **strings** → string concatenation fast path.'),
    Any: L('mixed types (e.g. string + number) → **Any**: generic slow path, no specialization.', 'mixed types (e.g. string + number) → **Any**: generic slow path, specialization nahi.'),
  };
  return L(
    `\`${s.label}\` (\`${s.fsName}\` line ${s.line}): **BinaryOperation/Compare feedback** ${before} → **${after}** (${types}): ${m[after] || ''}\nThe feedback lattice only goes **up** (None → SignedSmall → Number → … → Any), never back.`,
    `\`${s.label}\` (\`${s.fsName}\` line ${s.line}) ka **BinaryOperation/Compare feedback** ${before} → **${after}** (${types}): ${m[after] || ''}\nFeedback lattice sirf **upar** jaata hai (None → SignedSmall → Number → … → Any), kabhi wapas nahi.`
  );
}

function inferName(node) {
  return node.id?.name || null;
}

function usesArguments(fnode) {
  if (fnode._usesArgs !== undefined) return fnode._usesArgs;
  let found = false;
  walkNoFns(fnode.body, (n) => {
    if (n.type === 'Identifier' && n.name === 'arguments') found = true;
  });
  fnode._usesArgs = found;
  return found;
}

function nearestFn(scope) {
  let s = scope;
  while (s && !s.isFn) s = s.parent;
  return s || scope;
}

function patternNames(p) {
  if (p.type === 'Identifier') return [p.name];
  return [];
}

/** var declarations (not inside nested functions) */
function collectVarNames(node, out) {
  if (!node || typeof node.type !== 'string') return;
  if (isFnNode(node) || node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
  if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const d of node.declarations) for (const n of patternNames(d.id)) out.add(n);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'range') continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => collectVarNames(c, out));
    else if (v && typeof v.type === 'string' && !/Expression$/.test(v.type)) collectVarNames(v, out);
  }
}

/** walk without entering nested non-arrow functions */
function walkNoFns(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'range') continue;
    const v = node[k];
    const go = (c) => {
      if (!c || typeof c.type !== 'string') return;
      if (c.type === 'FunctionExpression' || c.type === 'FunctionDeclaration' || c.type === 'ClassDeclaration' || c.type === 'ClassExpression') return;
      walkNoFns(c, visit);
    };
    if (Array.isArray(v)) v.forEach(go);
    else go(v);
  }
}

/** every function node in source order with its V8-ish name */
function walkFns(ast, cb, code = '') {
  const isPife = (node, parent, key) => {
    if (node.type !== 'FunctionExpression' || !code) return false;
    if (parent && (parent.type === 'CallExpression' || parent.type === 'NewExpression') && key === 'arguments') return false;
    let i = node.start - 1;
    while (i >= 0 && /\s/.test(code[i])) i--;
    return code[i] === '(';
  };
  const visit = (node, nameHint, parent = null, key = null) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') cb(node, node.id?.name || nameHint, isPife(node, parent, key));
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      const cname = node.id?.name || nameHint;
      for (const el of node.body.body) {
        if (el.type === 'MethodDefinition') {
          if (el.kind === 'constructor') cb(el.value, cname);
          else visit(el.value, el.key?.name);
          continue;
        }
        if (el.value) visit(el.value);
      }
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'range') continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach((c) => visit(c, c && c.type === 'Property' ? null : undefined, node, k));
      else if (v && typeof v.type === 'string') {
        let hint;
        if (node.type === 'VariableDeclarator' && k === 'init' && node.id.type === 'Identifier') hint = node.id.name;
        else if (node.type === 'Property' && k === 'value' && !node.computed) hint = keyName(node.key);
        else if (node.type === 'AssignmentExpression' && k === 'right') hint = node.left.type === 'Identifier' ? node.left.name : node.left.type === 'MemberExpression' && !node.left.computed ? node.left.property.name : undefined;
        else if (node.type === 'MethodDefinition' && k === 'value') hint = node.key?.name;
        visit(v, hint, node, k);
      }
    }
  };
  visit(ast);
}

export { KINDS, HOLE };
