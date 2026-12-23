// mini-React reconciler — an instrumented, DOM-independent re-implementation of React 18's
// react-reconciler (Fiber, work loop, lanes, hooks, context, Suspense, commit phases).
// Function and field names follow the real source (ReactFiberWorkLoop, ReactFiberBeginWork,
// ReactFiberCompleteWork, ReactChildFiber, ReactFiberHooks, ReactFiberCommitWork, ReactFiberLane …)
// so what you learn here maps 1:1 onto the React codebase.
//
// Simplifications (shown in the UI as well): no class components / error boundaries, no hydration,
// no portals, no StrictMode double-invocation, Offscreen pre-rendering is skipped, update payloads are
// computed in completeWork (React 18 style; React 19 diffs in the commit phase).
import * as C from './constants.js';
import {
  REACT_ELEMENT_TYPE, REACT_FRAGMENT_TYPE, REACT_PROVIDER_TYPE, REACT_CONTEXT_TYPE, REACT_CONSUMER_TYPE,
  REACT_MEMO_TYPE, REACT_LAZY_TYPE, REACT_SUSPENSE_TYPE, REACT_STRICT_MODE_TYPE,
  FunctionComponent, ClassComponent, HostRoot, HostComponent, HostText, Fragment, Mode, ContextConsumer, ContextProvider,
  SuspenseComponent, MemoComponent, SimpleMemoComponent, LazyComponent, OffscreenComponent,
  NoFlags, PerformedWork, Placement, Update, ChildDeletion, ContentReset, DidCapture, Ref, Passive, Visibility,
  Incomplete, ShouldCapture, RefStatic, LayoutStatic, PassiveStatic, StaticMask, MutationMask, LayoutMask, PassiveMask,
  HookHasEffect, HookLayout, HookPassive,
  NoLanes, NoLane, SyncLane, InputContinuousLane, InputContinuousHydrationLane, DefaultLane, DefaultHydrationLane,
  TransitionLanes, TransitionLane1, RetryLanes, RetryLane1, IdleLane, OffscreenLane, NonIdleLanes, NoTimestamp, TotalLanes,
  DiscreteEventPriority, ContinuousEventPriority, DefaultEventPriority, IdleEventPriority,
  ImmediatePriority, UserBlockingPriority, NormalPriority, IdlePriority,
  NoContext, BatchedContext, RenderContext, CommitContext,
  RootInProgress, RootFatalErrored, RootErrored, RootSuspended, RootSuspendedWithDelay, RootCompleted, RootDidNotComplete,
  NESTED_UPDATE_LIMIT, NESTED_PASSIVE_UPDATE_LIMIT, RE_RENDER_LIMIT,
  laneName, lanesToNames, flagNames,
} from './constants.js';
import { bi, L, bcat, both, pick } from './text.js';

export const is = Object.is;
const HostEffectMask = 0b0111111111111111; // clears Incomplete / ShouldCapture, keeps DidCapture
const hasOwn = Object.prototype.hasOwnProperty;

/* ======================================================================= lanes helpers */
export const mergeLanes = (a, b) => a | b;
export const removeLanes = (set, subset) => set & ~subset;
export const intersectLanes = (a, b) => a & b;
export const includesSomeLane = (a, b) => (a & b) !== NoLanes;
export const isSubsetOfLanes = (set, subset) => (set & subset) === subset;
export const getHighestPriorityLane = (lanes) => lanes & -lanes;
export const pickArbitraryLane = (lanes) => getHighestPriorityLane(lanes);
const pickArbitraryLaneIndex = (lanes) => 31 - Math.clz32(lanes);
const laneToIndex = (lane) => pickArbitraryLaneIndex(lane);
export const includesSyncLane = (lanes) => (lanes & SyncLane) !== NoLanes;
export const includesOnlyTransitions = (lanes) => (lanes & TransitionLanes) === lanes;
export const includesOnlyRetries = (lanes) => (lanes & RetryLanes) === lanes;
export const includesOnlyNonUrgentLanes = (lanes) => (lanes & (SyncLane | InputContinuousLane | DefaultLane)) === NoLanes;
export const isTransitionLane = (lane) => (lane & TransitionLanes) !== NoLanes;
export const includesNonIdleWork = (lanes) => (lanes & NonIdleLanes) !== NoLanes;
const SyncDefaultLanes = InputContinuousHydrationLane | InputContinuousLane | DefaultHydrationLane | DefaultLane;
export const includesBlockingLane = (lanes) => (lanes & SyncDefaultLanes) !== NoLanes;

export function getHighestPriorityLanes(lanes) {
  const lane = getHighestPriorityLane(lanes);
  if (lane & TransitionLanes) return lanes & TransitionLanes;
  if (lane & RetryLanes) return lanes & RetryLanes;
  return lane || lanes;
}
export function lanesToEventPriority(lanes) {
  const lane = getHighestPriorityLane(lanes);
  if (lane !== NoLane && lane <= DiscreteEventPriority) return DiscreteEventPriority;
  if (lane !== NoLane && lane <= ContinuousEventPriority) return ContinuousEventPriority;
  if (includesNonIdleWork(lane)) return DefaultEventPriority;
  return IdleEventPriority;
}
const higherEventPriority = (a, b) => (a !== 0 && a < b ? a : b);
const lowerEventPriority = (a, b) => (a === 0 || a > b ? a : b);
function computeExpirationTime(lane, currentTime) {
  if (lane & (SyncLane | InputContinuousLane | InputContinuousHydrationLane)) return currentTime + 250;
  if (lane & (DefaultLane | DefaultHydrationLane | TransitionLanes)) return currentTime + 5000;
  return NoTimestamp;
}

/* ======================================================================= helpers for the trace */
export function getComponentName(fiber) {
  if (!fiber) return '?';
  const t = fiber.type;
  switch (fiber.tag) {
    case HostRoot: return 'HostRoot';
    case HostComponent: return String(t);
    case HostText: return '#text';
    case Fragment: return 'Fragment';
    case Mode: return 'StrictMode';
    case ContextProvider: return `${ctxName(t?._context || t)}.Provider`;
    case ContextConsumer: return `${ctxName(t?._context || t)}.Consumer`;
    case SuspenseComponent: return 'Suspense';
    case OffscreenComponent: return 'Offscreen';
    case LazyComponent: return 'Lazy';
    case MemoComponent: return `Memo(${fnName(t?.type)})`;
    default: return fnName(t);
  }
}
const fnName = (t) => (t && (t.displayName || t.name)) || 'Anonymous';
const ctxName = (c) => (c && (c.displayName || c._name)) || 'Context';
export function isComponentFiber(f) {
  return f && (f.tag === FunctionComponent || f.tag === SimpleMemoComponent || f.tag === MemoComponent || f.tag === ClassComponent);
}

/* ======================================================================= Fiber */
let fiberIds = 0;
export function resetFiberIds() {
  fiberIds = 0;
}
export class FiberNode {
  constructor(tag, pendingProps, key) {
    this.tag = tag;
    this.key = key;
    this.elementType = null;
    this.type = null;
    this.stateNode = null;
    this.return = null;
    this.child = null;
    this.sibling = null;
    this.index = 0;
    this.ref = null;
    this.pendingProps = pendingProps;
    this.memoizedProps = null;
    this.updateQueue = null;
    this.memoizedState = null;
    this.dependencies = null;
    this.flags = NoFlags;
    this.subtreeFlags = NoFlags;
    this.deletions = null;
    this.lanes = NoLanes;
    this.childLanes = NoLanes;
    this.alternate = null;
    // profiler fields (ReactProfilerTimer)
    this.actualDuration = 0;
    this.selfBaseDuration = 0;
    this.treeBaseDuration = 0;
    // instrumentation only (not in React): stable ids for the visualizer
    this._id = ++fiberIds;
    this._pair = this._id;
    this._hv = 0; // hook/queue version, bumped on every hook mutation (snapshot cache key)
    this._line = null; // JSX source line of the element that created it
    this._debugHookTypes = null;
    this._ctxChanged = null;
    this._ownerName = null;
  }
}
const createFiber = (tag, pendingProps, key) => new FiberNode(tag, pendingProps, key);

export function createWorkInProgress(current, pendingProps) {
  let workInProgress = current.alternate;
  if (workInProgress === null) {
    workInProgress = createFiber(current.tag, pendingProps, current.key);
    workInProgress.elementType = current.elementType;
    workInProgress.type = current.type;
    workInProgress.stateNode = current.stateNode;
    workInProgress.alternate = current;
    current.alternate = workInProgress;
    workInProgress._pair = current._pair;
    workInProgress._line = current._line;
  } else {
    workInProgress.pendingProps = pendingProps;
    workInProgress.type = current.type;
    workInProgress.flags = NoFlags;
    workInProgress.subtreeFlags = NoFlags;
    workInProgress.deletions = null;
    workInProgress.actualDuration = 0;
  }
  workInProgress.flags = current.flags & StaticMask;
  workInProgress.childLanes = current.childLanes;
  workInProgress.lanes = current.lanes;
  workInProgress.child = current.child;
  workInProgress.memoizedProps = current.memoizedProps;
  workInProgress.memoizedState = current.memoizedState;
  workInProgress.updateQueue = current.updateQueue;
  const deps = current.dependencies;
  workInProgress.dependencies = deps === null ? null : { lanes: deps.lanes, firstContext: deps.firstContext };
  workInProgress.sibling = current.sibling;
  workInProgress.index = current.index;
  workInProgress.ref = current.ref;
  workInProgress.selfBaseDuration = current.selfBaseDuration;
  workInProgress.treeBaseDuration = current.treeBaseDuration;
  workInProgress._debugHookTypes = current._debugHookTypes;
  workInProgress._hv++;
  return workInProgress;
}

/* ======================================================================= the reconciler */
/**
 * @param host  host config (DOM or in-memory)
 * @param env   { now(), cost(ms), scheduler, scheduleMicrotask(fn,label), getCurrentEventPriority(), line(), trace, onUncaughtError(err, info) }
 */
export function createReconciler(host, env) {
  const T = env.trace; // instrumentation sink
  const Sched = env.scheduler;
  const now = () => env.now();

  /* ------------------------------------------------------------- module state (ReactFiberWorkLoop) */
  let executionContext = NoContext;
  let workInProgressRoot = null;
  let workInProgress = null;
  let workInProgressRootRenderLanes = NoLanes;
  let subtreeRenderLanes = NoLanes;
  let workInProgressRootExitStatus = RootInProgress;
  let workInProgressRootFatalError = null;
  let workInProgressRootSkippedLanes = NoLanes;
  let workInProgressRootInterleavedUpdatedLanes = NoLanes;
  let workInProgressRootRenderPhaseUpdatedLanes = NoLanes;
  let workInProgressRootPingedLanes = NoLanes;
  let rootDoesHavePassiveEffects = false;
  let rootWithPendingPassiveEffects = null;
  let pendingPassiveEffectsLanes = NoLanes;
  let nestedUpdateCount = 0;
  let rootWithNestedUpdates = null;
  let nestedPassiveUpdateCount = 0;
  let rootWithPassiveNestedUpdates = null;
  let isFlushingPassiveEffects = false;
  let didScheduleUpdateDuringPassiveEffects = false;
  let currentEventTransitionLane = NoLane;
  let nextTransitionLane = TransitionLane1;
  let nextRetryLane = RetryLane1;
  let currentUpdatePriority = NoLane;
  let currentTransition = null; // ReactCurrentBatchConfig.transition
  let syncQueue = null;
  let includesLegacySyncCallbacks = false;
  let isFlushingSyncQueue = false;
  let didScheduleSyncMicrotask = false;
  let concurrentQueues = null;
  let renderAttempt = 0; // instrumentation: render pass counter
  let commitCount = 0;
  let renderPassInfo = null;

  /* ------------------------------------------------------------- instrumentation helpers */
  const want = (lvl) => T.want(lvl);
  const step = (lvl, kind, info) => T.step(lvl, kind, info);
  const fname = (f) => getComponentName(f);
  const label = (f) => {
    if (!f) return '?';
    if (f.tag === HostComponent) return `<${f.type}>`;
    if (f.tag === HostText) return `"${String(f.pendingProps ?? f.memoizedProps).slice(0, 18)}"`;
    if (f.tag === HostRoot) return 'HostRoot';
    return `<${fname(f)}>`;
  };
  const lanesStr = (l) => (l === NoLanes ? 'NoLanes' : lanesToNames(l).join(' | '));
  const bump = (f) => {
    if (f) {
      f._hv++;
      if (f.alternate) f.alternate._hv++;
    }
  };
  function domOp(op, info) {
    T.domOp?.({ op, ...info });
  }

  /* ------------------------------------------------------------- update priority & transitions */
  function getCurrentUpdatePriority() {
    return currentUpdatePriority;
  }
  function setCurrentUpdatePriority(p) {
    currentUpdatePriority = p;
  }
  function requestEventTime() {
    return now();
  }
  function claimNextTransitionLane() {
    const lane = nextTransitionLane;
    nextTransitionLane <<= 1;
    if ((nextTransitionLane & TransitionLanes) === NoLanes) nextTransitionLane = TransitionLane1;
    return lane;
  }
  function claimNextRetryLane() {
    const lane = nextRetryLane;
    nextRetryLane <<= 1;
    if ((nextRetryLane & RetryLanes) === NoLanes) nextRetryLane = RetryLane1;
    return lane;
  }
  function requestUpdateLane(fiber) {
    if ((executionContext & RenderContext) !== NoContext && workInProgressRootRenderLanes !== NoLanes) {
      return pickArbitraryLane(workInProgressRootRenderLanes);
    }
    if (currentTransition !== null) {
      if (currentEventTransitionLane === NoLane) currentEventTransitionLane = claimNextTransitionLane();
      return currentEventTransitionLane;
    }
    const updateLane = getCurrentUpdatePriority();
    if (updateLane !== NoLane) return updateLane;
    return env.getCurrentEventPriority();
  }
  function laneReason(lane) {
    if (currentTransition !== null && isTransitionLane(lane)) return bi('inside `startTransition` → **TransitionLane** (non-urgent, interruptible)', '`startTransition` ke andar → **TransitionLane** (non-urgent, interruptible)');
    if ((executionContext & CommitContext) !== NoContext && lane === SyncLane) return bi('inside the commit phase (e.g. `useLayoutEffect`) → **SyncLane**', 'commit phase (jaise `useLayoutEffect`) ke andar → **SyncLane**');
    if (isFlushingPassiveEffects) return bi(`inside a passive effect (\`useEffect\`) → **${laneName(lane)}**`, `passive effect (\`useEffect\`) ke andar → **${laneName(lane)}**`);
    const ev = env.currentEventName?.();
    if (ev && lane === SyncLane) return bi(`inside a discrete event (\`${ev}\`) → **SyncLane**`, `discrete event (\`${ev}\`) ke andar → **SyncLane**`);
    if (ev && lane === InputContinuousLane) return `continuous event (\`${ev}\`) → **InputContinuousLane**`;
    if (lane === DefaultLane) return bi('outside any React event (timer / promise / initial render) → **DefaultLane**', 'kisi React event ke bahar (timer / promise / initial render) → **DefaultLane**');
    return `→ **${laneName(lane)}**`;
  }

  /* ------------------------------------------------------------- root */
  function createFiberRoot(containerInfo) {
    const root = {
      tag: 1, // ConcurrentRoot
      containerInfo,
      current: null,
      finishedWork: null,
      finishedLanes: NoLanes,
      callbackNode: null,
      callbackPriority: NoLane,
      pendingLanes: NoLanes,
      suspendedLanes: NoLanes,
      pingedLanes: NoLanes,
      expiredLanes: NoLanes,
      entangledLanes: NoLanes,
      entanglements: new Array(TotalLanes).fill(NoLanes),
      expirationTimes: new Array(TotalLanes).fill(NoTimestamp),
      pingCache: null,
      _rootError: null,
      _didRetryAfterError: false,
    };
    const uninitializedFiber = createFiber(HostRoot, null, null);
    root.current = uninitializedFiber;
    uninitializedFiber.stateNode = root;
    uninitializedFiber.memoizedState = { element: null };
    uninitializedFiber.updateQueue = { shared: { pending: null, interleaved: null }, baseState: { element: null }, baseQueue: null };
    return root;
  }

  function markRootUpdated(root, updateLane, eventTime) {
    root.pendingLanes |= updateLane;
    if (updateLane !== IdleLane) {
      root.suspendedLanes = NoLanes;
      root.pingedLanes = NoLanes;
    }
  }
  function markRootSuspended(root, suspendedLanes) {
    suspendedLanes = removeLanes(suspendedLanes, workInProgressRootPingedLanes);
    suspendedLanes = removeLanes(suspendedLanes, workInProgressRootInterleavedUpdatedLanes);
    root.suspendedLanes |= suspendedLanes;
    root.pingedLanes &= ~suspendedLanes;
    let lanes = suspendedLanes;
    while (lanes > 0) {
      const index = pickArbitraryLaneIndex(lanes);
      root.expirationTimes[index] = NoTimestamp;
      lanes &= ~(1 << index);
    }
  }
  function markRootPinged(root, pingedLanes) {
    root.pingedLanes |= root.suspendedLanes & pingedLanes;
  }
  function markRootFinished(root, remainingLanes) {
    const noLongerPendingLanes = root.pendingLanes & ~remainingLanes;
    root.pendingLanes = remainingLanes;
    root.suspendedLanes = NoLanes;
    root.pingedLanes = NoLanes;
    root.expiredLanes &= remainingLanes;
    root.entangledLanes &= remainingLanes;
    let lanes = noLongerPendingLanes;
    while (lanes > 0) {
      const index = pickArbitraryLaneIndex(lanes);
      root.entanglements[index] = NoLanes;
      root.expirationTimes[index] = NoTimestamp;
      lanes &= ~(1 << index);
    }
  }
  function markRootEntangled(root, entangledLanes) {
    const rootEntangledLanes = (root.entangledLanes |= entangledLanes);
    let lanes = rootEntangledLanes;
    while (lanes) {
      const index = pickArbitraryLaneIndex(lanes);
      const lane = 1 << index;
      if ((lane & entangledLanes) | (root.entanglements[index] & entangledLanes)) root.entanglements[index] |= entangledLanes;
      lanes &= ~lane;
    }
  }
  function markStarvedLanesAsExpired(root, currentTime) {
    let lanes = root.pendingLanes;
    while (lanes > 0) {
      const index = pickArbitraryLaneIndex(lanes);
      const lane = 1 << index;
      const expirationTime = root.expirationTimes[index];
      if (expirationTime === NoTimestamp) {
        if ((lane & root.suspendedLanes) === NoLanes || (lane & root.pingedLanes) !== NoLanes) {
          root.expirationTimes[index] = computeExpirationTime(lane, currentTime);
        }
      } else if (expirationTime <= currentTime) {
        if (!(root.expiredLanes & lane) && T.want(1)) {
          const waited = Math.round(currentTime - expirationTime + 5000);
          step(1, 'expire', {
            title: bi(`${laneName(lane)} expired (starvation)`, `${laneName(lane)} expire ho gayi (starvation)`),
            text: bi(
              `This lane has been pending for ${waited}ms. React now treats it as **expired** and renders it without time slicing (sync), so the update can never starve.`,
              `Ye lane ${waited}ms se pending thi. React ab ise **expired** maan ke bina time-slicing ke (sync) render karega taaki update kabhi starve na ho.`
            ),
          });
        }
        root.expiredLanes |= lane;
      }
      lanes &= ~lane;
    }
  }

  function getNextLanes(root, wipLanes) {
    const pendingLanes = root.pendingLanes;
    if (pendingLanes === NoLanes) return NoLanes;
    let nextLanes = NoLanes;
    const suspendedLanes = root.suspendedLanes;
    const pingedLanes = root.pingedLanes;
    const nonIdlePendingLanes = pendingLanes & NonIdleLanes;
    if (nonIdlePendingLanes !== NoLanes) {
      const nonIdleUnblockedLanes = nonIdlePendingLanes & ~suspendedLanes;
      if (nonIdleUnblockedLanes !== NoLanes) nextLanes = getHighestPriorityLanes(nonIdleUnblockedLanes);
      else {
        const nonIdlePingedLanes = nonIdlePendingLanes & pingedLanes;
        if (nonIdlePingedLanes !== NoLanes) nextLanes = getHighestPriorityLanes(nonIdlePingedLanes);
      }
    } else {
      const unblockedLanes = pendingLanes & ~suspendedLanes;
      if (unblockedLanes !== NoLanes) nextLanes = getHighestPriorityLanes(unblockedLanes);
      else if (pingedLanes !== NoLanes) nextLanes = getHighestPriorityLanes(pingedLanes);
    }
    if (nextLanes === NoLanes) return NoLanes;
    if (wipLanes !== NoLanes && wipLanes !== nextLanes && (wipLanes & suspendedLanes) === NoLanes) {
      const nextLane = getHighestPriorityLane(nextLanes);
      const wipLane = getHighestPriorityLane(wipLanes);
      if (nextLane >= wipLane || (nextLane === DefaultLane && (wipLane & TransitionLanes) !== NoLanes)) return wipLanes;
    }
    if ((nextLanes & InputContinuousLane) !== NoLanes) nextLanes |= pendingLanes & DefaultLane;
    const entangledLanes = root.entangledLanes;
    if (entangledLanes !== NoLanes) {
      let lanes = nextLanes & entangledLanes;
      while (lanes > 0) {
        const index = pickArbitraryLaneIndex(lanes);
        nextLanes |= root.entanglements[index];
        lanes &= ~(1 << index);
      }
    }
    return nextLanes;
  }

  /* ------------------------------------------------------------- concurrent update queues */
  // React 19 keeps (fiber, queue, update, lane) for every update that arrived while a render was in
  // progress; at the start AND the end of a render they're appended to queue.pending and their lanes are
  // re-marked on the (possibly new) tree, so they can't be lost when beginWork resets fiber.lanes.
  let concurrentEntries = [];
  function pushConcurrentUpdateQueue(queue) {
    if (concurrentQueues === null) concurrentQueues = [queue];
    else if (!concurrentQueues.includes(queue)) concurrentQueues.push(queue);
  }
  function finishQueueingConcurrentUpdates() {
    const entries = concurrentEntries;
    concurrentEntries = [];
    if (concurrentQueues !== null) {
      for (const queue of concurrentQueues) {
        const lastInterleavedUpdate = queue.interleaved;
        if (lastInterleavedUpdate !== null) {
          queue.interleaved = null;
          const firstInterleavedUpdate = lastInterleavedUpdate.next;
          const lastPendingUpdate = queue.pending;
          if (lastPendingUpdate !== null) {
            const firstPendingUpdate = lastPendingUpdate.next;
            lastPendingUpdate.next = firstInterleavedUpdate;
            lastInterleavedUpdate.next = firstPendingUpdate;
          }
          queue.pending = lastInterleavedUpdate;
          bump(queue._fiber);
        }
      }
      concurrentQueues = null;
    }
    for (const { fiber, lane } of entries) if (lane !== NoLane) markUpdateLaneFromFiberToRoot(fiber, lane);
  }
  /** true when a render is in progress (paused between time slices) — then the update must not leak into it */
  const isInterleavedUpdate = () => workInProgressRoot !== null && (executionContext & RenderContext) === NoContext;
  function enqueueIntoQueue(queue, update, fiber) {
    if (isInterleavedUpdate()) {
      if (fiber) concurrentEntries.push({ fiber, lane: update.lane });
      const interleaved = queue.interleaved;
      if (interleaved === null) {
        update.next = update;
        pushConcurrentUpdateQueue(queue);
      } else {
        update.next = interleaved.next;
        interleaved.next = update;
      }
      queue.interleaved = update;
      return true;
    }
    const pending = queue.pending;
    if (pending === null) update.next = update;
    else {
      update.next = pending.next;
      pending.next = update;
    }
    queue.pending = update;
    return false;
  }
  function markUpdateLaneFromFiberToRoot(sourceFiber, lane) {
    sourceFiber.lanes = mergeLanes(sourceFiber.lanes, lane);
    let alternate = sourceFiber.alternate;
    if (alternate !== null) alternate.lanes = mergeLanes(alternate.lanes, lane);
    let node = sourceFiber;
    let parent = sourceFiber.return;
    while (parent !== null) {
      parent.childLanes = mergeLanes(parent.childLanes, lane);
      alternate = parent.alternate;
      if (alternate !== null) alternate.childLanes = mergeLanes(alternate.childLanes, lane);
      node = parent;
      parent = parent.return;
    }
    bump(sourceFiber);
    return node.tag === HostRoot ? node.stateNode : null;
  }

  /* ------------------------------------------------------------- scheduling */
  function checkForNestedUpdates() {
    if (nestedUpdateCount > NESTED_UPDATE_LIMIT) {
      nestedUpdateCount = 0;
      rootWithNestedUpdates = null;
      throw new Error(
        'Maximum update depth exceeded. This can happen when a component repeatedly calls setState inside componentWillUpdate or componentDidUpdate. React limits the number of nested updates to prevent infinite loops.'
      );
    }
    if (nestedPassiveUpdateCount > NESTED_PASSIVE_UPDATE_LIMIT) {
      nestedPassiveUpdateCount = 0;
      rootWithPassiveNestedUpdates = null;
      env.reactError(
        "Warning: Maximum update depth exceeded. This can happen when a component calls setState inside useEffect, but useEffect either doesn't have a dependency array, or one of the dependencies changes on every render."
      );
      env.abort?.(
        bi(
          'useEffect → setState → render → useEffect … infinite loop. Real React would keep going (a new task every time) and the tab would get slow. The lab stopped the simulation here.',
          'useEffect → setState → render → useEffect … infinite loop. Real React mein ye chalta rehta (har baar naya task), tab slow ho jata. Lab ne simulation yahin rok di.'
        )
      );
    }
  }

  function scheduleUpdateOnFiber(root, fiber, lane, eventTime) {
    checkForNestedUpdates();
    markRootUpdated(root, lane, eventTime);
    if ((executionContext & RenderContext) !== NoContext && root === workInProgressRoot) {
      workInProgressRootRenderPhaseUpdatedLanes |= lane;
    } else {
      if (root === workInProgressRoot) {
        if ((executionContext & RenderContext) === NoContext) workInProgressRootInterleavedUpdatedLanes |= lane;
        if (workInProgressRootExitStatus === RootSuspendedWithDelay) markRootSuspended(root, workInProgressRootRenderLanes);
      }
      ensureRootIsScheduled(root, eventTime);
    }
    if (isFlushingPassiveEffects) didScheduleUpdateDuringPassiveEffects = true;
  }

  function ensureRootIsScheduled(root, currentTime) {
    const existingCallbackNode = root.callbackNode;
    markStarvedLanesAsExpired(root, currentTime);
    const nextLanes = getNextLanes(root, root === workInProgressRoot ? workInProgressRootRenderLanes : NoLanes);
    if (nextLanes === NoLanes) {
      if (existingCallbackNode !== null) Sched.cancelCallback(existingCallbackNode);
      root.callbackNode = null;
      root.callbackPriority = NoLane;
      return;
    }
    const newCallbackPriority = getHighestPriorityLane(nextLanes);
    const existingCallbackPriority = root.callbackPriority;
    if (existingCallbackPriority === newCallbackPriority) {
      if (want(2))
        step(2, 'ensure', {
          title: 'ensureRootIsScheduled → existing task reuse',
          text: bi(
            `The root already has work scheduled at **${laneName(existingCallbackPriority)}** priority, so no new task is created. This update will be **batched** into that same render.`,
            `Root pe pehle se **${laneName(existingCallbackPriority)}** priority ka kaam scheduled hai, isliye naya task nahi bana. Ye update usi render mein **batch** ho jayega.`
          ),
        });
      return;
    }
    let interrupted = false;
    if (existingCallbackNode != null) {
      Sched.cancelCallback(existingCallbackNode);
      interrupted = workInProgressRoot === root && workInProgress !== null;
    }
    let newCallbackNode;
    if (newCallbackPriority === SyncLane) {
      scheduleSyncCallback(performSyncWorkOnRoot.bind(null, root));
      if (!didScheduleSyncMicrotask) {
        didScheduleSyncMicrotask = true;
        env.scheduleMicrotask(() => {
          didScheduleSyncMicrotask = false;
          if ((executionContext & (RenderContext | CommitContext)) === NoContext) flushSyncCallbacks();
        }, 'React: flushSyncCallbacks');
      }
      newCallbackNode = null;
      if (want(1))
        step(1, 'ensure', {
          title: 'ensureRootIsScheduled → SyncLane: microtask',
          text: bi(
            `Next lanes = **${lanesStr(nextLanes)}**. SyncLane work does not go to the Scheduler: React puts it in the **syncQueue** and schedules a **microtask** (\`scheduleMicrotask(flushSyncCallbacks)\`). The render happens right after the event handler finishes — all setState calls in between are applied together (batched).${interrupted ? '\n⚠️ A paused (time-sliced) render was in progress — it will now be **interrupted**, because SyncLane is more urgent.' : ''}`,
            `Next lanes = **${lanesStr(nextLanes)}**. SyncLane ka kaam Scheduler mein nahi jaata: React use **syncQueue** mein daalta hai aur ek **microtask** schedule karta hai (\`scheduleMicrotask(flushSyncCallbacks)\`). Event handler khatam hote hi render hoga — beech ke saare setState ek saath (batched).${interrupted ? '\n⚠️ Ek paused (time-sliced) render chal raha tha — ab woh **interrupt** hoga, kyunki SyncLane zyada urgent hai.' : ''}`
          ),
          kind: 'micro',
        });
    } else {
      let schedulerPriorityLevel;
      const ep = lanesToEventPriority(nextLanes);
      if (ep === DiscreteEventPriority) schedulerPriorityLevel = ImmediatePriority;
      else if (ep === ContinuousEventPriority) schedulerPriorityLevel = UserBlockingPriority;
      else if (ep === DefaultEventPriority) schedulerPriorityLevel = NormalPriority;
      else schedulerPriorityLevel = IdlePriority;
      newCallbackNode = Sched.scheduleCallback(schedulerPriorityLevel, performConcurrentWorkOnRoot.bind(null, root), `performConcurrentWorkOnRoot (${lanesStr(nextLanes)})`);
      if (want(1))
        step(1, 'ensure', {
          title: `ensureRootIsScheduled → Scheduler task (${C.PRIORITY_NAMES[schedulerPriorityLevel]})`,
          text: bi(
            `Next lanes = **${lanesStr(nextLanes)}** → event priority → Scheduler priority **${C.PRIORITY_NAMES[schedulerPriorityLevel]}**. \`scheduleCallback(performConcurrentWorkOnRoot)\` put a task in the queue; the Scheduler will run it later through a **MessageChannel** message (no render yet).${interrupted ? '\n⚠️ The old scheduled/paused work was cancelled — more urgent lanes arrived (**interruption**).' : ''}`,
            `Next lanes = **${lanesStr(nextLanes)}** → event priority → Scheduler priority **${C.PRIORITY_NAMES[schedulerPriorityLevel]}**. \`scheduleCallback(performConcurrentWorkOnRoot)\` se task queue mein gaya; Scheduler use **MessageChannel** message ke through baad mein chalayega (abhi render nahi hua).${interrupted ? '\n⚠️ Purana scheduled/paused kaam cancel hua — zyada urgent lanes aa gayi (**interruption**).' : ''}`
          ),
          kind: 'macro',
        });
    }
    root.callbackPriority = newCallbackPriority;
    root.callbackNode = newCallbackNode;
  }

  function scheduleSyncCallback(callback) {
    if (syncQueue === null) syncQueue = [callback];
    else syncQueue.push(callback);
  }
  function flushSyncCallbacks() {
    if (!isFlushingSyncQueue && syncQueue !== null) {
      isFlushingSyncQueue = true;
      let i = 0;
      const previousUpdatePriority = getCurrentUpdatePriority();
      try {
        const queue = syncQueue;
        setCurrentUpdatePriority(DiscreteEventPriority);
        for (; i < queue.length; i++) {
          let callback = queue[i];
          do {
            callback = callback(true);
          } while (callback !== null && callback !== undefined);
        }
        syncQueue = null;
      } catch (error) {
        if (syncQueue !== null) syncQueue = syncQueue.slice(i + 1);
        throw error;
      } finally {
        setCurrentUpdatePriority(previousUpdatePriority);
        isFlushingSyncQueue = false;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------- performSyncWorkOnRoot / performConcurrentWorkOnRoot */
  function performSyncWorkOnRoot(root) {
    if ((executionContext & (RenderContext | CommitContext)) !== NoContext) throw new Error('Should not already be working.');
    flushPassiveEffects();
    let lanes = getNextLanes(root, NoLanes);
    if (!includesSomeLane(lanes, SyncLane)) {
      ensureRootIsScheduled(root, now());
      return null;
    }
    let exitStatus = renderRootSync(root, lanes);
    if (exitStatus === RootErrored) exitStatus = recoverFromConcurrentError(root, lanes, true);
    if (exitStatus === RootFatalErrored) {
      const fatalError = workInProgressRootFatalError;
      prepareFreshStack(root, NoLanes);
      markRootSuspended(root, lanes);
      ensureRootIsScheduled(root, now());
      throw fatalError;
    }
    if (exitStatus === RootDidNotComplete) {
      markRootSuspended(root, lanes);
      ensureRootIsScheduled(root, now());
      return null;
    }
    const finishedWork = root.current.alternate;
    root.finishedWork = finishedWork;
    root.finishedLanes = lanes;
    commitRoot(root);
    ensureRootIsScheduled(root, now());
    return null;
  }

  function performConcurrentWorkOnRoot(root, didTimeout) {
    currentEventTransitionLane = NoLanes;
    if ((executionContext & (RenderContext | CommitContext)) !== NoContext) throw new Error('Should not already be working.');
    const originalCallbackNode = root.callbackNode;
    const didFlushPassiveEffects = flushPassiveEffects();
    if (didFlushPassiveEffects) {
      if (root.callbackNode !== originalCallbackNode) return null;
    }
    const lanes = getNextLanes(root, root === workInProgressRoot ? workInProgressRootRenderLanes : NoLanes);
    if (lanes === NoLanes) return null;
    const shouldTimeSlice = !includesBlockingLane(lanes) && !includesSomeLane(lanes, root.expiredLanes) && !didTimeout;
    let exitStatus = shouldTimeSlice ? renderRootConcurrent(root, lanes) : renderRootSync(root, lanes);
    if (exitStatus !== RootInProgress) {
      if (exitStatus === RootErrored) exitStatus = recoverFromConcurrentError(root, lanes, false);
      if (exitStatus === RootFatalErrored) {
        const fatalError = workInProgressRootFatalError;
        prepareFreshStack(root, NoLanes);
        markRootSuspended(root, lanes);
        ensureRootIsScheduled(root, now());
        throw fatalError;
      }
      if (exitStatus === RootDidNotComplete) {
        markRootSuspended(root, lanes);
      } else {
        const finishedWork = root.current.alternate;
        root.finishedWork = finishedWork;
        root.finishedLanes = lanes;
        finishConcurrentRender(root, exitStatus, lanes);
      }
    }
    ensureRootIsScheduled(root, now());
    if (root.callbackNode === originalCallbackNode) {
      return performConcurrentWorkOnRoot.bind(null, root);
    }
    return null;
  }

  function recoverFromConcurrentError(root, errorRetryLanes, wasSync) {
    if (root._didRetryAfterError) return RootErrored;
    root._didRetryAfterError = true;
    if (want(1))
      step(1, 'error', {
        title: bi('Render error → React tries once more (sync)', 'Render error → React ek baar dobara (sync) try karta hai'),
        text: bi(
          'An error was thrown during render. Real React (18) first **renders once more, synchronously** — maybe the error came from a concurrent data race. If it throws again, the root is unmounted (there is no error boundary).',
          'Render ke dauraan error aaya. Real React (18) pehle **ek baar synchronously dobara render** karta hai — shayad error kisi concurrent data race ki wajah se tha. Agar phir bhi error aaya to root unmount ho jayega (koi error boundary nahi hai).'
        ),
        kind: 'err',
      });
    root._rootError = null;
    const exitStatus = renderRootSync(root, errorRetryLanes);
    if (exitStatus !== RootErrored && exitStatus !== RootFatalErrored) {
      env.reactError('There was an error during concurrent rendering but React was able to recover by instead synchronously rendering the entire root.');
    }
    return exitStatus;
  }

  function finishConcurrentRender(root, exitStatus, lanes) {
    switch (exitStatus) {
      case RootErrored:
      case RootCompleted:
        commitRoot(root);
        break;
      case RootSuspended:
        markRootSuspended(root, lanes);
        commitRoot(root);
        break;
      case RootSuspendedWithDelay:
        markRootSuspended(root, lanes);
        if (includesOnlyTransitions(lanes)) {
          if (want(1))
            step(1, 'suspend', {
              title: bi('Transition suspended → NOT committed (the old UI stays visible)', 'Transition suspend hui → commit NAHI kiya (purana UI dikhta rahega)'),
              text: bi(
                `This render was only for **transition lanes** (${lanesStr(lanes)}) and it would have had to show the fallback of an already-visible Suspense boundary. React doesn't do that: transitions **never hide content that is already revealed**. So the root is marked *suspended* (\`markRootSuspended\`) and the commit is skipped. When the data arrives there will be a **ping** and the render runs again. Until then \`isPending\` stays true.`,
                `Ye render sirf **transition lanes** (${lanesStr(lanes)}) ka tha aur ek already-visible Suspense boundary ko fallback dikhana padta. React aisa nahi karta: transitions **already revealed content ko chhupate nahi**. Isliye root ko *suspended* mark kiya (\`markRootSuspended\`) aur commit skip. Data aane pe **ping** hoga aur render dobara chalega. Tab tak \`isPending\` true rahega.`
              ),
              kind: 'warn',
            });
          break;
        }
        commitRoot(root);
        break;
      default:
        commitRoot(root);
    }
  }

  /* ------------------------------------------------------------- render roots */
  function prepareFreshStack(root, lanes) {
    root.finishedWork = null;
    root.finishedLanes = NoLanes;
    const interruptedWip = workInProgress;
    const interruptedLanes = workInProgressRootRenderLanes;
    if (workInProgress !== null) {
      resetContextStack();
      if (renderPassInfo && !renderPassInfo.done) {
        renderPassInfo.done = true;
        renderPassInfo.discarded = true;
        T.renderPassEnd?.(renderPassInfo, 'discarded');
      }
    }
    workInProgressRoot = root;
    const rootWorkInProgress = createWorkInProgress(root.current, null);
    workInProgress = rootWorkInProgress;
    workInProgressRootRenderLanes = subtreeRenderLanes = lanes;
    workInProgressRootExitStatus = RootInProgress;
    workInProgressRootFatalError = null;
    workInProgressRootSkippedLanes = NoLanes;
    workInProgressRootInterleavedUpdatedLanes = NoLanes;
    workInProgressRootRenderPhaseUpdatedLanes = NoLanes;
    workInProgressRootPingedLanes = NoLanes;
    finishQueueingConcurrentUpdates();
    if (lanes !== NoLanes) {
      renderAttempt++;
      renderPassInfo = { id: renderAttempt, lanes, start: now(), done: false };
      T.renderPassStart?.(renderPassInfo);
      if (want(1))
        step(1, 'render-start', {
          title: bi(`Render phase starts — prepareFreshStack (${lanesStr(lanes)})`, `Render phase shuru — prepareFreshStack (${lanesStr(lanes)})`),
          text: bi(
            (interruptedWip ? `⚠️ The previous unfinished render (${lanesStr(interruptedLanes)}) was **thrown away** — its workInProgress tree is discarded. ` : '') +
              `\`createWorkInProgress(root.current)\` created the HostRoot **workInProgress** fiber (or reused the alternate — double buffering). Now the work loop runs \`beginWork\` on every fiber (going down) and \`completeWork\` (coming back up). The render phase is **pure**: the DOM is not touched yet.`,
            (interruptedWip ? `⚠️ Pichla adhoora render (${lanesStr(interruptedLanes)}) **phenk diya gaya** — uska workInProgress tree discard. ` : '') +
              `\`createWorkInProgress(root.current)\` se HostRoot ka **workInProgress** fiber bana (ya alternate reuse hua — double buffering). Ab work loop har fiber pe \`beginWork\` (neeche jaate hue) aur \`completeWork\` (upar aate hue) chalayega. Render phase **pure** hai: DOM ko abhi touch nahi kiya jaata.`
          ),
          kind: 'react',
          fiber: rootWorkInProgress,
        });
    }
    return rootWorkInProgress;
  }

  function renderRootSync(root, lanes) {
    const prevExecutionContext = executionContext;
    executionContext |= RenderContext;
    if (workInProgressRoot !== root || workInProgressRootRenderLanes !== lanes) prepareFreshStack(root, lanes);
    const syncStart = now();
    for (;;) {
      try {
        workLoopSync();
        break;
      } catch (thrownValue) {
        handleError(root, thrownValue);
      }
    }
    resetContextDependencies();
    executionContext = prevExecutionContext;
    if (workInProgress !== null) throw new Error('Cannot commit an incomplete root. This error is likely caused by a bug in React. Please file an issue.');
    T.slice?.({ start: syncStart, end: now(), units: 0, yielded: false, lanes, sync: true });
    // "It's safe to process the queue now that the render phase is complete."
    finishQueueingConcurrentUpdates();
    workInProgressRoot = null;
    workInProgressRootRenderLanes = NoLanes;
    endRenderPass();
    return workInProgressRootExitStatus;
  }
  function workLoopSync() {
    while (workInProgress !== null) performUnitOfWork(workInProgress);
  }

  function renderRootConcurrent(root, lanes) {
    const prevExecutionContext = executionContext;
    executionContext |= RenderContext;
    const fresh = workInProgressRoot !== root || workInProgressRootRenderLanes !== lanes;
    if (fresh) prepareFreshStack(root, lanes);
    else if (want(1))
      step(1, 'resume', {
        title: bi(`Render resume (${lanesStr(lanes)}) — right where it stopped`, `Render resume (${lanesStr(lanes)}) — wahin se jahan ruka tha`),
        text: bi(
          `The Scheduler gave a new time slice. The work loop continues from \`workInProgress\` = ${label(workInProgress)}. No more urgent update arrived in between, so the earlier work is reused (no restart).`,
          `Scheduler ne naya time slice diya. \`workInProgress\` = ${label(workInProgress)} se work loop aage badhega. Beech mein koi zyada urgent update nahi aaya, isliye purana kaam reuse hua (restart nahi).`
        ),
        kind: 'react',
        fiber: workInProgress,
      });
    const sliceStart = now();
    let units = 0;
    for (;;) {
      try {
        while (workInProgress !== null && !Sched.shouldYield()) {
          performUnitOfWork(workInProgress);
          units++;
        }
        break;
      } catch (thrownValue) {
        handleError(root, thrownValue);
      }
    }
    resetContextDependencies();
    executionContext = prevExecutionContext;
    if (workInProgress !== null) {
      if (want(1))
        step(1, 'yield', {
          title: bi(`shouldYield() = true → main thread back to the browser (${(now() - sliceStart).toFixed(1)}ms slice)`, `shouldYield() = true → main thread browser ko wapas (${(now() - sliceStart).toFixed(1)}ms slice)`),
          text: bi(
            `The transition render is **time-sliced**: \`shouldYield()\` is checked after every fiber. ~5ms have passed, so React paused (${units} fibers in this slice). The unfinished workInProgress tree stays in memory; \`performConcurrentWorkOnRoot\` returns a **continuation** and the Scheduler will post a new MessageChannel task. In between, the browser can handle input events and paint.`,
            `Transition render **time-sliced** hai: har fiber ke baad \`shouldYield()\` check hota hai. ~5ms ho gaye, isliye React ruk gaya (${units} fibers is slice mein). Adhoora workInProgress tree memory mein hai; \`performConcurrentWorkOnRoot\` ek **continuation** return karta hai aur Scheduler naya MessageChannel task post karega. Beech mein browser input events handle kar sakta hai aur paint kar sakta hai.`
          ),
          kind: 'macro',
          fiber: workInProgress,
        });
      T.slice?.({ start: sliceStart, end: now(), units, yielded: true, lanes });
      return RootInProgress;
    }
    T.slice?.({ start: sliceStart, end: now(), units, yielded: false, lanes });
    finishQueueingConcurrentUpdates();
    workInProgressRoot = null;
    workInProgressRootRenderLanes = NoLanes;
    endRenderPass();
    return workInProgressRootExitStatus;
  }

  function endRenderPass() {
    if (renderPassInfo && !renderPassInfo.done) {
      renderPassInfo.done = true;
      renderPassInfo.end = now();
      renderPassInfo.exit = workInProgressRootExitStatus;
      T.renderPassEnd?.(renderPassInfo, 'complete');
      if (want(1))
        step(1, 'render-done', {
          title: `Render phase complete (${C.EXIT_NAMES[workInProgressRootExitStatus]})`,
          text:
            workInProgressRootExitStatus === RootCompleted
              ? bi(
                  'The whole workInProgress tree is built: every fiber has its flags (Placement / Update / ChildDeletion / Passive…) and `subtreeFlags` have bubbled all the way up. Next: the **commit phase** — it is synchronous and cannot pause in the middle.',
                  'Poora workInProgress tree ban gaya: har fiber pe flags (Placement / Update / ChildDeletion / Passive…) lag chuke hain aur `subtreeFlags` upar tak bubble ho gaye. Ab **commit phase** — ye synchronous hai, beech mein ruk nahi sakta.'
                )
              : workInProgressRootExitStatus === RootSuspendedWithDelay || workInProgressRootExitStatus === RootSuspended
                ? bi(
                    'Render finished, but a component **suspended** (threw a promise). Now React decides: commit the fallback or wait.',
                    'Render khatam, lekin kisi component ne **suspend** kiya (promise throw kiya). Ab decide hoga: fallback commit karein ya wait karein.'
                  )
                : bi('Render finished (with an error). An error update was captured on the root.', 'Render khatam (error ke saath). Root pe error update capture hua.'),
          kind: 'react',
        });
    }
  }

  function performUnitOfWork(unitOfWork) {
    const current = unitOfWork.alternate;
    T.onBegin?.(unitOfWork);
    const t0 = now();
    unitOfWork._didBailout = false;
    const next = beginWork(current, unitOfWork, subtreeRenderLanes);
    const elapsed = now() - t0;
    unitOfWork._selfTime = elapsed;
    unitOfWork.actualDuration += elapsed;
    // React: "Don't update base render times for bailouts"
    if (!unitOfWork._didBailout) unitOfWork.selfBaseDuration = elapsed;
    unitOfWork.memoizedProps = unitOfWork.pendingProps;
    if (next === null) completeUnitOfWork(unitOfWork);
    else workInProgress = next;
  }

  function completeUnitOfWork(unitOfWork) {
    let completedWork = unitOfWork;
    do {
      const current = completedWork.alternate;
      const returnFiber = completedWork.return;
      if ((completedWork.flags & Incomplete) === NoFlags) {
        const t0 = now();
        const next = completeWork(current, completedWork, subtreeRenderLanes);
        const el = now() - t0;
        completedWork._selfTime = (completedWork._selfTime || 0) + el;
        if (!completedWork._didBailout) completedWork.selfBaseDuration += el;
        T.onComplete?.(completedWork);
        if (next !== null) {
          workInProgress = next;
          return;
        }
      } else {
        const next = unwindWork(current, completedWork, subtreeRenderLanes);
        if (next !== null) {
          next.flags &= HostEffectMask;
          workInProgress = next;
          if (want(1))
            step(1, 'unwind', {
              title: bi(`unwindWork → ${label(next)} captured the throw`, `unwindWork → ${label(next)} ne throw capture kiya`),
              text:
                next.tag === SuspenseComponent
                  ? bi(
                      `While **unwinding** upward from the suspended component, React found the nearest **Suspense boundary**. It gets the \`DidCapture\` flag; now React runs \`beginWork\` on this boundary again and this time renders the **fallback**.`,
                      `Suspend hue component se upar ki taraf **unwind** karte hue nearest **Suspense boundary** mili. Uspe \`DidCapture\` flag laga; ab React isi boundary pe dobara \`beginWork\` karega aur is baar **fallback** render karega.`
                    )
                  : bi(
                      'The error unwound up to HostRoot. The root will render again with its children removed (null) — the whole app unmounts (no error boundary).',
                      'Error HostRoot tak unwind hua. Root apne children ko hata ke (null) dobara render karega — poora app unmount (koi error boundary nahi).'
                    ),
              kind: 'warn',
              fiber: next,
            });
          return;
        }
        if (returnFiber !== null) {
          returnFiber.flags |= Incomplete;
          returnFiber.subtreeFlags = NoFlags;
          returnFiber.deletions = null;
        } else {
          workInProgressRootExitStatus = RootDidNotComplete;
          workInProgress = null;
          return;
        }
      }
      const siblingFiber = completedWork.sibling;
      if (siblingFiber !== null) {
        workInProgress = siblingFiber;
        return;
      }
      completedWork = returnFiber;
      workInProgress = completedWork;
    } while (completedWork !== null);
    if (workInProgressRootExitStatus === RootInProgress) workInProgressRootExitStatus = RootCompleted;
  }

  function handleError(root, thrownValue) {
    for (;;) {
      let erroredWork = workInProgress;
      try {
        resetContextDependencies();
        resetHooksAfterThrow();
        if (erroredWork === null || erroredWork.return === null) {
          workInProgressRootExitStatus = RootFatalErrored;
          workInProgressRootFatalError = thrownValue;
          workInProgress = null;
          return;
        }
        throwException(root, erroredWork.return, erroredWork, thrownValue, workInProgressRootRenderLanes);
        completeUnitOfWork(erroredWork);
      } catch (yetAnotherThrownValue) {
        thrownValue = yetAnotherThrownValue;
        if (workInProgress === erroredWork && erroredWork !== null) {
          erroredWork = erroredWork.return;
          workInProgress = erroredWork;
        } else erroredWork = workInProgress;
        continue;
      }
      return;
    }
  }

  function renderDidSuspend() {
    if (workInProgressRootExitStatus === RootInProgress) workInProgressRootExitStatus = RootSuspended;
  }
  function renderDidSuspendDelayIfPossible() {
    if (workInProgressRootExitStatus === RootInProgress || workInProgressRootExitStatus === RootSuspended || workInProgressRootExitStatus === RootErrored) {
      workInProgressRootExitStatus = RootSuspendedWithDelay;
    }
    if (workInProgressRoot !== null && (includesNonIdleWork(workInProgressRootSkippedLanes) || includesNonIdleWork(workInProgressRootInterleavedUpdatedLanes))) {
      markRootSuspended(workInProgressRoot, workInProgressRootRenderLanes);
    }
  }
  function renderDidError() {
    if (workInProgressRootExitStatus !== RootSuspendedWithDelay) workInProgressRootExitStatus = RootErrored;
  }
  function markSkippedUpdateLanes(lane) {
    workInProgressRootSkippedLanes = mergeLanes(lane, workInProgressRootSkippedLanes);
  }

  /* ------------------------------------------------------------- throwException (Suspense + errors) */
  function throwException(root, returnFiber, sourceFiber, value, rootRenderLanes) {
    sourceFiber.flags |= Incomplete;
    if (value !== null && typeof value === 'object' && typeof value.then === 'function') {
      const wakeable = value;
      const boundary = getNearestSuspenseBoundaryToCapture(returnFiber);
      if (want(1))
        step(1, 'suspend', {
          title: bi(`${label(sourceFiber)} threw a promise → SUSPEND`, `${label(sourceFiber)} ne promise throw kiya → SUSPEND`),
          text: boundary
            ? bi(
                `The component's data was not ready, so it **threw a promise (thenable)**. React found the nearest \`<Suspense>\` boundary and set \`ShouldCapture\` on it. A **ping listener** was attached to the promise — when it resolves, a new render of the root is scheduled.`,
                `Component ka data ready nahi tha, isliye usne ek **promise (thenable) throw** kiya. React ne nearest \`<Suspense>\` boundary dhoondhi aur uspe \`ShouldCapture\` lagaya. Promise pe **ping listener** attach hua — resolve hone pe root dobara render schedule hoga.`
              )
            : bi(`A promise was thrown, but there is no \`<Suspense>\` boundary above it.`, `Promise throw hua lekin upar koi \`<Suspense>\` boundary nahi hai.`),
          kind: 'warn',
          fiber: sourceFiber,
          line: sourceFiber._line,
        });
      if (boundary !== null) {
        boundary.flags |= ShouldCapture;
        boundary.lanes = rootRenderLanes;
        attachPingListener(root, wakeable, rootRenderLanes);
        let wakeables = boundary.updateQueue;
        if (wakeables === null) boundary.updateQueue = new Set([wakeable]);
        else wakeables.add(wakeable);
        return;
      }
      if (!includesSyncLane(rootRenderLanes)) {
        attachPingListener(root, wakeable, rootRenderLanes);
        renderDidSuspendDelayIfPossible();
        return;
      }
      value = new Error(
        'A component suspended while responding to synchronous input. This will cause the UI to be replaced with a loading indicator. To fix, updates that suspend should be wrapped with startTransition.'
      );
    }
    // Error path: no class error boundaries in mini-React → HostRoot captures.
    renderDidError();
    const errorInfo = { error: value, componentName: fname(sourceFiber), stack: componentStack(sourceFiber) };
    if (want(1))
      step(1, 'error', {
        title: `Render error in ${label(sourceFiber)}`,
        text: bi(
          `\`${String(value?.message ?? value)}\`\nNo error boundary was found (mini-React has no class components), so the error goes up to **HostRoot** → the root unmounts its content.`,
          `\`${String(value?.message ?? value)}\`\nError boundary nahi mila (mini-React mein class components nahi hain), isliye error **HostRoot** tak jayega → root apna content unmount karega.`
        ),
        kind: 'err',
        fiber: sourceFiber,
        line: env.line(),
      });
    let node = returnFiber;
    while (node !== null) {
      if (node.tag === HostRoot) {
        node.flags |= ShouldCapture;
        const lane = pickArbitraryLane(rootRenderLanes);
        node.lanes = mergeLanes(node.lanes, lane);
        root._rootError = errorInfo;
        return;
      }
      node = node.return;
    }
  }
  function componentStack(fiber) {
    const out = [];
    let f = fiber;
    while (f) {
      if (isComponentFiber(f) || f.tag === SuspenseComponent || f.tag === ContextProvider) out.push(`    at ${fname(f)}`);
      f = f.return;
    }
    return out.join('\n');
  }
  function getNearestSuspenseBoundaryToCapture(returnFiber) {
    let node = returnFiber;
    while (node !== null) {
      if (node.tag === SuspenseComponent) return node;
      node = node.return;
    }
    return null;
  }
  function attachPingListener(root, wakeable, lanes) {
    let pingCache = root.pingCache;
    let threadIDs;
    if (pingCache === null) {
      pingCache = root.pingCache = new WeakMap();
      threadIDs = new Set();
      pingCache.set(wakeable, threadIDs);
    } else {
      threadIDs = pingCache.get(wakeable);
      if (threadIDs === undefined) {
        threadIDs = new Set();
        pingCache.set(wakeable, threadIDs);
      }
    }
    if (!threadIDs.has(lanes)) {
      threadIDs.add(lanes);
      const ping = () => pingSuspendedRoot(root, wakeable, lanes);
      wakeable.then(ping, ping);
    }
  }
  function pingSuspendedRoot(root, wakeable, pingedLanes) {
    const pingCache = root.pingCache;
    if (pingCache !== null) pingCache.delete(wakeable);
    markRootPinged(root, pingedLanes);
    if (want(1))
      step(1, 'ping', {
        title: `Promise resolve → pingSuspendedRoot (${lanesStr(pingedLanes)})`,
        text: bi(
          'The promise that made the render suspend has **resolved**. React **pings** the root (`markRootPinged`) and calls `ensureRootIsScheduled` — the suspended lanes will now be tried again.',
          'Jis promise ki wajah se render suspend hua tha woh **resolve** ho gaya. React root ko **ping** karta hai (`markRootPinged`) aur `ensureRootIsScheduled` — suspended lanes ab dobara try hongi.'
        ),
        kind: 'micro',
      });
    if (workInProgressRoot === root && isSubsetOfLanes(workInProgressRootRenderLanes, pingedLanes)) {
      if (workInProgressRootExitStatus === RootSuspendedWithDelay) prepareFreshStack(root, NoLanes);
      else workInProgressRootPingedLanes = mergeLanes(workInProgressRootPingedLanes, pingedLanes);
    }
    ensureRootIsScheduled(root, now());
  }
  function resolveRetryWakeable(boundaryFiber, wakeable) {
    const retryCache = boundaryFiber.stateNode;
    if (retryCache !== null && retryCache !== undefined) retryCache.delete(wakeable);
    const retryLane = claimNextRetryLane();
    const root = markUpdateLaneFromFiberToRoot(boundaryFiber, retryLane);
    if (want(1))
      step(1, 'retry', {
        title: `Suspense retry → ${laneName(retryLane)}`,
        text: bi(
          'When the fallback was committed, a **retry listener** was attached to the promise. The promise resolved → `retryTimedOutBoundary`: an update on a **RetryLane** is scheduled on the boundary. The next render tries the primary children (the real content) again.',
          'Fallback dikhate waqt commit phase mein promise pe **retry listener** laga tha. Promise resolve hua → `retryTimedOutBoundary`: boundary pe **RetryLane** ka update schedule hua. Agle render mein primary children (asli content) dobara try honge.'
        ),
        kind: 'micro',
        fiber: boundaryFiber,
      });
    if (root !== null) {
      markRootUpdated(root, retryLane, now());
      ensureRootIsScheduled(root, now());
    }
  }

  /* ------------------------------------------------------------- context */
  const valueStack = [];
  function pushProvider(providerFiber, context, nextValue) {
    valueStack.push({ context, value: context._currentValue, fiber: providerFiber });
    context._currentValue = nextValue;
  }
  function popProvider(context) {
    const top = valueStack.pop();
    if (top) top.context._currentValue = top.value;
  }
  function resetContextStack() {
    while (valueStack.length) popProvider();
  }
  let currentlyRenderingFiberForContext = null;
  let lastContextDependency = null;
  function resetContextDependencies() {
    currentlyRenderingFiberForContext = null;
    lastContextDependency = null;
  }
  function prepareToReadContext(workInProgress, renderLanes) {
    currentlyRenderingFiberForContext = workInProgress;
    lastContextDependency = null;
    const dependencies = workInProgress.dependencies;
    if (dependencies !== null) {
      const firstContext = dependencies.firstContext;
      if (firstContext !== null) {
        if (includesSomeLane(dependencies.lanes, renderLanes)) markWorkInProgressReceivedUpdate();
        dependencies.firstContext = null;
      }
    }
  }
  function readContext(context) {
    const value = context._currentValue;
    const contextItem = { context, memoizedValue: value, next: null };
    if (lastContextDependency === null) {
      if (currentlyRenderingFiberForContext === null) {
        throw new Error(
          'Context can only be read while React is rendering. In classes, you can read it in the render method or getDerivedStateFromProps. In function components, you can read it directly in the function body, but not inside Hooks like useReducer() or useMemo().'
        );
      }
      lastContextDependency = contextItem;
      currentlyRenderingFiberForContext.dependencies = { lanes: NoLanes, firstContext: contextItem };
    } else {
      lastContextDependency = lastContextDependency.next = contextItem;
    }
    return value;
  }
  function propagateContextChange(workInProgress, context, renderLanes) {
    const touched = [];
    let fiber = workInProgress.child;
    if (fiber !== null) fiber.return = workInProgress;
    while (fiber !== null) {
      let nextFiber;
      const list = fiber.dependencies;
      if (list !== null) {
        nextFiber = fiber.child;
        let dependency = list.firstContext;
        while (dependency !== null) {
          if (dependency.context === context) {
            fiber.lanes = mergeLanes(fiber.lanes, renderLanes);
            const alternate = fiber.alternate;
            if (alternate !== null) alternate.lanes = mergeLanes(alternate.lanes, renderLanes);
            fiber._ctxChanged = context;
            if (alternate) alternate._ctxChanged = context;
            scheduleContextWorkOnParentPath(fiber.return, renderLanes, workInProgress);
            list.lanes = mergeLanes(list.lanes, renderLanes);
            touched.push(fiber);
            break;
          }
          dependency = dependency.next;
        }
      } else if (fiber.tag === ContextProvider) {
        nextFiber = fiber.type === workInProgress.type ? null : fiber.child;
      } else {
        nextFiber = fiber.child;
      }
      if (nextFiber !== null) nextFiber.return = fiber;
      else {
        nextFiber = fiber;
        while (nextFiber !== null) {
          if (nextFiber === workInProgress) {
            nextFiber = null;
            break;
          }
          const sibling = nextFiber.sibling;
          if (sibling !== null) {
            sibling.return = nextFiber.return;
            nextFiber = sibling;
            break;
          }
          nextFiber = nextFiber.return;
        }
      }
      fiber = nextFiber;
    }
    return touched;
  }
  function scheduleContextWorkOnParentPath(parent, renderLanes, propagationRoot) {
    let node = parent;
    while (node !== null) {
      const alternate = node.alternate;
      if (!isSubsetOfLanes(node.childLanes, renderLanes)) {
        node.childLanes = mergeLanes(node.childLanes, renderLanes);
        if (alternate !== null) alternate.childLanes = mergeLanes(alternate.childLanes, renderLanes);
      } else if (alternate !== null && !isSubsetOfLanes(alternate.childLanes, renderLanes)) {
        alternate.childLanes = mergeLanes(alternate.childLanes, renderLanes);
      }
      if (node === propagationRoot) break;
      node = node.return;
    }
  }

  /* ============================================================= child reconciliation (ReactChildFiber) */
  function coerceRef(element) {
    return element.ref ?? null;
  }
  function createFiberFromTypeAndProps(type, key, pendingProps, lanes) {
    let fiberTag;
    let resolvedType = type;
    if (typeof type === 'function') {
      if (type.prototype && type.prototype.isReactComponent) {
        throw new Error(L(`Class components (${type.name}) are not supported in mini-React — use a function component + hooks.`, `Class components (${type.name}) mini-React mein supported nahi hain — function component + hooks use karo.`));
      }
      fiberTag = FunctionComponent;
    } else if (typeof type === 'string') {
      fiberTag = HostComponent;
    } else {
      getTag: switch (type) {
        case REACT_FRAGMENT_TYPE:
          return createFiberFromFragment(pendingProps.children, lanes, key);
        case REACT_STRICT_MODE_TYPE:
          fiberTag = Mode;
          break;
        case REACT_SUSPENSE_TYPE:
          fiberTag = SuspenseComponent;
          break;
        default: {
          if (typeof type === 'object' && type !== null) {
            switch (type.$$typeof) {
              case REACT_PROVIDER_TYPE:
              case REACT_CONTEXT_TYPE:
                fiberTag = ContextProvider;
                break getTag;
              case REACT_CONSUMER_TYPE:
                fiberTag = ContextConsumer;
                break getTag;
              case REACT_MEMO_TYPE:
                fiberTag = MemoComponent;
                break getTag;
              case REACT_LAZY_TYPE:
                fiberTag = LazyComponent;
                resolvedType = null;
                break getTag;
            }
          }
          let info = '';
          if (type === undefined || (typeof type === 'object' && type !== null && Object.keys(type).length === 0)) {
            info = " You likely forgot to export your component from the file it's defined in, or you might have mixed up default and named imports.";
          }
          throw new Error(
            `Element type is invalid: expected a string (for built-in components) or a class/function (for composite components) but got: ${type === null ? 'null' : typeof type}.${info}`
          );
        }
      }
    }
    const fiber = createFiber(fiberTag, pendingProps, key);
    fiber.elementType = type;
    fiber.type = resolvedType;
    fiber.lanes = lanes;
    return fiber;
  }
  function createFiberFromElement(element, lanes) {
    const fiber = createFiberFromTypeAndProps(element.type, element.key, element.props, lanes);
    fiber._line = element._line ?? null;
    fiber._ownerName = element._owner ?? null;
    return fiber;
  }
  function createFiberFromFragment(elements, lanes, key) {
    const fiber = createFiber(Fragment, elements, key);
    fiber.lanes = lanes;
    return fiber;
  }
  function createFiberFromText(content, lanes) {
    const fiber = createFiber(HostText, content, null);
    fiber.lanes = lanes;
    return fiber;
  }
  function createFiberFromOffscreen(pendingProps, lanes) {
    const fiber = createFiber(OffscreenComponent, pendingProps, null);
    fiber.elementType = 'Offscreen';
    fiber.lanes = lanes;
    fiber.stateNode = { _visibility: 1 };
    return fiber;
  }

  function throwOnInvalidObjectType(returnFiber, newChild) {
    const childString = Object.prototype.toString.call(newChild);
    throw new Error(
      `Objects are not valid as a React child (found: ${childString === '[object Object]' ? 'object with keys {' + Object.keys(newChild).join(', ') + '}' : childString}). If you meant to render a collection of children, use an array instead.`
    );
  }

  let reconcileLog = null; // instrumentation: what reconcileChildFibers decided
  const logRec = (kind, fiber, extra) => reconcileLog && reconcileLog.push({ kind, id: fiber?._id, name: label(fiber), key: fiber?.key ?? null, ...extra });

  function ChildReconciler(shouldTrackSideEffects) {
    function deleteChild(returnFiber, childToDelete) {
      if (!shouldTrackSideEffects) return;
      const deletions = returnFiber.deletions;
      if (deletions === null) {
        returnFiber.deletions = [childToDelete];
        returnFiber.flags |= ChildDeletion;
      } else deletions.push(childToDelete);
      logRec('delete', childToDelete);
    }
    function deleteRemainingChildren(returnFiber, currentFirstChild) {
      if (!shouldTrackSideEffects) return null;
      let childToDelete = currentFirstChild;
      while (childToDelete !== null) {
        deleteChild(returnFiber, childToDelete);
        childToDelete = childToDelete.sibling;
      }
      return null;
    }
    function mapRemainingChildren(returnFiber, currentFirstChild) {
      const existingChildren = new Map();
      let existingChild = currentFirstChild;
      while (existingChild !== null) {
        if (existingChild.key !== null) existingChildren.set(existingChild.key, existingChild);
        else existingChildren.set(existingChild.index, existingChild);
        existingChild = existingChild.sibling;
      }
      return existingChildren;
    }
    function useFiber(fiber, pendingProps) {
      const clone = createWorkInProgress(fiber, pendingProps);
      clone.index = 0;
      clone.sibling = null;
      return clone;
    }
    function placeChild(newFiber, lastPlacedIndex, newIndex) {
      newFiber.index = newIndex;
      if (!shouldTrackSideEffects) return lastPlacedIndex;
      const current = newFiber.alternate;
      if (current !== null) {
        const oldIndex = current.index;
        if (oldIndex < lastPlacedIndex) {
          newFiber.flags |= Placement;
          logRec('move', newFiber, { oldIndex, newIndex, lastPlacedIndex });
          return lastPlacedIndex;
        }
        logRec('keep', newFiber, { oldIndex, newIndex, lastPlacedIndex });
        return oldIndex;
      }
      newFiber.flags |= Placement;
      logRec('insert', newFiber, { newIndex });
      return lastPlacedIndex;
    }
    function placeSingleChild(newFiber) {
      if (shouldTrackSideEffects && newFiber.alternate === null) {
        newFiber.flags |= Placement;
        logRec('insert', newFiber, { newIndex: 0 });
      } else if (shouldTrackSideEffects) logRec('keep', newFiber, { oldIndex: newFiber.alternate.index, newIndex: 0 });
      return newFiber;
    }
    function updateTextNode(returnFiber, current, textContent, lanes) {
      if (current === null || current.tag !== HostText) {
        const created = createFiberFromText(textContent, lanes);
        created.return = returnFiber;
        return created;
      }
      const existing = useFiber(current, textContent);
      existing.return = returnFiber;
      return existing;
    }
    function updateElement(returnFiber, current, element, lanes) {
      const elementType = element.type;
      if (elementType === REACT_FRAGMENT_TYPE) return updateFragment(returnFiber, current, element.props.children, lanes, element.key);
      if (current !== null && current.elementType === elementType) {
        const existing = useFiber(current, element.props);
        existing.ref = coerceRef(element);
        existing.return = returnFiber;
        existing._line = element._line ?? existing._line;
        return existing;
      }
      if (current !== null) logRec('type-change', current, { from: label(current), to: typeof elementType === 'string' ? `<${elementType}>` : `<${fnName(elementType?.type ?? elementType)}>` });
      const created = createFiberFromElement(element, lanes);
      created.ref = coerceRef(element);
      created.return = returnFiber;
      return created;
    }
    function updateFragment(returnFiber, current, fragment, lanes, key) {
      if (current === null || current.tag !== Fragment) {
        const created = createFiberFromFragment(fragment, lanes, key);
        created.return = returnFiber;
        return created;
      }
      const existing = useFiber(current, fragment);
      existing.return = returnFiber;
      return existing;
    }
    function createChild(returnFiber, newChild, lanes) {
      if ((typeof newChild === 'string' && newChild !== '') || typeof newChild === 'number') {
        const created = createFiberFromText('' + newChild, lanes);
        created.return = returnFiber;
        return created;
      }
      if (typeof newChild === 'object' && newChild !== null) {
        if (newChild.$$typeof === REACT_ELEMENT_TYPE) {
          const created = createFiberFromElement(newChild, lanes);
          created.ref = coerceRef(newChild);
          created.return = returnFiber;
          return created;
        }
        if (Array.isArray(newChild)) {
          const created = createFiberFromFragment(newChild, lanes, null);
          created.return = returnFiber;
          return created;
        }
        throwOnInvalidObjectType(returnFiber, newChild);
      }
      if (typeof newChild === 'function') warnOnFunctionType(returnFiber, newChild);
      return null;
    }
    function updateSlot(returnFiber, oldFiber, newChild, lanes) {
      const key = oldFiber !== null ? oldFiber.key : null;
      if ((typeof newChild === 'string' && newChild !== '') || typeof newChild === 'number') {
        if (key !== null) return null;
        return updateTextNode(returnFiber, oldFiber, '' + newChild, lanes);
      }
      if (typeof newChild === 'object' && newChild !== null) {
        if (newChild.$$typeof === REACT_ELEMENT_TYPE) {
          if (newChild.key === key) return updateElement(returnFiber, oldFiber, newChild, lanes);
          return null;
        }
        if (Array.isArray(newChild)) {
          if (key !== null) return null;
          return updateFragment(returnFiber, oldFiber, newChild, lanes, null);
        }
        throwOnInvalidObjectType(returnFiber, newChild);
      }
      if (typeof newChild === 'function') warnOnFunctionType(returnFiber, newChild);
      return null;
    }
    function updateFromMap(existingChildren, returnFiber, newIdx, newChild, lanes) {
      if ((typeof newChild === 'string' && newChild !== '') || typeof newChild === 'number') {
        const matchedFiber = existingChildren.get(newIdx) || null;
        return updateTextNode(returnFiber, matchedFiber, '' + newChild, lanes);
      }
      if (typeof newChild === 'object' && newChild !== null) {
        if (newChild.$$typeof === REACT_ELEMENT_TYPE) {
          const matchedFiber = existingChildren.get(newChild.key === null ? newIdx : newChild.key) || null;
          return updateElement(returnFiber, matchedFiber, newChild, lanes);
        }
        if (Array.isArray(newChild)) {
          const matchedFiber = existingChildren.get(newIdx) || null;
          return updateFragment(returnFiber, matchedFiber, newChild, lanes, null);
        }
        throwOnInvalidObjectType(returnFiber, newChild);
      }
      return null;
    }
    function warnOnInvalidKeys(newChildren) {
      // (missing keys are reported by createElement, like React's validateChildKeys)
      let seen = null;
      for (const c of newChildren) {
        if (c && typeof c === 'object' && c.$$typeof === REACT_ELEMENT_TYPE && c.key !== null) {
          seen = seen || new Set();
          if (seen.has(c.key)) {
            const k = `dup:${c.key}`;
            if (!warnedKeys.has(k)) {
              warnedKeys.add(k);
              env.reactError(
                `Warning: Encountered two children with the same key, \`${c.key}\`. Keys should be unique so that components maintain their identity across updates. Non-unique keys may cause children to be duplicated and/or omitted — the behavior is unsupported and could change in a future version.`
              );
            }
          }
          seen.add(c.key);
        }
      }
    }
    function reconcileChildrenArray(returnFiber, currentFirstChild, newChildren, lanes) {
      warnOnInvalidKeys(newChildren);
      let resultingFirstChild = null;
      let previousNewFiber = null;
      let oldFiber = currentFirstChild;
      let lastPlacedIndex = 0;
      let newIdx = 0;
      let nextOldFiber = null;
      for (; oldFiber !== null && newIdx < newChildren.length; newIdx++) {
        if (oldFiber.index > newIdx) {
          nextOldFiber = oldFiber;
          oldFiber = null;
        } else nextOldFiber = oldFiber.sibling;
        const newFiber = updateSlot(returnFiber, oldFiber, newChildren[newIdx], lanes);
        if (newFiber === null) {
          if (oldFiber === null) oldFiber = nextOldFiber;
          break;
        }
        if (shouldTrackSideEffects) {
          if (oldFiber && newFiber.alternate === null) deleteChild(returnFiber, oldFiber);
        }
        lastPlacedIndex = placeChild(newFiber, lastPlacedIndex, newIdx);
        if (previousNewFiber === null) resultingFirstChild = newFiber;
        else previousNewFiber.sibling = newFiber;
        previousNewFiber = newFiber;
        oldFiber = nextOldFiber;
      }
      if (newIdx === newChildren.length) {
        deleteRemainingChildren(returnFiber, oldFiber);
        return resultingFirstChild;
      }
      if (oldFiber === null) {
        for (; newIdx < newChildren.length; newIdx++) {
          const newFiber = createChild(returnFiber, newChildren[newIdx], lanes);
          if (newFiber === null) continue;
          lastPlacedIndex = placeChild(newFiber, lastPlacedIndex, newIdx);
          if (previousNewFiber === null) resultingFirstChild = newFiber;
          else previousNewFiber.sibling = newFiber;
          previousNewFiber = newFiber;
        }
        return resultingFirstChild;
      }
      if (reconcileLog) reconcileLog.push({ kind: 'map', note: bi('key mismatch → put the remaining old children into a Map(key → fiber)', 'key mismatch → baaki old children ko Map(key → fiber) mein daala') });
      const existingChildren = mapRemainingChildren(returnFiber, oldFiber);
      for (; newIdx < newChildren.length; newIdx++) {
        const newFiber = updateFromMap(existingChildren, returnFiber, newIdx, newChildren[newIdx], lanes);
        if (newFiber !== null) {
          if (shouldTrackSideEffects) {
            if (newFiber.alternate !== null) existingChildren.delete(newFiber.key === null ? newIdx : newFiber.key);
          }
          lastPlacedIndex = placeChild(newFiber, lastPlacedIndex, newIdx);
          if (previousNewFiber === null) resultingFirstChild = newFiber;
          else previousNewFiber.sibling = newFiber;
          previousNewFiber = newFiber;
        }
      }
      if (shouldTrackSideEffects) existingChildren.forEach((child) => deleteChild(returnFiber, child));
      return resultingFirstChild;
    }
    function reconcileSingleTextNode(returnFiber, currentFirstChild, textContent, lanes) {
      if (currentFirstChild !== null && currentFirstChild.tag === HostText) {
        deleteRemainingChildren(returnFiber, currentFirstChild.sibling);
        const existing = useFiber(currentFirstChild, textContent);
        existing.return = returnFiber;
        return existing;
      }
      deleteRemainingChildren(returnFiber, currentFirstChild);
      const created = createFiberFromText(textContent, lanes);
      created.return = returnFiber;
      return created;
    }
    function reconcileSingleElement(returnFiber, currentFirstChild, element, lanes) {
      const key = element.key;
      let child = currentFirstChild;
      while (child !== null) {
        if (child.key === key) {
          const elementType = element.type;
          if (elementType === REACT_FRAGMENT_TYPE) {
            if (child.tag === Fragment) {
              deleteRemainingChildren(returnFiber, child.sibling);
              const existing = useFiber(child, element.props.children);
              existing.return = returnFiber;
              return existing;
            }
          } else if (child.elementType === elementType) {
            deleteRemainingChildren(returnFiber, child.sibling);
            const existing = useFiber(child, element.props);
            existing.ref = coerceRef(element);
            existing.return = returnFiber;
            existing._line = element._line ?? existing._line;
            return existing;
          }
          logRec('type-change', child, { from: label(child), to: typeof element.type === 'string' ? `<${element.type}>` : `<${fnName(element.type?.type ?? element.type)}>` });
          deleteRemainingChildren(returnFiber, child);
          break;
        } else {
          deleteChild(returnFiber, child);
        }
        child = child.sibling;
      }
      if (element.type === REACT_FRAGMENT_TYPE) {
        const created = createFiberFromFragment(element.props.children, lanes, element.key);
        created.return = returnFiber;
        return created;
      }
      const created = createFiberFromElement(element, lanes);
      created.ref = coerceRef(element);
      created.return = returnFiber;
      return created;
    }
    function reconcileChildFibers(returnFiber, currentFirstChild, newChild, lanes) {
      const isUnkeyedTopLevelFragment = typeof newChild === 'object' && newChild !== null && newChild.type === REACT_FRAGMENT_TYPE && newChild.key === null;
      if (isUnkeyedTopLevelFragment) newChild = newChild.props.children;
      if (typeof newChild === 'object' && newChild !== null) {
        if (newChild.$$typeof === REACT_ELEMENT_TYPE) return placeSingleChild(reconcileSingleElement(returnFiber, currentFirstChild, newChild, lanes));
        if (Array.isArray(newChild)) return reconcileChildrenArray(returnFiber, currentFirstChild, newChild, lanes);
        throwOnInvalidObjectType(returnFiber, newChild);
      }
      if ((typeof newChild === 'string' && newChild !== '') || typeof newChild === 'number') {
        return placeSingleChild(reconcileSingleTextNode(returnFiber, currentFirstChild, '' + newChild, lanes));
      }
      if (typeof newChild === 'function') warnOnFunctionType(returnFiber, newChild);
      return deleteRemainingChildren(returnFiber, currentFirstChild);
    }
    return reconcileChildFibers;
  }
  const warnedKeys = new Set();
  function nearestComponentName(fiber) {
    let f = fiber;
    while (f) {
      if (isComponentFiber(f)) return fname(f);
      f = f.return;
    }
    return 'App';
  }
  function warnOnFunctionType(returnFiber, fn) {
    env.reactError(
      `Warning: Functions are not valid as a React child. This may happen if you return a Component instead of <Component /> from render. Or maybe you meant to call this function rather than return it.\n  ${fn.name ? `<${fn.name}>{${fn.name}}</${fn.name}>` : ''}`
    );
  }
  const reconcileChildFibers = ChildReconciler(true);
  const mountChildFibers = ChildReconciler(false);

  function cloneChildFibers(current, workInProgress) {
    if (workInProgress.child === null) return;
    let currentChild = workInProgress.child;
    let newChild = createWorkInProgress(currentChild, currentChild.pendingProps);
    workInProgress.child = newChild;
    newChild.return = workInProgress;
    while (currentChild.sibling !== null) {
      currentChild = currentChild.sibling;
      newChild = newChild.sibling = createWorkInProgress(currentChild, currentChild.pendingProps);
      newChild.return = workInProgress;
    }
    newChild.sibling = null;
  }

  function reconcileChildren(current, workInProgress, nextChildren, renderLanes) {
    reconcileLog = [];
    if (current === null) workInProgress.child = mountChildFibers(workInProgress, null, nextChildren, renderLanes);
    else workInProgress.child = reconcileChildFibers(workInProgress, current.child, nextChildren, renderLanes);
    workInProgress._reconcile = { mount: current === null, log: reconcileLog };
    reconcileLog = null;
  }

  /* ============================================================= beginWork (ReactFiberBeginWork) */
  let didReceiveUpdate = false;
  function markWorkInProgressReceivedUpdate() {
    didReceiveUpdate = true;
  }

  function checkScheduledUpdateOrContext(current, renderLanes) {
    return includesSomeLane(current.lanes, renderLanes);
  }

  function beginWork(current, workInProgress, renderLanes) {
    workInProgress._reconcile = null;
    workInProgress._why = null;
    if (current !== null) {
      const oldProps = current.memoizedProps;
      const newProps = workInProgress.pendingProps;
      if (oldProps !== newProps) {
        didReceiveUpdate = true;
      } else {
        const hasScheduledUpdateOrContext = checkScheduledUpdateOrContext(current, renderLanes);
        if (!hasScheduledUpdateOrContext && (workInProgress.flags & DidCapture) === NoFlags) {
          didReceiveUpdate = false;
          return attemptEarlyBailoutIfNoUpdate(current, workInProgress, renderLanes);
        }
        didReceiveUpdate = false;
      }
    } else {
      didReceiveUpdate = false;
    }
    workInProgress.lanes = NoLanes;
    switch (workInProgress.tag) {
      case FunctionComponent:
        return updateFunctionComponent(current, workInProgress, workInProgress.type, workInProgress.pendingProps, renderLanes);
      case HostRoot:
        return updateHostRoot(current, workInProgress, renderLanes);
      case HostComponent:
        return updateHostComponent(current, workInProgress, renderLanes);
      case HostText:
        traceBegin(workInProgress, 3, bi('HostText: it has no children — straight to completeWork.', 'HostText: iska koi child nahi hota — seedha completeWork.'));
        return null;
      case Fragment:
      case Mode:
        reconcileChildren(current, workInProgress, workInProgress.tag === Mode ? workInProgress.pendingProps.children : workInProgress.pendingProps, renderLanes);
        traceBegin(workInProgress, 3, bi(`${workInProgress.tag === Mode ? 'StrictMode' : 'Fragment'}: only the children are reconciled, no DOM node.`, `${workInProgress.tag === Mode ? 'StrictMode' : 'Fragment'}: sirf children reconcile hote hain, koi DOM node nahi.`));
        return workInProgress.child;
      case ContextProvider:
        return updateContextProvider(current, workInProgress, renderLanes);
      case ContextConsumer:
        return updateContextConsumer(current, workInProgress, renderLanes);
      case MemoComponent:
        return updateMemoComponent(current, workInProgress, workInProgress.type, workInProgress.pendingProps, renderLanes);
      case SimpleMemoComponent:
        return updateSimpleMemoComponent(current, workInProgress, workInProgress.type, workInProgress.pendingProps, renderLanes);
      case SuspenseComponent:
        return updateSuspenseComponent(current, workInProgress, renderLanes);
      case OffscreenComponent:
        return updateOffscreenComponent(current, workInProgress, renderLanes);
      case LazyComponent:
        return mountLazyComponent(current, workInProgress, workInProgress.elementType, renderLanes);
      default:
        throw new Error(`Unknown unit of work tag (${workInProgress.tag}).`);
    }
  }

  function attemptEarlyBailoutIfNoUpdate(current, workInProgress, renderLanes) {
    switch (workInProgress.tag) {
      case ContextProvider: {
        const context = workInProgress.type._context || workInProgress.type;
        pushProvider(workInProgress, context, workInProgress.memoizedProps.value);
        break;
      }
      case SuspenseComponent: {
        const state = workInProgress.memoizedState;
        if (state !== null) {
          const primaryChildFragment = workInProgress.child;
          const primaryChildLanes = primaryChildFragment.childLanes;
          if (includesSomeLane(renderLanes, primaryChildLanes)) return updateSuspenseComponent(current, workInProgress, renderLanes);
          const child = bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes, true);
          return child !== null ? child.sibling : null;
        }
        break;
      }
      case OffscreenComponent:
        workInProgress.lanes = NoLanes;
        return updateOffscreenComponent(current, workInProgress, renderLanes);
      default:
        break;
    }
    return bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes);
  }

  function bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes, quiet) {
    workInProgress._didBailout = true;
    if (current !== null) workInProgress.dependencies = current.dependencies;
    markSkippedUpdateLanes(workInProgress.lanes);
    const skipSubtree = !includesSomeLane(renderLanes, workInProgress.childLanes);
    if (!quiet) traceBailout(current, workInProgress, skipSubtree);
    if (skipSubtree) return null;
    cloneChildFibers(current, workInProgress);
    return workInProgress.child;
  }

  function updateHostRoot(current, workInProgress, renderLanes) {
    const nextProps = workInProgress.pendingProps;
    const prevState = workInProgress.memoizedState;
    const prevChildren = prevState.element;
    const processed = processRootUpdateQueue(current, workInProgress, renderLanes);
    let nextState = workInProgress.memoizedState;
    let nextChildren = nextState.element;
    if ((workInProgress.flags & DidCapture) !== NoFlags) {
      // error captured at the root → render nothing (unmount the app)
      workInProgress.flags &= ~DidCapture;
      nextChildren = null;
      workInProgress.memoizedState = { element: null };
      workInProgress._rootBase = { baseState: { element: null }, baseQueue: null };
    }
    if (nextChildren === null && workInProgress.stateNode._rootError) workInProgress.flags |= C.Callback;
    if (nextChildren === prevChildren && !(workInProgress.flags & C.Callback)) {
      traceBegin(
        workInProgress,
        2,
        bi(
          `HostRoot: the \`root.render()\` element is the same (${processed} root updates) → \`bailoutOnAlreadyFinishedWork\`. Using childLanes, React only goes down to the fibers that have work.`,
          `HostRoot: \`root.render()\` wala element same hai (${processed} root updates) → \`bailoutOnAlreadyFinishedWork\`. childLanes dekh ke React neeche sirf un fibers tak jaayega jinpe kaam hai.`
        )
      );
      return bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes, true);
    }
    reconcileChildren(current, workInProgress, nextChildren, renderLanes);
    const rootEl = nextChildren ? `<${fnName(nextChildren.type)} />` : 'null';
    traceBegin(
      workInProgress,
      2,
      bi(
        `HostRoot: update queue processed → \`state.element\` = ${rootEl}. \`reconcileChildFibers\` created a child fiber for it.`,
        `HostRoot: update queue process hui → \`state.element\` = ${rootEl}. \`reconcileChildFibers\` ne uske liye child fiber banaya.`
      )
    );
    return workInProgress.child;
  }
  function processRootUpdateQueue(current, workInProgress, renderLanes) {
    const queue = workInProgress.updateQueue;
    const base = (current && current._rootBase) || { baseState: (current || workInProgress).memoizedState, baseQueue: null };
    let baseQueue = base.baseQueue;
    const pendingQueue = queue.shared.pending;
    if (pendingQueue !== null) {
      if (baseQueue !== null) {
        const baseFirst = baseQueue.next;
        const pendingFirst = pendingQueue.next;
        baseQueue.next = pendingFirst;
        pendingQueue.next = baseFirst;
      }
      baseQueue = pendingQueue;
      queue.shared.pending = null;
      // like hooks: also stash on the CURRENT fiber, so an interrupted / errored render can redo the update
      if (current) current._rootBase = { baseState: base.baseState, baseQueue };
    }
    let count = 0;
    let newState = base.baseState;
    let newBaseState = null;
    let newBaseFirst = null;
    let newBaseLast = null;
    if (baseQueue !== null) {
      const first = baseQueue.next;
      let update = first;
      do {
        if (!isSubsetOfLanes(renderLanes, update.lane)) {
          const clone = { lane: update.lane, payload: update.payload, next: null };
          if (newBaseLast === null) {
            newBaseFirst = newBaseLast = clone;
            newBaseState = newState;
          } else newBaseLast = newBaseLast.next = clone;
          workInProgress.lanes = mergeLanes(workInProgress.lanes, update.lane);
          markSkippedUpdateLanes(update.lane);
        } else {
          if (newBaseLast !== null) newBaseLast = newBaseLast.next = { lane: NoLane, payload: update.payload, next: null };
          newState = { ...newState, ...update.payload };
          count++;
        }
        update = update.next;
      } while (update !== first);
    }
    if (newBaseLast === null) newBaseState = newState;
    else newBaseLast.next = newBaseFirst;
    workInProgress._rootBase = { baseState: newBaseState, baseQueue: newBaseLast };
    workInProgress.memoizedState = newState;
    return count;
  }

  function shouldSetTextContent(type, props) {
    return type === 'textarea' || type === 'noscript' || typeof props.children === 'string' || typeof props.children === 'number';
  }
  function markRef(current, workInProgress) {
    const ref = workInProgress.ref;
    if ((current === null && ref !== null) || (current !== null && current.ref !== ref)) workInProgress.flags |= Ref | RefStatic;
  }
  function updateHostComponent(current, workInProgress, renderLanes) {
    const type = workInProgress.type;
    const nextProps = workInProgress.pendingProps;
    const prevProps = current !== null ? current.memoizedProps : null;
    let nextChildren = nextProps.children;
    const isDirectTextChild = shouldSetTextContent(type, nextProps);
    if (isDirectTextChild) nextChildren = null;
    else if (prevProps !== null && shouldSetTextContent(type, prevProps)) workInProgress.flags |= ContentReset;
    markRef(current, workInProgress);
    reconcileChildren(current, workInProgress, nextChildren, renderLanes);
    traceBegin(
      workInProgress,
      3,
      isDirectTextChild
        ? bi(
            `Host component <${type}>: its only child is text (\`${String(nextProps.children).slice(0, 30)}\`), so React does not create a separate text fiber — the text is set like the \`children\` prop (\`shouldSetTextContent\`).`,
            `Host component <${type}>: iska child sirf text hai (\`${String(nextProps.children).slice(0, 30)}\`), isliye React alag text fiber nahi banata — text \`children\` prop ki tarah set hoga (\`shouldSetTextContent\`).`
          )
        : bi(`Host component <${type}>: reconciled \`props.children\`.`, `Host component <${type}>: \`props.children\` ko reconcile kiya.`)
    );
    return workInProgress.child;
  }

  function updateContextProvider(current, workInProgress, renderLanes) {
    const providerType = workInProgress.type;
    const context = providerType._context || providerType;
    const newProps = workInProgress.pendingProps;
    const oldProps = workInProgress.memoizedProps;
    const newValue = newProps.value;
    pushProvider(workInProgress, context, newValue);
    let note = current === null ? bi('mount: value pushed onto the stack.', 'mount: value stack pe push.') : '';
    if (oldProps !== null) {
      const oldValue = oldProps.value;
      if (is(oldValue, newValue)) {
        if (oldProps.children === newProps.children) {
          traceBegin(workInProgress, 2, bi(`${ctxName(context)}.Provider: value same (Object.is) and children same → bailout.`, `${ctxName(context)}.Provider: value same (Object.is) aur children same → bailout.`));
          return bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes, true);
        }
        note = bi('value is the same (`Object.is`) → not propagated to consumers.', 'value same hai (`Object.is`) → consumers ko propagate nahi kiya.');
      } else {
        const touched = propagateContextChange(workInProgress, context, renderLanes);
        workInProgress._ctxPropagated = touched.map((f) => f._pair);
        const objs = typeof newValue === 'object' && newValue !== null && typeof oldValue === 'object' && oldValue !== null;
        const change = `${short(oldValue)} → ${short(newValue)}`;
        const names = touched.map((f) => fname(f)).join(', ') || '—';
        note = bi(
          `value **changed** (${objs ? 'new object reference' : change}) → \`propagateContextChange\` walked the subtree and marked lanes on ${touched.length} consumer(s) (${names}) — not even memo can stop them.`,
          `value **badal gayi** (${objs ? 'naya object reference' : change}) → \`propagateContextChange\` ne subtree walk karke ${touched.length} consumer(s) (${names}) pe lanes mark ki — memo bhi inhe nahi rok sakta.`
        );
      }
    }
    reconcileChildren(current, workInProgress, newProps.children, renderLanes);
    traceBegin(workInProgress, 2, bcat(`${ctxName(context)}.Provider: `, note));
    return workInProgress.child;
  }
  function updateContextConsumer(current, workInProgress, renderLanes) {
    const context = workInProgress.type._context || workInProgress.type;
    const newProps = workInProgress.pendingProps;
    const render = newProps.children;
    prepareToReadContext(workInProgress, renderLanes);
    const newValue = readContext(context);
    const newChildren = typeof render === 'function' ? render(newValue) : null;
    workInProgress.flags |= PerformedWork;
    reconcileChildren(current, workInProgress, newChildren, renderLanes);
    traceBegin(workInProgress, 2, bi(`${ctxName(context)}.Consumer: called the render prop with the context value.`, `${ctxName(context)}.Consumer: render-prop ko context value ke saath call kiya.`));
    return workInProgress.child;
  }

  function shallowEqual(objA, objB) {
    if (is(objA, objB)) return true;
    if (typeof objA !== 'object' || objA === null || typeof objB !== 'object' || objB === null) return false;
    const keysA = Object.keys(objA);
    const keysB = Object.keys(objB);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) if (!hasOwn.call(objB, k) || !is(objA[k], objB[k])) return false;
    return true;
  }
  function isSimpleFunctionComponent(type) {
    return typeof type === 'function' && !(type.prototype && type.prototype.isReactComponent) && type.defaultProps === undefined;
  }
  function updateMemoComponent(current, workInProgress, Component, nextProps, renderLanes) {
    if (current === null) {
      const type = Component.type;
      if (isSimpleFunctionComponent(type) && Component.compare === null) {
        workInProgress.tag = SimpleMemoComponent;
        workInProgress.type = type;
        return updateSimpleMemoComponent(current, workInProgress, type, nextProps, renderLanes);
      }
      const child = createFiberFromTypeAndProps(Component.type, null, nextProps, renderLanes);
      child.ref = workInProgress.ref;
      child.return = workInProgress;
      child._line = workInProgress._line;
      workInProgress.child = child;
      traceBegin(
        workInProgress,
        2,
        bi(
          `memo(${fnName(Component.type)}) with custom compare: a **MemoComponent** fiber was created, with the real component's fiber below it.`,
          `memo(${fnName(Component.type)}) with custom compare: ek **MemoComponent** fiber bana jiske neeche asli component ka fiber hai.`
        )
      );
      return child;
    }
    const currentChild = current.child;
    const hasScheduledUpdateOrContext = checkScheduledUpdateOrContext(current, renderLanes);
    if (!hasScheduledUpdateOrContext) {
      const prevProps = currentChild.memoizedProps;
      const compare = Component.compare !== null ? Component.compare : shallowEqual;
      if (compare(prevProps, nextProps) && current.ref === workInProgress.ref) {
        workInProgress._why = { kind: 'bailout-memo', custom: Component.compare !== null };
        return bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes);
      }
    }
    workInProgress.flags |= PerformedWork;
    const newChild = createWorkInProgress(currentChild, nextProps);
    newChild.ref = workInProgress.ref;
    newChild.return = workInProgress;
    workInProgress.child = newChild;
    traceBegin(workInProgress, 2, bi('memo compare **failed** (props changed) → the inner component will render.', 'memo compare **fail** hua (props badle) → inner component render hoga.'));
    return newChild;
  }
  function updateSimpleMemoComponent(current, workInProgress, Component, nextProps, renderLanes) {
    if (current !== null) {
      const prevProps = current.memoizedProps;
      if (shallowEqual(prevProps, nextProps) && current.ref === workInProgress.ref) {
        didReceiveUpdate = false;
        workInProgress.pendingProps = nextProps = prevProps;
        if (!checkScheduledUpdateOrContext(current, renderLanes)) {
          workInProgress.lanes = current.lanes;
          workInProgress._why = { kind: 'bailout-memo' };
          return bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes);
        }
        workInProgress._memoPassedButUpdate = true;
      }
    }
    return updateFunctionComponent(current, workInProgress, Component, nextProps, renderLanes);
  }

  function mountLazyComponent(current, workInProgress, elementType, renderLanes) {
    const props = workInProgress.pendingProps;
    const lazyComponent = elementType;
    const Component = lazyComponent._init(lazyComponent._payload); // throws the promise while loading
    workInProgress.type = Component;
    workInProgress.tag = typeof Component === 'function' ? FunctionComponent : typeof Component === 'object' && Component?.$$typeof === REACT_MEMO_TYPE ? MemoComponent : FunctionComponent;
    if (workInProgress.tag === MemoComponent) return updateMemoComponent(current, workInProgress, Component, props, renderLanes);
    return updateFunctionComponent(current, workInProgress, Component, props, renderLanes);
  }

  /* ------------------------------------------------------------- Suspense / Offscreen */
  const SUSPENDED_MARKER = { dehydrated: null, retryLane: NoLane };
  function updateSuspenseComponent(current, workInProgress, renderLanes) {
    const nextProps = workInProgress.pendingProps;
    let showFallback = false;
    const didSuspend = (workInProgress.flags & DidCapture) !== NoFlags;
    if (didSuspend) {
      showFallback = true;
      workInProgress.flags &= ~DidCapture;
    }
    const primaryChildren = nextProps.children;
    const fallbackChildren = nextProps.fallback;
    if (current === null) {
      if (showFallback) {
        const primaryChildFragment = createFiberFromOffscreen({ mode: 'hidden', children: primaryChildren }, NoLanes);
        const fallbackFragment = createFiberFromFragment(fallbackChildren, renderLanes, null);
        primaryChildFragment.return = workInProgress;
        fallbackFragment.return = workInProgress;
        primaryChildFragment.sibling = fallbackFragment;
        workInProgress.child = primaryChildFragment;
        primaryChildFragment.memoizedState = { baseLanes: renderLanes };
        workInProgress.memoizedState = SUSPENDED_MARKER;
        traceBegin(
          workInProgress,
          1,
          bi(
            'Suspense (again, with `DidCapture`): the primary children are kept in a **hidden Offscreen** fiber (not rendered now), and the **fallback** Fragment will render.',
            'Suspense (dobara, `DidCapture` ke saath): primary children ek **hidden Offscreen** fiber mein rakhe (abhi render nahi), aur **fallback** Fragment render hoga.'
          ),
          'warn'
        );
        return fallbackFragment;
      }
      const primaryChildFragment = createFiberFromOffscreen({ mode: 'visible', children: primaryChildren }, renderLanes);
      primaryChildFragment.return = workInProgress;
      workInProgress.child = primaryChildFragment;
      workInProgress.memoizedState = null;
      traceBegin(
        workInProgress,
        2,
        bi(
          'Suspense mount: the primary children render inside an **Offscreen (visible)** fiber. If something suspends, React comes back here.',
          'Suspense mount: primary children ek **Offscreen (visible)** fiber ke andar render honge. Agar koi suspend kare to React wapas yahin aayega.'
        )
      );
      return primaryChildFragment;
    }
    const currentPrimaryChildFragment = current.child;
    const currentFallbackChildFragment = currentPrimaryChildFragment.sibling;
    if (showFallback) {
      const primaryChildFragment = createWorkInProgress(currentPrimaryChildFragment, { mode: 'hidden', children: primaryChildren });
      primaryChildFragment.subtreeFlags = currentPrimaryChildFragment.subtreeFlags & StaticMask;
      let fallbackChildFragment;
      if (currentFallbackChildFragment !== null) fallbackChildFragment = createWorkInProgress(currentFallbackChildFragment, fallbackChildren);
      else {
        fallbackChildFragment = createFiberFromFragment(fallbackChildren, renderLanes, null);
        fallbackChildFragment.flags |= Placement;
      }
      fallbackChildFragment.return = workInProgress;
      primaryChildFragment.return = workInProgress;
      primaryChildFragment.sibling = fallbackChildFragment;
      primaryChildFragment.memoizedState = { baseLanes: renderLanes };
      workInProgress.child = primaryChildFragment;
      workInProgress.memoizedState = SUSPENDED_MARKER;
      traceBegin(
        workInProgress,
        1,
        bi(
          `Suspense update → **fallback**: the Offscreen with the existing content switches to **hidden** mode (DOM nodes get \`display:none\`, state is preserved), the fallback ${currentFallbackChildFragment ? 'updates' : 'mounts fresh'}.`,
          `Suspense update → **fallback**: existing content wala Offscreen **hidden** mode mein gaya (DOM nodes \`display:none\` honge, state preserve rahegi), fallback ${currentFallbackChildFragment ? 'update' : 'naya mount'} hoga.`
        ),
        'warn'
      );
      return fallbackChildFragment;
    }
    const primaryChildFragment = createWorkInProgress(currentPrimaryChildFragment, { mode: 'visible', children: primaryChildren });
    primaryChildFragment.return = workInProgress;
    primaryChildFragment.sibling = null;
    if (currentFallbackChildFragment !== null) {
      const deletions = workInProgress.deletions;
      if (deletions === null) {
        workInProgress.deletions = [currentFallbackChildFragment];
        workInProgress.flags |= ChildDeletion;
      } else deletions.push(currentFallbackChildFragment);
    }
    workInProgress.child = primaryChildFragment;
    workInProgress.memoizedState = null;
    traceBegin(
      workInProgress,
      current.memoizedState !== null ? 1 : 2,
      current.memoizedState !== null
        ? bi(
            'Suspense retry: this time the primary children are tried (Offscreen **visible**). If the data is ready, the fallback fragment gets **deleted**.',
            'Suspense retry: is baar primary children try honge (Offscreen **visible**). Agar data ready hai to fallback fragment **delete** hoga.'
          )
        : 'Suspense: primary content visible — normal update.'
    );
    return primaryChildFragment;
  }
  function updateOffscreenComponent(current, workInProgress, renderLanes) {
    const nextProps = workInProgress.pendingProps;
    if (nextProps.mode === 'hidden') {
      // mini-React: hidden trees are NOT pre-rendered at OffscreenLane (React 19 does "prerendering").
      workInProgress.memoizedState = { baseLanes: renderLanes };
      workInProgress.childLanes = current ? current.childLanes : NoLanes;
      traceBegin(
        workInProgress,
        3,
        bi('Offscreen (hidden): children rendering skipped — the existing fibers are kept as they are (state preserved).', 'Offscreen (hidden): children render skip — existing fibers waise hi rakhe (state preserve).')
      );
      return null;
    }
    workInProgress.memoizedState = null;
    reconcileChildren(current, workInProgress, nextProps.children, renderLanes);
    traceBegin(workInProgress, 3, 'Offscreen (visible): primary children reconcile.');
    return workInProgress.child;
  }

  /* ============================================================= hooks (ReactFiberHooks) */
  let renderLanes = NoLanes;
  let currentlyRenderingFiber = null;
  let currentHook = null;
  let workInProgressHook = null;
  let didScheduleRenderPhaseUpdate = false;
  let didScheduleRenderPhaseUpdateDuringThisPass = false;
  let dispatcher = null; // 'mount' | 'update' | 'rerender' | null (ContextOnlyDispatcher)
  let hookTypesDev = null;
  let hookTypesUpdateIndexDev = -1;
  let renderHookLog = null; // instrumentation: what each hook did in this render
  let localIdCounter = 0;
  let globalClientIdCounter = 0;

  function throwInvalidHookError() {
    throw new Error(
      'Invalid hook call. Hooks can only be called inside of the body of a function component. This could happen for one of the following reasons:\n1. You might have mismatching versions of React and the renderer (such as React DOM)\n2. You might be breaking the Rules of Hooks\n3. You might have more than one copy of React in the same app\nSee https://reactjs.org/link/invalid-hook-call for tips about how to debug and fix this problem.'
    );
  }

  function renderWithHooks(current, workInProgress, Component, props, secondArg, nextRenderLanes) {
    renderLanes = nextRenderLanes;
    currentlyRenderingFiber = workInProgress;
    hookTypesDev = current !== null ? current._debugHookTypes : null;
    hookTypesUpdateIndexDev = -1;
    currentHookTypes = [];
    workInProgress.memoizedState = null;
    workInProgress.updateQueue = null;
    workInProgress.lanes = NoLanes;
    renderHookLog = [];
    localIdCounter = 0;
    dispatcher = current === null || current.memoizedState === null ? 'mount' : 'update';
    let children;
    try {
      children = Component(props, secondArg);
      if (didScheduleRenderPhaseUpdateDuringThisPass) {
        let numberOfReRenders = 0;
        do {
          didScheduleRenderPhaseUpdateDuringThisPass = false;
          if (numberOfReRenders >= RE_RENDER_LIMIT) {
            throw new Error('Too many re-renders. React limits the number of renders to prevent an infinite loop.');
          }
          numberOfReRenders += 1;
          if (want(2))
            step(2, 'rerender', {
              title: bi(
                `Render-phase update → ${fname(workInProgress)} is called again right away (re-render #${numberOfReRenders})`,
                `Render-phase update → ${fname(workInProgress)} ko turant dobara call (re-render #${numberOfReRenders})`
              ),
              text: bi(
                `This component called its own setState during render. React does not commit — the same component is **called again immediately** (\`HooksDispatcherOnRerender\`). More than ${RE_RENDER_LIMIT} times → "Too many re-renders" error.`,
                `Render ke dauraan isi component ne apna setState call kiya. React commit nahi karta — wahi component **turant dobara** call hota hai (\`HooksDispatcherOnRerender\`). ${RE_RENDER_LIMIT} baar se zyada hua to "Too many re-renders" error.`
              ),
              kind: 'warn',
              fiber: workInProgress,
              line: env.line(),
            });
          currentHook = null;
          workInProgressHook = null;
          workInProgress.updateQueue = null;
          hookTypesUpdateIndexDev = -1;
          currentHookTypes = [];
          dispatcher = 'rerender';
          renderHookLog = [];
          children = Component(props, secondArg);
        } while (didScheduleRenderPhaseUpdateDuringThisPass);
      }
    } finally {
      dispatcher = null;
    }
    workInProgress._debugHookTypes = currentHookTypes;
    const didRenderTooFewHooks = currentHook !== null && currentHook.next !== null;
    renderLanes = NoLanes;
    currentlyRenderingFiber = null;
    currentHook = null;
    workInProgressHook = null;
    didScheduleRenderPhaseUpdate = false;
    if (didRenderTooFewHooks) {
      throw new Error('Rendered fewer hooks than expected. This may be caused by an accidental early return statement.');
    }
    return children;
  }
  function resetHooksAfterThrow() {
    dispatcher = null;
    if (didScheduleRenderPhaseUpdate) {
      let hook = currentlyRenderingFiber?.memoizedState;
      while (hook !== null && hook !== undefined) {
        if (hook.queue) hook.queue.pending = null;
        hook = hook.next;
      }
      didScheduleRenderPhaseUpdate = false;
    }
    renderLanes = NoLanes;
    currentlyRenderingFiber = null;
    currentHook = null;
    workInProgressHook = null;
    didScheduleRenderPhaseUpdateDuringThisPass = false;
  }
  function bailoutHooks(current, workInProgress, lanes) {
    workInProgress.updateQueue = current.updateQueue;
    workInProgress.flags &= ~(Passive | Update);
    current.lanes = removeLanes(current.lanes, lanes);
  }

  let currentHookTypes = null;
  function trackHookType(name) {
    hookTypesUpdateIndexDev++;
    currentHookTypes.push(name);
    if (hookTypesDev !== null && hookTypesDev[hookTypesUpdateIndexDev] !== name) warnOnHookMismatchInDev(name);
  }
  const mountHookTypesDev = trackHookType;
  const updateHookTypesDev = trackHookType;
  const warnedHookMismatch = new Set();
  function warnOnHookMismatchInDev(currentHookName) {
    const componentName = fname(currentlyRenderingFiber);
    if (warnedHookMismatch.has(componentName)) return;
    warnedHookMismatch.add(componentName);
    let table = '';
    const secondColumnStart = 30;
    for (let i = 0; i <= hookTypesUpdateIndexDev; i++) {
      const oldHookName = hookTypesDev[i] ?? 'undefined';
      const newHookName = i === hookTypesUpdateIndexDev ? currentHookName : oldHookName;
      let row = `${i + 1}. ${oldHookName}`;
      while (row.length < secondColumnStart) row += ' ';
      row += newHookName + '\n';
      table += row;
    }
    env.reactError(
      `Warning: React has detected a change in the order of Hooks called by ${componentName}. This will lead to bugs and errors if not fixed. For more information, read the Rules of Hooks: https://reactjs.org/link/rules-of-hooks\n\n   Previous render            Next render\n   ------------------------------------------------------\n${table}   ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^`
    );
    if (want(1))
      step(1, 'hook-order', {
        title: bi(`Rules of Hooks broken: the hook order changed in ${componentName}`, `Rules of Hooks toota: ${componentName} mein hooks ka order badal gaya`),
        text: bi(
          `In the previous render hook #${hookTypesUpdateIndexDev + 1} was **${hookTypesDev[hookTypesUpdateIndexDev] ?? '(none)'}**, this time **${currentHookName}** was called. React identifies hooks **not by name but by order (position in the linked list)** — \`updateWorkInProgressHook\` just takes \`currentHook.next\`. Now a hook gets the wrong hook's state (or it crashes).`,
          `Pichle render mein hook #${hookTypesUpdateIndexDev + 1} **${hookTypesDev[hookTypesUpdateIndexDev] ?? '(koi nahi)'}** tha, is baar **${currentHookName}** call hua. React hooks ko **naam se nahi, order (linked list position) se** pehchanta hai — \`updateWorkInProgressHook\` bas \`currentHook.next\` uthata hai. Ab galat hook ka state galat jagah milega (ya crash).`
        ),
        kind: 'err',
        fiber: currentlyRenderingFiber,
        line: env.line(),
      });
  }

  function newHook(kind) {
    return { memoizedState: null, baseState: null, baseQueue: null, queue: null, next: null, _kind: kind, _line: env.line() };
  }
  function mountWorkInProgressHook(kind) {
    const hook = newHook(kind);
    if (workInProgressHook === null) currentlyRenderingFiber.memoizedState = workInProgressHook = hook;
    else workInProgressHook = workInProgressHook.next = hook;
    currentlyRenderingFiber._hv++;
    return hook;
  }
  function updateWorkInProgressHook(kind) {
    let nextCurrentHook;
    if (currentHook === null) {
      const current = currentlyRenderingFiber.alternate;
      nextCurrentHook = current !== null ? current.memoizedState : null;
    } else nextCurrentHook = currentHook.next;
    let nextWorkInProgressHook;
    if (workInProgressHook === null) nextWorkInProgressHook = currentlyRenderingFiber.memoizedState;
    else nextWorkInProgressHook = workInProgressHook.next;
    if (nextWorkInProgressHook !== null) {
      workInProgressHook = nextWorkInProgressHook;
      currentHook = nextCurrentHook;
    } else {
      if (nextCurrentHook === null) {
        const currentFiber = currentlyRenderingFiber.alternate;
        if (currentFiber === null) throw new Error('Update hook called on initial render. This is likely a bug in React. Please file an issue.');
        throw new Error('Rendered more hooks than during the previous render.');
      }
      currentHook = nextCurrentHook;
      const hook = {
        memoizedState: currentHook.memoizedState,
        baseState: currentHook.baseState,
        baseQueue: currentHook.baseQueue,
        queue: currentHook.queue,
        next: null,
        _kind: currentHook._kind,
        _line: env.line(),
      };
      if (workInProgressHook === null) currentlyRenderingFiber.memoizedState = workInProgressHook = hook;
      else workInProgressHook = workInProgressHook.next = hook;
    }
    currentlyRenderingFiber._hv++;
    return workInProgressHook;
  }

  function basicStateReducer(state, action) {
    return typeof action === 'function' ? action(state) : action;
  }

  function mountReducer(reducer, initialArg, init, kind) {
    const hook = mountWorkInProgressHook(kind);
    const initialState = init !== undefined ? init(initialArg) : initialArg;
    hook.memoizedState = hook.baseState = initialState;
    const queue = { pending: null, interleaved: null, lanes: NoLanes, dispatch: null, lastRenderedReducer: reducer, lastRenderedState: initialState, _fiber: currentlyRenderingFiber, _kind: kind };
    hook.queue = queue;
    const fiber = currentlyRenderingFiber;
    queue.dispatch = kind === 'useReducer' ? dispatchReducerAction.bind(null, fiber, queue) : dispatchSetState.bind(null, fiber, queue);
    renderHookLog.push({ kind, op: 'mount', value: initialState, line: hook._line });
    return [hook.memoizedState, queue.dispatch];
  }
  function mountState(initialState) {
    const hook = mountWorkInProgressHook('useState');
    if (typeof initialState === 'function') initialState = initialState();
    hook.memoizedState = hook.baseState = initialState;
    const queue = { pending: null, interleaved: null, lanes: NoLanes, dispatch: null, lastRenderedReducer: basicStateReducer, lastRenderedState: initialState, _fiber: currentlyRenderingFiber, _kind: 'useState' };
    hook.queue = queue;
    queue.dispatch = dispatchSetState.bind(null, currentlyRenderingFiber, queue);
    renderHookLog.push({ kind: 'useState', op: 'mount', value: initialState, line: hook._line });
    return [hook.memoizedState, queue.dispatch];
  }

  function updateReducer(reducer, kind) {
    const hook = updateWorkInProgressHook(kind);
    const queue = hook.queue;
    if (queue === null) throw new Error('Should have a queue. This is likely a bug in React. Please file an issue.');
    queue.lastRenderedReducer = reducer;
    const current = currentHook;
    let baseQueue = current.baseQueue;
    const pendingQueue = queue.pending;
    if (pendingQueue !== null) {
      if (baseQueue !== null) {
        const baseFirst = baseQueue.next;
        const pendingFirst = pendingQueue.next;
        baseQueue.next = pendingFirst;
        pendingQueue.next = baseFirst;
      }
      current.baseQueue = baseQueue = pendingQueue;
      queue.pending = null;
    }
    const prevState = hook.memoizedState;
    const processed = [];
    if (baseQueue !== null) {
      const first = baseQueue.next;
      let newState = current.baseState;
      let newBaseState = null;
      let newBaseQueueFirst = null;
      let newBaseQueueLast = null;
      let update = first;
      do {
        const updateLane = update.lane;
        if (!isSubsetOfLanes(renderLanes, updateLane)) {
          const clone = { lane: updateLane, action: update.action, hasEagerState: update.hasEagerState, eagerState: update.eagerState, next: null, _line: update._line, _id: update._id };
          if (newBaseQueueLast === null) {
            newBaseQueueFirst = newBaseQueueLast = clone;
            newBaseState = newState;
          } else newBaseQueueLast = newBaseQueueLast.next = clone;
          currentlyRenderingFiber.lanes = mergeLanes(currentlyRenderingFiber.lanes, updateLane);
          markSkippedUpdateLanes(updateLane);
          processed.push({ id: update._id, lane: updateLane, action: update.action, skipped: true });
        } else {
          if (newBaseQueueLast !== null) {
            newBaseQueueLast = newBaseQueueLast.next = { lane: NoLane, action: update.action, hasEagerState: update.hasEagerState, eagerState: update.eagerState, next: null, _line: update._line, _id: update._id };
          }
          const before = newState;
          if (update.hasEagerState) newState = update.eagerState;
          else newState = reducer(newState, update.action);
          processed.push({ id: update._id, lane: updateLane, action: update.action, before, after: newState, eager: update.hasEagerState });
        }
        update = update.next;
      } while (update !== null && update !== first);
      if (newBaseQueueLast === null) newBaseState = newState;
      else newBaseQueueLast.next = newBaseQueueFirst;
      if (!is(newState, hook.memoizedState)) markWorkInProgressReceivedUpdate();
      hook.memoizedState = newState;
      hook.baseState = newBaseState;
      hook.baseQueue = newBaseQueueLast;
      queue.lastRenderedState = newState;
    }
    renderHookLog.push({ kind, op: 'update', prev: prevState, value: hook.memoizedState, processed, line: hook._line, keptBase: hook.baseQueue !== null });
    if (processed.length && want(2)) traceHookQueue(hook, kind, prevState, processed);
    return [hook.memoizedState, queue.dispatch];
  }
  function rerenderReducer(reducer, kind) {
    const hook = updateWorkInProgressHook(kind);
    const queue = hook.queue;
    if (queue === null) throw new Error('Should have a queue. This is likely a bug in React. Please file an issue.');
    queue.lastRenderedReducer = reducer;
    const dispatch = queue.dispatch;
    const lastRenderPhaseUpdate = queue.pending;
    let newState = hook.memoizedState;
    const processed = [];
    if (lastRenderPhaseUpdate !== null) {
      queue.pending = null;
      const firstRenderPhaseUpdate = lastRenderPhaseUpdate.next;
      let update = firstRenderPhaseUpdate;
      do {
        const before = newState;
        newState = reducer(newState, update.action);
        processed.push({ id: update._id, lane: update.lane, action: update.action, before, after: newState });
        update = update.next;
      } while (update !== firstRenderPhaseUpdate);
      if (!is(newState, hook.memoizedState)) markWorkInProgressReceivedUpdate();
      hook.memoizedState = newState;
      if (hook.baseQueue === null) hook.baseState = newState;
      queue.lastRenderedState = newState;
    }
    renderHookLog.push({ kind, op: 'rerender', value: newState, processed, line: hook._line });
    return [newState, dispatch];
  }

  function traceHookQueue(hook, kind, prevState, processed) {
    const lines = (en) =>
      processed
        .map((p) =>
          p.skipped
            ? en
              ? `• ${actionText(p.action)} [${laneName(p.lane)}] → **skip** (not in this render's lanes) — kept in baseQueue`
              : `• ${actionText(p.action)} [${laneName(p.lane)}] → **skip** (is render ki lanes mein nahi) — baseQueue mein rakha`
            : `• ${actionText(p.action)} [${laneName(p.lane)}]: ${short(p.before)} → **${short(p.after)}**${p.eager ? ' (eagerState reuse)' : ''}`
        )
        .join('\n');
    const states = `(${short(prevState)} → ${short(hook.memoizedState)})`;
    step(2, 'hook', {
      title: bi(`${kind} #${hookIndexOf(hook)} — update queue processed ${states}`, `${kind} #${hookIndexOf(hook)} — update queue process ${states}`),
      text: bi(
        `\`updateReducer\`: joined the circular \`queue.pending\` list onto the baseQueue and applied the updates **one by one** to \`baseState\`:\n${lines(true)}${hook.baseQueue ? '\nSome updates were skipped → `baseState` / `baseQueue` are saved so they can be **rebased** later (order preserved).' : ''}`,
        `\`updateReducer\`: circular \`queue.pending\` list ko baseQueue se jod ke **ek-ek update** \`baseState\` pe lagaya:\n${lines(false)}${hook.baseQueue ? '\nKuch updates skip hue → `baseState` / `baseQueue` save hue taaki baad mein **rebase** ho sake (order preserve).' : ''}`
      ),
      kind: 'react',
      fiber: currentlyRenderingFiber,
      line: hook._line,
      hookIndex: hookIndexOf(hook),
    });
  }
  function hookIndexOf(hook) {
    let i = 1;
    let h = currentlyRenderingFiber?.memoizedState;
    while (h && h !== hook) {
      h = h.next;
      i++;
    }
    return i;
  }

  let updateIdCounter = 0;
  function dispatchSetState(fiber, queue, action) {
    const lane = requestUpdateLane(fiber);
    const update = { lane, action, hasEagerState: false, eagerState: null, next: null, _line: env.line(), _id: ++updateIdCounter, _t: now() };
    if (isRenderPhaseUpdate(fiber)) {
      enqueueRenderPhaseUpdate(queue, update);
      traceDispatch(fiber, queue, update, 'render-phase');
      return;
    }
    if (executionContext & RenderContext) warnAboutRenderPhaseUpdate(fiber);
    const alternate = fiber.alternate;
    if (fiber.lanes === NoLanes && (alternate === null || alternate.lanes === NoLanes)) {
      const lastRenderedReducer = queue.lastRenderedReducer;
      if (lastRenderedReducer !== null) {
        const currentState = queue.lastRenderedState;
        const eagerState = lastRenderedReducer(currentState, action);
        update.hasEagerState = true;
        update.eagerState = eagerState;
        if (is(eagerState, currentState)) {
          update.lane = NoLane;
          enqueueIntoQueue(queue, update, fiber);
          bump(fiber);
          traceDispatch(fiber, queue, update, 'eager-bailout', lane);
          return;
        }
      }
    }
    const interleaved = enqueueIntoQueue(queue, update, fiber);
    const root = markUpdateLaneFromFiberToRoot(fiber, lane);
    traceDispatch(fiber, queue, update, interleaved ? 'interleaved' : 'queued');
    if (root !== null) {
      scheduleUpdateOnFiber(root, fiber, lane, now());
      entangleTransitionUpdate(root, queue, lane);
    }
  }
  function dispatchReducerAction(fiber, queue, action) {
    const lane = requestUpdateLane(fiber);
    const update = { lane, action, hasEagerState: false, eagerState: null, next: null, _line: env.line(), _id: ++updateIdCounter, _t: now() };
    if (isRenderPhaseUpdate(fiber)) {
      enqueueRenderPhaseUpdate(queue, update);
      traceDispatch(fiber, queue, update, 'render-phase');
      return;
    }
    if (executionContext & RenderContext) warnAboutRenderPhaseUpdate(fiber);
    const interleaved = enqueueIntoQueue(queue, update, fiber);
    const root = markUpdateLaneFromFiberToRoot(fiber, lane);
    traceDispatch(fiber, queue, update, interleaved ? 'interleaved' : 'queued');
    if (root !== null) {
      scheduleUpdateOnFiber(root, fiber, lane, now());
      entangleTransitionUpdate(root, queue, lane);
    }
  }
  function isRenderPhaseUpdate(fiber) {
    const alternate = fiber.alternate;
    return fiber === currentlyRenderingFiber || (alternate !== null && alternate === currentlyRenderingFiber);
  }
  function enqueueRenderPhaseUpdate(queue, update) {
    didScheduleRenderPhaseUpdateDuringThisPass = didScheduleRenderPhaseUpdate = true;
    const pending = queue.pending;
    if (pending === null) update.next = update;
    else {
      update.next = pending.next;
      pending.next = update;
    }
    queue.pending = update;
  }
  const warnedRenderPhase = new Set();
  function warnAboutRenderPhaseUpdate(fiber) {
    if (!currentlyRenderingFiber) return;
    const setter = fname(fiber);
    const renderer = fname(currentlyRenderingFiber);
    const k = `${setter}<${renderer}`;
    if (warnedRenderPhase.has(k)) return;
    warnedRenderPhase.add(k);
    env.reactError(
      `Warning: Cannot update a component (\`${setter}\`) while rendering a different component (\`${renderer}\`). To locate the bad setState() call inside \`${renderer}\`, follow the stack trace as described in https://reactjs.org/link/setstate-in-render`
    );
  }
  function entangleTransitionUpdate(root, queue, lane) {
    if (isTransitionLane(lane)) {
      let queueLanes = queue.lanes;
      queueLanes = intersectLanes(queueLanes, root.pendingLanes);
      const newQueueLanes = mergeLanes(queueLanes, lane);
      queue.lanes = newQueueLanes;
      markRootEntangled(root, newQueueLanes);
    }
  }
  function traceDispatch(fiber, queue, update, mode, origLane) {
    T.updateQueued?.({ fiber, update, mode, kind: queue._kind });
    if (!want(1)) return;
    const name = fname(fiber);
    const setter = queue._kind === 'useReducer' ? 'dispatch' : 'setState';
    const act = actionText(update.action);
    let title;
    let text;
    if (mode === 'eager-bailout') {
      title = bi(`${setter}(${act}) on <${name}> → eager bailout (no render)`, `${setter}(${act}) on <${name}> → eager bailout (koi render nahi)`);
      const eager = short(update.eagerState);
      const reason = laneReason(origLane);
      text = both((l) =>
        l === 'hi'
          ? `Fiber pe koi pending kaam nahi tha, isliye React ne **eagerly** naya state calculate kiya: \`${eager}\` — ye purane state ke **barabar (Object.is)** hai. Isliye render schedule hi nahi hua (\`enqueueConcurrentHookUpdateAndEagerlyBailout\`). Update queue mein NoLane ke saath rakha gaya, bas rebase ke liye.\nLane: ${pick(reason, l)}`
          : `The fiber had no pending work, so React computed the new state **eagerly**: \`${eager}\` — it is **equal (Object.is)** to the old state. So no render was scheduled at all (\`enqueueConcurrentHookUpdateAndEagerlyBailout\`). The update is kept in the queue with NoLane, only for rebasing.\nLane: ${pick(reason, l)}`
      );
    } else if (mode === 'render-phase') {
      title = bi(`${setter}(${act}) DURING RENDER on <${name}>`, `${setter}(${act}) RENDER ke dauraan on <${name}>`);
      text = bi(
        'This update happened in the middle of the render phase (inside the component body). React treats it as a **render-phase update**: it is queued and the component is called again right away. If this happens on every render → infinite loop → "Too many re-renders".',
        'Ye update render phase ke beech mein hua (component body ke andar). React ise **render-phase update** maanta hai: queue mein daala aur component ko turant dobara call karega. Har render pe aisa hua to infinite loop → "Too many re-renders".'
      );
    } else {
      title = `${setter}(${act}) on <${name}> → update queue (${laneName(update.lane)})`;
      const reason = laneReason(update.lane);
      const eager = update.hasEagerState ? short(update.eagerState) : null;
      text = both((l) =>
        l === 'hi'
          ? `\`dispatchSetState\` ne ek **update object** \`{ lane: ${laneName(update.lane)}, action: ${act} }\` banaya aur hook ki ${mode === 'interleaved' ? '**interleaved** queue (render chal raha hai, isliye abhi in-progress render ko nahi chhuega)' : '**circular `queue.pending` list**'} mein jod diya. ` +
            `\`markUpdateLaneFromFiberToRoot\`: fiber pe \`lanes\` aur upar ke parents pe \`childLanes\` mark hue. **Abhi render nahi hua** — ye batch hoga.\nLane: ${pick(reason, l)}` +
            (eager !== null ? `\n(Eager state = ${eager} — purane se alag hai, isliye render chahiye.)` : '')
          : `\`dispatchSetState\` created an **update object** \`{ lane: ${laneName(update.lane)}, action: ${act} }\` and appended it to the hook's ${mode === 'interleaved' ? '**interleaved** queue (a render is in progress, so it will not touch the in-progress render)' : '**circular `queue.pending` list**'}. ` +
            `\`markUpdateLaneFromFiberToRoot\`: \`lanes\` is marked on the fiber and \`childLanes\` on its parents. **No render yet** — this will be batched.\nLane: ${pick(reason, l)}` +
            (eager !== null ? `\n(Eager state = ${eager} — different from the old one, so a render is needed.)` : '')
      );
    }
    step(1, 'dispatch', { title, text, kind: mode === 'eager-bailout' ? 'ok' : 'react', fiber, line: update._line, updateId: update._id });
  }

  function areHookInputsEqual(nextDeps, prevDeps) {
    if (prevDeps === null) return false;
    if (nextDeps.length !== prevDeps.length) {
      env.reactError(
        `Warning: The final argument passed to ${hookNameForDeps} changed size between renders. The order and size of this array must remain constant.\n\nPrevious: [${prevDeps.map(short).join(', ')}]\nIncoming: [${nextDeps.map(short).join(', ')}]`
      );
    }
    for (let i = 0; i < prevDeps.length && i < nextDeps.length; i++) {
      if (is(nextDeps[i], prevDeps[i])) continue;
      return false;
    }
    return true;
  }
  let hookNameForDeps = 'useEffect';
  function depsDiff(nextDeps, prevDeps) {
    if (!nextDeps || !prevDeps) return null;
    const out = [];
    for (let i = 0; i < Math.max(nextDeps.length, prevDeps.length); i++) {
      if (!is(nextDeps[i], prevDeps[i])) out.push({ i, from: prevDeps[i], to: nextDeps[i], sameShape: sameJSON(prevDeps[i], nextDeps[i]) });
    }
    return out;
  }

  function pushEffect(tag, create, destroy, deps, kind) {
    const effect = { tag, create, destroy, deps, next: null, _kind: kind, _line: env.line(), _fiber: currentlyRenderingFiber };
    let componentUpdateQueue = currentlyRenderingFiber.updateQueue;
    if (componentUpdateQueue === null) {
      componentUpdateQueue = { lastEffect: null };
      currentlyRenderingFiber.updateQueue = componentUpdateQueue;
      componentUpdateQueue.lastEffect = effect.next = effect;
    } else {
      const lastEffect = componentUpdateQueue.lastEffect;
      if (lastEffect === null) componentUpdateQueue.lastEffect = effect.next = effect;
      else {
        const firstEffect = lastEffect.next;
        lastEffect.next = effect;
        effect.next = firstEffect;
        componentUpdateQueue.lastEffect = effect;
      }
    }
    return effect;
  }
  function mountEffectImpl(fiberFlags, hookFlags, create, deps, kind) {
    const hook = mountWorkInProgressHook(kind);
    const nextDeps = deps === undefined ? null : deps;
    currentlyRenderingFiber.flags |= fiberFlags;
    hook.memoizedState = pushEffect(HookHasEffect | hookFlags, create, undefined, nextDeps, kind);
    renderHookLog.push({ kind, op: 'mount', willRun: true, line: hook._line });
  }
  function updateEffectImpl(fiberFlags, hookFlags, create, deps, kind) {
    const hook = updateWorkInProgressHook(kind);
    const nextDeps = deps === undefined ? null : deps;
    let destroy;
    if (currentHook !== null) {
      // (like React: no type check — if the hook order changed this reads some other hook's state)
      const prevEffect = currentHook.memoizedState;
      destroy = prevEffect.destroy;
      if (nextDeps !== null) {
        const prevDeps = prevEffect.deps;
        hookNameForDeps = kind;
        if (areHookInputsEqual(nextDeps, prevDeps)) {
          hook.memoizedState = pushEffect(hookFlags, create, destroy, nextDeps, kind);
          renderHookLog.push({ kind, op: 'update', willRun: false, line: hook._line, deps: nextDeps });
          return;
        }
      }
      renderHookLog.push({ kind, op: 'update', willRun: true, line: hook._line, deps: nextDeps, depsChanged: depsDiff(nextDeps, prevEffect.deps), noDeps: nextDeps === null });
    }
    currentlyRenderingFiber.flags |= fiberFlags;
    hook.memoizedState = pushEffect(HookHasEffect | hookFlags, create, destroy, nextDeps, kind);
  }

  function mountMemo(nextCreate, deps) {
    const hook = mountWorkInProgressHook('useMemo');
    const nextDeps = deps === undefined ? null : deps;
    const prevDispatcher = dispatcher;
    dispatcher = null;
    let nextValue;
    try {
      nextValue = nextCreate();
    } finally {
      dispatcher = prevDispatcher;
    }
    hook.memoizedState = [nextValue, nextDeps];
    renderHookLog.push({ kind: 'useMemo', op: 'mount', computed: true, value: nextValue, line: hook._line });
    return nextValue;
  }
  function updateMemo(nextCreate, deps) {
    const hook = updateWorkInProgressHook('useMemo');
    const nextDeps = deps === undefined ? null : deps;
    const prevState = hook.memoizedState;
    if (prevState !== null && nextDeps !== null) {
      const prevDeps = prevState[1];
      hookNameForDeps = 'useMemo';
      if (areHookInputsEqual(nextDeps, prevDeps)) {
        renderHookLog.push({ kind: 'useMemo', op: 'update', computed: false, value: prevState[0], line: hook._line });
        return prevState[0];
      }
    }
    const prevDispatcher = dispatcher;
    dispatcher = null;
    let nextValue;
    try {
      nextValue = nextCreate();
    } finally {
      dispatcher = prevDispatcher;
    }
    hook.memoizedState = [nextValue, nextDeps];
    renderHookLog.push({ kind: 'useMemo', op: 'update', computed: true, value: nextValue, line: hook._line, depsChanged: depsDiff(nextDeps, prevState?.[1]) });
    return nextValue;
  }
  function mountCallback(callback, deps) {
    const hook = mountWorkInProgressHook('useCallback');
    hook.memoizedState = [callback, deps === undefined ? null : deps];
    renderHookLog.push({ kind: 'useCallback', op: 'mount', computed: true, line: hook._line });
    return callback;
  }
  function updateCallback(callback, deps) {
    const hook = updateWorkInProgressHook('useCallback');
    const nextDeps = deps === undefined ? null : deps;
    const prevState = hook.memoizedState;
    if (prevState !== null && nextDeps !== null) {
      hookNameForDeps = 'useCallback';
      if (areHookInputsEqual(nextDeps, prevState[1])) {
        renderHookLog.push({ kind: 'useCallback', op: 'update', computed: false, line: hook._line });
        return prevState[0];
      }
    }
    hook.memoizedState = [callback, nextDeps];
    renderHookLog.push({ kind: 'useCallback', op: 'update', computed: true, line: hook._line, depsChanged: depsDiff(nextDeps, prevState?.[1]) });
    return callback;
  }

  function startTransitionImpl(setPending, callback) {
    const previousPriority = getCurrentUpdatePriority();
    setCurrentUpdatePriority(higherEventPriority(previousPriority, ContinuousEventPriority));
    if (want(1))
      step(1, 'transition', {
        title: bi('startTransition() — first urgent `isPending = true`, then the transition', 'startTransition() — pehle urgent `isPending = true`, phir transition'),
        text: bi(
          "useTransition's `startTransition`: (1) `setPending(true)` on an **urgent** lane (so a spinner can show right away), (2) sets `ReactCurrentBatchConfig.transition`, then `setPending(false)` + your callback — every setState inside them goes to a **TransitionLane**.",
          'useTransition ka `startTransition`: (1) **urgent** lane pe `setPending(true)` (taaki spinner turant dikhe), (2) `ReactCurrentBatchConfig.transition` set karke `setPending(false)` + tumhara callback — inke andar ke saare setState **TransitionLane** pe jaayenge.'
        ),
        kind: 'react',
        line: env.line(),
      });
    setPending(true);
    const prevTransition = currentTransition;
    currentTransition = {};
    try {
      setPending(false);
      callback();
    } finally {
      setCurrentUpdatePriority(previousPriority);
      currentTransition = prevTransition;
    }
  }
  function startTransition(scope) {
    const prevTransition = currentTransition;
    currentTransition = {};
    if (want(1)) step(1, 'transition', { title: 'startTransition(callback)', text: bi('Every state update inside the callback goes to a **TransitionLane** — non-urgent, interruptible, time-sliced.', 'Callback ke andar ke saare state updates **TransitionLane** pe jaayenge — non-urgent, interruptible, time-sliced.'), kind: 'react', line: env.line() });
    try {
      scope();
    } finally {
      currentTransition = prevTransition;
    }
  }
  function mountTransition() {
    const [isPending, setPending] = mountState(false);
    const start = startTransitionImpl.bind(null, setPending);
    renderHookLog[renderHookLog.length - 1].kind = 'useTransition';
    const hook = mountWorkInProgressHook('useTransition');
    hook.memoizedState = start;
    return [isPending, start];
  }
  function updateTransition() {
    const [isPending] = updateReducer(basicStateReducer, 'useState');
    const hook = updateWorkInProgressHook('useTransition');
    return [isPending, hook.memoizedState];
  }
  function mountDeferredValue(value) {
    const hook = mountWorkInProgressHook('useDeferredValue');
    hook.memoizedState = value;
    renderHookLog.push({ kind: 'useDeferredValue', op: 'mount', value, line: hook._line });
    return value;
  }
  function updateDeferredValue(value) {
    const hook = updateWorkInProgressHook('useDeferredValue');
    const prevValue = currentHook.memoizedState;
    const shouldDeferValue = !includesOnlyNonUrgentLanes(renderLanes);
    if (shouldDeferValue) {
      if (!is(value, prevValue)) {
        const deferredLane = claimNextTransitionLane();
        currentlyRenderingFiber.lanes = mergeLanes(currentlyRenderingFiber.lanes, deferredLane);
        markSkippedUpdateLanes(deferredLane);
        hook.baseState = true;
        renderHookLog.push({ kind: 'useDeferredValue', op: 'defer', value: prevValue, latest: value, lane: deferredLane, line: hook._line });
        if (want(1))
          step(1, 'deferred', {
            title: bi(
              `useDeferredValue: old value for now (${short(prevValue)}), new render on ${laneName(deferredLane)}`,
              `useDeferredValue: abhi purani value (${short(prevValue)}), naya render ${laneName(deferredLane)} pe`
            ),
            text: bi(
              `This is an **urgent** render, so \`useDeferredValue\` immediately returns the old value (\`${short(prevValue)}\`) to keep the input fast. For the new value (\`${short(value)}\`) React scheduled a **${laneName(deferredLane)}** on the fiber — in the background, interruptible.`,
              `Ye **urgent** render hai, isliye \`useDeferredValue\` turant purani value return karta hai (\`${short(prevValue)}\`) taaki input fast rahe. Nayi value (\`${short(value)}\`) ke liye React ne fiber pe ek **${laneName(deferredLane)}** schedule kiya — background mein, interruptible.`
            ),
            kind: 'react',
            fiber: currentlyRenderingFiber,
            line: hook._line,
          });
      } else renderHookLog.push({ kind: 'useDeferredValue', op: 'same', value, line: hook._line });
      return prevValue;
    }
    if (hook.baseState) {
      hook.baseState = false;
      markWorkInProgressReceivedUpdate();
    }
    hook.memoizedState = value;
    renderHookLog.push({ kind: 'useDeferredValue', op: 'catch-up', value, line: hook._line });
    return value;
  }

  function mountRef(initialValue) {
    const hook = mountWorkInProgressHook('useRef');
    const ref = { current: initialValue };
    hook.memoizedState = ref;
    renderHookLog.push({ kind: 'useRef', op: 'mount', line: hook._line });
    return ref;
  }
  function updateRef() {
    const hook = updateWorkInProgressHook('useRef');
    renderHookLog.push({ kind: 'useRef', op: 'update', line: hook._line });
    return hook.memoizedState;
  }
  function mountId() {
    const hook = mountWorkInProgressHook('useId');
    const id = ':r' + (globalClientIdCounter++).toString(32) + ':';
    hook.memoizedState = id;
    return id;
  }
  function updateId() {
    return updateWorkInProgressHook('useId').memoizedState;
  }

  /** the public hooks (what `useState` etc. resolve to in user code) */
  const hooks = {
    useState(initialState) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useState');
        return mountState(initialState);
      }
      updateHookTypesDev('useState');
      return dispatcher === 'update' ? updateReducer(basicStateReducer, 'useState') : rerenderReducer(basicStateReducer, 'useState');
    },
    useReducer(reducer, initialArg, init) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useReducer');
        return mountReducer(reducer, initialArg, init, 'useReducer');
      }
      updateHookTypesDev('useReducer');
      return dispatcher === 'update' ? updateReducer(reducer, 'useReducer') : rerenderReducer(reducer, 'useReducer');
    },
    useEffect(create, deps) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useEffect');
        return mountEffectImpl(Passive | PassiveStatic, HookPassive, create, deps, 'useEffect');
      }
      updateHookTypesDev('useEffect');
      return updateEffectImpl(Passive, HookPassive, create, deps, 'useEffect');
    },
    useLayoutEffect(create, deps) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useLayoutEffect');
        return mountEffectImpl(Update | LayoutStatic, HookLayout, create, deps, 'useLayoutEffect');
      }
      updateHookTypesDev('useLayoutEffect');
      return updateEffectImpl(Update, HookLayout, create, deps, 'useLayoutEffect');
    },
    useMemo(create, deps) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useMemo');
        return mountMemo(create, deps);
      }
      updateHookTypesDev('useMemo');
      return updateMemo(create, deps);
    },
    useCallback(cb, deps) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useCallback');
        return mountCallback(cb, deps);
      }
      updateHookTypesDev('useCallback');
      return updateCallback(cb, deps);
    },
    useRef(initialValue) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useRef');
        return mountRef(initialValue);
      }
      updateHookTypesDev('useRef');
      return updateRef();
    },
    useContext(context) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') mountHookTypesDev('useContext');
      else updateHookTypesDev('useContext');
      const v = readContext(context);
      renderHookLog.push({ kind: 'useContext', op: 'read', value: v, ctx: ctxName(context), line: env.line() });
      return v;
    },
    useTransition() {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useTransition');
        return mountTransition();
      }
      updateHookTypesDev('useTransition');
      return updateTransition();
    },
    useDeferredValue(value) {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useDeferredValue');
        return mountDeferredValue(value);
      }
      updateHookTypesDev('useDeferredValue');
      return updateDeferredValue(value);
    },
    useId() {
      if (!dispatcher) throwInvalidHookError();
      if (dispatcher === 'mount') {
        mountHookTypesDev('useId');
        return mountId();
      }
      updateHookTypesDev('useId');
      return updateId();
    },
    use(usable) {
      if (usable && typeof usable.then === 'function') {
        const thenable = usable;
        if (thenable.status === 'fulfilled') return thenable.value;
        if (thenable.status === 'rejected') throw thenable.reason;
        if (thenable.status !== 'pending') {
          thenable.status = 'pending';
          thenable.then(
            (v) => {
              thenable.status = 'fulfilled';
              thenable.value = v;
            },
            (e) => {
              thenable.status = 'rejected';
              thenable.reason = e;
            }
          );
        }
        throw thenable;
      }
      if (usable && (usable.$$typeof === REACT_CONTEXT_TYPE)) return readContext(usable);
      throw new Error('An unsupported type was passed to use(): ' + String(usable));
    },
  };

  /* ------------------------------------------------------------- updateFunctionComponent */
  function updateFunctionComponent(current, workInProgress, Component, nextProps, renderLanes) {
    const pre = computeRenderReasons(current, workInProgress, renderLanes);
    const lineBefore = env.line();
    if (want(2))
      step(2, 'call', {
        title: `beginWork(${label(workInProgress)}) → ${fname(workInProgress)}() call`,
        text: both((l) =>
          l === 'hi'
            ? current === null
              ? '**Mount**: pehli baar render — hooks naye banenge (`HooksDispatcherOnMount`).'
              : `**Update** render — hooks current fiber ki linked list se clone/process honge (\`HooksDispatcherOnUpdate\`). Wajah: ${reasonText(pre, l)}.`
            : current === null
              ? '**Mount**: first render — hooks are created fresh (`HooksDispatcherOnMount`).'
              : `**Update** render — hooks are cloned/processed from the current fiber's linked list (\`HooksDispatcherOnUpdate\`). Reason: ${reasonText(pre, l)}.`
        ),
        kind: 'react',
        fiber: workInProgress,
        line: componentLine(workInProgress),
      });
    prepareToReadContext(workInProgress, renderLanes);
    const renderT0 = now();
    env.cost(0.08);
    T.componentRenderStart?.(workInProgress);
    const nextChildren = renderWithHooks(current, workInProgress, Component, nextProps, undefined, renderLanes);
    const hookLog = renderHookLog;
    renderHookLog = null;
    workInProgress._lastHookLog = hookLog;
    workInProgress._ctxChanged = null;
    if (current) current._ctxChanged = null;
    if (current !== null && !didReceiveUpdate) {
      bailoutHooks(current, workInProgress, renderLanes);
      workInProgress._why = { kind: 'bailout-after-render', reasons: pre };
      T.componentRendered?.(workInProgress, { reasons: pre, bailedOut: true, hookLog, renderPass: renderAttempt, self: now() - renderT0 });
      if (want(2))
        step(2, 'bailout', {
          title: bi(`${fname(workInProgress)}() ran, but the state came out the same → bailout`, `${fname(workInProgress)}() chala, lekin state same nikli → bailout`),
          text: bi(
            'The component function was called (so its console.log shows up), but the new state equals the old one and props/context did not change (`didReceiveUpdate = false`). React **will not render the children** (`bailoutOnAlreadyFinishedWork`) and this render changes nothing in the commit. This is exactly the case where the React docs say "React may still need to call your component before bailing out".',
            'Component function call hua (isliye console.log dikhega), lekin naya state purane ke barabar nikla aur props/context nahi badle (`didReceiveUpdate = false`). React **children ko render nahi karega** (`bailoutOnAlreadyFinishedWork`) aur ye render commit mein kuch nahi badlega. Ye wahi case hai jab React docs kehte hain "React may still need to call your component before bailing out".'
          ),
          kind: 'ok',
          fiber: workInProgress,
          line: componentLine(workInProgress),
        });
      return bailoutOnAlreadyFinishedWork(current, workInProgress, renderLanes, true);
    }
    workInProgress.flags |= PerformedWork;
    reconcileChildren(current, workInProgress, nextChildren, renderLanes);
    workInProgress._why = { kind: 'rendered', reasons: pre };
    T.componentRendered?.(workInProgress, { reasons: pre, bailedOut: false, hookLog, renderPass: renderAttempt, children: nextChildren, self: now() - renderT0 });
    if (want(2)) traceComponentReturned(workInProgress, nextChildren, hookLog);
    void lineBefore;
    return workInProgress.child;
  }
  function componentLine(fiber) {
    const t = fiber.type;
    return env.componentLine?.(t) ?? fiber._line ?? null;
  }

  function computeRenderReasons(current, workInProgress, renderLanes) {
    if (current === null) return [{ kind: 'mount' }];
    const reasons = [];
    if (includesSomeLane(current.lanes, renderLanes)) {
      const hookIdx = [];
      let h = current.memoizedState;
      let i = 1;
      while (h) {
        if (h.queue && (h.queue.pending || h.queue.interleaved)) hookIdx.push({ i, kind: h._kind });
        h = h.next;
        i++;
      }
      if (hookIdx.length) reasons.push({ kind: 'state', hooks: hookIdx });
      else if (current._ctxChanged || workInProgress._ctxChanged) {
        /* context below */
      } else reasons.push({ kind: 'state', hooks: [] });
    }
    const ctx = workInProgress._ctxChanged || current._ctxChanged;
    if (ctx) reasons.push({ kind: 'context', name: ctxName(ctx) });
    const oldProps = current.memoizedProps;
    const newProps = workInProgress.pendingProps;
    if (oldProps !== newProps) {
      const changed = [];
      const keys = new Set([...Object.keys(oldProps || {}), ...Object.keys(newProps || {})]);
      for (const k of keys) {
        if (k === 'children' && typeof newProps[k] === 'object') {
          if (!is(oldProps[k], newProps[k])) changed.push({ key: k, ref: true, same: false, from: '…', to: '…' });
          continue;
        }
        if (!is(oldProps?.[k], newProps?.[k])) {
          const a = oldProps?.[k];
          const b = newProps?.[k];
          const refOnly = (typeof a === 'object' || typeof a === 'function') && a !== null && typeof b === typeof a && sameShape(a, b);
          changed.push({ key: k, ref: typeof b === 'object' || typeof b === 'function', same: refOnly, from: short(a), to: short(b) });
        }
      }
      if (changed.length) reasons.push({ kind: 'props', changed });
      else reasons.push({ kind: 'parent' });
    }
    if (workInProgress._memoPassedButUpdate) {
      workInProgress._memoPassedButUpdate = false;
      reasons.push({ kind: 'memo-passed' });
    }
    if (!reasons.length) reasons.push({ kind: 'unknown' });
    return reasons;
  }

  /** "why did this render" as text, in language l ('en' | 'hi') — callers wrap it with both((l) => …) */
  function reasonText(reasons, l) {
    const en = l !== 'hi';
    return reasons
      .map((r) => {
        switch (r.kind) {
          case 'mount':
            return en ? 'first mount' : 'pehla mount';
          case 'state':
            return r.hooks.length
              ? `${en ? 'own state update' : 'apna state update'} (${r.hooks.map((h) => `hook #${h.i} ${h.kind}`).join(', ')})`
              : en ? 'update scheduled on this fiber' : 'is fiber pe scheduled update';
          case 'context':
            return en ? `value of context **${r.name}** changed` : `context **${r.name}** ki value badli`;
          case 'props':
            return `${en ? 'props changed' : 'props badle'}: ${r.changed.map((c) => `\`${c.key}\`${c.same ? (en ? ' (same content, new reference)' : ' (same content, naya reference)') : ''}`).join(', ')}`;
          case 'parent':
            return en ? 'parent re-rendered (new props object, same values)' : 'parent re-render hua (naya props object, values same)';
          case 'memo-passed':
            return en ? 'memo compare passed, but it has its own pending update' : 'memo compare pass hua, par khud ka update pending hai';
          default:
            return 'unknown';
        }
      })
      .join(' + ');
  }
  function traceComponentReturned(wip, nextChildren, hookLog) {
    const rec = wip._reconcile?.log || [];
    const sum = summarizeReconcile(rec, wip._reconcile?.mount);
    const hooksTxt = (l) =>
      hookLog
        .map((h, i) => hookLogLine(h, i, l))
        .filter(Boolean)
        .join('\n');
    step(2, 'returned', {
      title: bi(`${fname(wip)}() returned → reconcileChildFibers`, `${fname(wip)}() ne return kiya → reconcileChildFibers`),
      text: both((l) => {
        const hk = hooksTxt(l);
        return l === 'hi'
          ? `${hk ? `Hooks:\n${hk}\n` : ''}Return value (React elements) ko current children se compare kiya: ${pick(sum, l)}`
          : `${hk ? `Hooks:\n${hk}\n` : ''}Compared the return value (React elements) with the current children: ${pick(sum, l)}`;
      }),
      kind: 'react',
      fiber: wip,
      line: componentLine(wip),
    });
  }
  /** one "Hooks:" line of the component-returned step, in language l */
  function hookLogLine(h, i, l) {
    const en = l !== 'hi';
    const n = `#${i + 1} ${h.kind}`;
    switch (h.kind) {
      case 'useState':
      case 'useReducer':
      case 'useTransition':
        if (h.op === 'mount') return `• ${n}: initial = ${short(h.value)}`;
        if (h.processed?.length) return `• ${n}: ${h.processed.length} update(s) ${en ? 'processed' : 'process'} → ${short(h.value)}`;
        return `• ${n}: ${en ? 'no update' : 'koi update nahi'} → ${short(h.value)}`;
      case 'useEffect':
      case 'useLayoutEffect':
        if (h.op === 'mount') return en ? `• ${n}: mount → effect will run (HookHasEffect)` : `• ${n}: mount → effect chalega (HookHasEffect)`;
        if (!h.willRun) return en ? `• ${n}: deps same → will **not** run in this commit` : `• ${n}: deps same → is commit mein **nahi** chalega`;
        if (h.noDeps) return en ? `• ${n}: no deps array → runs **after every render**` : `• ${n}: deps array nahi → **har render ke baad** chalega`;
        {
          const changed = (h.depsChanged || []).map((d) => `[${d.i}] ${short(d.from)} → ${short(d.to)}${d.sameShape ? (en ? ' (same content, new reference!)' : ' (same content, naya reference!)') : ''}`).join(', ');
          return en ? `• ${n}: deps changed (${changed}) → cleanup + setup will run` : `• ${n}: deps badle (${changed}) → cleanup + setup chalega`;
        }
      case 'useMemo':
      case 'useCallback':
        return en
          ? `• ${n}: ${h.computed ? (h.op === 'mount' ? 'computed for the first time' : `deps changed → **recompute** (new reference)`) : 'deps same → returns the cached value (same reference ✓)'}`
          : `• ${n}: ${h.computed ? (h.op === 'mount' ? 'pehli baar compute' : `deps badle → **recompute** (naya reference)`) : 'deps same → cached value return (same reference ✓)'}`;
      case 'useRef':
        return en ? `• ${n}: same ref object (\`.current\` is independent of rendering)` : `• ${n}: same ref object (\`.current\` render se independent)`;
      case 'useContext':
        return `• ${n}(${h.ctx}): value = ${short(h.value)}`;
      case 'useDeferredValue':
        return `• ${n}: ${h.op === 'defer' ? (en ? `old value ${short(h.value)} (new ${short(h.latest)} later)` : `purani value ${short(h.value)} (nayi ${short(h.latest)} baad mein)`) : `value = ${short(h.value)}`}`;
      default:
        return null;
    }
  }
  /** what reconcileChildFibers decided for a fiber's children → bi text */
  function summarizeReconcile(rec, mount) {
    return both((l) => summarizeReconcileIn(rec, mount, l));
  }
  function summarizeReconcileIn(rec, mount, l) {
    const en = l !== 'hi';
    if (mount)
      return en
        ? 'first mount — all children are **new fibers** (mountChildFibers: side effects are not tracked, only the top fiber gets Placement).'
        : 'pehli baar mount — saare children **naye fibers** (mountChildFibers: side effects track nahi hote, sirf top fiber pe Placement).';
    const by = (k) => rec.filter((r) => r.kind === k);
    const parts = [];
    const keep = by('keep');
    const ins = by('insert');
    const mov = by('move');
    const del = by('delete');
    const tc = by('type-change');
    if (keep.length) parts.push(`${keep.length} fiber reuse (useFiber → alternate)`);
    if (mov.length) parts.push(`**${mov.length} move** (${mov.map((m) => `${m.name}${m.key != null ? ` key=${m.key}` : ''}: oldIndex ${m.oldIndex} < lastPlacedIndex ${m.lastPlacedIndex} → Placement`).join('; ')})`);
    if (ins.length) parts.push(`**${ins.length} ${en ? 'new' : 'naye'}** (${ins.map((m) => m.name).join(', ')}) → Placement`);
    if (del.length) parts.push(`**${del.length} delete** (${del.map((m) => m.name).join(', ')}) → ${en ? 'ChildDeletion on the parent' : 'parent pe ChildDeletion'}`);
    if (tc.length)
      parts.push(
        en
          ? `type changed: ${tc.map((t) => `${t.from} → ${t.to}`).join(', ')} → old subtree **unmounts**, new one mounts (state lost!)`
          : `type badla: ${tc.map((t) => `${t.from} → ${t.to}`).join(', ')} → purana subtree **unmount**, naya mount (state lost!)`
      );
    return parts.length ? parts.join('; ') + '.' : en ? 'no children.' : 'koi child nahi.';
  }

  function traceBegin(wip, lvl, text, kind = 'react') {
    if (!want(lvl)) return;
    const rec = wip._reconcile;
    const sum = rec ? summarizeReconcile(rec.log, rec.mount) : '';
    step(lvl, 'begin', {
      title: `beginWork(${label(wip)})`,
      text: bcat(text, rec && lvl <= 2 && wip.tag !== HostRoot ? ['\nChildren: ', sum] : ''),
      kind,
      fiber: wip,
      line: wip._line,
    });
  }
  function traceBailout(current, wip, skipSubtree) {
    T.componentBailout?.(wip, wip._why);
    const lvl = isComponentFiber(wip) || wip.tag === ContextProvider ? 2 : 3;
    if (!want(lvl)) return;
    const memo = wip._why?.kind === 'bailout-memo';
    const custom = wip._why?.custom ? ' (custom compare true)' : '';
    step(lvl, 'bailout', {
      title: bi(`bailout: ${label(wip)} ${skipSubtree ? '+ whole subtree SKIPPED' : '(children will be checked)'}`, `bailout: ${label(wip)} ${skipSubtree ? '+ poora subtree SKIP' : '(children check honge)'}`),
      text: bi(
        `${memo ? `**memo**: props are shallow-equal${custom}` : 'props are the same object (`oldProps === newProps`) and there is no update/context change'} → the component was **not called**. ${skipSubtree ? '`childLanes` is empty too, so React skips this whole subtree and reuses the current fibers.' : '`childLanes` says some fiber below has work → React clones the children (`cloneChildFibers`) and goes down.'}`,
        `${memo ? `**memo**: props shallow-equal hain${custom}` : 'props same object (`oldProps === newProps`) aur koi update/context change nahi'} → component **call nahi hua**. ${skipSubtree ? '`childLanes` mein bhi kuch nahi, isliye React is poore subtree ko skip karke current fibers reuse karta hai.' : '`childLanes` batati hain ki neeche kisi fiber pe kaam hai → children clone (`cloneChildFibers`) karke neeche jaayenge.'}`
      ),
      kind: 'ok',
      fiber: wip,
      line: wip._line,
    });
  }

  /* ============================================================= completeWork (ReactFiberCompleteWork) */
  function bubbleProperties(completedWork) {
    const didBailout = completedWork.alternate !== null && completedWork.alternate.child === completedWork.child;
    let newChildLanes = NoLanes;
    let subtreeFlags = NoFlags;
    let actualDuration = completedWork._selfTime || 0;
    let treeBaseDuration = completedWork.selfBaseDuration || 0;
    let child = completedWork.child;
    while (child !== null) {
      newChildLanes = mergeLanes(newChildLanes, mergeLanes(child.lanes, child.childLanes));
      treeBaseDuration += child.treeBaseDuration || 0;
      if (!didBailout) {
        subtreeFlags |= child.subtreeFlags;
        subtreeFlags |= child.flags;
        actualDuration += child.actualDuration || 0;
      } else {
        subtreeFlags |= child.subtreeFlags & StaticMask;
        subtreeFlags |= child.flags & StaticMask;
      }
      child.return = completedWork;
      child = child.sibling;
    }
    completedWork.subtreeFlags |= subtreeFlags;
    completedWork.childLanes = newChildLanes;
    completedWork.actualDuration = actualDuration;
    completedWork.treeBaseDuration = treeBaseDuration;
    return didBailout;
  }
  function appendAllChildren(parent, workInProgress) {
    let node = workInProgress.child;
    while (node !== null) {
      if (node.tag === HostComponent || node.tag === HostText) host.appendInitialChild(parent, node.stateNode);
      else if (node.child !== null) {
        node.child.return = node;
        node = node.child;
        continue;
      }
      if (node === workInProgress) return;
      while (node.sibling === null) {
        if (node.return === null || node.return === workInProgress) return;
        node = node.return;
      }
      node.sibling.return = node.return;
      node = node.sibling;
    }
  }
  function isEventProp(k) {
    return /^on[A-Z]/.test(k);
  }
  function diffProperties(lastProps, nextProps) {
    let updatePayload = null;
    let styleUpdates = null;
    for (const propKey in lastProps) {
      if (hasOwn.call(nextProps, propKey) || !hasOwn.call(lastProps, propKey) || lastProps[propKey] == null) continue;
      if (propKey === 'children' || propKey === 'key') continue;
      if (propKey === 'style') {
        const lastStyle = lastProps[propKey];
        for (const s in lastStyle) {
          if (!styleUpdates) styleUpdates = {};
          styleUpdates[s] = '';
        }
      } else if (isEventProp(propKey)) {
        if (!updatePayload) updatePayload = [];
      } else (updatePayload = updatePayload || []).push(propKey, null);
    }
    for (const propKey in nextProps) {
      const nextProp = nextProps[propKey];
      const lastProp = lastProps != null ? lastProps[propKey] : undefined;
      if (!hasOwn.call(nextProps, propKey) || nextProp === lastProp || (nextProp == null && lastProp == null)) continue;
      if (propKey === 'style') {
        if (lastProp) {
          for (const s in lastProp) if (lastProp && hasOwn.call(lastProp, s) && (!nextProp || !hasOwn.call(nextProp, s))) (styleUpdates ||= {})[s] = '';
          for (const s in nextProp) if (hasOwn.call(nextProp, s) && lastProp[s] !== nextProp[s]) (styleUpdates ||= {})[s] = nextProp[s];
        } else if (nextProp) {
          if (!styleUpdates) (updatePayload ||= []).push(propKey, styleUpdates);
          styleUpdates = nextProp;
        }
      } else if (propKey === 'children') {
        if (typeof nextProp === 'string' || typeof nextProp === 'number') (updatePayload = updatePayload || []).push(propKey, '' + nextProp);
      } else if (isEventProp(propKey)) {
        if (!updatePayload && lastProp !== nextProp) updatePayload = [];
      } else (updatePayload = updatePayload || []).push(propKey, nextProp);
    }
    if (styleUpdates) {
      updatePayload = updatePayload || [];
      const idx = updatePayload.indexOf('style');
      if (idx >= 0 && idx % 2 === 0) updatePayload[idx + 1] = styleUpdates;
      else updatePayload.push('style', styleUpdates);
    }
    return updatePayload;
  }

  function completeWork(current, workInProgress, renderLanes) {
    const newProps = workInProgress.pendingProps;
    switch (workInProgress.tag) {
      case FunctionComponent:
      case SimpleMemoComponent:
      case Fragment:
      case Mode:
      case ContextConsumer:
      case MemoComponent:
      case LazyComponent:
        bubbleProperties(workInProgress);
        traceComplete(
          workInProgress,
          3,
          bi(
            "Function/Fragment fiber: no DOM work of its own — it only bubbles up the children's `flags` → `subtreeFlags` and `lanes` → `childLanes` (`bubbleProperties`).",
            'Function/Fragment fiber: khud ka koi DOM kaam nahi — sirf children ke `flags` → `subtreeFlags` aur `lanes` → `childLanes` bubble up (`bubbleProperties`).'
          )
        );
        return null;
      case HostRoot:
        bubbleProperties(workInProgress);
        traceComplete(workInProgress, 2, bi('HostRoot complete → the whole tree is ready.', 'HostRoot complete → poora tree ready.'));
        return null;
      case HostComponent: {
        const type = workInProgress.type;
        if (current !== null && workInProgress.stateNode != null) {
          const oldProps = current.memoizedProps;
          let payload = null;
          if (oldProps !== newProps) {
            payload = diffProperties(oldProps, newProps);
            workInProgress.updateQueue = payload;
            if (payload) workInProgress.flags |= Update;
          }
          if (current.ref !== workInProgress.ref) workInProgress.flags |= Ref | RefStatic;
          env.cost(0.01);
          bubbleProperties(workInProgress);
          traceComplete(
            workInProgress,
            3,
            payload
              ? bi(
                  `Diffed the props of <${type}> (\`diffProperties\`) → **updatePayload** = [${payloadText(payload, 'en')}] → \`Update\` flag. The DOM has still not changed — it is applied in the commit.`,
                  `<${type}> ke props diff kiye (\`diffProperties\`) → **updatePayload** = [${payloadText(payload, 'hi')}] → \`Update\` flag. DOM abhi bhi nahi badla — commit mein lagega.`
                )
              : bi(
                  `<${type}>: props ${oldProps === newProps ? 'same object' : 'diffed, no DOM change'} → no Update flag.`,
                  `<${type}>: props ${oldProps === newProps ? 'same object' : 'diff kiye, koi DOM change nahi'} → koi Update flag nahi.`
                )
          );
        } else {
          const instance = host.createInstance(type, newProps, workInProgress);
          appendAllChildren(instance, workInProgress);
          workInProgress.stateNode = instance;
          if (host.finalizeInitialChildren(instance, type, newProps)) workInProgress.flags |= Update;
          if (workInProgress.ref !== null) workInProgress.flags |= Ref | RefStatic;
          env.cost(0.03);
          domOp('create', { fiber: workInProgress, desc: `<${type}>`, detached: true });
          bubbleProperties(workInProgress);
          traceComplete(
            workInProgress,
            3,
            bi(
              `\`createInstance('${type}')\`: a new DOM element was created **in memory** (not on the page yet) and \`appendAllChildren\` attached its child DOM nodes to it. This way the whole new subtree is built off-screen; in the commit only the top node is inserted, once.`,
              `\`createInstance('${type}')\`: naya DOM element **memory mein** bana (abhi page pe nahi) aur \`appendAllChildren\` ne iske child DOM nodes isme jod diye. Is tarah poora naya subtree off-screen ban jaata hai; commit mein sirf top node ek baar insert hoga.`
            )
          );
        }
        return null;
      }
      case HostText: {
        const newText = newProps;
        if (current && workInProgress.stateNode != null) {
          const oldText = current.memoizedProps;
          if (oldText !== newText) workInProgress.flags |= Update;
          bubbleProperties(workInProgress);
          traceComplete(workInProgress, 3, oldText !== newText ? bi(`Text changed: "${oldText}" → "${newText}" → Update flag.`, `Text badla: "${oldText}" → "${newText}" → Update flag.`) : 'Text same.');
        } else {
          workInProgress.stateNode = host.createTextInstance(newText, workInProgress);
          domOp('create', { fiber: workInProgress, desc: `#text "${String(newText).slice(0, 20)}"`, detached: true });
          bubbleProperties(workInProgress);
          traceComplete(workInProgress, 3, bi(`\`createTextInstance("${String(newText).slice(0, 24)}")\`: text node created in memory.`, `\`createTextInstance("${String(newText).slice(0, 24)}")\`: text node memory mein bana.`));
        }
        return null;
      }
      case ContextProvider:
        popProvider(workInProgress.type._context || workInProgress.type);
        bubbleProperties(workInProgress);
        traceComplete(workInProgress, 3, bi('Provider complete → context value **popped** off the stack (siblings get the old value).', 'Provider complete → context value stack se **pop** (siblings ko purani value milegi).'));
        return null;
      case SuspenseComponent: {
        const nextState = workInProgress.memoizedState;
        if ((workInProgress.flags & DidCapture) !== NoFlags) {
          workInProgress.lanes = renderLanes;
          return workInProgress;
        }
        const nextDidTimeout = nextState !== null;
        const prevDidTimeout = current !== null && current.memoizedState !== null;
        if (nextDidTimeout !== prevDidTimeout) {
          if (nextDidTimeout) {
            const offscreenFiber = workInProgress.child;
            offscreenFiber.flags |= Visibility;
            if (current === null) renderDidSuspend();
            else renderDidSuspendDelayIfPossible();
          }
        }
        if (workInProgress.updateQueue !== null) workInProgress.flags |= Update;
        bubbleProperties(workInProgress);
        traceComplete(
          workInProgress,
          2,
          nextDidTimeout
            ? bi(
                'Suspense complete: in the **fallback** state (memoizedState = SUSPENDED_MARKER). In the commit a retry listener is attached to the promise.',
                'Suspense complete: **fallback** state mein (memoizedState = SUSPENDED_MARKER). Commit mein promise pe retry listener lagega.'
              )
            : 'Suspense complete: content visible.'
        );
        return null;
      }
      case OffscreenComponent: {
        const nextIsHidden = workInProgress.memoizedState !== null;
        if (current !== null) {
          const prevIsHidden = current.memoizedState !== null;
          if (prevIsHidden !== nextIsHidden) workInProgress.flags |= Visibility;
        }
        bubbleProperties(workInProgress);
        if (nextIsHidden) workInProgress.childLanes = NoLanes;
        return null;
      }
      default:
        bubbleProperties(workInProgress);
        return null;
    }
  }
  function unwindWork(current, workInProgress) {
    switch (workInProgress.tag) {
      case HostRoot:
      case SuspenseComponent: {
        const flags = workInProgress.flags;
        if ((flags & ShouldCapture) !== NoFlags && (flags & DidCapture) === NoFlags) {
          workInProgress.flags = (flags & ~ShouldCapture) | DidCapture;
          return workInProgress;
        }
        return null;
      }
      case ContextProvider:
        popProvider(workInProgress.type._context || workInProgress.type);
        return null;
      default:
        return null;
    }
  }
  function traceComplete(wip, lvl, text) {
    if (!want(lvl)) return;
    const fl = flagNames(wip.flags);
    step(lvl, 'complete', {
      title: `completeWork(${label(wip)})${fl.length ? ` → flags: ${fl.join(', ')}` : ''}`,
      text,
      kind: 'react',
      fiber: wip,
      line: wip._line,
    });
  }
  function payloadText(p, l = 'en') {
    const out = [];
    for (let i = 0; i < p.length; i += 2) out.push(`'${p[i]}', ${short(p[i + 1])}`);
    return out.join(', ') || (l === 'hi' ? '(sirf event handler badla)' : '(only an event handler changed)');
  }

  /* ============================================================= commit (ReactFiberCommitWork) */
  let hostParent = null;
  let hostParentIsContainer = false;
  let commitEffectsLog = null;

  function commitRoot(root) {
    const previousUpdateLanePriority = getCurrentUpdatePriority();
    const prevTransition = currentTransition;
    try {
      currentTransition = null;
      setCurrentUpdatePriority(DiscreteEventPriority);
      commitRootImpl(root, previousUpdateLanePriority);
    } finally {
      currentTransition = prevTransition;
      setCurrentUpdatePriority(previousUpdateLanePriority);
    }
    return null;
  }

  function commitRootImpl(root) {
    do {
      flushPassiveEffects();
    } while (rootWithPendingPassiveEffects !== null);
    if ((executionContext & (RenderContext | CommitContext)) !== NoContext) throw new Error('Should not already be working.');
    const finishedWork = root.finishedWork;
    const lanes = root.finishedLanes;
    if (finishedWork === null) return null;
    root.finishedWork = null;
    root.finishedLanes = NoLanes;
    root.callbackNode = null;
    root.callbackPriority = NoLane;
    commitCount++;
    const commitInfo = { index: commitCount, lanes, start: now(), renderPass: renderPassInfo?.id };
    T.commitStart?.(commitInfo, finishedWork);
    let remainingLanes = mergeLanes(finishedWork.lanes, finishedWork.childLanes);
    markRootFinished(root, remainingLanes);
    if (root === workInProgressRoot) {
      workInProgressRoot = null;
      workInProgress = null;
      workInProgressRootRenderLanes = NoLanes;
    }
    if (want(1))
      step(1, 'commit-start', {
        title: `commitRoot #${commitCount} (${lanesStr(lanes)})`,
        text: bi(
          `**Commit phase** starts. It happens in one synchronous pass — it cannot yield, because the user must never see a half-finished UI. ${remainingLanes ? `Remaining pending lanes: ${lanesStr(remainingLanes)} (they render later).` : ''}`,
          `**Commit phase** shuru. Ye ek hi synchronous pass mein hota hai — yield nahi kar sakta, kyunki user ko aadha-adhoora UI nahi dikhna chahiye. ${remainingLanes ? `Baaki pending lanes: ${lanesStr(remainingLanes)} (baad mein render honge).` : ''}`
        ),
        kind: 'commit',
        fiber: finishedWork,
      });
    if ((finishedWork.subtreeFlags & PassiveMask) !== NoFlags || (finishedWork.flags & PassiveMask) !== NoFlags) {
      if (!rootDoesHavePassiveEffects) {
        rootDoesHavePassiveEffects = true;
        Sched.scheduleCallback(
          NormalPriority,
          () => {
            flushPassiveEffects();
            return null;
          },
          'flushPassiveEffects'
        );
        if (want(1))
          step(1, 'schedule-passive', {
            title: 'Passive effects detected → scheduleCallback(flushPassiveEffects)',
            text: bi(
              'The tree has a `Passive` flag (useEffect), so React **already** created a Normal-priority Scheduler task that will run all the useEffects later. (If this render is a SyncLane render, the effects are flushed right at the end of the commit.)',
              'Tree mein `Passive` flag (useEffect) hai, isliye React ne **pehle hi** ek Normal-priority Scheduler task bana diya jo baad mein saare useEffect chalayega. (Agar ye render SyncLane ka hai to effects commit ke end mein hi turant flush honge.)'
            ),
            kind: 'effect',
          });
      }
    }
    const subtreeHasEffects = (finishedWork.subtreeFlags & (C.BeforeMutationMask | MutationMask | LayoutMask | PassiveMask)) !== NoFlags;
    const rootHasEffect = (finishedWork.flags & (C.BeforeMutationMask | MutationMask | LayoutMask | PassiveMask)) !== NoFlags;
    commitEffectsLog = [];
    if (subtreeHasEffects || rootHasEffect) {
      const prevExecutionContext = executionContext;
      executionContext |= CommitContext;
      if (want(1))
        step(1, 'commit-phase', {
          title: '① Before mutation phase',
          text: bi(
            '`commitBeforeMutationEffects`: a snapshot taken **before** the DOM changes (`getSnapshotBeforeUpdate` of class components, e.g. scroll position). Nothing happens here for function components.',
            '`commitBeforeMutationEffects`: DOM badalne se **pehle** ka snapshot (class components ka `getSnapshotBeforeUpdate`, jaise scroll position). Function components ke liye yahan kuch nahi hota.'
          ),
          kind: 'commit',
          phase: 'before-mutation',
        });
      if (want(1))
        step(1, 'commit-phase', {
          title: bi('② Mutation phase — the DOM changes now', '② Mutation phase — DOM ab badlega'),
          text: bi(
            '`commitMutationEffects`: walks the tree depth-first: **deletions** first, then the children, then the fiber\'s own **Placement** (insert/move) and **Update** (props/text) — real DOM operations. The **cleanups** of old `useLayoutEffect`s also run here.',
            '`commitMutationEffects`: tree ko depth-first walk karke **deletions** (pehle), phir children, phir khud ka **Placement** (insert/move) aur **Update** (props/text) — real DOM operations. Yahin pe purane `useLayoutEffect` ke **cleanups** bhi chalte hain.'
          ),
          kind: 'commit',
          phase: 'mutation',
        });
      commitMutationEffectsOnFiber(finishedWork, root, lanes);
      host.resetAfterCommit?.(root.containerInfo);
      root.current = finishedWork;
      if (want(1))
        step(1, 'swap', {
          title: 'root.current = finishedWork  (trees swap!)',
          text: bi(
            '**Double buffering**: after mutation and before layout effects, the workInProgress tree becomes the **current** tree. The old current is now the `alternate` — in the next render it is reused as the WIP (no need to allocate new objects).',
            '**Double buffering**: mutation ke baad aur layout effects se pehle, workInProgress tree ab **current** tree ban gaya. Purana current ab `alternate` hai — agle render mein yahi WIP banke reuse hoga (naye objects allocate nahi karne padte).'
          ),
          kind: 'commit',
          phase: 'swap',
          fiber: finishedWork,
        });
      if (want(1))
        step(1, 'commit-phase', {
          title: '③ Layout phase',
          text: bi(
            '`commitLayoutEffects`: the DOM is updated but the browser has **not painted** yet. `useLayoutEffect` setups run and refs are attached here (child first, then parent). A setState here goes to **SyncLane** → another render before the paint.',
            '`commitLayoutEffects`: DOM update ho chuka hai lekin browser ne abhi **paint nahi kiya**. Yahan `useLayoutEffect` setup aur refs attach hote hain (child pehle, phir parent). Yahan ka setState **SyncLane** pe jaata hai → paint se pehle hi dobara render.'
          ),
          kind: 'commit',
          phase: 'layout',
        });
      commitLayoutEffectOnFiber(root, finishedWork.alternate, finishedWork, lanes);
      Sched.requestPaint();
      executionContext = prevExecutionContext;
    } else {
      root.current = finishedWork;
      if (want(1))
        step(1, 'swap', {
          title: bi('root.current = finishedWork (no DOM effects)', 'root.current = finishedWork (koi DOM effect nahi)'),
          text: bi('This render had no DOM/effect work — the trees were just swapped.', 'Is render mein koi DOM/effect kaam nahi tha — bas trees swap hue.'),
          kind: 'commit',
          fiber: finishedWork,
          phase: 'swap',
        });
    }
    if (root._rootError && (finishedWork.flags & C.Callback || finishedWork.memoizedState?.element === null)) {
      const info = root._rootError;
      root._rootError = null;
      env.onUncaughtError?.(info.error, info);
    }
    root._didRetryAfterError = false;
    const rootDidHavePassiveEffects = rootDoesHavePassiveEffects;
    if (rootDoesHavePassiveEffects) {
      rootDoesHavePassiveEffects = false;
      rootWithPendingPassiveEffects = root;
      pendingPassiveEffectsLanes = lanes;
    }
    commitInfo.end = now();
    commitInfo.effects = commitEffectsLog;
    T.commitEnd?.(commitInfo, finishedWork);
    commitEffectsLog = null;
    remainingLanes = root.pendingLanes;
    ensureRootIsScheduled(root, now());
    if (includesSomeLane(pendingPassiveEffectsLanes, SyncLane) && rootDidHavePassiveEffects) {
      if (want(1))
        step(1, 'passive-sync', {
          title: bi('SyncLane commit → passive effects flushed NOW (before paint)', 'SyncLane commit → passive effects ABHI flush (paint se pehle)'),
          text: bi(
            'This render came from a discrete event (SyncLane). In this case React 18+ runs `useEffect` **synchronously** at the end of the commit (`flushPassiveEffects`) so the result is observable right away. That is why useEffect runs **before the paint** here.',
            'Ye render discrete event (SyncLane) se aaya tha. React 18+ aise case mein `useEffect` ko commit ke end mein **synchronously** chala deta hai (`flushPassiveEffects`) taaki result turant observable ho. Isliye yahan useEffect **paint se pehle** chalega.'
          ),
          kind: 'effect',
        });
      flushPassiveEffects();
    }
    remainingLanes = root.pendingLanes;
    if (includesSomeLane(remainingLanes, SyncLane)) {
      if (root === rootWithNestedUpdates) nestedUpdateCount++;
      else {
        nestedUpdateCount = 0;
        rootWithNestedUpdates = root;
      }
    } else nestedUpdateCount = 0;
    flushSyncCallbacks();
    return null;
  }

  /* ----- mutation */
  function recursivelyTraverseMutationEffects(root, parentFiber, lanes) {
    const deletions = parentFiber.deletions;
    if (deletions !== null) {
      for (const childToDelete of deletions) {
        try {
          commitDeletionEffects(root, parentFiber, childToDelete);
        } catch (error) {
          captureCommitPhaseError(childToDelete, error);
        }
      }
    }
    if (parentFiber.subtreeFlags & MutationMask) {
      let child = parentFiber.child;
      while (child !== null) {
        commitMutationEffectsOnFiber(child, root, lanes);
        child = child.sibling;
      }
    }
  }
  function commitMutationEffectsOnFiber(finishedWork, root, lanes) {
    const current = finishedWork.alternate;
    const flags = finishedWork.flags;
    switch (finishedWork.tag) {
      case FunctionComponent:
      case SimpleMemoComponent:
      case MemoComponent: {
        recursivelyTraverseMutationEffects(root, finishedWork, lanes);
        commitReconciliationEffects(finishedWork);
        if (flags & Update) {
          try {
            commitHookEffectListUnmount(HookLayout | HookHasEffect, finishedWork, 'layout-cleanup');
          } catch (error) {
            captureCommitPhaseError(finishedWork, error);
          }
        }
        return;
      }
      case HostComponent: {
        recursivelyTraverseMutationEffects(root, finishedWork, lanes);
        commitReconciliationEffects(finishedWork);
        if (flags & Ref && current !== null) safelyDetachRef(current);
        if (finishedWork.flags & ContentReset) {
          host.resetTextContent(finishedWork.stateNode);
          domOp('text-reset', { fiber: finishedWork, desc: `<${finishedWork.type}>.textContent = ''` });
        }
        if (flags & Update) {
          const instance = finishedWork.stateNode;
          if (instance != null) {
            const newProps = finishedWork.memoizedProps;
            const oldProps = current !== null ? current.memoizedProps : newProps;
            const updatePayload = finishedWork.updateQueue;
            finishedWork.updateQueue = null;
            if (updatePayload !== null) {
              host.commitUpdate(instance, updatePayload, finishedWork.type, oldProps, newProps, finishedWork);
              env.cost(0.02);
              if (updatePayload.length || want(3)) {
                // plain string when the payload has props; bi only for the "(only an event handler changed)" case
                const pl = updatePayload.length ? payloadText(updatePayload) : bi(payloadText(updatePayload, 'en'), payloadText(updatePayload, 'hi'));
                domOp('update', { fiber: finishedWork, desc: bcat(`<${finishedWork.type}> `, pl), payload: updatePayload.map((x) => (typeof x === 'object' && x !== null ? { ...x } : x)) });
                if (want(2))
                  step(2, 'mutation', {
                    title: bcat(`DOM update: <${finishedWork.type}> `, pl),
                    text: updatePayload.length
                      ? bi(
                          `\`commitUpdate\` applied the **updatePayload** built in completeWork: only the changed props (${pl}) were set on the DOM — the rest of the DOM node is reused as is.`,
                          `\`commitUpdate\` ne completeWork mein bana **updatePayload** apply kiya: sirf badle hue props (${pl}) DOM pe set hue — baaki DOM node waise hi reuse hua.`
                        )
                      : bi(
                          '`commitUpdate` applied the **updatePayload** built in completeWork: only an event handler changed — React updated the props stored on the DOM node (for event delegation), no visible DOM change.',
                          '`commitUpdate` ne completeWork mein bana **updatePayload** apply kiya: sirf event handler badla — React ne DOM node pe stored props update kiye (event delegation ke liye), koi visible DOM change nahi.'
                        ),
                    kind: 'commit',
                    fiber: finishedWork,
                    line: finishedWork._line,
                    phase: 'mutation',
                  });
              }
            }
          }
        }
        return;
      }
      case HostText: {
        recursivelyTraverseMutationEffects(root, finishedWork, lanes);
        commitReconciliationEffects(finishedWork);
        if (flags & Update) {
          const newText = finishedWork.memoizedProps;
          const oldText = current !== null ? current.memoizedProps : newText;
          host.commitTextUpdate(finishedWork.stateNode, oldText, newText);
          env.cost(0.02);
          domOp('text', { fiber: finishedWork, desc: `"${oldText}" → "${newText}"` });
          if (want(2))
            step(2, 'mutation', {
              title: `DOM text update: "${String(oldText).slice(0, 20)}" → "${String(newText).slice(0, 20)}"`,
              text: bi('`commitTextUpdate`: changed the `nodeValue` of the existing text node. No new node was created.', '`commitTextUpdate`: existing text node ka `nodeValue` badla. Naya node nahi bana.'),
              kind: 'commit',
              fiber: finishedWork,
              phase: 'mutation',
            });
        }
        return;
      }
      case SuspenseComponent: {
        recursivelyTraverseMutationEffects(root, finishedWork, lanes);
        commitReconciliationEffects(finishedWork);
        if (flags & Update) {
          const wakeables = finishedWork.updateQueue;
          if (wakeables !== null) {
            finishedWork.updateQueue = null;
            attachSuspenseRetryListeners(finishedWork, wakeables);
          }
        }
        return;
      }
      case OffscreenComponent: {
        recursivelyTraverseMutationEffects(root, finishedWork, lanes);
        commitReconciliationEffects(finishedWork);
        if (flags & Visibility) {
          const isHidden = finishedWork.memoizedState !== null;
          hideOrUnhideAllChildren(finishedWork, isHidden);
        }
        return;
      }
      default:
        recursivelyTraverseMutationEffects(root, finishedWork, lanes);
        commitReconciliationEffects(finishedWork);
    }
  }
  function attachSuspenseRetryListeners(finishedWork, wakeables) {
    let retryCache = finishedWork.stateNode;
    if (retryCache === null) retryCache = finishedWork.stateNode = new WeakSet();
    wakeables.forEach((wakeable) => {
      if (!retryCache.has(wakeable)) {
        retryCache.add(wakeable);
        const retry = () => resolveRetryWakeable(finishedWork, wakeable);
        wakeable.then(retry, retry);
      }
    });
    if (want(2))
      step(2, 'retry-listener', {
        title: bi('Suspense: retry listener attached to the promise', 'Suspense: promise pe retry listener attach'),
        text: bi(
          'The fallback is being committed; `attachSuspenseRetryListeners` added `.then(retry)` to every thrown promise. When it resolves, the boundary re-renders on a RetryLane.',
          'Fallback commit ho raha hai; `attachSuspenseRetryListeners` ne har thrown promise pe `.then(retry)` lagaya. Resolve hone pe boundary RetryLane pe re-render hogi.'
        ),
        kind: 'commit',
        fiber: finishedWork,
      });
  }
  function hideOrUnhideAllChildren(finishedWork, isHidden) {
    let hostSubtreeRoot = null;
    let node = finishedWork;
    for (;;) {
      if (node.tag === HostComponent) {
        if (hostSubtreeRoot === null) {
          hostSubtreeRoot = node;
          if (isHidden) host.hideInstance(node.stateNode);
          else host.unhideInstance(node.stateNode, node.memoizedProps);
          domOp(isHidden ? 'hide' : 'unhide', { fiber: node, desc: `<${node.type}> display:${isHidden ? 'none' : '(restore)'}` });
        }
      } else if (node.tag === HostText) {
        if (hostSubtreeRoot === null) {
          if (isHidden) host.hideTextInstance(node.stateNode);
          else host.unhideTextInstance(node.stateNode, node.memoizedProps);
        }
      } else if (node.tag === OffscreenComponent && node.memoizedState !== null && node !== finishedWork) {
        /* nested hidden: skip */
      } else if (node.child !== null) {
        node.child.return = node;
        node = node.child;
        continue;
      }
      if (node === finishedWork) return;
      while (node.sibling === null) {
        if (node.return === null || node.return === finishedWork) return;
        if (hostSubtreeRoot === node) hostSubtreeRoot = null;
        node = node.return;
      }
      if (hostSubtreeRoot === node) hostSubtreeRoot = null;
      node.sibling.return = node.return;
      node = node.sibling;
    }
  }
  function commitReconciliationEffects(finishedWork) {
    const flags = finishedWork.flags;
    if (flags & Placement) {
      try {
        commitPlacement(finishedWork);
      } catch (error) {
        captureCommitPhaseError(finishedWork, error);
      }
      finishedWork.flags &= ~Placement;
    }
  }
  const isHostParent = (fiber) => fiber.tag === HostComponent || fiber.tag === HostRoot;
  function getHostParentFiber(fiber) {
    let parent = fiber.return;
    while (parent !== null) {
      if (isHostParent(parent)) return parent;
      parent = parent.return;
    }
    throw new Error('Expected to find a host parent. This error is likely caused by a bug in React. Please file an issue.');
  }
  function getHostSibling(fiber) {
    let node = fiber;
    siblings: for (;;) {
      while (node.sibling === null) {
        if (node.return === null || isHostParent(node.return)) return null;
        node = node.return;
      }
      node.sibling.return = node.return;
      node = node.sibling;
      while (node.tag !== HostComponent && node.tag !== HostText) {
        if (node.flags & Placement) continue siblings;
        if (node.child === null) continue siblings;
        node.child.return = node;
        node = node.child;
      }
      if (!(node.flags & Placement)) return node.stateNode;
    }
  }
  function commitPlacement(finishedWork) {
    const parentFiber = getHostParentFiber(finishedWork);
    const isContainer = parentFiber.tag === HostRoot;
    const parent = isContainer ? parentFiber.stateNode.containerInfo : parentFiber.stateNode;
    if (!isContainer && parentFiber.flags & ContentReset) {
      host.resetTextContent(parent);
      parentFiber.flags &= ~ContentReset;
    }
    const before = getHostSibling(finishedWork);
    const isMove = finishedWork.alternate !== null;
    const hostNodes = [];
    insertOrAppendPlacementNode(finishedWork, before, parent, isContainer, hostNodes);
    env.cost(0.03);
    const desc = `${hostNodes.map((n) => host.describe(n)).join(', ')} → ${isContainer ? 'container' : `<${parentFiber.type}>`}${before ? ` (before ${host.describe(before)})` : ' (append)'}`;
    domOp(isMove ? 'move' : 'insert', { fiber: finishedWork, desc });
    if (want(2))
      step(2, 'mutation', {
        title: `DOM ${isMove ? 'MOVE' : 'INSERT'}: ${label(finishedWork)}`,
        text: isMove
          ? bi(
              `\`commitPlacement\`: this fiber already existed but its position in the list changed (the Placement flag was set during reconcile). Its DOM node(s) were **moved** to the new place with \`insertBefore\`: ${desc}. It is the same node — state & DOM (like an input's value) are preserved.`,
              `\`commitPlacement\`: ye fiber pehle se exist karta tha lekin list mein uski position badli (Placement flag reconcile mein laga tha). Uske DOM node(s) ko \`insertBefore\` se nayi jagah **move** kiya: ${desc}. Node wahi hai — state & DOM (jaise input ki value) preserve.`
            )
          : bi(
              `\`commitPlacement\`: \`getHostSibling\` found "what to insert before", then ${before ? '`insertBefore`' : '`appendChild`'}: ${desc}. All DOM nodes inside the new subtree were already attached in completeWork — just one operation on the page.`,
              `\`commitPlacement\`: \`getHostSibling\` se "kiske pehle insert karna hai" dhoondha, phir ${before ? '`insertBefore`' : '`appendChild`'}: ${desc}. Naye subtree ke andar ke saare DOM nodes completeWork mein pehle hi jud chuke the — page pe ek hi operation.`
            ),
        kind: 'commit',
        fiber: finishedWork,
        line: finishedWork._line,
        phase: 'mutation',
      });
  }
  function insertOrAppendPlacementNode(node, before, parent, isContainer, out) {
    const tag = node.tag;
    if (tag === HostComponent || tag === HostText) {
      const stateNode = node.stateNode;
      if (before) isContainer ? host.insertInContainerBefore(parent, stateNode, before) : host.insertBefore(parent, stateNode, before);
      else isContainer ? host.appendChildToContainer(parent, stateNode) : host.appendChild(parent, stateNode);
      out.push(stateNode);
    } else {
      const child = node.child;
      if (child !== null) {
        insertOrAppendPlacementNode(child, before, parent, isContainer, out);
        let sibling = child.sibling;
        while (sibling !== null) {
          insertOrAppendPlacementNode(sibling, before, parent, isContainer, out);
          sibling = sibling.sibling;
        }
      }
    }
  }

  function commitDeletionEffects(root, returnFiber, deletedFiber) {
    let parent = returnFiber;
    findParent: while (parent !== null) {
      switch (parent.tag) {
        case HostComponent:
          hostParent = parent.stateNode;
          hostParentIsContainer = false;
          break findParent;
        case HostRoot:
          hostParent = parent.stateNode.containerInfo;
          hostParentIsContainer = true;
          break findParent;
      }
      parent = parent.return;
    }
    if (want(2))
      step(2, 'mutation', {
        title: bi(`DELETE: ${label(deletedFiber)} (and its subtree)`, `DELETE: ${label(deletedFiber)} (aur uska subtree)`),
        text: bi(
          `It was in the \`deletions\` list of parent ${label(returnFiber)}. \`commitDeletionEffects\`: all **useLayoutEffect cleanups** of the subtree run now (parent first), refs are detached, then only the **top-most** DOM node(s) are removed from the parent. Passive (\`useEffect\`) cleanups run later, in the passive phase.`,
          `Parent ${label(returnFiber)} ki \`deletions\` list mein tha. \`commitDeletionEffects\`: subtree ke saare **useLayoutEffect cleanups** abhi (parent pehle), refs detach, phir sirf **top-most** DOM node(s) parent se hatenge. Passive (\`useEffect\`) cleanups baad mein passive phase mein chalenge.`
        ),
        kind: 'commit',
        fiber: deletedFiber,
        line: deletedFiber._line,
        phase: 'mutation',
      });
    commitDeletionEffectsOnFiber(root, returnFiber, deletedFiber);
    hostParent = null;
    hostParentIsContainer = false;
    deletedFiber.return = null;
    if (deletedFiber.alternate) deletedFiber.alternate.return = null;
  }
  function recursivelyTraverseDeletionEffects(root, nearestMountedAncestor, parent) {
    let child = parent.child;
    while (child !== null) {
      commitDeletionEffectsOnFiber(root, nearestMountedAncestor, child);
      child = child.sibling;
    }
  }
  function commitDeletionEffectsOnFiber(root, nearestMountedAncestor, deletedFiber) {
    switch (deletedFiber.tag) {
      case HostComponent:
        safelyDetachRef(deletedFiber);
      // fallthrough
      case HostText: {
        const prevHostParent = hostParent;
        const prevHostParentIsContainer = hostParentIsContainer;
        hostParent = null;
        recursivelyTraverseDeletionEffects(root, nearestMountedAncestor, deletedFiber);
        hostParent = prevHostParent;
        hostParentIsContainer = prevHostParentIsContainer;
        if (hostParent !== null) {
          if (hostParentIsContainer) host.removeChildFromContainer(hostParent, deletedFiber.stateNode);
          else host.removeChild(hostParent, deletedFiber.stateNode);
          env.cost(0.02);
          domOp('remove', { fiber: deletedFiber, desc: host.describe(deletedFiber.stateNode) });
        }
        return;
      }
      case FunctionComponent:
      case MemoComponent:
      case SimpleMemoComponent: {
        const updateQueue = deletedFiber.updateQueue;
        if (updateQueue !== null && updateQueue.lastEffect) {
          const firstEffect = updateQueue.lastEffect.next;
          let effect = firstEffect;
          do {
            const { destroy, tag } = effect;
            if (destroy !== undefined && (tag & HookLayout) !== 0) {
              effect.destroy = undefined;
              runEffectFn(deletedFiber, effect, 'layout-cleanup', destroy, true);
            }
            effect = effect.next;
          } while (effect !== firstEffect);
        }
        recursivelyTraverseDeletionEffects(root, nearestMountedAncestor, deletedFiber);
        return;
      }
      default:
        recursivelyTraverseDeletionEffects(root, nearestMountedAncestor, deletedFiber);
    }
  }
  function safelyDetachRef(current) {
    const ref = current.ref;
    if (ref !== null) {
      if (typeof ref === 'function') ref(null);
      else ref.current = null;
    }
  }
  function safelyAttachRef(finishedWork) {
    const ref = finishedWork.ref;
    if (ref !== null) {
      const instance = host.getPublicInstance(finishedWork.stateNode);
      if (typeof ref === 'function') ref(instance);
      else ref.current = instance;
      if (want(2))
        step(2, 'ref', {
          title: `ref attach: ${label(finishedWork)}`,
          text: bi(
            `In the layout phase \`ref.current\` received the DOM node (${host.describe(finishedWork.stateNode)}). That's why you read refs in effects, not during render.`,
            `Layout phase mein \`ref.current\` ko DOM node mila (${host.describe(finishedWork.stateNode)}). Isliye refs render ke dauraan nahi, effects mein padho.`
          ),
          kind: 'commit',
          fiber: finishedWork,
          line: finishedWork._line,
          phase: 'layout',
        });
    }
  }

  /* ----- layout */
  function recursivelyTraverseLayoutEffects(root, parentFiber, lanes) {
    if (parentFiber.subtreeFlags & LayoutMask) {
      let child = parentFiber.child;
      while (child !== null) {
        commitLayoutEffectOnFiber(root, child.alternate, child, lanes);
        child = child.sibling;
      }
    }
  }
  function commitLayoutEffectOnFiber(root, current, finishedWork, lanes) {
    const flags = finishedWork.flags;
    switch (finishedWork.tag) {
      case FunctionComponent:
      case SimpleMemoComponent:
      case MemoComponent:
        recursivelyTraverseLayoutEffects(root, finishedWork, lanes);
        if (flags & Update) {
          try {
            commitHookEffectListMount(HookLayout | HookHasEffect, finishedWork, 'layout');
          } catch (error) {
            captureCommitPhaseError(finishedWork, error);
          }
        }
        break;
      case HostComponent:
        recursivelyTraverseLayoutEffects(root, finishedWork, lanes);
        if (current === null && flags & Update) host.commitMount?.(finishedWork.stateNode, finishedWork.type, finishedWork.memoizedProps);
        if (flags & Ref) safelyAttachRef(finishedWork);
        break;
      case OffscreenComponent:
        if (finishedWork.memoizedState === null) recursivelyTraverseLayoutEffects(root, finishedWork, lanes);
        break;
      default:
        recursivelyTraverseLayoutEffects(root, finishedWork, lanes);
    }
  }

  /* ----- effects */
  function effectLabel(kind) {
    return kind === 'layout' ? 'useLayoutEffect' : kind === 'layout-cleanup' ? 'useLayoutEffect cleanup' : kind === 'passive' ? 'useEffect' : 'useEffect cleanup';
  }
  function runEffectFn(fiber, effect, kind, fn, isDeletion) {
    const name = fname(fiber);
    const t0 = now();
    commitEffectsLog?.push({ id: fiber._pair, name, kind, line: effect._line, deletion: !!isDeletion });
    T.effectRun?.({ fiber, kind, line: effect._line, deletion: !!isDeletion, t: t0 });
    const isCleanup = kind.endsWith('cleanup');
    if (want(1))
      step(1, 'effect', {
        title: `${effectLabel(kind)} — <${name}>${isDeletion ? ' (unmount)' : ''}`,
        text: isCleanup
          ? isDeletion
            ? bi(
                `The component is **unmounting** → its effect's **cleanup** (the function the previous setup returned) runs.`,
                `Component **unmount** ho raha hai → uske effect ka **cleanup** (pichle setup ne jo function return kiya tha) chal raha hai.`
              )
            : bi(
                `The deps changed, so **before** the new setup runs, the old setup's **cleanup** runs (with the old render's values/closures).`,
                `Deps badle the, isliye naya setup chalne se **pehle** purane setup ka **cleanup** chalta hai (purane render ki values/closures ke saath).`
              )
          : kind === 'layout'
            ? bi(
                'The DOM is updated, but the browser has **not** painted yet. The `useLayoutEffect` setup runs now — measuring the DOM here is safe; a setState here causes a sync re-render before the paint.',
                'DOM update ho chuka, browser ne abhi paint **nahi** kiya. `useLayoutEffect` setup ab chalta hai — yahan DOM measure karna safe hai; yahan ka setState paint se pehle sync re-render karega.'
              )
            : bi(
                'The passive effect (`useEffect`) setup is running — the DOM is already committed. The returned function is saved in `effect.destroy` as the cleanup.',
                'Passive effect (`useEffect`) setup chal raha hai — DOM commit ho chuka hai. Return kiya hua function cleanup ke roop mein `effect.destroy` mein save hoga.'
              ),
        kind: 'effect',
        fiber,
        line: effect._line,
        phase: kind.startsWith('layout') ? (isCleanup ? 'mutation' : 'layout') : 'passive',
      });
    env.cost(0.02);
    return fn();
  }
  function commitHookEffectListUnmount(flags, finishedWork, kind) {
    const updateQueue = finishedWork.updateQueue;
    const lastEffect = updateQueue !== null ? updateQueue.lastEffect : null;
    if (lastEffect !== null) {
      const firstEffect = lastEffect.next;
      let effect = firstEffect;
      do {
        if ((effect.tag & flags) === flags) {
          const destroy = effect.destroy;
          effect.destroy = undefined;
          if (destroy !== undefined) {
            bump(finishedWork);
            runEffectFn(finishedWork, effect, kind, destroy, false);
          }
        }
        effect = effect.next;
      } while (effect !== firstEffect);
    }
  }
  function commitHookEffectListMount(flags, finishedWork, kind) {
    const updateQueue = finishedWork.updateQueue;
    const lastEffect = updateQueue !== null ? updateQueue.lastEffect : null;
    if (lastEffect !== null) {
      const firstEffect = lastEffect.next;
      let effect = firstEffect;
      do {
        if ((effect.tag & flags) === flags) {
          const destroy = runEffectFn(finishedWork, effect, kind, effect.create, false);
          if (destroy !== undefined && typeof destroy !== 'function') {
            const hookName = kind === 'layout' ? 'useLayoutEffect' : 'useEffect';
            let addendum;
            if (destroy === null) addendum = ' You returned null. If your effect does not require clean up, return undefined (or nothing).';
            else if (typeof destroy.then === 'function')
              addendum = `\n\nIt looks like you wrote ${hookName}(async () => ...) or returned a Promise. Instead, write the async function inside your effect and call it immediately:\n\n${hookName}(() => {\n  async function fetchData() {\n    // You can await here\n    const response = await MyAPI.getData(someId);\n    // ...\n  }\n  fetchData();\n}, [someId]); // Or [] if effect doesn't need props or state`;
            else addendum = ' You returned: ' + short(destroy);
            env.reactError(`Warning: ${hookName} must not return anything besides a function, which is used for clean-up.${addendum}`);
            effect.destroy = undefined;
          } else effect.destroy = destroy;
          bump(finishedWork);
        }
        effect = effect.next;
      } while (effect !== firstEffect);
    }
  }

  function captureCommitPhaseError(sourceFiber, error) {
    const root = findRoot(sourceFiber);
    if (want(1))
      step(1, 'error', {
        title: `Commit-phase error in ${label(sourceFiber)}`,
        text: bi(
          `\`${String(error?.message ?? error)}\`\nError in an effect/commit → there is no error boundary, so the root will **unmount** (SyncLane update).`,
          `\`${String(error?.message ?? error)}\`\nEffect/commit mein error → error boundary nahi hai, isliye root **unmount** hoga (SyncLane update).`
        ),
        kind: 'err',
        fiber: sourceFiber,
        line: env.line(),
      });
    if (!root) {
      env.onUncaughtError?.(error, { componentName: fname(sourceFiber) });
      return;
    }
    root._rootError = { error, componentName: fname(sourceFiber), stack: componentStack(sourceFiber) };
    const rootFiber = root.current;
    const update = { lane: SyncLane, payload: { element: null }, next: null };
    const q = rootFiber.updateQueue.shared;
    if (q.pending === null) update.next = update;
    else {
      update.next = q.pending.next;
      q.pending.next = update;
    }
    q.pending = update;
    rootFiber.flags |= 0;
    root._forceCallback = true;
    markUpdateLaneFromFiberToRoot(rootFiber, SyncLane);
    markRootUpdated(root, SyncLane, now());
    ensureRootIsScheduled(root, now());
  }
  function findRoot(fiber) {
    let node = fiber;
    while (node && node.return) node = node.return;
    if (node && node.tag === HostRoot) return node.stateNode;
    return rootsList[0] || null;
  }

  /* ----- passive */
  function flushPassiveEffects() {
    if (rootWithPendingPassiveEffects !== null) {
      const renderPriority = lanesToEventPriority(pendingPassiveEffectsLanes);
      const priority = lowerEventPriority(DefaultEventPriority, renderPriority);
      const prevTransition = currentTransition;
      const previousPriority = getCurrentUpdatePriority();
      try {
        currentTransition = null;
        setCurrentUpdatePriority(priority);
        return flushPassiveEffectsImpl();
      } finally {
        setCurrentUpdatePriority(previousPriority);
        currentTransition = prevTransition;
      }
    }
    return false;
  }
  function flushPassiveEffectsImpl() {
    if (rootWithPendingPassiveEffects === null) return false;
    const root = rootWithPendingPassiveEffects;
    rootWithPendingPassiveEffects = null;
    pendingPassiveEffectsLanes = NoLanes;
    if ((executionContext & (RenderContext | CommitContext)) !== NoContext) throw new Error('Cannot flush passive effects while already rendering.');
    isFlushingPassiveEffects = true;
    didScheduleUpdateDuringPassiveEffects = false;
    const prevExecutionContext = executionContext;
    executionContext |= CommitContext;
    if (want(1))
      step(1, 'passive-start', {
        title: 'flushPassiveEffects — useEffect time',
        text: bi(
          'Now all pending **passive effects**: first **all cleanups** (unmounted components + effects whose deps changed, child first), **then all setups** (child first, then parent). This guarantees no new effect runs before an old cleanup.',
          'Ab saare pending **passive effects**: pehle **saare cleanups** (unmount hue components + deps-changed effects, child pehle), **phir saare setups** (child pehle, phir parent). Isse guarantee hai ki koi naya effect purane cleanup se pehle nahi chalega.'
        ),
        kind: 'effect',
        phase: 'passive',
      });
    T.passiveStart?.();
    commitPassiveUnmountEffects(root.current);
    commitPassiveMountEffects(root, root.current);
    T.passiveEnd?.();
    executionContext = prevExecutionContext;
    flushSyncCallbacks();
    if (didScheduleUpdateDuringPassiveEffects) {
      if (root === rootWithPassiveNestedUpdates) nestedPassiveUpdateCount++;
      else {
        nestedPassiveUpdateCount = 0;
        rootWithPassiveNestedUpdates = root;
      }
    } else nestedPassiveUpdateCount = 0;
    isFlushingPassiveEffects = false;
    didScheduleUpdateDuringPassiveEffects = false;
    return true;
  }
  function commitPassiveUnmountEffects(finishedWork) {
    commitPassiveUnmountOnFiber(finishedWork);
  }
  function recursivelyTraversePassiveUnmountEffects(parentFiber) {
    const deletions = parentFiber.deletions;
    if ((parentFiber.flags & ChildDeletion) !== NoFlags && deletions !== null) {
      for (const childToDelete of deletions) commitPassiveUnmountEffectsInsideOfDeletedTree(childToDelete, parentFiber);
      parentFiber.deletions = null;
    }
    if (parentFiber.subtreeFlags & PassiveMask) {
      let child = parentFiber.child;
      while (child !== null) {
        commitPassiveUnmountOnFiber(child);
        child = child.sibling;
      }
    }
  }
  function commitPassiveUnmountOnFiber(finishedWork) {
    switch (finishedWork.tag) {
      case FunctionComponent:
      case SimpleMemoComponent:
      case MemoComponent:
        recursivelyTraversePassiveUnmountEffects(finishedWork);
        if (finishedWork.flags & Passive) safely(() => commitHookEffectListUnmount(HookPassive | HookHasEffect, finishedWork, 'passive-cleanup'), finishedWork);
        break;
      case OffscreenComponent:
        recursivelyTraversePassiveUnmountEffects(finishedWork);
        break;
      default:
        recursivelyTraversePassiveUnmountEffects(finishedWork);
    }
  }
  function commitPassiveUnmountEffectsInsideOfDeletedTree(deletedSubtreeRoot) {
    // pre-order: parent's cleanup before children's
    const visit = (fiber) => {
      if (fiber.tag === FunctionComponent || fiber.tag === SimpleMemoComponent || fiber.tag === MemoComponent) {
        const updateQueue = fiber.updateQueue;
        if (updateQueue !== null && updateQueue.lastEffect) {
          const firstEffect = updateQueue.lastEffect.next;
          let effect = firstEffect;
          do {
            if ((effect.tag & HookPassive) !== 0 && effect.destroy !== undefined) {
              const destroy = effect.destroy;
              effect.destroy = undefined;
              safely(() => runEffectFn(fiber, effect, 'passive-cleanup', destroy, true), fiber);
            }
            effect = effect.next;
          } while (effect !== firstEffect);
        }
      }
      let child = fiber.child;
      while (child !== null) {
        visit(child);
        child = child.sibling;
      }
    };
    visit(deletedSubtreeRoot);
  }
  function recursivelyTraversePassiveMountEffects(root, parentFiber) {
    if (parentFiber.subtreeFlags & PassiveMask) {
      let child = parentFiber.child;
      while (child !== null) {
        commitPassiveMountOnFiber(root, child);
        child = child.sibling;
      }
    }
  }
  function commitPassiveMountEffects(root, finishedWork) {
    commitPassiveMountOnFiber(root, finishedWork);
  }
  function commitPassiveMountOnFiber(root, finishedWork) {
    switch (finishedWork.tag) {
      case FunctionComponent:
      case SimpleMemoComponent:
      case MemoComponent:
        recursivelyTraversePassiveMountEffects(root, finishedWork);
        if (finishedWork.flags & Passive) safely(() => commitHookEffectListMount(HookPassive | HookHasEffect, finishedWork, 'passive'), finishedWork);
        break;
      case OffscreenComponent:
        if (finishedWork.memoizedState === null) recursivelyTraversePassiveMountEffects(root, finishedWork);
        break;
      default:
        recursivelyTraversePassiveMountEffects(root, finishedWork);
    }
  }
  function safely(fn, fiber) {
    try {
      fn();
    } catch (error) {
      captureCommitPhaseError(fiber, error);
    }
  }

  /* ============================================================= public API (ReactFiberReconciler / ReactDOMRoot) */
  const rootsList = [];
  function createContainer(containerInfo) {
    const root = createFiberRoot(containerInfo);
    rootsList.push(root);
    return root;
  }
  function updateContainer(element, root) {
    const current = root.current;
    const lane = requestUpdateLane(current);
    const update = { lane, payload: { element }, next: null };
    const q = current.updateQueue.shared;
    if (isInterleavedUpdate()) {
      concurrentEntries.push({ fiber: current, lane });
      if (q.interleaved === null) {
        update.next = update;
        pushConcurrentUpdateQueue(q);
      } else {
        update.next = q.interleaved.next;
        q.interleaved.next = update;
      }
      q.interleaved = update;
      q._fiber = current;
    } else {
      if (q.pending === null) update.next = update;
      else {
        update.next = q.pending.next;
        q.pending.next = update;
      }
      q.pending = update;
    }
    if (want(1))
      step(1, 'dispatch', {
        title: `root.render(${element ? `<${fnName(element.type)} />` : 'null'}) → HostRoot update (${laneName(lane)})`,
        text: both((l) =>
          l === 'hi'
            ? `\`updateContainer\`: HostRoot fiber ki update queue mein \`{ element }\` wala update daala. Lane: ${pick(laneReason(lane), l)}. Ab \`scheduleUpdateOnFiber\` → \`ensureRootIsScheduled\`.`
            : `\`updateContainer\`: put an update with \`{ element }\` into the HostRoot fiber's update queue. Lane: ${pick(laneReason(lane), l)}. Next: \`scheduleUpdateOnFiber\` → \`ensureRootIsScheduled\`.`
        ),
        kind: 'react',
        line: env.line(),
        fiber: current,
      });
    const r = markUpdateLaneFromFiberToRoot(current, lane);
    scheduleUpdateOnFiber(r, current, lane, now());
    return lane;
  }

  function batchedUpdates(fn, a) {
    const prevExecutionContext = executionContext;
    executionContext |= BatchedContext;
    try {
      return fn(a);
    } finally {
      executionContext = prevExecutionContext;
    }
  }
  function runWithPriority(priority, fn) {
    const previousPriority = getCurrentUpdatePriority();
    const prevTransition = currentTransition;
    try {
      currentTransition = null;
      setCurrentUpdatePriority(priority);
      return fn();
    } finally {
      setCurrentUpdatePriority(previousPriority);
      currentTransition = prevTransition;
    }
  }
  function flushSync(fn) {
    const prevExecutionContext = executionContext;
    executionContext |= BatchedContext;
    const prevTransition = currentTransition;
    const previousPriority = getCurrentUpdatePriority();
    if (want(1))
      step(1, 'flushSync', {
        title: 'flushSync(callback)',
        text: bi(
          'Updates inside the callback go to **DiscreteEventPriority (SyncLane)**, and render + commit happen **synchronously** before the function returns (no waiting for a microtask).',
          'Callback ke updates **DiscreteEventPriority (SyncLane)** pe jaayenge aur function return hone se pehle hi render + commit **synchronously** ho jayega (microtask ka wait nahi).'
        ),
        kind: 'react',
        line: env.line(),
      });
    try {
      currentTransition = null;
      setCurrentUpdatePriority(DiscreteEventPriority);
      if (fn) return fn();
    } finally {
      setCurrentUpdatePriority(previousPriority);
      currentTransition = prevTransition;
      executionContext = prevExecutionContext;
      if ((executionContext & (RenderContext | CommitContext)) === NoContext) flushSyncCallbacks();
    }
  }

  return {
    createContainer,
    updateContainer,
    batchedUpdates,
    runWithPriority,
    flushSync,
    flushSyncCallbacks,
    flushPassiveEffects,
    startTransition,
    hooks,
    readContext,
    getCurrentFiber: () => currentlyRenderingFiber,
    getCurrentUpdatePriority,
    setCurrentUpdatePriority,
    /** live internals for the tracer / inspector (read-only use!) */
    inspect() {
      return {
        roots: rootsList,
        workInProgressRoot,
        workInProgress,
        renderLanes: workInProgressRootRenderLanes,
        executionContext,
        exitStatus: workInProgressRootExitStatus,
        currentlyRenderingFiber,
        pendingPassive: rootWithPendingPassiveEffects !== null,
        pendingPassiveLanes: pendingPassiveEffectsLanes,
        syncQueueLength: syncQueue ? syncQueue.length : 0,
        commitCount,
        renderAttempt,
        isRendering: (executionContext & RenderContext) !== 0,
        isCommitting: (executionContext & CommitContext) !== 0,
        transitionActive: currentTransition !== null,
        concurrentQueues: concurrentQueues ? concurrentQueues.length : 0,
      };
    },
  };
}

/* ======================================================================= value previews (used by traces) */
export function short(v, depth = 0) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  const t = typeof v;
  if (t === 'string') return JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…' : v);
  if (t === 'number' || t === 'boolean' || t === 'bigint') return String(v);
  if (t === 'symbol') return v.toString();
  if (t === 'function') return `ƒ ${v.name || 'anonymous'}`;
  if (v && v.$$typeof === REACT_ELEMENT_TYPE) return `<${typeof v.type === 'string' ? v.type : fnName(v.type?.type ?? v.type)} />`;
  if (depth > 1) return Array.isArray(v) ? '[…]' : '{…}';
  if (Array.isArray(v)) return `[${v.slice(0, 6).map((x) => short(x, depth + 1)).join(', ')}${v.length > 6 ? ', …' : ''}]`;
  if (typeof v.then === 'function') return 'Promise';
  const keys = Object.keys(v);
  return `{${keys.slice(0, 4).map((k) => `${k}: ${short(v[k], depth + 1)}`).join(', ')}${keys.length > 4 ? ', …' : ''}}`;
}
/** source of a user function with the lab's instrumentation (__L / __G) stripped */
export function cleanFnSource(fn) {
  return String(fn)
    .replace(/=>\s*\(__L\(\d+\), ([\s\S]*)\)$/, '=> $1')
    .replace(/__L\(\d+\);\s?/g, '')
    .replace(/\{__G\(\);/g, '{')
    .replace(/__G\(\);/g, '');
}
export function actionText(a) {
  if (typeof a === 'function') {
    const src = cleanFnSource(a).replace(/\s+/g, ' ');
    return src.length > 40 ? src.slice(0, 40) + '…' : src;
  }
  return short(a);
}
function sameJSON(a, b) {
  try {
    return typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}
function sameShape(a, b) {
  if (typeof a === 'function' && typeof b === 'function') return String(a) === String(b);
  return sameJSON(a, b);
}
