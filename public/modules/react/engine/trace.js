// Tracer: receives instrumentation events from the reconciler / scheduler / virtual browser and
// records immutable snapshots ("steps") for the Player. Fiber snapshots are cached per fiber object
// and reused while the fiber's traced fields don't change (structural sharing keeps memory small).
import {
  HostRoot, HostComponent, HostText, FunctionComponent, SimpleMemoComponent, MemoComponent, ContextProvider,
  SuspenseComponent, OffscreenComponent, Fragment, LazyComponent,
  TAG_NAMES, HookHasEffect, HookLayout, HookPassive, laneName, lanesToNames, flagNames, REACT_ELEMENT_TYPE, NoLanes,
} from './constants.js';
import { getComponentName, short, actionText, isComponentFiber } from './reconciler.js';
import { bi } from './text.js';

const fnName = (t) => (t && (t.displayName || t.name)) || 'Anonymous';

export function elementTree(node, depth = 0, budget = { n: 60 }) {
  if (budget.n-- <= 0) return { text: '…' };
  if (node == null || typeof node === 'boolean') return null;
  if (typeof node === 'string' || typeof node === 'number') return { text: String(node) };
  if (Array.isArray(node)) return { list: true, children: node.map((c) => elementTree(c, depth + 1, budget)).filter(Boolean) };
  if (node.$$typeof !== REACT_ELEMENT_TYPE) return { text: short(node) };
  const t = node.type;
  const typeName =
    typeof t === 'string' ? t : typeof t === 'function' ? t.displayName || t.name || 'Anonymous' : typeof t === 'symbol' ? (t.description || '').replace('react.', '') : t?.$$typeof ? (t._context ? `${t._context.displayName || 'Context'}.${String(t.$$typeof.description).includes('provider') ? 'Provider' : 'Consumer'}` : t.type ? `memo(${t.type.name})` : 'Lazy') : '?';
  const props = {};
  for (const k of Object.keys(node.props || {})) if (k !== 'children') props[k] = short(node.props[k], 1);
  const kids = node.props?.children;
  let children = [];
  if (depth < 6 && kids !== undefined) {
    const arr = Array.isArray(kids) ? kids : [kids];
    children = arr.map((c) => elementTree(c, depth + 1, budget)).filter(Boolean);
  }
  return { type: typeName, host: typeof t === 'string', key: node.key, props, children, line: node._line };
}


/** JSON-ish deep copy for the inspector (bounded, cycle-safe) */
export function toPlain(v, depth = 0, seen = new WeakSet()) {
  if (v === null || v === undefined) return v;
  const t = typeof v;
  if (t === 'string' || t === 'number' || t === 'boolean') return v;
  if (t === 'bigint') return `${v}n`;
  if (t === 'symbol') return v.toString();
  if (t === 'function') return `ƒ ${v.name || 'anonymous'}()`;
  if (v.$$typeof === REACT_ELEMENT_TYPE) return `<${typeof v.type === 'string' ? v.type : fnName(v.type?.type ?? v.type)}${v.key != null ? ` key="${v.key}"` : ''} />`;
  if (typeof Node !== 'undefined' && v instanceof Node) return `<${v.localName || '#text'}> (DOM node)`;
  if (typeof v.then === 'function') return `Promise {${v.status || 'pending'}}`;
  if (seen.has(v)) return '[circular]';
  if (depth > 3) return Array.isArray(v) ? `Array(${v.length})` : '{…}';
  seen.add(v);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => toPlain(x, depth + 1, seen));
  const out = {};
  let n = 0;
  for (const k of Object.keys(v)) {
    if (n++ > 40) {
      out['…'] = `${Object.keys(v).length - 40} more`;
      break;
    }
    out[k] = toPlain(v[k], depth + 1, seen);
  }
  return out;
}

function listOfCircular(last) {
  const out = [];
  if (!last) return out;
  const first = last.next;
  let u = first;
  let guard = 0;
  do {
    out.push({ id: u._id, lane: laneName(u.lane), laneBits: u.lane, action: actionText(u.action), eager: u.hasEagerState ? short(u.eagerState) : null, line: u._line ?? null });
    u = u.next;
  } while (u && u !== first && ++guard < 200);
  return out;
}

function hookSnapshot(fiber) {
  const out = [];
  let h = fiber.memoizedState;
  let i = 1;
  let guard = 0;
  while (h && typeof h === 'object' && 'next' in h && guard++ < 100) {
    const kind = h._kind || 'hook';
    const item = { i, kind, line: h._line ?? null };
    const ms = h.memoizedState;
    if (h.queue) {
      item.value = short(ms);
      item.valueTree = toPlain(ms);
      item.baseState = short(h.baseState);
      item.queue = listOfCircular(h.queue.pending);
      item.interleaved = listOfCircular(h.queue.interleaved);
      item.baseQueue = listOfCircular(h.baseQueue);
      item.lastRendered = short(h.queue.lastRenderedState);
    } else if (ms && typeof ms === 'object' && 'tag' in ms && 'create' in ms) {
      item.effect = {
        hasEffect: !!(ms.tag & HookHasEffect),
        type: ms.tag & HookLayout ? 'layout' : ms.tag & HookPassive ? 'passive' : 'other',
        deps: ms.deps ? ms.deps.map((d) => short(d)) : null,
        hasDestroy: typeof ms.destroy === 'function',
      };
      item.value = item.effect.deps ? `deps [${item.effect.deps.join(', ')}]` : 'no deps (har render)';
    } else if (kind === 'useMemo' || kind === 'useCallback') {
      item.value = short(ms?.[0]);
      item.valueTree = toPlain(ms?.[0]);
      item.deps = ms?.[1] ? ms[1].map((d) => short(d)) : null;
    } else if (kind === 'useRef') {
      item.value = `{ current: ${short(ms?.current)} }`;
      item.valueTree = toPlain(ms);
    } else {
      item.value = short(ms);
    }
    out.push(Object.freeze(item));
    h = h.next;
    i++;
  }
  return out;
}

function propsPreview(fiber) {
  const p = fiber.pendingProps ?? fiber.memoizedProps;
  if (fiber.tag === HostText) return JSON.stringify(String(p));
  if (p == null || typeof p !== 'object') return '';
  if (fiber.tag === Fragment) return Array.isArray(p) ? `${p.length} children` : '';
  const parts = [];
  for (const k of Object.keys(p)) {
    if (k === 'children') {
      const c = p.children;
      if (typeof c === 'string' || typeof c === 'number') parts.push(`children: ${JSON.stringify(String(c))}`);
      continue;
    }
    if (parts.length > 4) {
      parts.push('…');
      break;
    }
    parts.push(`${k}: ${short(p[k], 1)}`);
  }
  return parts.join(', ');
}

/**
 * @param {{level:number, maxSteps:number, getLine:()=>number, componentLine:(fn)=>number}} opts
 */
export class Tracer {
  constructor({ level = 2, maxSteps = 4000, getLine = () => null } = {}) {
    this.level = level;
    this.maxSteps = maxSteps;
    this.getLine = getLine;
    this.steps = [];
    this.full = false;
    this.console = [];
    this.domOps = [];
    this.renderLog = [];
    this.commits = [];
    this.effectRuns = [];
    this.slices = [];
    this.updates = [];
    this.vmEvents = [];
    this.passes = [];
    this.cache = new WeakMap();
    this.prevFibers = null;
    this.prevFiberList = null;
    this.domVersion = 0;
    this.domSnapVersion = -1;
    this.domSnap = null;
    this.phase = 'idle';
    this.commitPhase = null;
    this.committing = false;
    this.currentCommit = null;
    this.renderPass = null;
    this.passStatus = new Map(); // fiber pair → 'begun' | 'done'
    this.passStatusVersion = 0;
    this.passStatusSnap = null;
    this.passStatusSnapVersion = -1;
    this.pendingConsole = 0;
    // wired later
    this.reconciler = null;
    this.scheduler = null;
    this.vm = null;
    this.host = null;
    this.container = null;
  }
  attach({ reconciler, scheduler, vm, host, container }) {
    Object.assign(this, { reconciler, scheduler, vm, host, container });
  }
  want(lvl) {
    return lvl <= this.level && !this.full;
  }
  line() {
    return this.getLine();
  }

  /* ------------------------------------------------------------- reconciler hooks */
  renderPassStart(info) {
    this.finishedPending = false;
    this.renderPass = info;
    this.passes.push(info);
    info.step = this.steps.length;
    this.passStatus = new Map();
    this.passStatusVersion++;
    this.phase = 'render';
  }
  renderPassEnd(info, how) {
    info.how = how;
    if (how === 'discarded') {
      for (const r of this.renderLog) if (r.pass === info.id) r.discarded = true;
    }
    this.phase = how === 'discarded' ? 'idle' : 'render-done';
    this.finishedPending = how !== 'discarded';
  }
  onBegin(fiber) {
    this.passStatus.set(fiber._pair, 'begun');
    this.passStatusVersion++;
  }
  onComplete(fiber) {
    this.passStatus.set(fiber._pair, 'done');
    this.passStatusVersion++;
  }
  slice(info) {
    this.slices.push({ ...info, lanesNames: lanesToNames(info.lanes) });
    this.vm?.timeline.push({ kind: 'slice', start: info.start, end: info.end, units: info.units, yielded: info.yielded, lanes: info.lanes, sync: !!info.sync });
  }
  componentRenderStart() {}
  componentRendered(fiber, { reasons, bailedOut, hookLog, renderPass }) {
    fiber._renderedPass = renderPass;
    if (fiber.alternate) fiber.alternate._renderedPassAlt = renderPass;
    this.renderLog.push({
      pass: renderPass,
      pair: fiber._pair,
      id: fiber._id,
      name: getComponentName(fiber),
      memo: fiber.tag === SimpleMemoComponent || fiber.tag === MemoComponent,
      reasons: reasons.map((r) => ({ ...r })),
      bailedOut,
      self: +(arguments[1].self ?? fiber._selfTime ?? 0).toFixed(3),
      t: this.vm?.now ?? 0,
      line: fiber._line,
      hooks: hookLog.map((h) => ({ kind: h.kind, op: h.op, value: h.value !== undefined ? short(h.value) : undefined, computed: h.computed, willRun: h.willRun, processed: h.processed?.length || 0 })),
      elements: arguments[1].children !== undefined ? elementTree(arguments[1].children) : null,
      commit: null,
      discarded: false,
      step: this.steps.length,
    });
  }
  componentBailout(fiber, why) {
    if (!isComponentFiber(fiber)) return;
    this.renderLog.push({ pass: this.renderPass?.id, pair: fiber._pair, id: fiber._id, name: getComponentName(fiber), skipped: true, why: why?.kind || 'bailout', memo: fiber.tag === SimpleMemoComponent || fiber.tag === MemoComponent, commit: null, t: this.vm?.now ?? 0, step: this.steps.length });
  }
  updateQueued({ fiber, update, mode, kind }) {
    this.updates.push({ id: update._id, pair: fiber._pair, name: getComponentName(fiber), lane: laneName(update.lane), laneBits: update.lane, action: actionText(update.action), mode, kind, t: this.vm?.now ?? 0, line: update._line, step: this.steps.length });
  }
  commitStart(info) {
    this.finishedPending = false;
    this.committing = true;
    this.swapped = false;
    this.phase = 'commit';
    this.currentCommit = { index: info.index, lanes: info.lanes, lanesNames: lanesToNames(info.lanes), start: info.start, renderPass: info.renderPass, domOpsFrom: this.domOps.length, effectsFrom: this.effectRuns.length, step: this.steps.length };
    this.commits.push(this.currentCommit);
    for (const r of this.renderLog) if (r.pass === info.renderPass && r.commit == null) r.commit = info.index;
  }
  commitEnd(info, finishedWork) {
    const c = this.currentCommit;
    if (!c) return;
    c.end = info.end;
    c.domOpsTo = this.domOps.length;
    c.flame = this.buildFlame(finishedWork, info.renderPass);
    const sumSelf = (nodes) => nodes.reduce((acc, n) => acc + n.self + sumSelf(n.children), 0);
    c.duration = +sumSelf(c.flame).toFixed(3);
    const ops = this.domOps.slice(c.domOpsFrom, c.domOpsTo);
    c.opCounts = ops.reduce((m, o) => ((m[o.op] = (m[o.op] || 0) + 1), m), {});
    this.committing = false;
  }
  buildFlame(root, pass) {
    const walk = (f) => {
      const kids = [];
      let c = f.child;
      while (c) {
        kids.push(...walk(c));
        c = c.sibling;
      }
      if (isComponentFiber(f) || f.tag === ContextProvider || f.tag === SuspenseComponent) {
        const rendered = f._renderedPass === pass;
        return [
          {
            pair: f._pair,
            name: getComponentName(f),
            rendered,
            self: rendered ? +(f._selfTime || 0).toFixed(3) : 0,
            actual: rendered ? +(f.actualDuration || 0).toFixed(3) : 0,
            base: +(f.treeBaseDuration || 0).toFixed(3),
            children: kids,
            kind: isComponentFiber(f) ? 'component' : 'other',
          },
        ];
      }
      return kids;
    };
    return walk(root);
  }
  effectRun({ fiber, kind, line, deletion, t }) {
    this.effectRuns.push({ pair: fiber._pair, name: getComponentName(fiber), kind, line, deletion, t, commit: this.commits.length ? this.commits[this.commits.length - 1].index : 0, step: this.steps.length });
  }
  passiveStart() {
    this.phase = 'passive';
  }
  passiveEnd() {
    this.phase = 'idle';
  }
  domOp(o) {
    this.domVersion++;
    this.vm?.markDirty();
    this.domOps.push({ op: o.op, desc: o.desc, id: o.fiber?._pair ?? null, name: o.fiber ? getComponentName(o.fiber) : '', t: this.vm?.now ?? 0, step: this.steps.length, commit: this.currentCommit?.index ?? null, detached: !!o.detached, node: o.fiber?.stateNode && this.host?.nodeId ? this.host.nodeId(o.fiber.stateNode) : o.fiber?.stateNode?.id ?? null });
  }

  /* ------------------------------------------------------------- vm hooks */
  taskStart(task) {
    if (task.kind === 'event' || task.kind === 'live') this.phase = 'event';
    if (task.kind === 'timer' && this.want(1)) {
      const at = task.time?.toFixed?.(1) ?? task.time;
      this.step(1, 'timer', {
        title: `Timer fire: ${task.label}`,
        text: bi(
          `The virtual clock reached **${at}ms** → the timer callback ran as a new **macrotask**. setState calls inside it go to **DefaultLane** (no React event is running).`,
          `Virtual clock **${at}ms** pe pahuncha → timer callback ek naya **macrotask** ban ke chala. Iske andar ke setState **DefaultLane** pe jaate hain (koi React event nahi chal raha).`
        ),
        kind: 'macro',
        line: task.line,
      });
    }
  }
  taskEnd() {
    this.finishedPending = false;
    if (this.phase === 'event' || this.phase === 'render-done') this.phase = 'idle';
  }
  paint({ start, reason }) {
    this.phase = 'paint';
    if (this.want(1))
      this.step(1, 'paint', {
        title: '🖌 Browser: style → layout → paint',
        text:
          reason === 'requestPaint'
            ? bi(
                'The main thread became free and React had called `requestPaint()` after the commit → the browser **painted** the new DOM **on screen**. The user now sees the new UI. (Simplified: a real browser paints at the next ~16.7ms vsync.)',
                'Main thread free hua aur React ne commit ke baad `requestPaint()` kiya tha → browser ne naya DOM **screen pe paint** kiya. Ab user ko naya UI dikh raha hai. (Simplified: real browser agle ~16.7ms vsync pe paint karta hai.)'
              )
            : bi('A frame boundary (vsync) arrived and the DOM was dirty → the browser painted.', 'Frame boundary (vsync) aaya aur DOM dirty tha → browser ne paint kiya.'),
        kind: 'render',
        phase: 'paint',
      });
    this.phase = 'idle';
  }
  vmEvent(type, data) {
    this.vmEvents.push({ type, ...data, t: this.vm?.now ?? 0 });
    if (type === 'abort' && this.want(1)) this.step(1, 'abort', { title: bi('⛔ Simulation stopped', '⛔ Simulation roki gayi'), text: data.reason, kind: 'err' }, true);
  }

  /* ------------------------------------------------------------- console */
  log(kind, text, { line = null, source = 'user' } = {}) {
    this.console.push({ kind, text, line, source, t: this.vm?.now ?? 0, step: this.steps.length });
  }

  /* ------------------------------------------------------------- snapshot */
  snapFiber(f) {
    const fp = [f.flags, f.subtreeFlags, f.lanes, f.childLanes, f.index, f.child, f.sibling, f.return, f.alternate, f.memoizedProps, f.pendingProps, f.memoizedState, f.updateQueue, f.stateNode, f.deletions ? f.deletions.length : -1, f.dependencies, f._hv, f.type, f.tag, f._why, f.actualDuration, f.key];
    const cached = this.cache.get(f);
    if (cached) {
      let same = true;
      const a = cached.fp;
      for (let i = 0; i < fp.length; i++)
        if (a[i] !== fp[i]) {
          same = false;
          break;
        }
      if (same) return cached.snap;
    }
    const isComp = f.tag === FunctionComponent || f.tag === SimpleMemoComponent || f.tag === MemoComponent;
    const snap = {
      id: f._id,
      pair: f._pair,
      tag: f.tag,
      tagName: TAG_NAMES[f.tag] || String(f.tag),
      name: getComponentName(f),
      key: f.key,
      flags: f.flags,
      flagNames: flagNames(f.flags),
      subtreeFlags: f.subtreeFlags,
      subtreeFlagNames: flagNames(f.subtreeFlags),
      lanes: f.lanes,
      childLanes: f.childLanes,
      index: f.index,
      child: f.child?._id ?? null,
      sibling: f.sibling?._id ?? null,
      ret: f.return?._id ?? null,
      alt: f.alternate?._id ?? null,
      props: propsPreview(f),
      propsTree: f.tag === HostText ? String(f.pendingProps) : toPlain(stripChildren(f.pendingProps ?? f.memoizedProps)),
      line: f._line ?? null,
      deletions: f.deletions ? f.deletions.map((d) => ({ id: d._id, name: getComponentName(d) })) : null,
      deps: f.dependencies?.firstContext ? ctxDeps(f.dependencies.firstContext) : null,
      memo: f.tag === SimpleMemoComponent || f.tag === MemoComponent,
      actualDuration: +(f.actualDuration || 0).toFixed(3),
      why: f._why ? { kind: f._why.kind, reasons: f._why.reasons?.map((r) => ({ ...r })) } : null,
    };
    if (isComp) snap.hooks = hookSnapshot(f);
    if (f.tag === HostRoot) snap.state = `{ element: ${short(f.memoizedState?.element)} }`;
    if (f.tag === SuspenseComponent) snap.state = f.memoizedState ? bi('SUSPENDED (fallback is showing)', 'SUSPENDED (fallback dikh raha)') : bi('null (content is showing)', 'null (content dikh raha)');
    if (f.tag === OffscreenComponent) snap.state = f.memoizedState ? 'hidden' : 'visible';
    if (f.tag === HostComponent || f.tag === HostText) {
      snap.dom = f.stateNode ? this.host?.describe?.(f.stateNode) ?? '(node)' : null;
      snap.domId = f.stateNode ? (this.host?.nodeId ? this.host.nodeId(f.stateNode) : f.stateNode.id) : null;
      if (f.tag === HostComponent && Array.isArray(f.updateQueue)) snap.updatePayload = payloadPreview(f.updateQueue);
    }
    if (isComp && f.updateQueue?.lastEffect) snap.effects = effectList(f.updateQueue.lastEffect);
    Object.freeze(snap);
    this.cache.set(f, { fp, snap });
    return snap;
  }

  snapTrees() {
    const ins = this.reconciler.inspect();
    const root = ins.roots[0];
    if (!root) return { fibers: {}, currentRoot: null, wipRoot: null };
    const list = [];
    const seen = new Set();
    const walk = (f) => {
      // iterative DFS over child/sibling
      const stack = [f];
      while (stack.length) {
        const n = stack.pop();
        if (!n || seen.has(n)) continue;
        seen.add(n);
        list.push(this.snapFiber(n));
        if (n.sibling) stack.push(n.sibling);
        if (n.child) stack.push(n.child);
        if (n.deletions) for (const d of n.deletions) stack.push(d);
      }
    };
    walk(root.current);
    const rendering = ins.workInProgressRoot !== null;
    const preSwap = this.committing && !this.swapped;
    const wipRootFiber = rendering || preSwap || this.finishedPending ? root.current.alternate : null;
    if (wipRootFiber) walk(wipRootFiber);
    let fibers;
    const prev = this.prevFiberList;
    if (prev && prev.length === list.length && prev.every((s, i) => s === list[i])) fibers = this.prevFibers;
    else {
      fibers = {};
      for (const s of list) fibers[s.id] = s;
      Object.freeze(fibers);
      this.prevFibers = fibers;
      this.prevFiberList = list;
    }
    if (this.passStatusSnapVersion !== this.passStatusVersion) {
      this.passStatusSnap = Object.freeze(Object.fromEntries(this.passStatus));
      this.passStatusSnapVersion = this.passStatusVersion;
    }
    return {
      fibers,
      currentRoot: root.current._id,
      wipRoot: wipRootFiber ? wipRootFiber._id : null,
      wipCursor: ins.workInProgress ? ins.workInProgress._id : null,
      passStatus: wipRootFiber ? this.passStatusSnap : null,
      root: {
        pendingLanes: root.pendingLanes,
        suspendedLanes: root.suspendedLanes,
        pingedLanes: root.pingedLanes,
        expiredLanes: root.expiredLanes,
        callbackPriority: root.callbackPriority,
        renderLanes: ins.renderLanes,
        renderPass: this.renderPass?.id ?? null,
      },
      ctx: { rendering: ins.isRendering, committing: ins.isCommitting, transition: ins.transitionActive, syncQueue: ins.syncQueueLength, pendingPassive: ins.pendingPassive, exitStatus: ins.exitStatus },
    };
  }

  snapDom() {
    if (!this.host || !this.container) return null;
    if (this.domSnapVersion !== this.domVersion || !this.domSnap || this._forceDom) {
      this.domSnap = deepFreeze(this.host.serialize(this.container));
      this.domSnapVersion = this.domVersion;
      this._forceDom = false;
    }
    return this.domSnap;
  }

  /** record a step (immutable snapshot) */
  step(lvl, kind, info = {}, force = false) {
    if (!force && !this.want(lvl)) return;
    if (this.steps.length >= this.maxSteps) {
      if (!this.full) {
        this.full = true;
        this.vm?.abort(
          bi(
            `Trace limit (${this.maxSteps} steps) — the rest of the simulation was not recorded. Lower the detail level or shorten the code.`,
            `Trace limit (${this.maxSteps} steps) — baaki simulation record nahi hua. Detail level kam karo ya code chhota karo.`
          )
        );
      }
      if (!force) return;
    }
    if (kind === 'commit-phase' && info.phase) this.phase = `commit:${info.phase}`;
    if (kind === 'swap') {
      this.phase = 'commit:after-swap';
      this.swapped = true;
    }
    if (kind === 'commit-phase' && info.phase === 'layout') this.phase = 'commit:layout';
    const trees = this.reconciler ? this.snapTrees() : null;
    const vm = this.vm;
    const task = vm?.currentTask;
    const s = {
      i: this.steps.length,
      lvl,
      kind,
      title: info.title || kind,
      text: info.text || '',
      k: info.kind || 'react',
      line: info.line ?? null,
      fiber: info.fiber ? info.fiber._id : null,
      pair: info.fiber ? info.fiber._pair : null,
      hookIndex: info.hookIndex ?? null,
      updateId: info.updateId ?? null,
      phase: info.phase ? (['before-mutation', 'mutation', 'layout', 'swap'].includes(info.phase) ? `commit:${info.phase}` : info.phase) : this.phase,
      t: vm ? +vm.now.toFixed(3) : 0,
      task: task ? { label: task.label, kind: task.kind, phase: task.phase || 'sync', start: task.start } : null,
      micro: vm?.currentMicro || null,
      trees,
      sched: this.scheduler ? this.scheduler.inspect() : null,
      macro: vm ? vm.tasks.slice().sort((a, b) => a.time - b.time || a.seq - b.seq).slice(0, 12).map((t) => ({ kind: t.kind, label: t.label, time: +t.time.toFixed(2) })) : [],
      dom: this.snapDom(),
      consoleLen: this.console.length,
      domOpsLen: this.domOps.length,
      renderLen: this.renderLog.length,
      updatesLen: this.updates.length,
      effectsLen: this.effectRuns.length,
      commitsLen: this.commits.length,
      slicesLen: this.slices.length,
      timelineLen: vm ? vm.timeline.length : 0,
      commit: this.currentCommit ? this.currentCommit.index : 0,
      committing: this.committing,
    };
    this.steps.push(s);
    return s;
  }
}

function stripChildren(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return p;
  if (!('children' in p)) return p;
  const { children, ...rest } = p;
  if (typeof children === 'string' || typeof children === 'number') return { ...rest, children };
  return { ...rest, children: Array.isArray(children) ? `[${children.length} children]` : short(children) };
}
function ctxDeps(first) {
  const out = [];
  let d = first;
  while (d) {
    out.push(d.context.displayName || d.context._name || 'Context');
    d = d.next;
  }
  return out;
}
function effectList(last) {
  const out = [];
  const first = last.next;
  let e = first;
  let g = 0;
  do {
    out.push({ kind: e._kind, hasEffect: !!(e.tag & HookHasEffect), line: e._line, hasDestroy: typeof e.destroy === 'function', deps: e.deps ? e.deps.map((d) => short(d)) : null });
    e = e.next;
  } while (e && e !== first && ++g < 50);
  return out;
}
function payloadPreview(p) {
  const out = [];
  for (let i = 0; i < p.length; i += 2) out.push(`${p[i]}: ${short(p[i + 1])}`);
  return out.length ? out.join(', ') : '(handlers only)';
}
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}
export { NoLanes };
