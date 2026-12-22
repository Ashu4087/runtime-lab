// mini Scheduler — port of the `scheduler` package (React 19 flavour) on top of the virtual browser.
// Min-heap task queue sorted by expirationTime, MessageChannel-style host callbacks, 5ms time slices,
// requestPaint() → yield so the browser can paint.
import { PRIORITY_TIMEOUT, PRIORITY_NAMES, NormalPriority } from './constants.js';

/* ------------------------------------------------------------------ SchedulerMinHeap */
function compare(a, b) {
  const diff = a.sortIndex - b.sortIndex;
  return diff !== 0 ? diff : a.id - b.id;
}
function push(heap, node) {
  const index = heap.length;
  heap.push(node);
  siftUp(heap, node, index);
}
function peek(heap) {
  return heap.length === 0 ? null : heap[0];
}
function pop(heap) {
  if (heap.length === 0) return null;
  const first = heap[0];
  const last = heap.pop();
  if (last !== first) {
    heap[0] = last;
    siftDown(heap, last, 0);
  }
  return first;
}
function siftUp(heap, node, i) {
  let index = i;
  while (index > 0) {
    const parentIndex = (index - 1) >>> 1;
    const parent = heap[parentIndex];
    if (compare(parent, node) > 0) {
      heap[parentIndex] = node;
      heap[index] = parent;
      index = parentIndex;
    } else return;
  }
}
function siftDown(heap, node, i) {
  let index = i;
  const length = heap.length;
  const halfLength = length >>> 1;
  while (index < halfLength) {
    const leftIndex = (index + 1) * 2 - 1;
    const left = heap[leftIndex];
    const rightIndex = leftIndex + 1;
    const right = heap[rightIndex];
    if (compare(left, node) < 0) {
      if (rightIndex < length && compare(right, left) < 0) {
        heap[index] = right;
        heap[rightIndex] = node;
        index = rightIndex;
      } else {
        heap[index] = left;
        heap[leftIndex] = node;
        index = leftIndex;
      }
    } else if (rightIndex < length && compare(right, node) < 0) {
      heap[index] = right;
      heap[rightIndex] = node;
      index = rightIndex;
    } else return;
  }
}

/**
 * @param vm   virtual browser ({ now, postMessage(fn, label) })
 * @param hooks { onRunTask(task), onTaskDone(task, result) } — instrumentation
 */
export function createScheduler(vm, hooks = {}) {
  const taskQueue = [];
  let taskIdCounter = 1;
  let currentTask = null;
  let currentPriorityLevel = NormalPriority;
  let isPerformingWork = false;
  let isHostCallbackScheduled = false;
  let isMessageLoopRunning = false;
  let startTime = -1;
  let needsPaint = false;
  const frameInterval = 5; // frameYieldMs
  const allTasks = []; // instrumentation: every task ever scheduled (for the queue panel)

  function scheduleCallback(priorityLevel, callback, label = 'task') {
    const currentTime = vm.now;
    const timeout = PRIORITY_TIMEOUT[priorityLevel] ?? 5000;
    const expirationTime = currentTime + timeout;
    const newTask = { id: taskIdCounter++, callback, priorityLevel, startTime: currentTime, expirationTime, sortIndex: expirationTime, label, runs: 0, status: 'queued' };
    push(taskQueue, newTask);
    allTasks.push(newTask);
    hooks.onSchedule?.(newTask);
    if (!isHostCallbackScheduled && !isPerformingWork) {
      isHostCallbackScheduled = true;
      requestHostCallback();
    }
    return newTask;
  }
  function cancelCallback(task) {
    task.callback = null;
    task.status = 'cancelled';
    hooks.onCancel?.(task);
  }
  function requestHostCallback() {
    if (!isMessageLoopRunning) {
      isMessageLoopRunning = true;
      schedulePerformWorkUntilDeadline();
    }
  }
  function schedulePerformWorkUntilDeadline() {
    vm.postMessage(performWorkUntilDeadline, 'Scheduler: performWorkUntilDeadline (MessageChannel)');
  }
  function performWorkUntilDeadline() {
    if (isMessageLoopRunning) {
      const currentTime = vm.now;
      startTime = currentTime;
      needsPaint = false;
      let hasMoreWork = true;
      try {
        hasMoreWork = flushWork(currentTime);
      } finally {
        if (hasMoreWork) schedulePerformWorkUntilDeadline();
        else isMessageLoopRunning = false;
      }
    }
  }
  function flushWork(initialTime) {
    isHostCallbackScheduled = false;
    isPerformingWork = true;
    const previousPriorityLevel = currentPriorityLevel;
    try {
      return workLoop(initialTime);
    } finally {
      currentTask = null;
      currentPriorityLevel = previousPriorityLevel;
      isPerformingWork = false;
    }
  }
  function workLoop(initialTime) {
    let currentTime = initialTime;
    currentTask = peek(taskQueue);
    while (currentTask !== null) {
      if (currentTask.expirationTime > currentTime && shouldYieldToHost()) break;
      const callback = currentTask.callback;
      if (typeof callback === 'function') {
        currentTask.callback = null;
        currentPriorityLevel = currentTask.priorityLevel;
        const didUserCallbackTimeout = currentTask.expirationTime <= currentTime;
        currentTask.status = 'running';
        currentTask.runs++;
        hooks.onRunTask?.(currentTask, didUserCallbackTimeout);
        let continuationCallback;
        try {
          continuationCallback = callback(didUserCallbackTimeout);
        } catch (err) {
          if (currentTask === peek(taskQueue)) pop(taskQueue);
          currentTask.status = 'error';
          throw err;
        }
        currentTime = vm.now;
        if (typeof continuationCallback === 'function') {
          currentTask.callback = continuationCallback;
          currentTask.status = 'yielded';
          hooks.onTaskDone?.(currentTask, 'continuation');
          return true;
        }
        currentTask.status = 'done';
        hooks.onTaskDone?.(currentTask, 'done');
        if (currentTask === peek(taskQueue)) pop(taskQueue);
      } else {
        pop(taskQueue);
      }
      currentTask = peek(taskQueue);
    }
    return currentTask !== null;
  }
  function shouldYieldToHost() {
    if (needsPaint) return true;
    return vm.now - startTime >= frameInterval;
  }
  function requestPaint() {
    needsPaint = true;
    vm.requestPaint?.();
  }

  return {
    scheduleCallback,
    cancelCallback,
    shouldYield: shouldYieldToHost,
    requestPaint,
    now: () => vm.now,
    getCurrentPriorityLevel: () => currentPriorityLevel,
    inspect() {
      const queue = taskQueue
        .filter((t) => t.callback !== null || t === currentTask)
        .slice()
        .sort(compare)
        .map((t) => ({ id: t.id, label: t.label, priority: PRIORITY_NAMES[t.priorityLevel], priorityLevel: t.priorityLevel, expirationTime: t.expirationTime, startTime: t.startTime, status: t === currentTask ? 'running' : t.status, runs: t.runs }));
      return { queue, running: currentTask ? currentTask.id : null, sliceStart: startTime, needsPaint, frameInterval, messageLoopRunning: isMessageLoopRunning };
    },
    allTasks,
  };
}
