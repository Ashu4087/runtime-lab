// Thread-pool model: from measured submit / completion times (main thread view) INFER what happened on the
// libuv worker threads. libuv's pool is a single FIFO work queue served by UV_THREADPOOL_SIZE threads; a thread
// that finishes a job immediately takes the next queued job. JS can only observe:
//   submit time  (when the request was queued — e.g. crypto.pbkdf2() call / internal next step)
//   done time    (when the completion callback ran on the main thread, in the poll phase)
// So per job we infer: start = max(submit, time the earliest thread became free), thread = that thread.
// Pure module (no DOM) — shared by the page and tests.

/**
 * Expand recorded pool requests into individual pool JOBS.
 * reqs: [{type, task, t0, done:[...]}] — most requests complete once; ZLIB completes once per chunk,
 * and each next chunk is queued right after the previous chunk's callback.
 */
export function expandJobs(reqs) {
  const jobs = [];
  for (const r of reqs || []) {
    const done = (r.done || []).filter((d) => d != null);
    if (!done.length) continue;
    let submit = r.t0;
    done.forEach((d, k) => {
      jobs.push({ task: r.task, type: r.type, submit, done: Math.max(d, submit), part: k, parts: done.length });
      submit = d;
    });
  }
  return jobs.sort((a, b) => a.submit - b.submit || a.done - b.done);
}

/** FIFO simulation over P threads. Mutates + returns jobs with {start, end, thread}. */
export function assignThreads(jobs, P) {
  const free = new Array(Math.max(1, P)).fill(-Infinity);
  for (const j of jobs) {
    let best = 0;
    for (let k = 1; k < free.length; k++) if (free[k] < free[best]) best = k;
    j.start = Math.min(j.done, Math.max(j.submit, free[best]));
    j.end = j.done;
    j.thread = best;
    j.waited = j.start - j.submit;
    free[best] = j.done;
  }
  return jobs;
}

/** Per task: queue wait / run segments built from its jobs. */
export function taskSegments(task, jobs) {
  const mine = jobs.filter((j) => j.task === task.i).sort((a, b) => a.start - b.start);
  const segs = [];
  let cursor = task.submit;
  for (const j of mine) {
    if (j.start - cursor > 0.05) segs.push({ x0: cursor, x1: j.start, style: 'wait', kind: 'thread', job: j });
    segs.push({ x0: j.start, x1: j.end, style: 'solid', kind: 'thread', job: j });
    cursor = j.end;
  }
  if (!mine.length) segs.push({ x0: task.submit, x1: task.done, style: 'solid', kind: 'thread' });
  return segs;
}

/**
 * Count "waves" of completions: a new wave starts when the gap to the previous completion is larger than
 * 40% of the typical job run time (tasks on the same wave finish close together; the next wave needs a
 * whole extra run time).
 */
export function countWaves(doneTimes, typicalRun) {
  const d = [...doneTimes].sort((a, b) => a - b);
  if (d.length < 2) return d.length;
  const thr = Math.max(3, 0.4 * (typicalRun || (d[d.length - 1] - d[0]) / d.length));
  let waves = 1;
  for (let i = 1; i < d.length; i++) if (d[i] - d[i - 1] > thr) waves++;
  return waves;
}

/** Snapshot of the pool at time t (for the Player). */
export function poolAt(jobs, P, t) {
  const threads = Array.from({ length: P }, () => null);
  const queued = [];
  const doneTasks = new Set();
  for (const j of jobs) {
    if (j.submit <= t && j.start > t) queued.push(j);
    else if (j.start <= t && j.end > t) threads[j.thread] = j;
  }
  return { threads, queued, doneTasks };
}
