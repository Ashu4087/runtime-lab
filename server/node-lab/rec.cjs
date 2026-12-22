'use strict';
// Runtime Lab — tiny trace recorder used INSIDE the child process (tracer + experiment harnesses).
//
// Design goal: never disturb the event loop we are observing.
//   - no IPC channel, no extra pipes/streams, no timers: events are buffered in memory and written
//     synchronously (fs.writeSync) to a trace file whose path comes from RTLAB_TRACE,
//   - flushes happen on: buffer full, explicit flush() (tracer calls it after top-level callbacks
//     and on console output), process 'exit', uncaught exceptions,
//   - one JSON object per line (NDJSON) so a truncated last line (hard kill) is harmless.
const fs = require('fs');

const TRACE = process.env.RTLAB_TRACE || '';
const MAX_EVENTS = Math.max(100, Number(process.env.RTLAB_MAX_EVENTS) || 20000);
const STOP_ON_CAP = process.env.RTLAB_STOP_ON_CAP !== '0';
const T0 = process.hrtime.bigint();

let fd = -1;
if (TRACE) {
  try {
    fd = fs.openSync(TRACE, 'a');
  } catch {
    fd = -1;
  }
}

let buf = [];
let count = 0;
let capped = false;
let closed = false;

/** Milliseconds (float, µs precision) since the recorder was loaded. */
function now() {
  return Number(process.hrtime.bigint() - T0) / 1e6;
}

function flush() {
  if (!buf.length || fd < 0) {
    buf = [];
    return;
  }
  let s = '';
  for (const ev of buf) {
    try {
      s += JSON.stringify(ev) + '\n';
    } catch {
      s += '{"e":"bad"}\n';
    }
  }
  buf = [];
  try {
    fs.writeSync(fd, s);
  } catch {
    /* disk full / closed — nothing sensible to do */
  }
}

let onCap = null;
/** Record one event (plain JSON-able object). Returns false once the cap is hit. */
function emit(ev) {
  if (capped || closed) return false;
  if (++count > MAX_EVENTS) {
    capped = true;
    buf.push({ e: 'cap', max: MAX_EVENTS, t: now() });
    flush();
    if (onCap) {
      try {
        onCap();
      } catch {}
    }
    return false;
  }
  buf.push(ev);
  if (buf.length >= 512) flush();
  return true;
}

function close() {
  if (closed) return;
  flush();
  closed = true;
  if (fd >= 0) {
    try {
      fs.closeSync(fd);
    } catch {}
    fd = -1;
  }
}

// Harnesses that don't preload capture.cjs still get their buffered events written on exit.
// (capture.cjs additionally records the 'exit' event and closes the file after all listeners ran.)
process.on('exit', () => flush());

module.exports = {
  emit,
  flush,
  close,
  now,
  get capped() {
    return capped;
  },
  get count() {
    return count;
  },
  set onCap(fn) {
    onCap = fn;
  },
  STOP_ON_CAP,
  MAX_EVENTS,
};
