// Node.js Runtime section — shared front-end helpers (charts, run control, status, problems).
// Used by event-loop.js, threadpool.js, http.js, streams-modules-workers.js.
import { h, s, api, rich, kvTable, loadCss, select, helpTip, L, T } from '../../shared/ui.js';
import { isBi } from '../../shared/i18n.js';

export const loadNodeCss = () => loadCss(new URL('./node.css', import.meta.url));

/* ------------------------------------------------------------------ formatting */
export function fmtMs(ms, digits) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const a = Math.abs(ms);
  if (digits != null) return `${ms.toFixed(digits)} ms`;
  if (a >= 10000) return `${(ms / 1000).toFixed(1)} s`;
  if (a >= 100) return `${Math.round(ms)} ms`;
  if (a >= 10) return `${ms.toFixed(1)} ms`;
  if (a >= 1) return `${ms.toFixed(2)} ms`;
  return `${Math.round(ms * 1000)} µs`;
}
export function fmtBytes(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(n >= 10240 ? 0 : 1)} KB`;
  return `${n} B`;
}

/** "Nice" axis ticks from 0..max. */
export function niceTicks(max, count = 5) {
  if (!(max > 0)) return [0];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => st >= raw) || raw;
  const out = [];
  for (let v = 0; v <= max + step * 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/* ------------------------------------------------------------------ run control */
/**
 * Single-flight API caller: a new call aborts the previous one; abort() on unmount.
 *   const rc = runController(); const data = await rc.call('/api/node/...', body);
 * Resolves to null when superseded/aborted (so callers can just `if (!data) return`).
 */
export function runController() {
  let ac = null;
  return {
    async call(path, body) {
      ac?.abort();
      const mine = (ac = new AbortController());
      try {
        return await api(path, body, { signal: mine.signal });
      } catch (err) {
        if (mine.signal.aborted || err?.name === 'AbortError') return null;
        throw err;
      } finally {
        if (ac === mine) ac = null;
      }
    },
    abort() {
      ac?.abort();
      ac = null;
    },
    get busy() {
      return !!ac;
    },
  };
}

/** Status line: spinner + elapsed while running, then ok / error / info text. */
export function statusLine() {
  const root = h('div', { class: 'nx-status' });
  let iv = null;
  const stop = () => {
    if (iv) clearInterval(iv);
    iv = null;
  };
  const set = (cls, ...kids) => {
    root.className = `nx-status ${cls}`;
    root.replaceChildren(...kids);
  };
  return {
    root,
    running(label = L('Real Node.js process is running…', 'Real Node.js process chal raha hai…')) {
      stop();
      const t0 = performance.now();
      const el = h('span', { class: 'nx-status__time' }, '0.0 s');
      set('is-running', h('span', { class: 'spinner' }), h('span', null, label), el);
      iv = setInterval(() => (el.textContent = `${((performance.now() - t0) / 1000).toFixed(1)} s`), 100);
    },
    ok(text) {
      stop();
      set('is-ok', h('span', { class: 'nx-status__dot' }), rich(text));
    },
    error(text) {
      stop();
      set('is-err', h('span', { class: 'nx-status__dot' }), rich(text));
    },
    info(text) {
      stop();
      set('', rich(text));
    },
    clear() {
      stop();
      set('');
    },
    destroy: stop,
  };
}

/* ------------------------------------------------------------------ problems (errors / timeouts / caps) */
/**
 * Turn a run result into a friendly problem box in the current language (or null if all good).
 * Also marks the error line in the editor (if given).
 * Understands: syntaxError, err events (uncaught), timedOut, traceCapped, outputCapped, non-zero exit + stderr.
 */
export function problemBox(r, { editor, file = 'main.js', timeoutHint } = {}) {
  if (!r) return null;
  const items = [];
  const markLine = (l) => {
    if (editor && l) editor.mark(l, 'error');
  };
  if (r.syntaxError) {
    const se = r.syntaxError;
    markLine(se.line);
    items.push(
      h(
        'div',
        { class: 'nx-problem__item' },
        h('b', null, `Syntax error${se.line ? ` — line ${se.line}${se.col ? `:${se.col}` : ''}` : ''}`),
        h('div', { class: 'mono small' }, se.message),
        se.text ? h('pre', { class: 'nx-problem__code' }, se.text + '\n' + ' '.repeat(Math.max(0, (se.col || 1) - 1)) + '^') : null,
        h('div', { class: 'small muted' }, rich(L('The code never ran — Node reported the error while parsing it. (This file is **CommonJS**: use `require()`, not `import`.)', 'Code chala hi nahi — Node ne parse karte waqt hi error de diya. (Ye file **CommonJS** hai: `require()` use karo, `import` nahi.)')))
      )
    );
  }
  const errs = (r.events || []).filter((e) => e.e === 'err');
  for (const e of errs.slice(0, 3)) {
    const fr = e.frames?.find((f) => f.f === file) || e.frames?.[0];
    if (fr && fr.f === file) markLine(fr.l);
    items.push(
      h(
        'div',
        { class: 'nx-problem__item' },
        h('b', null, `${e.origin === 'unhandledRejection' ? 'Unhandled promise rejection' : 'Uncaught exception'}${fr ? ` — ${fr.f}:${fr.l}${fr.c ? `:${fr.c}` : ''}` : ''}`),
        h('div', { class: 'mono small' }, `${e.name}: ${e.msg}`),
        e.stack ? h('details', null, h('summary', { class: 'small faint' }, 'stack trace'), h('pre', { class: 'nx-problem__code' }, e.stack)) : null,
        h(
          'div',
          { class: 'small muted' },
          rich(
            e.origin === 'unhandledRejection'
              ? L('A promise was rejected and nobody attached a `.catch()` → Node (v15+) crashes the process.', 'Promise reject hua aur kisi ne `.catch()` nahi lagaya → Node (v15+) process ko crash kar deta hai.')
              : L('An error was thrown and nobody caught it → the process stopped with exit code 1. The trace shows the steps up to the error.', 'Error throw hua aur kisi ne catch nahi kiya → process exit code 1 ke saath band. Trace mein error tak ke steps dikhenge.')
          )
        )
      )
    );
  }
  if (r.timedOut) {
    items.push(
      h(
        'div',
        { class: 'nx-problem__item' },
        h('b', null, L(`⏱ Timeout (${Math.round((r.timeoutMs || 8000) / 1000)} s) — the process was killed`, `⏱ Timeout (${Math.round((r.timeoutMs || 8000) / 1000)} s) — process ko kill kiya`)),
        h(
          'div',
          { class: 'small muted' },
          rich(
            timeoutHint ||
              L(
                'The program did not finish on its own. Maybe there is an **infinite loop**, or a handle (server / interval / socket) is still open and keeps the loop alive — e.g. a forgotten `server.close()` or `clearInterval()`. The trace recorded before the kill is shown below.',
                'Program khud khatam nahi hua. Shayad **infinite loop** hai, ya koi handle (server / interval / socket) abhi bhi open hai jo loop ko zinda rakh raha hai — jaise `server.close()` ya `clearInterval()` bhool gaye. Jo trace kill se pehle record hua, wo neeche dikh raha hai.'
              )
          )
        )
      )
    );
  }
  if (r.traceCapped) {
    items.push(
      h(
        'div',
        { class: 'nx-problem__item' },
        h('b', null, L('✂ The trace got too long — the lab stopped the program', '✂ Trace bahut lamba ho gaya — lab ne program rok diya')),
        h('div', { class: 'small muted' }, rich(L('The event limit was hit (maybe **infinite recursion** — like `nextTick` inside `nextTick`). Showing the first part.', 'Event limit hit hua (shayad **infinite recursion** — jaise `nextTick` ke andar `nextTick`). Shuru ka hissa dikha rahe hain.')))
      )
    );
  }
  if (r.outputCapped)
    items.push(
      h(
        'div',
        { class: 'nx-problem__item' },
        h('b', null, L('✂ Too much output', '✂ Output bahut zyada')),
        h('div', { class: 'small muted' }, L('stdout/stderr went over the limit, so the process was killed.', 'stdout/stderr limit cross hua, process kill kiya.'))
      )
    );
  if (!items.length && r.exitCode && r.exitCode !== 0 && !errs.length && r.stderr) {
    items.push(h('div', { class: 'nx-problem__item' }, h('b', null, `Process exit code ${r.exitCode}`), h('pre', { class: 'nx-problem__code' }, r.stderr.slice(0, 3000))));
  }
  if (!items.length) return null;
  return h('div', { class: 'nx-problem' }, items);
}

/* ------------------------------------------------------------------ language switch helpers */
/** true when `code` is exactly a preset's code — `presetCode` may be a bilingual { en, hi } value. */
export function isPresetCode(code, presetCode) {
  if (isBi(presetCode)) return code === presetCode.en || code === presetCode.hi;
  return code === presetCode;
}

/**
 * Code to show in the editor: the user's own edit is kept as is; null / an unmodified preset (in ANY language)
 * becomes the preset in the CURRENT language. Used for saved code and for ctx.restore after a language switch.
 */
export function localizedCode(code, presetCode) {
  return code == null || isPresetCode(code, presetCode) ? T(presetCode) : code;
}

/* ------------------------------------------------------------------ small UI bits */
export function field(label, control, help) {
  return h('label', { class: 'nx-field' }, h('span', { class: 'nx-field__label' }, label, help ? helpTip(help) : null), control);
}

/** Range slider with live value. onInput(value:number) */
export function slider({ min, max, step = 1, value, onInput, fmt = (x) => String(x), width = '120px' }) {
  const out = h('span', { class: 'nx-slider__val' }, fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value, style: { width } });
  inp.addEventListener('input', () => {
    out.textContent = fmt(Number(inp.value));
    onInput?.(Number(inp.value));
  });
  const root = h('span', { class: 'nx-slider' }, inp, out);
  return {
    root,
    input: inp,
    get value() {
      return Number(inp.value);
    },
    set value(x) {
      inp.value = x;
      out.textContent = fmt(Number(x));
    },
  };
}

/** Preset <select>. presets: [{id, title, group?}] */
export function presetSelect(presets, currentId, onPick) {
  const groups = new Map();
  for (const p of presets) {
    const g = T(p.group) || '';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(p);
  }
  const sel = h('select', { class: 'nx-preset', title: L('Choose a preset', 'Preset choose karo'), onChange: (e) => onPick(e.target.value) });
  for (const [g, list] of groups) {
    const parent = g ? h('optgroup', { label: g }) : sel;
    for (const p of list) parent.append(h('option', { value: p.id, selected: p.id === currentId }, p.title));
    if (g) sel.append(parent);
  }
  return sel;
}

/** Small "inferred" badge with an explanation popover. */
export function inferredBadge(text) {
  return h('span', { class: 'nx-inferred' }, 'inferred', helpTip(text));
}

/** Inspector: show details for a clicked item. */
export function inspector({ empty = L('Click any chip / bar / row — its details show up here.', 'Kisi bhi chip / bar / row pe click karo — uski details yahan dikhengi.') } = {}) {
  const root = h('div', { class: 'nx-inspect' });
  const api = {
    root,
    clear() {
      root.replaceChildren(h('div', { class: 'nx-inspect__empty' }, empty));
    },
    /** rows: [[key, value]] ; note: string with `code`/**bold** */
    show(title, rows = [], note, kind) {
      root.replaceChildren(
        ...[
          h('div', { class: `nx-inspect__title${kind ? ` k-${kind}` : ''}` }, title),
          rows.length ? kvTable(rows.map(([k, v]) => [T(k), v instanceof Node ? v : String(T(v) ?? '—')])) : null,
          note ? h('div', { class: 'nx-inspect__note' }, rich(note)) : null,
        ].filter(Boolean)
      );
    },
  };
  api.clear();
  return api;
}

let infoPromise = null;
/** Cached GET /api/node/info (node version, cpus, …). */
export function nodeInfo() {
  if (!infoPromise) infoPromise = api('/api/node/info').catch(() => null);
  return infoPromise;
}

/* ------------------------------------------------------------------ SVG charts */
function useResize(container, draw) {
  let last = 0;
  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        const w = container.clientWidth;
        if (w && Math.abs(w - last) > 2) {
          last = w;
          draw();
        }
      })
    : null;
  ro?.observe(container);
  return () => ro?.disconnect();
}

/**
 * Gantt chart.
 * opts: { rows:[{id,label,sub?,kind?, segments:[{x0,x1,kind,label?,title?,style:'solid'|'wait'|'ghost', opacity?, data?}]}],
 *         xMax, unit='ms', rowH=22, labelW=130, markers:[{x,label,kind}], onClick(seg,row), selected?: id, title? }
 */
export function gantt(container, opts) {
  let o = opts;
  const root = h('div', { class: 'nx-chart nx-gantt' });
  container.append(root);
  function draw() {
    const W = Math.max(320, root.clientWidth || container.clientWidth || 700);
    const rowH = o.rowH || 22;
    const labelW = o.labelW ?? 130;
    const top = 22;
    const bottom = 26;
    const H = top + bottom + o.rows.length * rowH;
    const plotW = W - labelW - 14;
    const xMax = o.xMax > 0 ? o.xMax : 1;
    const X = (x) => labelW + (Math.max(0, x) / xMax) * plotW;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'nx-svg' });
    // grid + ticks
    for (const t of niceTicks(xMax, Math.max(3, Math.floor(plotW / 90)))) {
      const x = X(t);
      svg.append(s('line', { x1: x, x2: x, y1: top - 4, y2: H - bottom, class: 'nx-grid' }));
      svg.append(s('text', { x, y: H - bottom + 15, class: 'nx-tick', 'text-anchor': 'middle' }, `${t}${o.unit ?? 'ms'}`));
    }
    o.rows.forEach((row, i) => {
      const y = top + i * rowH;
      if (i % 2 === 0) svg.append(s('rect', { x: 0, y, width: W, height: rowH, class: 'nx-rowbg' }));
      const lab = s('text', { x: 8, y: y + rowH / 2 + 4, class: `nx-rowlabel${o.selected === row.id ? ' is-sel' : ''}` }, row.label);
      svg.append(lab);
      for (const seg of row.segments || []) {
        const x0 = X(seg.x0);
        const x1 = Math.max(x0 + 2, X(seg.x1));
        const r = s('rect', {
          x: x0,
          y: y + 3,
          width: x1 - x0,
          height: rowH - 6,
          rx: 3,
          class: `nx-seg nx-seg--${seg.style || 'solid'} k-${seg.kind || row.kind || 'thread'}${o.selected != null && o.selected === row.id ? ' is-sel' : ''}`,
          style: seg.opacity != null ? `fill-opacity:${seg.opacity}` : null,
        });
        if (seg.title) r.append(s('title', null, seg.title));
        if (o.onClick) {
          r.style.cursor = 'pointer';
          r.addEventListener('click', () => o.onClick(seg, row));
        }
        svg.append(r);
        const segLabel = T(seg.label);
        if (segLabel && x1 - x0 > segLabel.length * 6.5 + 6) {
          svg.append(s('text', { x: x0 + 5, y: y + rowH / 2 + 4, class: 'nx-seglabel' }, segLabel));
        }
      }
    });
    for (const m of o.markers || []) {
      const x = X(m.x);
      svg.append(s('line', { x1: x, x2: x, y1: top - 8, y2: H - bottom, class: `nx-marker k-${m.kind || 'stack'}` }));
      if (m.label) svg.append(s('text', { x: x + 3, y: top - 10, class: `nx-markerlabel k-${m.kind || 'stack'}` }, m.label));
    }
    if (o.cursor != null) {
      const x = X(o.cursor);
      svg.append(s('line', { x1: x, x2: x, y1: top - 4, y2: H - bottom, class: 'nx-cursor' }));
    }
    root.replaceChildren(svg);
  }
  draw();
  const off = useResize(root, draw);
  return {
    root,
    update(next) {
      o = { ...o, ...next };
      draw();
    },
    destroy() {
      off();
      root.remove();
    },
  };
}

/**
 * Line / step chart.
 * opts: { series:[{name, kind, points:[[x,y]], step?, area?, dashed?}], xMax, yMax?, xUnit='ms', yUnit='',
 *         height=200, bands:[{x0,x1,kind,label}], hLines:[{y,label,kind}], markers:[{x,label,kind}], cursor?, yLabel?, xLabel?,
 *         onPoint?(series, point) }
 */
export function lineChart(container, opts) {
  let o = opts;
  const root = h('div', { class: 'nx-chart nx-line' });
  container.append(root);
  function draw() {
    const W = Math.max(320, root.clientWidth || container.clientWidth || 700);
    const H = o.height || 200;
    const PL = 52; // plot padding: left / right / top / bottom
    const PR = 12;
    const PT = 14;
    const PB = 28;
    const pw = W - PL - PR;
    const ph = H - PT - PB;
    const xMax = o.xMax > 0 ? o.xMax : Math.max(1, ...o.series.flatMap((sr) => sr.points.map((p) => p[0])));
    let yMax = o.yMax;
    if (!(yMax > 0)) yMax = Math.max(1e-9, ...o.series.flatMap((sr) => sr.points.map((p) => p[1])), ...(o.hLines || []).map((l) => l.y)) * 1.1;
    const X = (x) => PL + (x / xMax) * pw;
    const Y = (y) => PT + ph - (Math.min(y, yMax) / yMax) * ph;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'nx-svg' });
    for (const b of o.bands || []) {
      const bl = T(b.label);
      svg.append(s('rect', { x: X(b.x0), y: PT, width: Math.max(1, X(b.x1) - X(b.x0)), height: ph, class: `nx-band k-${b.kind || 'stack'}` }, bl ? s('title', null, bl) : null));
      if (bl && X(b.x1) - X(b.x0) > bl.length * 6) svg.append(s('text', { x: X(b.x0) + 4, y: PT + 12, class: `nx-bandlabel k-${b.kind || 'stack'}` }, bl));
    }
    for (const t of niceTicks(yMax, 4)) {
      svg.append(s('line', { x1: PL, x2: W - PR, y1: Y(t), y2: Y(t), class: 'nx-grid' }));
      svg.append(s('text', { x: PL - 6, y: Y(t) + 4, class: 'nx-tick', 'text-anchor': 'end' }, `${t}${o.yUnit ?? ''}`));
    }
    for (const t of niceTicks(xMax, Math.max(3, Math.floor(pw / 90)))) {
      svg.append(s('text', { x: X(t), y: H - PB + 16, class: 'nx-tick', 'text-anchor': 'middle' }, `${t}${o.xUnit ?? 'ms'}`));
    }
    svg.append(s('line', { x1: PL, x2: W - PR, y1: PT + ph, y2: PT + ph, class: 'nx-axis' }));
    for (const l of o.hLines || []) {
      svg.append(s('line', { x1: PL, x2: W - PR, y1: Y(l.y), y2: Y(l.y), class: `nx-hline k-${l.kind || 'warn'}` }));
      if (l.label) svg.append(s('text', { x: W - PR - 4, y: Y(l.y) - 4, class: `nx-markerlabel k-${l.kind || 'warn'}`, 'text-anchor': 'end' }, l.label));
    }
    for (const sr of o.series) {
      if (!sr.points.length) continue;
      let d = '';
      sr.points.forEach(([x, y], i) => {
        if (i === 0) d += `M${X(x)},${Y(y)}`;
        else if (sr.step) d += `H${X(x)}V${Y(y)}`;
        else d += `L${X(x)},${Y(y)}`;
      });
      if (sr.area) {
        const last = sr.points[sr.points.length - 1];
        svg.append(s('path', { d: `${d}V${Y(0)}H${X(sr.points[0][0])}Z`, class: `nx-area k-${sr.kind || 'stack'}` }));
        void last;
      }
      svg.append(s('path', { d, class: `nx-path k-${sr.kind || 'stack'}${sr.dashed ? ' is-dashed' : ''}` }));
      if (sr.dots) {
        for (const p of sr.points) {
          const c = s('circle', { cx: X(p[0]), cy: Y(p[1]), r: 3, class: `nx-dot k-${sr.kind || 'stack'}` });
          if (p[2]) c.append(s('title', null, p[2]));
          if (o.onPoint) {
            c.style.cursor = 'pointer';
            c.addEventListener('click', () => o.onPoint(sr, p));
          }
          svg.append(c);
        }
      }
    }
    for (const m of o.markers || []) {
      svg.append(s('line', { x1: X(m.x), x2: X(m.x), y1: PT, y2: PT + ph, class: `nx-marker k-${m.kind || 'stack'}` }));
      if (m.label) svg.append(s('text', { x: X(m.x) + 3, y: PT + 10, class: `nx-markerlabel k-${m.kind || 'stack'}` }, m.label));
    }
    if (o.cursor != null) svg.append(s('line', { x1: X(o.cursor), x2: X(o.cursor), y1: PT, y2: PT + ph, class: 'nx-cursor' }));
    if (o.yLabel) svg.append(s('text', { x: 4, y: PT + 2, class: 'nx-tick nx-ylabel' }, o.yLabel));
    root.replaceChildren(svg);
  }
  draw();
  const off = useResize(root, draw);
  return {
    root,
    update(next) {
      o = { ...o, ...next };
      draw();
    },
    destroy() {
      off();
      root.remove();
    },
  };
}

/** Legend for charts: [[label, kind, style?]] style: 'solid'|'wait'|'line' */
export function chartLegend(entries) {
  return h(
    'div',
    { class: 'nx-legend' },
    entries.map(([label, kind, style = 'solid']) => h('span', { class: `nx-legend__item k-${kind}` }, h('i', { class: `nx-legend__sw nx-legend__sw--${style}` }), label))
  );
}

export { select };
