// Runtime Lab — step player (time-travel controls for a precomputed trace).
//
// Every simulation in the lab first records an array of `steps` (each step = a full snapshot of
// the state to draw + an explanation). The Player then lets you move through them freely:
// play / pause / step forward / step BACK / jump / continue-to-breakpoint / scrub.
//
//   const player = new Player({ onStep: (step, i, steps) => draw(step) });
//   container.append(player.root);
//   player.load(steps);                      // goes to step 0 and calls onStep
//   player.isBreak = (step) => editor.breakpoints.has(step.line);   // enables "⏩ continue"
//
// Keyboard (when focus isn't in an input): ← → step, Space play/pause, Home/End jump.
import { h, L, T } from './ui.js';

const SPEEDS = [
  { label: '0.25×', ms: 2400 },
  { label: '0.5×', ms: 1300 },
  { label: '1×', ms: 750 },
  { label: '2×', ms: 380 },
  { label: '4×', ms: 160 },
  { label: '10×', ms: 50 },
];

let activePlayer = null;

/** The player that currently receives keyboard shortcuts (null if none is on the page). */
export function getActivePlayer() {
  return activePlayer && activePlayer.root.isConnected ? activePlayer : null;
}
if (typeof document !== 'undefined') document.addEventListener('keydown', (e) => {
  const p = activePlayer;
  if (!p || !p.root.isConnected || !p.steps.length) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); p.next(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); p.prev(); }
  else if (e.key === ' ') { e.preventDefault(); p.toggle(); }
  else if (e.key === 'Home') { e.preventDefault(); p.goto(0); }
  else if (e.key === 'End') { e.preventDefault(); p.goto(p.steps.length - 1); }
});

export class Player {
  /**
   * @param {{onStep:(step:any, index:number, steps:any[])=>void, speed?:number, label?:(step:any,i:number)=>string}} opts
   *   speed: index into SPEEDS (default 2 = 1×)
   */
  constructor(opts) {
    this.onStep = opts.onStep;
    this.labelFn = opts.label || null;
    this.steps = [];
    this.index = -1;
    this.timer = null;
    this.speedIdx = opts.speed ?? 2;
    /** @type {null | ((step:any, index:number)=>boolean)} */
    this.isBreak = null;
    /** @type {Set<(p: Player)=>void>} notified whenever index / play state / trace changes */
    this._subs = new Set();

    const b = (txt, title, fn, cls = '') =>
      h('button', { class: `btn btn--sm btn--icon ${cls}`, type: 'button', title, onClick: fn }, txt);
    this.btnReset = b('⏮', L('Go to start (Home)', 'Start pe jao (Home)'), () => this.goto(0));
    this.btnPrev = b('◀', L('One step back (←)', 'Ek step peeche (←)'), () => this.prev());
    this.btnPlay = b('▶', 'Play / Pause (Space)', () => this.toggle(), 'btn--primary player__play');
    this.btnNext = b('▶|', L('One step forward (→)', 'Ek step aage (→)'), () => this.next());
    this.btnBreak = b('⏩', L('Run to the next breakpoint', 'Next breakpoint tak chalao'), () => this.continueToBreak());
    this.btnEnd = b('⏭', L('Go to end (End)', 'End pe jao (End)'), () => this.goto(this.steps.length - 1));
    this.scrub = h('input', { type: 'range', min: 0, max: 0, value: 0, class: 'player__scrub', 'aria-label': 'Timeline' });
    this.scrub.addEventListener('input', () => {
      const target = Number(this.scrub.value); // read BEFORE pause() (pause re-syncs the slider)
      this.pause();
      this.goto(target);
    });
    this.count = h('span', { class: 'player__count' }, '— / —');
    this.speedSel = h(
      'select',
      { title: 'Speed', onChange: (e) => (this.speedIdx = Number(e.target.value)) },
      SPEEDS.map((s, i) => h('option', { value: i, selected: i === this.speedIdx }, s.label))
    );
    this.root = h(
      'div',
      { class: 'player', onMousedown: () => this.activate() },
      this.btnReset, this.btnPrev, this.btnPlay, this.btnNext, this.btnBreak, this.btnEnd,
      this.count, this.scrub, this.speedSel
    );
    activePlayer = this;
    this._updateUi();
  }

  get step() {
    return this.steps[this.index];
  }

  get length() {
    return this.steps.length;
  }

  /** Load a new trace. Starts at `startAt` (default 0). */
  load(steps, { startAt = 0, autoplay = false } = {}) {
    this.pause();
    this.steps = steps || [];
    this.index = -1;
    this.scrub.max = Math.max(0, this.steps.length - 1);
    activePlayer = this;
    if (this.steps.length) this.goto(Math.min(startAt, this.steps.length - 1));
    else this._updateUi();
    if (autoplay) this.play();
  }

  goto(i) {
    if (!this.steps.length) return;
    i = Math.max(0, Math.min(this.steps.length - 1, i));
    this.index = i;
    this._updateUi();
    this.onStep(this.steps[i], i, this.steps);
  }

  next() {
    if (this.index < this.steps.length - 1) this.goto(this.index + 1);
    else this.pause();
  }

  prev() {
    this.pause();
    if (this.index > 0) this.goto(this.index - 1);
  }

  play() {
    if (!this.steps.length) return;
    if (this.index >= this.steps.length - 1) this.goto(0);
    this.pause();
    const tick = () => {
      if (this.index >= this.steps.length - 1) return this.pause();
      this.next();
      if (this.isBreak && this.isBreak(this.steps[this.index], this.index)) return this.pause();
      this.timer = setTimeout(tick, SPEEDS[this.speedIdx].ms);
    };
    this.timer = setTimeout(tick, Math.min(250, SPEEDS[this.speedIdx].ms));
    this._updateUi();
  }

  pause() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this._updateUi();
  }

  toggle() {
    this.timer ? this.pause() : this.play();
  }

  /** Jump to the next step for which isBreak() is true (or the end). */
  continueToBreak() {
    this.pause();
    if (!this.steps.length) return;
    for (let i = this.index + 1; i < this.steps.length; i++) {
      if (this.isBreak?.(this.steps[i], i)) return this.goto(i);
    }
    this.goto(this.steps.length - 1);
  }

  /** Get notified when the step / play state changes (used by the full-screen mini player). Returns unsubscribe. */
  subscribe(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  }

  /** Make this the player that receives keyboard shortcuts (← → Space Home End). */
  activate() {
    activePlayer = this;
  }

  destroy() {
    this.pause();
    this._subs.clear();
    if (activePlayer === this) activePlayer = null;
  }

  _updateUi() {
    const n = this.steps.length;
    const i = this.index;
    this.count.textContent = n ? `${i + 1} / ${n}` : '— / —';
    if (this.labelFn && n && i >= 0) this.count.title = T(this.labelFn(this.steps[i], i)) ?? '';
    this.scrub.value = Math.max(0, i);
    this.btnPlay.textContent = this.timer ? '❚❚' : '▶';
    const empty = !n;
    for (const btn of [this.btnReset, this.btnPrev, this.btnPlay, this.btnNext, this.btnBreak, this.btnEnd]) btn.disabled = empty;
    this.scrub.disabled = empty;
    if (!empty) {
      this.btnPrev.disabled = this.btnReset.disabled = i <= 0;
      this.btnNext.disabled = this.btnEnd.disabled = i >= n - 1;
      this.btnBreak.disabled = i >= n - 1 || !this.isBreak;
    }
    for (const fn of this._subs) {
      try {
        fn(this);
      } catch (err) {
        console.error('Player subscriber failed', err);
      }
    }
  }
}
