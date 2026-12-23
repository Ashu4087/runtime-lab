// Runtime Lab — lightweight code editor (textarea + highlighted overlay). Zero dependencies.
//
//   const ed = new CodeEditor({ value, jsx: false, onChange, onRun, storageKey });
//   container.append(ed.root);
//   ed.setActiveLine(5)            // blue "executing now" bar (+ scrolls into view)
//   ed.mark(7, 'next')             // extra marks: exec | next | error | hint | range
//   ed.clearMarks()
//   ed.breakpoints                 // Set<number> of 1-based line numbers (click the gutter)
//   ed.onBreakpointsChange = fn
//
// Keys: Tab = indent, Shift+Tab = outdent, Enter keeps indentation, Ctrl/Cmd+Enter = onRun.
import { h, L } from './ui.js';
import { highlight } from './highlight.js';

export class CodeEditor {
  /**
   * @param {{value?:string, jsx?:boolean, onChange?:(v:string)=>void, onRun?:()=>void,
   *          readOnly?:boolean, maxHeight?:string, minHeight?:string, footer?:boolean}} opts
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.jsx = opts.jsx ?? true;
    this.breakpoints = new Set();
    this.onBreakpointsChange = null;
    this._marks = []; // {line, kind}
    this._activeLine = null;

    this.gutter = h('div', { class: 'cm-gutter' });
    this.hl = h('pre', { class: 'cm-hl', 'aria-hidden': 'true' });
    this.marksEl = h('div', { class: 'cm-marks' });
    this.ta = h('textarea', {
      spellcheck: 'false',
      autocapitalize: 'off',
      autocomplete: 'off',
      autocorrect: 'off',
      wrap: 'off',
      'aria-label': 'Code editor',
    });
    this.ta.readOnly = !!opts.readOnly;
    this.code = h('div', { class: 'cm-code' }, this.marksEl, this.hl, this.ta);
    this.scroll = h('div', { class: 'cm-scroll' }, this.gutter, this.code);
    this.foot = h(
      'div',
      { class: 'cm-foot' },
      h('span', null, L('Click the gutter = breakpoint', 'Gutter pe click = breakpoint')),
      h('span', { class: 'grow' }),
      h('span', null, h('kbd', null, 'Ctrl'), '+', h('kbd', null, 'Enter'), ' = Run')
    );
    this.root = h('div', { class: `cm${opts.readOnly ? ' readonly' : ''}` }, this.scroll, opts.footer === false ? null : this.foot);
    if (opts.maxHeight) this.root.style.setProperty('--cm-max', opts.maxHeight);
    if (opts.minHeight) this.root.style.setProperty('--cm-min', opts.minHeight);

    this.ta.addEventListener('input', () => {
      this._sync();
      this.opts.onChange?.(this.ta.value);
    });
    this.ta.addEventListener('keydown', (e) => this._onKey(e));
    this.gutter.addEventListener('click', (e) => {
      const ln = e.target.closest('.cm-ln');
      if (!ln) return;
      const n = Number(ln.dataset.line);
      if (this.breakpoints.has(n)) this.breakpoints.delete(n);
      else this.breakpoints.add(n);
      this._renderGutter();
      this.onBreakpointsChange?.(this.breakpoints);
    });

    this.setValue(opts.value ?? '');
  }

  getValue() {
    return this.ta.value;
  }

  setValue(v) {
    this.ta.value = v;
    this.breakpoints = new Set([...this.breakpoints].filter((n) => n <= this.lineCount));
    this._sync();
  }

  get lineCount() {
    return this.ta.value.split('\n').length;
  }

  setReadOnly(ro) {
    this.ta.readOnly = ro;
    this.root.classList.toggle('readonly', ro);
  }

  focus() {
    this.ta.focus();
  }

  /** Highlight the line being executed (1-based). null clears it. Scrolls it into view. */
  setActiveLine(line, kind = 'exec') {
    this._marks = this._marks.filter((m) => !m.active);
    this._activeLine = line ?? null;
    if (line != null) this._marks.push({ line, kind, active: true });
    this._renderMarks();
    this._renderGutter();
    if (line != null) this._scrollToLine(line);
  }

  /** Add a persistent mark (until clearMarks). kind: exec|next|error|hint|range */
  mark(line, kind = 'hint') {
    if (line == null) return;
    this._marks.push({ line, kind });
    this._renderMarks();
  }

  clearMarks() {
    this._marks = [];
    this._activeLine = null;
    this._renderMarks();
    this._renderGutter();
  }

  /* ---------------------------------------------------------------- internals */
  _sync() {
    // trailing "\n " keeps the <pre> as tall as the textarea when the last line is empty
    this.hl.innerHTML = highlight(this.ta.value, { jsx: this.jsx }) + '\n ';
    this._renderGutter();
    this._renderMarks();
  }

  _renderGutter() {
    const n = this.lineCount;
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= n; i++) {
      const cls = ['cm-ln'];
      if (this.breakpoints.has(i)) cls.push('bp');
      if (this._activeLine === i) cls.push('cur');
      frag.append(h('div', { class: cls.join(' '), 'data-line': i, title: 'Toggle breakpoint' }, String(i)));
    }
    this.gutter.replaceChildren(frag);
  }

  _renderMarks() {
    const lh = this._lineHeight();
    this.marksEl.replaceChildren(
      ...this._marks.map((m) => h('div', { class: `cm-mark ${m.kind}`, style: { top: `${8 + (m.line - 1) * lh}px` } }))
    );
  }

  _lineHeight() {
    const v = parseFloat(getComputedStyle(this.root).getPropertyValue('--code-line'));
    return Number.isFinite(v) && v > 0 ? v : 20;
  }

  _scrollToLine(line) {
    const lh = this._lineHeight();
    const top = 8 + (line - 1) * lh;
    const sc = this.scroll;
    if (top < sc.scrollTop + lh || top > sc.scrollTop + sc.clientHeight - 2 * lh) {
      sc.scrollTo({ top: Math.max(0, top - sc.clientHeight / 3), behavior: 'smooth' });
    }
  }

  _insert(text) {
    // execCommand keeps the browser's undo stack working; fall back to setRangeText.
    if (!document.execCommand?.('insertText', false, text)) {
      this.ta.setRangeText(text, this.ta.selectionStart, this.ta.selectionEnd, 'end');
      this.ta.dispatchEvent(new Event('input'));
    }
  }

  _onKey(e) {
    const ta = this.ta;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      this.opts.onRun?.();
      return;
    }
    if (ta.readOnly) return;
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en, value } = ta;
      if (s === en && !e.shiftKey) return this._insert('  ');
      // indent/outdent all selected lines
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const block = value.slice(lineStart, en);
      const changed = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
      ta.setSelectionRange(lineStart, en);
      this._insert(changed);
      ta.setSelectionRange(lineStart, lineStart + changed.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const { selectionStart: s, value } = ta;
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const indent = /^\s*/.exec(value.slice(lineStart, s))[0];
      const prevChar = value.slice(0, s).trimEnd().slice(-1);
      const extra = prevChar === '{' || prevChar === '(' || prevChar === '[' ? '  ' : '';
      this._insert('\n' + indent + extra);
    }
  }
}
