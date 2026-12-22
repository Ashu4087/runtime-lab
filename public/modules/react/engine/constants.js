// mini-React constants — values copied from React 18.2 source (packages/react-reconciler, packages/shared)
// so that what you see in the visualizer transfers 1:1 to the real code.

/* ------------------------------------------------------------------ element symbols */
export const REACT_ELEMENT_TYPE = Symbol.for('react.element');
export const REACT_FRAGMENT_TYPE = Symbol.for('react.fragment');
export const REACT_PROVIDER_TYPE = Symbol.for('react.provider');
export const REACT_CONTEXT_TYPE = Symbol.for('react.context');
export const REACT_CONSUMER_TYPE = Symbol.for('react.consumer');
export const REACT_MEMO_TYPE = Symbol.for('react.memo');
export const REACT_LAZY_TYPE = Symbol.for('react.lazy');
export const REACT_SUSPENSE_TYPE = Symbol.for('react.suspense');
export const REACT_STRICT_MODE_TYPE = Symbol.for('react.strict_mode');
export const REACT_OFFSCREEN_TYPE = Symbol.for('react.offscreen');

/* ------------------------------------------------------------------ work tags (ReactWorkTags.js) */
export const FunctionComponent = 0;
export const ClassComponent = 1;
export const HostRoot = 3;
export const HostComponent = 5;
export const HostText = 6;
export const Fragment = 7;
export const Mode = 8;
export const ContextConsumer = 9;
export const ContextProvider = 10;
export const SuspenseComponent = 13;
export const MemoComponent = 14;
export const SimpleMemoComponent = 15;
export const LazyComponent = 16;
export const OffscreenComponent = 22;

export const TAG_NAMES = {
  0: 'FunctionComponent',
  1: 'ClassComponent',
  3: 'HostRoot',
  5: 'HostComponent',
  6: 'HostText',
  7: 'Fragment',
  8: 'Mode',
  9: 'ContextConsumer',
  10: 'ContextProvider',
  13: 'SuspenseComponent',
  14: 'MemoComponent',
  15: 'SimpleMemoComponent',
  16: 'LazyComponent',
  22: 'OffscreenComponent',
};

/* ------------------------------------------------------------------ fiber flags (ReactFiberFlags.js) */
export const NoFlags = 0;
export const PerformedWork = 0b1;
export const Placement = 0b10;
export const Update = 0b100;
export const ChildDeletion = 0b10000;
export const ContentReset = 0b100000;
export const Callback = 0b1000000;
export const DidCapture = 0b10000000;
export const Ref = 0b1000000000;
export const Snapshot = 0b10000000000;
export const Passive = 0b100000000000;
export const Visibility = 0b10000000000000;
export const Incomplete = 0b1000000000000000;
export const ShouldCapture = 0b10000000000000000;
export const RefStatic = 0b1000000000000000000000;
export const LayoutStatic = 0b10000000000000000000000;
export const PassiveStatic = 0b100000000000000000000000;
export const StaticMask = LayoutStatic | PassiveStatic | RefStatic;
export const MutationMask = Placement | Update | ChildDeletion | ContentReset | Ref | Visibility;
export const LayoutMask = Update | Callback | Ref | Visibility;
export const PassiveMask = Passive | Visibility | ChildDeletion;
export const BeforeMutationMask = Update | Snapshot;

export const FLAG_NAMES = [
  [Placement, 'Placement'],
  [Update, 'Update'],
  [ChildDeletion, 'ChildDeletion'],
  [ContentReset, 'ContentReset'],
  [Callback, 'Callback'],
  [DidCapture, 'DidCapture'],
  [Ref, 'Ref'],
  [Snapshot, 'Snapshot'],
  [Passive, 'Passive'],
  [Visibility, 'Visibility'],
  [Incomplete, 'Incomplete'],
  [ShouldCapture, 'ShouldCapture'],
  [PerformedWork, 'PerformedWork'],
];
export function flagNames(flags, { withStatic = false, withPerformed = false } = {}) {
  const out = [];
  for (const [bit, name] of FLAG_NAMES) {
    if (bit === PerformedWork && !withPerformed) continue;
    if (flags & bit) out.push(name);
  }
  if (withStatic) {
    if (flags & PassiveStatic) out.push('PassiveStatic');
    if (flags & LayoutStatic) out.push('LayoutStatic');
    if (flags & RefStatic) out.push('RefStatic');
  }
  return out;
}

/* ------------------------------------------------------------------ hook effect tags (ReactHookEffectTags.js) */
export const HookNoFlags = 0b0000;
export const HookHasEffect = 0b0001;
export const HookInsertion = 0b0010;
export const HookLayout = 0b0100;
export const HookPassive = 0b1000;

/* ------------------------------------------------------------------ lanes (ReactFiberLane.js, React 18.2 bit values) */
export const TotalLanes = 31;
export const NoLanes = 0;
export const NoLane = 0;
export const SyncLane = 0b0000000000000000000000000000001;
export const InputContinuousHydrationLane = 0b0000000000000000000000000000010;
export const InputContinuousLane = 0b0000000000000000000000000000100;
export const DefaultHydrationLane = 0b0000000000000000000000000001000;
export const DefaultLane = 0b0000000000000000000000000010000;
export const TransitionHydrationLane = 0b0000000000000000000000000100000;
export const TransitionLanes = 0b0000000001111111111111111000000;
export const TransitionLane1 = 0b0000000000000000000000001000000;
export const RetryLanes = 0b0000111110000000000000000000000;
export const RetryLane1 = 0b0000000010000000000000000000000;
export const SelectiveHydrationLane = 0b0001000000000000000000000000000;
export const NonIdleLanes = 0b0001111111111111111111111111111;
export const IdleHydrationLane = 0b0010000000000000000000000000000;
export const IdleLane = 0b0100000000000000000000000000000;
export const OffscreenLane = 0b1000000000000000000000000000000;
export const NoTimestamp = -1;

export function laneName(lane) {
  if (lane === NoLane) return 'NoLane';
  if (lane === SyncLane) return 'SyncLane';
  if (lane === InputContinuousLane) return 'InputContinuousLane';
  if (lane === InputContinuousHydrationLane) return 'InputContinuousHydrationLane';
  if (lane === DefaultLane) return 'DefaultLane';
  if (lane === DefaultHydrationLane) return 'DefaultHydrationLane';
  if (lane === TransitionHydrationLane) return 'TransitionHydrationLane';
  if (lane & TransitionLanes) return `TransitionLane${Math.log2(lane) - 5}`;
  if (lane & RetryLanes) return `RetryLane${Math.log2(lane) - 21}`;
  if (lane === SelectiveHydrationLane) return 'SelectiveHydrationLane';
  if (lane === IdleHydrationLane) return 'IdleHydrationLane';
  if (lane === IdleLane) return 'IdleLane';
  if (lane === OffscreenLane) return 'OffscreenLane';
  return `0b${lane.toString(2)}`;
}
export function laneShort(lane) {
  return laneName(lane).replace('Lane', '').replace('Transition', 'Trans');
}
/** list of individual lane names inside a lanes bitmask */
export function lanesToNames(lanes) {
  const out = [];
  for (let i = 0; i < TotalLanes; i++) {
    const bit = 1 << i;
    if (lanes & bit) out.push(laneName(bit));
  }
  return out;
}
export function laneKind(lane) {
  if (lane & SyncLane) return 'sync';
  if (lane & (InputContinuousLane | InputContinuousHydrationLane)) return 'continuous';
  if (lane & (DefaultLane | DefaultHydrationLane)) return 'default';
  if (lane & TransitionLanes) return 'transition';
  if (lane & RetryLanes) return 'retry';
  if (lane & (IdleLane | IdleHydrationLane)) return 'idle';
  if (lane & OffscreenLane) return 'offscreen';
  return 'none';
}

/* ------------------------------------------------------------------ event priorities (ReactEventPriorities.js) */
export const DiscreteEventPriority = SyncLane;
export const ContinuousEventPriority = InputContinuousLane;
export const DefaultEventPriority = DefaultLane;
export const IdleEventPriority = IdleLane;

/* ------------------------------------------------------------------ scheduler priorities (SchedulerPriorities.js) */
export const NoPriority = 0;
export const ImmediatePriority = 1;
export const UserBlockingPriority = 2;
export const NormalPriority = 3;
export const LowPriority = 4;
export const IdlePriority = 5;
export const PRIORITY_NAMES = { 1: 'ImmediatePriority', 2: 'UserBlockingPriority', 3: 'NormalPriority', 4: 'LowPriority', 5: 'IdlePriority' };
export const PRIORITY_TIMEOUT = { 1: -1, 2: 250, 3: 5000, 4: 10000, 5: 1073741823 };

/* ------------------------------------------------------------------ execution context (ReactFiberWorkLoop.js) */
export const NoContext = 0b000;
export const BatchedContext = 0b001;
export const RenderContext = 0b010;
export const CommitContext = 0b100;

/* ------------------------------------------------------------------ root exit status */
export const RootInProgress = 0;
export const RootFatalErrored = 1;
export const RootErrored = 2;
export const RootSuspended = 3;
export const RootSuspendedWithDelay = 4;
export const RootCompleted = 5;
export const RootDidNotComplete = 6;
export const EXIT_NAMES = ['RootInProgress', 'RootFatalErrored', 'RootErrored', 'RootSuspended', 'RootSuspendedWithDelay', 'RootCompleted', 'RootDidNotComplete'];

export const NESTED_UPDATE_LIMIT = 50;
export const NESTED_PASSIVE_UPDATE_LIMIT = 50;
export const RE_RENDER_LIMIT = 25;
