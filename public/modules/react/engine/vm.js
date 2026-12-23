// Virtual browser for the React lab: a deterministic event loop with a VIRTUAL clock.
//
//  - macrotasks: timers (setTimeout/setInterval), MessageChannel messages (React Scheduler), scripted
//    input events, the initial <script>. Picked in (time, seq) order.
//  - microtasks: REAL microtasks. After each virtual macrotask we hop over one real macrotask boundary so
//    every Promise callback / queueMicrotask (yours and React's) runs "inside" that virtual task.
//  - time only moves when something costs time: `slow(ms)` in your code, per-fiber render cost, commit
//    ops… → traces are deterministic and the tab never freezes.
//  - rendering opportunity: after a task in which React called requestPaint() (commit) and the DOM is
//    dirty → style/layout/paint (simplified: a real browser waits for the next vsync); rAF callbacks run
//    on ~16.7ms frame boundaries.
import { bi } from './text.js';
export const FRAME_MS = 1000 / 60;

const boundary = (() => {
  if (typeof setImmediate === 'function') return () => new Promise((r) => setImmediate(r));
  if (typeof MessageChannel === 'function') {
    const ch = new MessageChannel();
    const queue = [];
    ch.port1.onmessage = () => queue.shift()?.();
    return () =>
      new Promise((r) => {
        queue.push(r);
        ch.port2.postMessage(0);
      });
  }
  return () => new Promise((r) => setTimeout(r, 0));
})();

export class VirtualBrowser {
  constructor({ trace, onError } = {}) {
    this.now = 0;
    this.seq = 0;
    this.tasks = [];
    this.timerIds = 1;
    this.intervals = new Map();
    this.timers = new Map();
    this.rafQueue = [];
    this.rafId = 1;
    this.dirty = false;
    this.paintRequested = false;
    this.lastFrame = 0;
    this.currentTask = null;
    this.currentMicro = null;
    this.currentEvent = null;
    this.aborted = null;
    this.timeline = []; // append-only: {kind:'task'|'paint'|'frame'|'slice'|'input', ...}
    this.trace = trace || null;
    this.onError = onError || ((e) => console.error(e));
    this.taskCount = 0;
    this.running = false;
    this.busy = false;
    this.loops = 0;
  }

  /* ------------------------------------------------------------- time */
  cost(ms) {
    if (ms > 0 && Number.isFinite(ms)) this.now += ms;
  }
  nextFrameTime() {
    return (Math.floor(this.now / FRAME_MS + 1e-9) + 1) * FRAME_MS;
  }

  /* ------------------------------------------------------------- task sources */
  addTask(task) {
    task.seq = ++this.seq;
    task.id = task.id ?? task.seq;
    this.tasks.push(task);
    return task;
  }
  peekTask() {
    let best = null;
    for (const t of this.tasks) if (!best || t.time < best.time || (t.time === best.time && t.seq < best.seq)) best = t;
    return best;
  }
  removeTask(task) {
    const i = this.tasks.indexOf(task);
    if (i >= 0) this.tasks.splice(i, 1);
  }
  setTimeout(fn, ms = 0, ...args) {
    if (typeof fn !== 'function') throw new TypeError('setTimeout: callback must be a function (lab virtual timer)');
    const id = this.timerIds++;
    const delay = Math.max(0, Number(ms) || 0);
    const line = this.trace?.line?.() ?? null;
    const task = this.addTask({ kind: 'timer', time: this.now + delay, label: `setTimeout(${delay}ms)`, fn: () => fn(...args), timerId: id, line, scheduledAt: this.now });
    this.timers.set(id, task);
    this.trace?.vmEvent?.('timer-set', { id, delay, line, label: task.label });
    return id;
  }
  clearTimeout(id) {
    const t = this.timers.get(id);
    if (t) {
      this.removeTask(t);
      this.timers.delete(id);
    }
    this.intervals.delete(id);
  }
  setInterval(fn, ms = 0, ...args) {
    if (typeof fn !== 'function') throw new TypeError('setInterval: callback must be a function (lab virtual timer)');
    const id = this.timerIds++;
    const delay = Math.max(1, Number(ms) || 0);
    const line = this.trace?.line?.() ?? null;
    const schedule = () => {
      const task = this.addTask({
        kind: 'timer',
        time: this.now + delay,
        label: `setInterval(${delay}ms)`,
        timerId: id,
        line,
        fn: () => {
          if (!this.intervals.has(id)) return;
          schedule();
          fn(...args);
        },
      });
      this.timers.set(id, task);
    };
    this.intervals.set(id, true);
    schedule();
    this.trace?.vmEvent?.('timer-set', { id, delay, line, label: `setInterval(${delay}ms)` });
    return id;
  }
  clearInterval(id) {
    this.clearTimeout(id);
  }
  /** MessageChannel.postMessage — used by the React Scheduler */
  postMessage(fn, label = 'MessageChannel message') {
    return this.addTask({ kind: 'message', time: this.now, label, fn });
  }
  queueMicrotask(fn, label = 'microtask') {
    queueMicrotask(() => {
      const prev = this.currentMicro;
      this.currentMicro = label;
      try {
        fn();
      } catch (err) {
        this.onError(err, { where: label });
      } finally {
        this.currentMicro = prev;
      }
    });
  }
  requestAnimationFrame(cb) {
    const id = this.rafId++;
    this.rafQueue.push({ id, cb });
    return id;
  }
  cancelAnimationFrame(id) {
    this.rafQueue = this.rafQueue.filter((r) => r.id !== id);
  }
  requestPaint() {
    this.paintRequested = true;
  }
  markDirty() {
    this.dirty = true;
  }
  /** a scripted input event at a given virtual time */
  scheduleEvent(time, label, fn, meta = {}) {
    return this.addTask({ kind: 'event', time, label, fn, ...meta, scheduledAt: time });
  }
  abort(reason) {
    if (!this.aborted) {
      this.aborted = reason;
      this.trace?.vmEvent?.('abort', { reason });
    }
  }
  pendingTimers() {
    return this.tasks.filter((t) => t.kind === 'timer' || t.kind === 'event');
  }

  /* ------------------------------------------------------------- the loop */
  async runTask(task) {
    this.currentTask = task;
    task.start = this.now;
    this.loops = 0;
    this.trace?.taskStart?.(task);
    try {
      task.fn();
    } catch (err) {
      this.onError(err, { where: task.label, task });
    }
    task.syncEnd = this.now;
    task.phase = 'microtasks';
    await boundary();
    task.end = this.now;
    this.timeline.push({ kind: 'task', taskKind: task.kind, label: task.label, start: task.start, end: task.end, id: task.id, inputAt: task.kind === 'event' ? task.scheduledAt : undefined });
    this.trace?.taskEnd?.(task);
    this.currentTask = null;
    this.taskCount++;
  }

  /** a task whose synchronous part runs right now (inside a real DOM event listener) */
  beginExternalTask(kind, label, meta = {}) {
    const task = { kind, label, time: this.now, seq: ++this.seq, ...meta };
    task.id = task.seq;
    this.currentTask = task;
    task.start = this.now;
    this.loops = 0;
    this.trace?.taskStart?.(task);
    return task;
  }
  async endExternalTask(task) {
    task.syncEnd = this.now;
    task.phase = 'microtasks';
    await boundary();
    task.end = this.now;
    this.timeline.push({ kind: 'task', taskKind: task.kind, label: task.label, start: task.start, end: task.end, id: task.id, inputAt: task.inputAt });
    this.trace?.taskEnd?.(task);
    this.currentTask = null;
    this.taskCount++;
  }

  async renderFrame(reason) {
    const start = this.now;
    if (this.rafQueue.length) {
      const q = this.rafQueue;
      this.rafQueue = [];
      const task = { kind: 'raf', label: 'requestAnimationFrame callbacks', seq: ++this.seq, start: this.now };
      task.id = task.seq;
      this.currentTask = task;
      this.trace?.taskStart?.(task);
      for (const r of q) {
        try {
          r.cb(this.now);
        } catch (err) {
          this.onError(err, { where: 'requestAnimationFrame' });
        }
      }
      await boundary();
      task.end = this.now;
      this.trace?.taskEnd?.(task);
      this.currentTask = null;
    }
    if (this.dirty) {
      const pStart = this.now;
      this.trace?.paint?.({ start: pStart, reason });
      this.cost(1);
      this.timeline.push({ kind: 'paint', start: pStart, end: this.now, reason });
    } else if (start !== this.now) {
      this.timeline.push({ kind: 'frame', start, end: this.now });
    }
    this.dirty = false;
    this.paintRequested = false;
    this.lastFrame = this.now;
  }

  /**
   * Drain the virtual event loop.
   * @param {{until?:number, maxTasks?:number, realMs?:number}} o  `until` = virtual-time horizon for timers/events
   */
  async run({ until = Infinity, maxTasks = 4000, realMs = 12000 } = {}) {
    if (this.running) return;
    this.running = true;
    this.busy = true;
    const realStart = Date.now();
    let count = 0;
    try {
      while (!this.aborted) {
        if (this.trace?.full) {
          this.abort(bi('The trace got too long (step limit). Maybe an infinite loop — or lower the detail level.', 'Trace bahut lamba ho gaya (step limit). Shayad infinite loop hai, ya Detail level kam karo.'));
          break;
        }
        if (Date.now() - realStart > realMs) {
          this.abort(bi('The simulation exceeded the real-time limit — infinite loop?', 'Simulation ne real time limit cross kar di — infinite loop?'));
          break;
        }
        if (this.dirty && this.paintRequested) {
          await this.renderFrame('requestPaint');
          continue;
        }
        const next = this.peekTask();
        const frameAt = this.nextFrameTime();
        if (!next) {
          if (this.dirty || this.rafQueue.length) {
            this.now = Math.max(this.now, frameAt);
            await this.renderFrame('vsync');
            continue;
          }
          break;
        }
        if (next.time > this.now) {
          if ((this.dirty || this.rafQueue.length) && frameAt <= next.time) {
            this.now = Math.max(this.now, frameAt);
            await this.renderFrame('vsync');
            continue;
          }
          if (next.kind !== 'message' && next.time > until) break;
          this.now = next.time;
        }
        this.removeTask(next);
        if (next.kind === 'timer' && !this.intervals.has(next.timerId)) this.timers.delete(next.timerId);
        await this.runTask(next);
        if (++count > maxTasks) {
          this.abort(bi(`More than ${maxTasks} tasks — simulation stopped (infinite loop?).`, `${maxTasks} se zyada tasks — simulation rok di (infinite loop?).`));
          break;
        }
      }
    } finally {
      this.running = false;
      this.busy = false;
    }
  }
}
