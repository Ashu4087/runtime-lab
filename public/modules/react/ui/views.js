// Visual panels shared by the React modules. Every function is pure: (ctx, step, opts) → DOM node.
import { h, s, chip, badge, kvTable, jsonTree, codeBlock, rich, button, L, T, bi } from '../../../shared/ui.js';
import { FLAG_BADGES, laneChipKind, fiberLabel, fiberIcon, fiberKind } from './fibertree.js';
import { laneLabel } from './shell.js';
import { lanesToNames, laneName, TotalLanes } from '../engine/constants.js';

const empty = (text) => h('div', { class: 'rx-empty' }, rich(text));
const lineTag = (line) => (line ? h('span', { class: 'rx-line', title: 'Source line' }, `L${line}`) : null);

/* ======================================================================= inspector */
export function inspectorView(ctx, st) {
  const f = ctx.fiberByPair(st, ctx.sel.pair);
  if (!f) return empty(L('Click any **fiber** in the tree — all its fields (props, flags, lanes, hooks, pointers) show up here.', 'Tree mein kisi **fiber** pe click karo — uske saare fields (props, flags, lanes, hooks, pointers) yahan dikhenge.'));
  const flagBadges = FLAG_BADGES.filter(([bit]) => f.flags & bit).map(([, l, k, tip]) => h('span', { class: `rx-flag k-${k}`, title: tip }, l));
  const rows = [
    ['tag', `${f.tag} (${f.tagName})`],
    ['type', f.name],
    ['key', f.key == null ? 'null' : JSON.stringify(f.key)],
    ['index', String(f.index)],
    ['flags', h('span', null, flagBadges, ' ', f.flagNames.join(' | ') || 'NoFlags')],
    ['subtreeFlags', f.subtreeFlagNames.join(' | ') || 'NoFlags'],
    ['lanes', laneLabel(f.lanes)],
    ['childLanes', laneLabel(f.childLanes)],
    ['return / child / sibling', `#${f.ret ?? '–'} / #${f.child ?? '–'} / #${f.sibling ?? '–'}`],
    ['alternate', f.alt ? L(`#${f.alt} (double-buffer pair)`, `#${f.alt} (double buffer jodi)`) : L('null (no clone yet)', 'null (abhi tak koi clone nahi)')],
  ];
  if (f.dom) rows.push(['stateNode', f.dom]);
  if (f.updatePayload) rows.push(['updateQueue (payload)', f.updatePayload]);
  if (f.state) rows.push(['memoizedState', f.state]);
  if (f.deps) rows.push(['dependencies', `context: ${f.deps.join(', ')}`]);
  if (f.deletions?.length) rows.push(['deletions', f.deletions.map((d) => `${d.name} #${d.id}`).join(', ')]);
  if (f.actualDuration) rows.push(['actualDuration', `${f.actualDuration}ms (simulated)`]);
  if (f.why?.reasons) rows.push(['last render reason', reasonsInline(f.why.reasons)]);
  if (f.line) rows.push(['source', `line ${f.line}`]);
  const out = h('div', { class: 'col gap-8 rx-inspector' }, h('div', { class: 'rx-insp-title' }, h('span', { class: 'rx-ft-icon' }, fiberIcon(f)), fiberLabel(f), h('span', { class: 'faint tiny' }, ` fiber #${f.id}`)), kvTable(rows));
  out.append(h('div', { class: 'rx-sub' }, 'pendingProps'), jsonTree(f.propsTree, { open: 1 }));
  if (f.hooks?.length) out.append(h('div', { class: 'rx-sub' }, 'memoizedState → hooks'), hooksList(ctx, st, f, { compact: true }));
  return out;
}
export function reasonsInline(reasons) {
  return h('span', { class: 'rx-reasons' }, reasons.map((r) => reasonChip(r)));
}
export function reasonChip(r) {
  switch (r.kind) {
    case 'mount':
      return chip('mount', 'ok', { title: L('First render', 'Pehli baar render') });
    case 'state':
      return chip(r.hooks?.length ? `state: ${r.hooks.map((x) => `#${x.i} ${x.kind}`).join(', ')}` : 'own update', 'react', { title: L('This component\'s own state was updated', 'Is component ka apna state update hua') });
    case 'context':
      return chip(`context: ${r.name}`, 'webapi', { title: L('The context value changed (Object.is)', 'Context value badli (Object.is)') });
    case 'props':
      return chip(
        h('span', null, 'props: ', r.changed.map((c, i) => [i ? ', ' : '', h('b', null, c.key), c.same ? h('span', { class: 'rx-same' }, L(' (same content, new ref!)', ' (same content, naya ref!)')) : ` ${c.from} → ${c.to}`])),
        'macro',
        { title: L('These props differ by Object.is', 'In props ki value Object.is se alag thi') }
      );
    case 'parent':
      return chip('parent re-rendered (props same values)', 'pending', { title: L('A new props object was created because the parent rendered — the values are the same. memo() could have skipped this render.', 'Naya props object bana kyunki parent ne render kiya — values same. memo() yahan bacha sakta tha.') });
    case 'memo-passed':
      return chip(L('memo: props same ✓ — rendered anyway (update pending)', 'memo: props same ✓ — fir bhi render (update pending)'), 'react', { title: L('memo compared the props and found them equal, but this fiber had its own state/context update pending — memo cannot stop that', 'memo ne props compare kiye aur same paaye, lekin is fiber pe khud ka state/context update pending tha — memo use nahi rok sakta') });
    default:
      return chip(r.kind, 'pending');
  }
}

/* ======================================================================= hooks linked list */
function updateChips(list, { highlight, kind = 'react', empty: emp = 'null' } = {}) {
  if (!list?.length) return h('span', { class: 'faint tiny' }, emp);
  return h(
    'div',
    { class: 'rx-ring' },
    list.map((u, i) =>
      h(
        'div',
        { class: `rx-upd k-${laneChipKind(u.laneBits || 1)}${highlight === u.id ? ' is-active is-new' : ''}`, title: `update #${u.id}\nlane: ${u.lane}\naction: ${u.action}${u.eager ? `\neagerState: ${u.eager}` : ''}${u.line ? `\nline ${u.line}` : ''}` },
        h('div', { class: 'rx-upd__a' }, u.action),
        h('div', { class: 'rx-upd__l' }, u.lane.replace('Lane', ''), i === list.length - 1 ? ' ⟲' : '')
      )
    ),
    list.length > 1 ? h('span', { class: 'rx-ring-note', title: L('queue.pending always points to the LAST update; last.next = first (circular)', 'queue.pending hamesha LAST update ko point karta hai; last.next = first (circular)') }, '↺ circular') : null
  );
}
export function hooksList(ctx, st, f, { compact = false } = {}) {
  const wrap = h('div', { class: `rx-hooks${compact ? ' is-compact' : ''}` });
  if (!f.hooks?.length) {
    wrap.append(empty(L('This component has no hooks (`memoizedState = null`).', 'Is component mein koi hook nahi (`memoizedState = null`).')));
    return wrap;
  }
  if (!compact) wrap.append(h('div', { class: 'rx-hooks-head' }, h('code', null, `fiber(${f.name}).memoizedState`), ' ──▶ hook #1'));
  f.hooks.forEach((hk, idx) => {
    const isEffect = !!hk.effect;
    const kind = isEffect ? 'effect' : hk.kind === 'useRef' ? 'heap' : hk.kind.startsWith('useMemo') || hk.kind === 'useCallback' ? 'micro' : 'react';
    const active = st.hookIndex === hk.i && st.pair === f.pair;
    const card = h(
      'div',
      { class: `rx-hook k-${kind}${active ? ' is-active' : ''}`, onClick: () => ctx.select(f.pair, { hook: hk.i }) },
      h('div', { class: 'rx-hook__head' }, h('b', null, `#${hk.i} ${hk.kind}`), lineTag(hk.line)),
      isEffect
        ? h(
            'div',
            { class: 'rx-hook__body' },
            h('div', null, 'effect.tag: ', hk.effect.hasEffect ? h('b', { class: 'rx-hot' }, 'HasEffect | ') : null, hk.effect.type === 'layout' ? 'Layout' : 'Passive', hk.effect.hasEffect ? h('span', { class: 'faint' }, L('  (runs in this commit)', '  (is commit mein chalega)')) : h('span', { class: 'faint' }, '  (deps same → skip)')),
            h('div', null, 'deps: ', h('code', null, hk.effect.deps ? `[${hk.effect.deps.join(', ')}]` : L('undefined → every render', 'undefined → har render'))),
            h('div', null, 'destroy: ', h('code', null, hk.effect.hasDestroy ? 'ƒ cleanup' : 'undefined'))
          )
        : h(
            'div',
            { class: 'rx-hook__body' },
            h('div', null, 'memoizedState: ', h('code', { class: 'rx-val' }, hk.value)),
            hk.deps ? h('div', null, 'deps: ', h('code', null, `[${hk.deps.join(', ')}]`)) : null,
            hk.queue !== undefined && hk.baseState !== hk.value ? h('div', null, 'baseState: ', h('code', null, hk.baseState)) : null,
            hk.queue !== undefined ? h('div', { class: 'rx-qrow' }, h('span', { class: 'rx-qlabel', title: L('hook.queue.pending — dispatch() appends new updates here (circular list)', 'hook.queue.pending — dispatch() yahan naye updates jodta hai (circular list)') }, 'queue.pending'), updateChips(hk.queue, { highlight: st.updateId })) : null,
            hk.interleaved?.length ? h('div', { class: 'rx-qrow' }, h('span', { class: 'rx-qlabel', title: L('A render was in progress when these updates arrived — they join the pending queue on the next fresh render', 'Render chal raha tha jab ye updates aaye — agle fresh render mein pending mein judenge') }, 'interleaved'), updateChips(hk.interleaved, { highlight: st.updateId })) : null,
            hk.baseQueue?.length ? h('div', { class: 'rx-qrow' }, h('span', { class: 'rx-qlabel', title: L('Updates skipped in the previous render (lower priority) — kept for rebasing', 'Pichle render mein skip hue (kam priority) updates — rebase ke liye rakhe') }, 'baseQueue'), updateChips(hk.baseQueue)) : null
          )
    );
    wrap.append(card);
    if (!compact) wrap.append(h('div', { class: 'rx-hook-next' }, idx === f.hooks.length - 1 ? '.next ──▶ null' : '.next ↓'));
  });
  if (!compact && f.effects?.length) {
    wrap.append(
      h('div', { class: 'rx-sub' }, h('code', null, 'fiber.updateQueue.lastEffect'), L(' → circular effect list (the commit walks this list)', ' → circular effect list (commit isi ko walk karta hai)')),
      h(
        'div',
        { class: 'rx-effects-ring' },
        f.effects.map((e) => chip(`${e.kind === 'useLayoutEffect' ? 'Layout' : 'Passive'}${e.hasEffect ? ' | HasEffect' : ''}`, e.hasEffect ? 'effect' : 'pending', { sub: e.deps ? `[${e.deps.join(', ')}]` : 'no deps', title: `line ${e.line}` }))
      )
    );
  }
  return wrap;
}

/** list of component fibers in a step (for selectors) */
export function componentFibers(st, { which = 'current' } = {}) {
  const t = st?.trees;
  if (!t) return [];
  const rootId = which === 'wip' && t.wipRoot ? t.wipRoot : t.currentRoot;
  const out = [];
  const stack = [[rootId, 0]];
  const seen = new Set();
  while (stack.length) {
    const [id, d] = stack.pop();
    const f = t.fibers[id];
    if (!f || seen.has(id)) continue;
    seen.add(id);
    if (fiberKind(f) === 'comp') out.push({ f, depth: d });
    if (f.sibling) stack.push([f.sibling, d]);
    if (f.child) stack.push([f.child, d + 1]);
  }
  return out;
}

/* ======================================================================= effects flow (hooks module) */
const FLOW_KINDS = new Set(['event', 'timer', 'script', 'render-start', 'render-done', 'commit-start', 'commit-phase', 'swap', 'effect', 'paint', 'passive-start', 'passive-sync', 'dispatch', 'yield', 'suspend', 'error']);
export function effectsFlowView(ctx, st) {
  const steps = ctx.steps;
  const cur = ctx.player.index;
  const items = [];
  for (let i = 0; i <= cur && i < steps.length; i++) {
    const x = steps[i];
    if (!FLOW_KINDS.has(x.kind)) continue;
    if (x.kind === 'commit-phase' && !/Mutation|Layout/.test(T(x.title))) continue;
    items.push({ x, i });
  }
  if (!items.length) return empty(L('Press Run — the order event → render → commit → layout → paint → passive builds up here line by line.', 'Run karo — har event → render → commit → layout → paint → passive ka order yahan line-by-line banega.'));
  const groups = [];
  let g = null;
  for (const it of items) {
    const start = ['event', 'timer', 'script'].includes(it.x.kind) || (it.x.kind === 'render-start' && (!g || g.hasCommit));
    if (!g || start) {
      g = { items: [], hasCommit: false };
      groups.push(g);
    }
    if (it.x.kind === 'commit-start') g.hasCommit = true;
    g.items.push(it);
  }
  const short = (step) => {
    const x = { ...step, title: String(T(step.title) ?? '') }; // engine titles may be bi(en, hi)
    switch (x.kind) {
      case 'render-start': return ['⚛ Render', 'react', x.title.replace(/^.*\(/, '(')];
      case 'render-done': return ['⚛ render done', 'react', ''];
      case 'commit-start': return ['🧩 Commit', 'commit', x.title.replace('commitRoot ', '')];
      case 'commit-phase': return [x.title.includes('Mutation') ? '② mutation' : '③ layout', 'commit', ''];
      case 'swap': return ['⇄ current = WIP', 'commit', ''];
      case 'effect': return [x.title.split(' — ')[0], x.title.includes('Layout') ? 'commit' : 'effect', x.title.split(' — ')[1] || ''];
      case 'paint': return ['🖌 Paint', 'render', L('user sees the UI', 'user ko UI dikha')];
      case 'passive-start': return ['🪝 flushPassiveEffects', 'effect', ''];
      case 'passive-sync': return ['⚡ sync passive flush', 'effect', L('(SyncLane → before paint)', '(SyncLane → paint se pehle)')];
      case 'dispatch': return ['setState', 'react', x.title.replace(/^.*?\(/, '(').slice(0, 60)];
      case 'event': return ['🖱 ' + x.title.replace(/^.*event: /, ''), 'macro', ''];
      case 'timer': return ['⏲ ' + x.title.replace('Timer fire: ', ''), 'webapi', ''];
      case 'script': return ['📜 script', 'stack', ''];
      case 'yield': return ['⏸ yield', 'macro', ''];
      case 'suspend': return ['⏳ suspend', 'warn', ''];
      case 'error': return ['⛔ error', 'err', ''];
      default: return [x.kind, 'pending', ''];
    }
  };
  const flow = h(
    'div',
    { class: 'rx-flow' },
    groups.slice(-8).map((grp) =>
      h(
        'div',
        { class: 'rx-flow-group' },
        grp.items.map(({ x, i }) => {
          const [label, kind, sub] = short(x);
          return h(
            'div',
            { class: `rx-flow-item k-${kind}${i === cur ? ' is-active' : ''}`, onClick: () => ctx.gotoStep(i), title: T(x.title) },
            h('span', { class: 'rx-flow-t' }, `${x.t.toFixed(1)}ms`),
            h('span', { class: 'rx-flow-dot' }),
            h('span', { class: 'rx-flow-l' }, label),
            sub ? h('span', { class: 'rx-flow-s' }, sub) : null,
            lineTag(x.line)
          );
        })
      )
    )
  );
  requestAnimationFrame(() => {
    const act = flow.querySelector('.is-active');
    if (act) flow.scrollTop = Math.max(0, act.offsetTop - flow.clientHeight / 2);
  });
  return flow;
}

/* ======================================================================= per-render snapshots (hooks module) */
export function renderSnapshotsView(ctx, st, pair) {
  const lab = ctx.lab;
  if (!lab || pair == null) return empty(L('Select a component.', 'Component select karo.'));
  const renders = lab.tracer.renderLog.slice(0, st.renderLen).filter((r) => r.pair === pair && !r.skipped);
  if (!renders.length) return empty(L('This component has not rendered yet.', 'Is component ka abhi tak koi render nahi.'));
  return h(
    'table',
    { class: 'data-table rx-snap-table' },
    h('thead', null, h('tr', null, h('th', null, 'render'), h('th', null, 'commit'), h('th', null, L('hooks (snapshot of this render)', 'hooks (is render ka snapshot)')))),
    h(
      'tbody',
      null,
      renders.slice(-12).map((r, k) =>
        h(
          'tr',
          { class: r.discarded ? 'rx-discarded' : '', onClick: () => ctx.gotoStep(Math.min(r.step, ctx.steps.length - 1)), style: 'cursor:pointer' },
          h('td', null, `#${renders.length - Math.min(12, renders.length) + k + 1}${r.bailedOut ? ' (bailout)' : ''}${r.discarded ? ' ✕' : ''}`),
          h('td', null, r.commit ? `#${r.commit}` : r.discarded ? 'thrown away' : '…'),
          h(
            'td',
            null,
            r.hooks
              .filter((x) => x.value !== undefined || x.computed !== undefined || x.willRun !== undefined)
              .map((x) =>
                h(
                  'span',
                  { class: 'rx-snap-hook' },
                  `${x.kind}`,
                  x.value !== undefined ? h('code', null, ` ${x.value}`) : null,
                  x.computed !== undefined ? h('span', { class: x.computed ? 'rx-hot' : 'faint' }, x.computed ? ' recomputed' : ' cached') : null,
                  x.willRun !== undefined ? h('span', { class: x.willRun ? 'rx-hot' : 'faint' }, x.willRun ? ' will run' : ' skip') : null
                )
              )
          )
        )
      )
    )
  );
}

/* ======================================================================= DOM + mutations */
export function domView(ctx, st) {
  const lab = ctx.lab;
  if (!st.dom) return empty(L('The DOM is empty right now.', 'DOM abhi khaali hai.'));
  const prev = ctx.steps[ctx.player.index - 1];
  const changed = new Set();
  if (lab && prev) for (const op of lab.tracer.domOps.slice(prev.domOpsLen, st.domOpsLen)) if (op.node != null) changed.add(op.node);
  const lines = [];
  const walk = (n, depth) => {
    if (lines.length > 160) return;
    if (n.tag === undefined && n.text !== undefined) {
      if (n.text.trim() === '' && n.text.length > 0) return;
      lines.push(h('div', { class: `rx-dom-line${changed.has(n.id) ? ' rx-dom-flash' : ''}`, style: { paddingLeft: `${depth * 14}px` } }, h('span', { class: 'rx-dom-text' }, JSON.stringify(n.text))));
      return;
    }
    if (n.tag === '#root') {
      lines.push(h('div', { class: 'rx-dom-line faint' }, '#root (container)'));
      for (const c of n.children || []) walk(c, depth + 1);
      return;
    }
    const attrs = Object.entries(n.attrs || {})
      .filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => ` ${k}="${String(v).slice(0, 30)}"`)
      .join('');
    const val = n.value !== undefined ? ` value="${String(n.value).slice(0, 20)}"` : '';
    const kids = n.children || [];
    const onlyText = kids.length === 1 && kids[0].tag === undefined;
    lines.push(
      h(
        'div',
        { class: `rx-dom-line${changed.has(n.id) ? ' rx-dom-flash' : ''}${n.hidden ? ' rx-dom-hidden' : ''}`, style: { paddingLeft: `${depth * 14}px` } },
        h('span', { class: 'tok-tag' }, `<${n.tag}`),
        h('span', { class: 'tok-attr' }, attrs + val),
        h('span', { class: 'tok-tag' }, '>'),
        onlyText ? h('span', { class: 'rx-dom-text' }, kids[0].text) : null,
        onlyText ? h('span', { class: 'tok-tag' }, `</${n.tag}>`) : null,
        n.hidden ? h('span', { class: 'faint' }, '  display:none (hidden by Suspense)') : null
      )
    );
    if (!onlyText) {
      for (const c of kids) walk(c, depth + 1);
      if (kids.length) lines.push(h('div', { class: 'rx-dom-line', style: { paddingLeft: `${depth * 14}px` } }, h('span', { class: 'tok-tag' }, `</${n.tag}>`)));
    }
  };
  walk(st.dom, 0);
  return h('div', { class: 'rx-dom' }, lines);
}
export function mutationsView(ctx, st) {
  const lab = ctx.lab;
  if (!lab) return empty('—');
  const commits = lab.tracer.commits.slice(0, st.commitsLen);
  const c = commits[commits.length - 1];
  if (!c) return empty(L('No commit yet. The render phase **does not touch** the DOM — DOM ops happen only in the commit.', 'Abhi tak koi commit nahi hua. Render phase DOM ko **touch nahi karta** — DOM ops sirf commit mein.'));
  const ops = lab.tracer.domOps.slice(c.domOpsFrom, Math.min(st.domOpsLen, c.domOpsTo ?? st.domOpsLen)).filter((o) => o.op !== 'create');
  const creates = lab.tracer.domOps.slice(0, st.domOpsLen).filter((o) => o.op === 'create' && o.commit == null).length;
  const counts = {};
  for (const o of ops) counts[o.op] = (counts[o.op] || 0) + 1;
  const kindOf = { insert: 'ok', move: 'warn', update: 'commit', text: 'commit', remove: 'err', hide: 'pending', unhide: 'pending', 'text-reset': 'commit' };
  return h(
    'div',
    { class: 'col gap-8' },
    h(
      'div',
      { class: 'row wrap gap-8 center' },
      h('b', null, `Commit #${c.index}`),
      h('span', { class: 'faint tiny' }, c.lanesNames.join(' | ')),
      ['insert', 'move', 'update', 'text', 'remove', 'hide', 'unhide'].filter((k) => counts[k]).map((k) => badge(`${counts[k]} ${k}`, kindOf[k])),
      !ops.length ? h('span', { class: 'faint small' }, st.commit === c.index && st.committing ? L('the mutation phase is still ahead…', 'mutation phase abhi aage hai…') : '0 DOM ops') : null
    ),
    h(
      'div',
      { class: 'rx-ops' },
      ops.map((o) => h('div', { class: `rx-op k-${kindOf[o.op] || 'pending'}${o.step === ctx.player.index ? ' is-active' : ''}`, onClick: () => ctx.gotoStep(Math.min(o.step, ctx.steps.length - 1)) }, h('b', null, o.op.toUpperCase()), ' ', o.desc))
    ),
    creates ? h('div', { class: 'faint tiny' }, L(`(+ ${creates} DOM nodes were created in memory during the render phase — createInstance)`, `(+ render phase mein ${creates} DOM nodes memory mein bane — createInstance)`)) : null
  );
}

/* ======================================================================= element tree (JSX → createElement) */
export function elementsView(ctx, st, pair) {
  const lab = ctx.lab;
  if (!lab) return empty('—');
  const log = lab.tracer.renderLog.slice(0, st.renderLen).filter((r) => !r.skipped && r.elements && (pair == null || r.pair === pair));
  const last = log[log.length - 1];
  if (!last) return empty(L('This component has not rendered yet (or it bailed out). Step forward to its first render.', 'Is component ne abhi tak render nahi kiya (ya bailout hua). Pehle render tak step karo.'));
  const lines = [];
  const walk = (n, depth, keyLabel) => {
    if (!n || lines.length > 120) return;
    const pad = { paddingLeft: `${depth * 14}px` };
    if (n.text !== undefined) {
      lines.push(h('div', { class: 'rx-el-line', style: pad }, h('span', { class: 'tok-str' }, JSON.stringify(n.text))));
      return;
    }
    if (n.list) {
      lines.push(h('div', { class: 'rx-el-line', style: pad }, h('span', { class: 'faint' }, L(`[ array of ${n.children.length} — this is where keys matter ]`, `[ array of ${n.children.length} — keys yahin kaam aati hain ]`))));
      for (const c of n.children) walk(c, depth + 1);
      return;
    }
    const props = Object.entries(n.props).map(([k, v]) => `${k}: ${v}`).join(', ');
    lines.push(
      h(
        'div',
        { class: 'rx-el-line', style: pad },
        '{ ',
        h('span', { class: 'tok-attr' }, 'type'),
        ': ',
        n.host ? h('span', { class: 'tok-str' }, `'${n.type}'`) : h('span', { class: 'tok-fn' }, n.type),
        ', ',
        h('span', { class: 'tok-attr' }, 'key'),
        ': ',
        h('span', { class: n.key != null ? 'tok-str rx-hot' : 'tok-kw' }, n.key != null ? `'${n.key}'` : 'null'),
        ', ',
        h('span', { class: 'tok-attr' }, 'props'),
        `: { ${props}${n.children.length ? `${props ? ', ' : ''}children: …` : ''} } }`,
        lineTag(n.line)
      )
    );
    for (const c of n.children) walk(c, depth + 1);
  };
  walk(last.elements, 0);
  return h(
    'div',
    { class: 'col gap-8' },
    h(
      'div',
      { class: 'small muted' },
      rich(
        L(
          `**${last.name}()** returned these **React elements** (plain JS objects — the output of \`createElement\`). They are not fibers! The reconciler compares them with the old fibers and creates/reuses fibers.`,
          `**${last.name}()** ne ye **React elements** return kiye (plain JS objects — \`createElement\` ka output). Fiber nahi hain! Reconciler inhe purane fibers se compare karke naye fibers banata/reuse karta hai.`
        )
      )
    ),
    h('div', { class: 'rx-el' }, lines)
  );
}
export function compiledView(ctx) {
  const lab = ctx.lab;
  if (!lab?.compiled?.clean) return empty('—');
  return h('div', { class: 'col gap-8' }, h('div', { class: 'small muted' }, rich(L('Browsers do not understand JSX. A compiler like Babel/TS turns every `<Tag …>` into a `React.createElement(type, props, ...children)` call (the new React 17+ transform uses `jsx()` — same idea).', 'Browser JSX nahi samajhta. Babel/TS jaisa compiler har `<Tag …>` ko `React.createElement(type, props, ...children)` call mein badal deta hai (React 17+ ka naya transform `jsx()` use karta hai — idea same).'))), codeBlock(lab.compiled.clean.trim(), { jsx: false }));
}

/* ======================================================================= why did this render (rerender module) */
export function commitsOf(ctx, st) {
  const lab = ctx.lab;
  if (!lab) return [];
  return lab.tracer.commits.slice(0, st.commitsLen);
}
export function whyView(ctx, st, commitIndex) {
  const lab = ctx.lab;
  const commits = commitsOf(ctx, st);
  const c = commits.find((x) => x.index === commitIndex) || commits[commits.length - 1];
  if (!c) return empty(L('No commit yet. Step forward or click in the preview.', 'Abhi tak koi commit nahi. Step karo ya preview mein click karo.'));
  const entries = lab.tracer.renderLog.slice(0, st.renderLen).filter((r) => r.commit === c.index || (r.pass === c.renderPass && r.commit == null));
  const rendered = entries.filter((r) => !r.skipped);
  const skipped = entries.filter((r) => r.skipped);
  return h(
    'div',
    { class: 'col gap-8' },
    h('div', { class: 'row wrap gap-8 center' }, h('b', null, `Commit #${c.index}`), h('span', { class: 'faint tiny' }, c.lanesNames.join(' | ')), badge(`${rendered.length} rendered`, 'react'), skipped.length ? badge(`${skipped.length} memo/bailout skip`, 'ok') : null),
    h(
      'div',
      { class: 'rx-why' },
      rendered.map((r) =>
        h(
          'div',
          { class: `rx-why-row${r.pair === ctx.sel.pair ? ' is-selected' : ''}`, onClick: () => ctx.select(r.pair) },
          h('div', { class: 'rx-why-name' }, h('span', { class: 'rx-ft-icon' }, '⚛'), r.name, r.memo ? h('span', { class: 'rx-ft-tag' }, 'memo') : null, h('span', { class: 'faint tiny' }, ` ${r.self.toFixed(2)}ms`), r.bailedOut ? h('span', { class: 'rx-ft-tag k-ok' }, 'state same → children skip') : null),
          h('div', { class: 'rx-why-reasons' }, r.reasons.map(reasonChip))
        )
      ),
      skipped.map((r) => h('div', { class: 'rx-why-row is-skipped', onClick: () => ctx.select(r.pair) }, h('div', { class: 'rx-why-name' }, '⚛ ', r.name, ' ', h('span', { class: 'rx-ft-tag k-ok' }, r.why === 'bailout-memo' ? 'memo: props shallow-equal → NOT rendered' : 'bailout → NOT rendered'))))
    )
  );
}
export function renderCountTree(ctx, st, commitIndex) {
  const lab = ctx.lab;
  const comps = componentFibers(st);
  if (!comps.length || !lab) return empty('—');
  const counts = new Map();
  const inCommit = new Map();
  for (const r of lab.tracer.renderLog.slice(0, st.renderLen)) {
    if (r.skipped || r.discarded || r.commit == null) continue;
    counts.set(r.pair, (counts.get(r.pair) || 0) + 1);
    if (r.commit === commitIndex) inCommit.set(r.pair, r);
  }
  return h(
    'div',
    { class: 'rx-rtree' },
    comps.map(({ f, depth }) => {
      const r = inCommit.get(f.pair);
      const n = counts.get(f.pair) || 0;
      return h(
        'div',
        { class: `rx-rtree-row${r ? ' is-rendered' : ''}${f.pair === ctx.sel.pair ? ' is-selected' : ''}`, style: { paddingLeft: `${8 + depth * 14}px` }, onClick: () => ctx.select(f.pair) },
        h('span', { class: 'rx-rtree-count', title: L('How many times it has rendered so far (committed)', 'Ab tak kitni baar render (committed)') }, String(n)),
        h('span', null, f.name),
        f.memo ? h('span', { class: 'rx-ft-tag' }, 'memo') : null,
        r ? h('span', { class: 'rx-rtree-why' }, r.reasons.map((x) => x.kind).join(' + ')) : h('span', { class: 'faint tiny' }, ' —')
      );
    })
  );
}

/* ======================================================================= flamegraph (profiler-style) */
export function commitBars(ctx, st, selected, onPick) {
  const commits = commitsOf(ctx, st);
  if (!commits.length) return h('div');
  const dur = (c) => Math.max(0.05, c.duration ?? 0);
  const max = Math.max(...commits.map(dur), 0.1);
  return h(
    'div',
    { class: 'rx-cbars', title: L('Each bar = one commit; height = render duration (simulated)', 'Har bar = ek commit; height = render duration (simulated)') },
    commits.map((c) =>
      h('div', { class: `rx-cbar${c.index === selected ? ' is-on' : ''}`, onClick: () => onPick(c.index), title: `Commit #${c.index} • ${c.lanesNames.join('|')} • ${dur(c).toFixed(2)}ms` }, h('div', { class: 'rx-cbar__fill', style: { height: `${Math.max(8, (dur(c) / max) * 100)}%` } }), h('div', { class: 'rx-cbar__n' }, c.index))
    )
  );
}
export function flameView(ctx, st, commitIndex) {
  const c = commitsOf(ctx, st).find((x) => x.index === commitIndex);
  if (!c?.flame) return empty(L('Select a commit (bars above). The flamegraph is built once the commit completes.', 'Commit select karo (upar bars). Flamegraph commit complete hone ke baad banta hai.'));
  const wOf = (n) => Math.max(n.base, 0.05);
  const rows = [];
  const layout = (nodes, depth, x0, w0) => {
    const sum = nodes.reduce((a, n) => a + wOf(n), 0) || 1;
    let x = x0;
    for (const n of nodes) {
      const w = (wOf(n) / sum) * w0;
      rows.push({ n, depth, x, w });
      if (n.children.length) layout(n.children, depth + 1, x, w);
      x += w;
    }
  };
  layout(c.flame, 0, 0, 100);
  const maxDepth = Math.max(0, ...rows.map((r) => r.depth));
  return h(
    'div',
    { class: 'col gap-8' },
    h(
      'div',
      { class: 'small muted' },
      rich(
        L(
          `Like React DevTools: width = **treeBaseDuration** (the *last* render time of the component + its subtree), color = rendered in this commit (yellow = slow). **Grey** = did **not** render in this commit (bailout/skip). This commit's render time ≈ **${(c.duration ?? 0).toFixed(2)}ms** (simulated).`,
          `React DevTools jaisa: width = **treeBaseDuration** (component + subtree ka *last* render time), rang = is commit mein render hua (peela = slow). **Grey** = is commit mein render **nahi** hua (bailout/skip). Is commit ka render time ≈ **${(c.duration ?? 0).toFixed(2)}ms** (simulated).`
        )
      )
    ),
    h(
      'div',
      { class: 'rx-flame', style: { height: `${(maxDepth + 1) * 24 + 4}px` } },
      rows.map(({ n, depth, x, w }) =>
        h(
          'div',
          {
            class: `rx-flame-bar${n.rendered ? ' is-rendered' : ''}${n.pair === ctx.sel.pair ? ' is-selected' : ''}`,
            style: { left: `${x}%`, width: `calc(${w}% - 2px)`, top: `${depth * 24}px`, '--heat': String(Math.min(1, n.self / Math.max(0.5, (c.duration || 1) / 2))) },
            title: `${n.name}\n${n.rendered ? `rendered: self ${n.self}ms, actualDuration ${n.actual}ms` : L('did not render in this commit', 'is commit mein render nahi hua')}\ntreeBaseDuration ${n.base}ms`,
            onClick: () => ctx.select(n.pair),
          },
          `${n.name}${n.rendered ? ` (${n.self.toFixed(1)}ms)` : ''}`
        )
      )
    )
  );
}

/* ======================================================================= timeline (concurrent module) */
const TASK_KIND = { script: 'stack', event: 'macro', live: 'macro', timer: 'webapi', message: 'react', raf: 'render' };
export function timelineView(ctx, st, { pxPerMs = 6, height } = {}) {
  const lab = ctx.lab;
  if (!lab) return empty('—');
  const tl = lab.vm.timeline.slice(0, st.timelineLen);
  const now = st.t;
  const end = Math.max(now, ...tl.map((x) => x.end || 0), 20);
  const width = Math.max(600, Math.ceil(end * pxPerMs) + 80);
  const rowsY = { input: 18, main: 44, react: 78, paint: 112 };
  const H = height || 140;
  const svg = s('svg', { width, height: H, class: 'rx-tl-svg' });
  const labels = h('div', { class: 'rx-tl-labels', style: { height: `${H}px` } }, Object.entries(rowsY).map(([name, y]) => h('div', { class: 'rx-tl-lab', style: { top: `${y + 4}px` } }, { input: 'Input ▼', main: 'Main thread', react: 'React work', paint: 'Paint' }[name])));
  // frame grid
  for (let t = 0, k = 0; t <= end + 17; t += 1000 / 60, k++) {
    const x = 70 + t * pxPerMs;
    svg.append(s('line', { x1: x, x2: x, y1: 6, y2: H - 14, class: 'rx-tl-frame' }));
    if (k % (pxPerMs < 3 ? 6 : 2) === 0) svg.append(s('text', { x: x + 2, y: H - 3, class: 'rx-tl-tick' }, `${Math.round(t)}ms`));
  }
  const rect = (x0, x1, y, hgt, kind, label, title) => {
    const x = 70 + x0 * pxPerMs;
    const w = Math.max(1.5, (x1 - x0) * pxPerMs);
    const g = s('g', { class: `rx-tl-item k-${kind}` }, s('title', null, title || label || ''), s('rect', { x, y, width: w, height: hgt, rx: 3 }));
    if (label && w > 34) g.append(s('text', { x: x + 4, y: y + hgt / 2 + 4, class: 'rx-tl-label' }, label.slice(0, Math.floor(w / 6.5))));
    svg.append(g);
  };
  for (const x of tl) {
    if (x.kind === 'task') {
      rect(x.start, x.end, rowsY.main, 22, TASK_KIND[x.taskKind] || 'pending', x.label.replace(' (MessageChannel)', '').replace('Scheduler: ', ''), `${x.label}\n${x.start.toFixed(1)} → ${x.end.toFixed(1)}ms (${(x.end - x.start).toFixed(1)}ms)`);
      if (x.inputAt !== undefined) {
        const delay = x.start - x.inputAt;
        const xa = 70 + x.inputAt * pxPerMs;
        svg.append(s('path', { d: `M${xa},${rowsY.input + 4} l5,9 l-10,0 z`, class: `rx-tl-input${delay > 16.7 ? ' is-late' : ''}` }));
        if (delay > 0.5) svg.append(s('line', { x1: xa, x2: 70 + x.start * pxPerMs, y1: rowsY.input + 14, y2: rowsY.input + 14, class: `rx-tl-delay${delay > 16.7 ? ' is-late' : ''}` }, s('title', null, `input delay ${delay.toFixed(1)}ms`)));
        if (delay > 8) svg.append(s('text', { x: xa + 4, y: rowsY.input + 2, class: `rx-tl-delaytxt${delay > 16.7 ? ' is-late' : ''}` }, `${delay.toFixed(0)}ms wait`));
      }
    } else if (x.kind === 'slice') {
      if (x.sync) rect(x.start, x.end, rowsY.react, 22, 'react', 'render (sync, not sliced)', `render (${x.lanes === 1 ? 'SyncLane' : 'blocking lane'}) ${(x.end - x.start).toFixed(1)}ms — ${L('in one go, no yield in between', 'ek baar mein, beech mein yield nahi')}`);
      else rect(x.start, x.end, rowsY.react, 22, 'react', `${x.units}f`, `time slice ${(x.end - x.start).toFixed(1)}ms, ${x.units} fibers${x.yielded ? ' → yield' : ''}`);
    }
    else if (x.kind === 'paint') rect(x.start, x.end, rowsY.paint, 18, 'render', '', `paint @ ${x.start.toFixed(1)}ms`);
  }
  // render passes (sync, not sliced) and commits from tracer
  for (const c of lab.tracer.commits.slice(0, st.commitsLen)) if (c.end != null) rect(c.start, c.end + 0.15, rowsY.react, 22, 'commit', 'commit', `commit #${c.index} ${c.lanesNames.join('|')}`);
  // in-progress task
  if (st.task && st.task.start != null) rect(st.task.start, now, rowsY.main, 22, TASK_KIND[st.task.kind] || 'pending', st.task.label, `${st.task.label} ${L('(running)', '(chal raha hai)')}`);
  // queued-but-not-yet-run inputs
  for (const m of st.macro || []) if (m.kind === 'event' && m.time <= now) svg.append(s('path', { d: `M${70 + m.time * pxPerMs},${rowsY.input + 4} l5,9 l-10,0 z`, class: 'rx-tl-input is-waiting' }, s('title', null, `${m.label}: ${L('waiting in the queue', 'queue mein wait kar raha hai')}`)));
  svg.append(s('line', { x1: 70 + now * pxPerMs, x2: 70 + now * pxPerMs, y1: 2, y2: H - 12, class: 'rx-tl-now' }));
  const scroller = h('div', { class: 'rx-tl__scroll' }, svg);
  const wrap = h('div', { class: 'rx-tl' }, labels, scroller);
  requestAnimationFrame(() => {
    const x = 70 + now * pxPerMs;
    if (x < scroller.scrollLeft + 80 || x > scroller.scrollLeft + scroller.clientWidth - 80) scroller.scrollLeft = Math.max(0, x - scroller.clientWidth / 2);
  });
  return wrap;
}

/* ======================================================================= scheduler queue + event loop */
const PRI_KIND = { ImmediatePriority: 'err', UserBlockingPriority: 'macro', NormalPriority: 'react', LowPriority: 'pending', IdlePriority: 'pending' };
export function schedulerView(ctx, st) {
  const sq = st.sched?.queue || [];
  const macro = st.macro || [];
  const ctxInfo = st.trees?.ctx || {};
  return h(
    'div',
    { class: 'col gap-8' },
    h('div', { class: 'rx-sub' }, 'Scheduler taskQueue (min-heap, sortIndex = expirationTime)'),
    h(
      'div',
      { class: 'lane lane--col', 'data-empty': L('empty — no React work scheduled', 'empty — koi React kaam scheduled nahi') },
      sq.map((t) => chip(`#${t.id} ${t.label}`, PRI_KIND[t.priority] || 'react', { sub: `${t.priority} · expires @${t.expirationTime > 1e8 ? '∞' : t.expirationTime.toFixed(0) + 'ms'} · ${t.status}${t.runs > 1 ? ` · ${t.runs} slices` : ''}`, active: t.status === 'running' }))
    ),
    h('div', { class: 'rx-sub' }, 'Browser macrotask queue (virtual)'),
    h(
      'div',
      { class: 'lane', 'data-empty': 'empty' },
      macro.map((m) => chip(m.label.replace('Scheduler: performWorkUntilDeadline (MessageChannel)', 'Scheduler message'), m.kind === 'message' ? 'react' : m.kind === 'event' ? 'macro' : 'webapi', { sub: `@${m.time}ms` }))
    ),
    h(
      'div',
      { class: 'row wrap gap-8 small' },
      badge(`syncQueue: ${ctxInfo.syncQueue || 0}`, 'micro'),
      ctxInfo.rendering ? badge('executionContext: RenderContext', 'react') : null,
      ctxInfo.committing ? badge('executionContext: CommitContext', 'commit') : null,
      ctxInfo.pendingPassive ? badge('pending passive effects', 'effect') : null,
      ctxInfo.transition ? badge('inside startTransition', 'webapi') : null
    )
  );
}

/* ======================================================================= lanes */
const LANE_GROUPS = [
  [0, 1, 'Sync'],
  [1, 3, 'InputCont.'],
  [3, 5, 'Default'],
  [5, 6, 'TrHyd'],
  [6, 22, 'Transition 1–16'],
  [22, 27, 'Retry 1–5'],
  [27, 28, 'Sel'],
  [28, 30, 'Idle'],
  [30, 31, 'Offscreen'],
];
export function lanesView(st) {
  const root = st.trees?.root;
  if (!root) return empty('—');
  const rowsDef = [
    ['pendingLanes', root.pendingLanes, 'react', L('Which lanes still have work pending on the root', 'Kis kis lane ka kaam root pe baaki hai')],
    ['renderLanes', root.renderLanes, 'commit', L('The lanes of the render being processed right now', 'Abhi jis render ke lanes process ho rahe hain')],
    ['suspendedLanes', root.suspendedLanes, 'warn', L('Suspended lanes (waiting for data)', 'Suspend hui lanes (data ka wait)')],
    ['pingedLanes', root.pingedLanes, 'micro', L('Were suspended, the promise resolved → retry', 'Suspended thi, promise resolve hua → retry')],
    ['expiredLanes', root.expiredLanes, 'err', L('Expired because of starvation — they will now render synchronously', 'Starve hone se expire — ab sync render hongi')],
  ];
  const head = h('div', { class: 'rx-lanes-row rx-lanes-head' }, h('span', { class: 'rx-lanes-name' }, ''), LANE_GROUPS.map(([a, b, n]) => h('span', { class: 'rx-lanes-group', style: { flex: String(b - a) } }, n)));
  return h(
    'div',
    { class: 'col gap-4' },
    h('div', { class: 'small muted' }, rich(L('31-bit **lanes** bitmask (React 18.2\'s real bit values; bit 0 = SyncLane, priority decreases from left to right). Simplified view: hydration lanes are not used.', '31-bit **lanes** bitmask (React 18.2 ke real bit values; bit 0 = SyncLane, left se right priority kam hoti hai). Simplified view: hydration lanes ka use nahi hota.'))),
    head,
    rowsDef.map(([name, bits, kind, tip]) =>
      h(
        'div',
        { class: 'rx-lanes-row', title: tip },
        h('span', { class: 'rx-lanes-name' }, name),
        Array.from({ length: TotalLanes }, (_, i) => h('span', { class: `rx-bit${bits & (1 << i) ? ` is-on k-${kind}` : ''}`, title: laneName(1 << i) })),
        h('span', { class: 'rx-lanes-val' }, bits ? lanesToNames(bits).map((x) => x.replace('Lane', '')).join(' | ') : '0')
      )
    ),
    root.callbackPriority ? h('div', { class: 'small' }, 'root.callbackPriority = ', h('code', null, laneName(root.callbackPriority)), L(' (the priority of the scheduled task)', ' (scheduled task kis priority ka hai)')) : null
  );
}

export { button, chip, badge };
