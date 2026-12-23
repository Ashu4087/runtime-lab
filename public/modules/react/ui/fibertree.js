// Fiber tree view: indented layout (scales to big trees) with explicit pointer drawing —
// solid = .child (parent → first child), dashed = .sibling, faint curve = .return (on hover).
import { h, s, L, T, bi } from '../../../shared/ui.js';
import {
  Placement, Update, ChildDeletion, Passive, Ref, ContentReset, Visibility, DidCapture, ShouldCapture, Incomplete,
  HostRoot, HostComponent, HostText, FunctionComponent, SimpleMemoComponent, MemoComponent, ContextProvider, ContextConsumer,
  SuspenseComponent, OffscreenComponent, Fragment, LazyComponent, laneKind,
} from '../engine/constants.js';

export const FLAG_BADGES = [
  [Placement, 'P', 'commit', bi('Placement — the commit will insert / move the DOM node', 'Placement — commit mein DOM insert / move hoga')],
  [Update, 'U', 'commit', bi('Update — props/text update, or useLayoutEffect will run', 'Update — props/text update ya useLayoutEffect chalega')],
  [ChildDeletion, 'D', 'err', bi('ChildDeletion — some of its old children will be deleted (fiber.deletions)', 'ChildDeletion — iske kuch purane children delete honge (fiber.deletions)')],
  [Passive, 'E', 'effect', bi('Passive — useEffect (cleanup/setup) will run', 'Passive — useEffect (cleanup/setup) chalega')],
  [Ref, 'R', 'webapi', 'Ref — ref attach/detach'],
  [ContentReset, 'C', 'commit', 'ContentReset — text content reset'],
  [Visibility, 'V', 'render', 'Visibility — Offscreen hide/unhide (Suspense)'],
  [DidCapture, '!', 'warn', bi('DidCapture — this boundary captured a throw', 'DidCapture — is boundary ne throw capture kiya')],
  [ShouldCapture, '?', 'warn', bi('ShouldCapture — the throw will be captured here', 'ShouldCapture — throw yahan capture hoga')],
  [Incomplete, '✗', 'err', bi('Incomplete — this fiber threw (unwind)', 'Incomplete — is fiber ne throw kiya (unwind)')],
];
const LANE_KIND_COLOR = { sync: 'err', continuous: 'macro', default: 'stack', transition: 'webapi', retry: 'micro', idle: 'pending', offscreen: 'pending' };
export function laneChipKind(lanes) {
  const lowest = lanes & -lanes;
  return LANE_KIND_COLOR[laneKind(lowest)] || 'pending';
}

export function fiberIcon(f) {
  switch (f.tag) {
    case HostRoot: return '◎';
    case HostComponent: return '';
    case HostText: return '“';
    case FunctionComponent: return '⚛';
    case SimpleMemoComponent:
    case MemoComponent: return '⚛';
    case ContextProvider: return '⬡';
    case ContextConsumer: return '⬢';
    case SuspenseComponent: return '⏸';
    case OffscreenComponent: return '◌';
    case Fragment: return '◇';
    case LazyComponent: return '⧗';
    default: return '•';
  }
}
export function fiberLabel(f) {
  if (f.tag === HostComponent) return `<${f.name}>`;
  if (f.tag === HostText) return `"${f.props.replace(/^"|"$/g, '').slice(0, 22)}"`;
  return f.name;
}
export function fiberKind(f) {
  if (f.tag === HostComponent || f.tag === HostText) return 'host';
  if (f.tag === FunctionComponent || f.tag === SimpleMemoComponent || f.tag === MemoComponent) return 'comp';
  return 'other';
}

function collectIds(fibers, rootId) {
  const ids = new Set();
  const stack = [rootId];
  let g = 0;
  while (stack.length && g++ < 20000) {
    const id = stack.pop();
    const f = fibers[id];
    if (!f || ids.has(id)) continue;
    ids.add(id);
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return ids;
}

/**
 * @param step  player step
 * @param which 'current' | 'wip'
 * @param o { selectedPair, onSelect(pair, fiber), hoverPair, onHover(pair|null), maxKids, showFlags, title }
 */
export function fiberTreeView(step, which, o = {}) {
  const trees = step?.trees;
  const rootId = which === 'wip' ? trees?.wipRoot : trees?.currentRoot;
  const box = h('div', { class: `rx-ft rx-ft--${which}` });
  if (!trees || rootId == null) {
    box.append(
      h(
        'div',
        { class: 'rx-ft-empty' },
        which === 'wip'
          ? L('No render is running right now → there is no workInProgress tree. (As soon as a render starts, you will see it being built here.)', 'Abhi koi render nahi chal raha → workInProgress tree nahi hai. (Render shuru hote hi yahan banta dikhega.)')
          : L('No tree yet.', 'Abhi tak koi tree nahi.')
      )
    );
    return box;
  }
  const fibers = trees.fibers;
  const currentIds = which === 'wip' ? collectIds(fibers, trees.currentRoot) : null;
  const status = which === 'wip' ? trees.passStatus || {} : null;
  const cursor = which === 'wip' ? trees.wipCursor : null;
  const maxKids = o.maxKids ?? 10;
  const mustShow = new Set();
  for (const id of [cursor, ...(o.extraVisible || [])]) {
    let x = fibers[id];
    let g = 0;
    while (x && g++ < 500) {
      mustShow.add(x.id);
      x = fibers[x.ret];
    }
  }

  // ---- flatten (DFS) with collapsing of long child lists
  const rows = [];
  const rowOf = new Map();
  const kidsOf = new Map();
  const push = (r) => {
    rows.push(r);
    if (r.parent != null) {
      if (!kidsOf.has(r.parent)) kidsOf.set(r.parent, []);
      kidsOf.get(r.parent).push(r);
    }
  };
  const visit = (id, depth, parent = null) => {
    const f = fibers[id];
    if (!f || rows.length > 600) return;
    const r = { f, depth, i: rows.length, parent };
    push(r);
    rowOf.set(f.id, r);
    const kids = [];
    let c = f.child;
    let g = 0;
    while (c != null && g++ < 5000) {
      kids.push(c);
      c = fibers[c]?.sibling ?? null;
    }
    if (kids.length > maxKids) {
      const keep = new Set([...kids.slice(0, maxKids - 2), kids[kids.length - 1]]);
      for (const k of kids) if (mustShow.has(k)) keep.add(k);
      let hidden = 0;
      for (const k of kids) {
        if (keep.has(k)) {
          if (hidden) push({ more: hidden, depth: depth + 1, i: rows.length, parent: f.id });
          hidden = 0;
          visit(k, depth + 1, f.id);
        } else hidden++;
      }
      if (hidden) push({ more: hidden, depth: depth + 1, i: rows.length, parent: f.id });
    } else for (const k of kids) visit(k, depth + 1, f.id);
    if (which === 'wip' && f.deletions?.length) for (const d of f.deletions) push({ deleted: d, depth: depth + 1, i: rows.length, parent: f.id });
  };
  visit(rootId, 0);

  const RH = 25;
  const IND = 15;
  const height = rows.length * RH + 6;
  const svg = s('svg', { class: 'rx-ft-svg', width: '100%', height });
  const defs = s(
    'defs',
    null,
    s('marker', { id: `rxarrow-${which}`, viewBox: '0 0 8 8', refX: '7', refY: '4', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' }, s('path', { d: 'M0,0 L8,4 L0,8 z', class: 'rx-ft-arrowhead' }))
  );
  svg.append(defs);
  const layer = h('div', { class: 'rx-ft-rows', style: { height: `${height}px` } });

  // connectors
  const xOf = (r) => 6 + r.depth * IND;
  const yMid = (r) => r.i * RH + RH / 2 + 2;
  for (const r of rows) {
    if (!r.f) continue;
    const kids = kidsOf.get(r.f.id);
    if (!kids?.length) continue;
    const gx = xOf(r) + 6;
    let prevY = r.i * RH + RH - 2;
    kids.forEach((k, idx) => {
      const y = yMid(k);
      const isFirst = idx === 0 && k.f && r.f.child === k.f.id;
      if (k.deleted) {
        svg.append(s('path', { d: `M${gx},${prevY} L${gx},${y} L${xOf(k) - 2},${y}`, class: 'rx-ft-del' }));
        return;
      }
      svg.append(
        s('path', {
          d: `M${gx},${prevY} L${gx},${y} L${xOf(k) - 2},${y}`,
          class: isFirst ? 'rx-ft-child' : 'rx-ft-sib',
          'marker-end': isFirst || !k.more ? `url(#rxarrow-${which})` : null,
        })
      );
      prevY = y;
    });
  }

  for (const r of rows) {
    const top = r.i * RH + 2;
    const left = xOf(r);
    if (r.more) {
      layer.append(h('div', { class: 'rx-ft-row rx-ft-more', style: { top: `${top}px`, left: `${left}px` } }, L(`… ${r.more} more siblings (collapsed)`, `… ${r.more} aur siblings (collapsed)`)));
      continue;
    }
    if (r.deleted) {
      layer.append(
        h('div', { class: 'rx-ft-row rx-ft-deleted', style: { top: `${top}px`, left: `${left}px` }, title: L('In parent.deletions — the commit will unmount this subtree', 'parent.deletions mein — commit mein ye subtree unmount hoga') }, `✕ ${r.deleted.name} (delete)`)
      );
      continue;
    }
    const f = r.f;
    const cls = ['rx-ft-row', `is-${fiberKind(f)}`];
    if (which === 'wip') {
      if (f.id === cursor) cls.push('is-cursor');
      const st = status[f.pair];
      if (currentIds.has(f.id) && f.tag !== HostRoot) cls.push('is-shared');
      else if (st === 'done') cls.push('is-done');
      else if (st === 'begun') cls.push('is-begun');
      else cls.push('is-pending');
    }
    if (o.selectedPair != null && f.pair === o.selectedPair) cls.push('is-selected');
    if (o.hoverPair != null && f.pair === o.hoverPair) cls.push('is-hover');
    if (f.why?.kind === 'bailout-memo' || f.why?.kind === 'bailout-after-render') cls.push('is-bailout');
    const badges = [];
    if (which === 'wip' || o.showFlags) {
      for (const [bit, label, kind, tip] of FLAG_BADGES) if (f.flags & bit) badges.push(h('span', { class: `rx-flag k-${kind}`, title: tip }, label));
    }
    if (f.lanes) badges.push(h('span', { class: `rx-lane k-${laneChipKind(f.lanes)}`, title: L(`lanes: pending update on this fiber (${f.lanes})`, `lanes: is fiber pe pending update (${f.lanes})`) }, '●'));
    if (f.childLanes) badges.push(h('span', { class: `rx-lane rx-lane--child k-${laneChipKind(f.childLanes)}`, title: L('childLanes: some descendant below has pending work', 'childLanes: neeche kisi descendant pe kaam pending hai') }, '○'));
    const tipLines = [`${f.tagName} #${f.id}${f.alt ? ` (alternate #${f.alt})` : ''}`, f.props ? `props: ${f.props}` : ''];
    if (which === 'wip' && currentIds.has(f.id) && f.tag !== HostRoot) tipLines.push(L('This fiber is the very object from the CURRENT tree — there was no work in this subtree (bailout), so it was not even cloned.', 'Ye fiber CURRENT tree ka hi object hai — is subtree pe kaam nahi tha (bailout), isliye clone bhi nahi hua.'));
    const row = h(
      'div',
      {
        class: cls.join(' '),
        style: { top: `${top}px`, left: `${left}px` },
        title: tipLines.filter(Boolean).join('\n'),
        onClick: () => o.onSelect?.(f.pair, f),
        onMouseenter: () => o.onHover?.(f.pair),
        onMouseleave: () => o.onHover?.(null),
      },
      fiberIcon(f) ? h('span', { class: 'rx-ft-icon' }, fiberIcon(f)) : null,
      h('span', { class: 'rx-ft-name' }, fiberLabel(f)),
      f.key != null ? h('span', { class: 'rx-ft-key' }, `key=${f.key}`) : null,
      f.memo ? h('span', { class: 'rx-ft-tag' }, 'memo') : null,
      f.tag === SuspenseComponent && String(T(f.state) ?? '').startsWith('SUSP') ? h('span', { class: 'rx-ft-tag k-warn' }, 'fallback') : null,
      f.tag === OffscreenComponent ? h('span', { class: 'rx-ft-tag' }, f.state) : null,
      badges.length ? h('span', { class: 'rx-ft-badges' }, badges) : null
    );
    layer.append(row);
  }
  // return pointer for the hovered/selected fiber
  const focusPair = o.hoverPair ?? o.selectedPair;
  if (focusPair != null) {
    const r = rows.find((x) => x.f && x.f.pair === focusPair);
    const pr = r && rows[rowOf.get(r.f.id)?.parent != null ? rowOf.get(rowOf.get(r.f.id).parent)?.i : -1];
    if (r && pr) {
      // estimated right edge of each row box (monospace label), curve runs on the right side
      const est = (row) => xOf(row) + 34 + fiberLabel(row.f).length * 7.3 + (row.f.key != null ? String(row.f.key).length * 6.6 + 34 : 0);
      const x1 = est(r);
      const x2 = est(pr);
      const xm = Math.max(x1, x2) + 36;
      svg.append(s('path', { d: `M${x1},${yMid(r)} C${xm},${yMid(r)} ${xm},${yMid(pr)} ${x2 + 3},${yMid(pr)}`, class: 'rx-ft-ret', 'marker-end': `url(#rxarrow-${which})` }));
      svg.append(s('text', { x: xm - 8, y: (yMid(r) + yMid(pr)) / 2, class: 'rx-ft-retlabel' }, '.return'));
    }
  }
  box.append(h('div', { class: 'rx-ft-canvas', style: { height: `${height}px` } }, svg, layer));
  return box;
}

export function treeLegend() {
  return h(
    'div',
    { class: 'rx-ft-legend' },
    h('span', null, h('i', { class: 'rx-lg-child' }), 'child'),
    h('span', null, h('i', { class: 'rx-lg-sib' }), 'sibling'),
    h('span', null, h('i', { class: 'rx-lg-ret' }), 'return (hover)'),
    h('span', null, h('b', { class: 'rx-lg-box is-pending' }), L('not reached yet', 'abhi nahi pahunche')),
    h('span', null, h('b', { class: 'rx-lg-box is-begun' }), L('beginWork done', 'beginWork hua')),
    h('span', null, h('b', { class: 'rx-lg-box is-done' }), L('completeWork done', 'completeWork hua')),
    h('span', null, h('b', { class: 'rx-lg-box is-shared' }), L('reused from current (skip)', 'current se reuse (skip)')),
    h('span', null, h('span', { class: 'rx-flag k-commit' }, 'P'), h('span', { class: 'rx-flag k-commit' }, 'U'), h('span', { class: 'rx-flag k-err' }, 'D'), h('span', { class: 'rx-flag k-effect' }, 'E'), 'flags'),
    h('span', null, h('span', { class: 'rx-lane k-err' }, '●'), 'lanes  ', h('span', { class: 'rx-lane k-err' }, '○'), 'childLanes')
  );
}
