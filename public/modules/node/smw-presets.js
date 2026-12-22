// Streams, Modules & Workers — presets (pure data, no DOM; shared by the page and by tests).

/* ------------------------------------------------------------------ streams */
const HEAD = `const { hwm, chunkSize, chunks, delay } = LAB;   // ⚙ upar ke sliders se aate hain\n`;
const PRODUCER = `let i = 0;
const producer = new Readable({
  highWaterMark: hwm,
  read() {                          // stream khud call karta hai jab buffer < hwm
    if (i >= chunks) return this.push(null);   // data khatam
    i++;
    this.push(Buffer.alloc(chunkSize, i));     // FAST producer: turant push
  },
});
`;
const CONSUMER = `const consumer = new Writable({
  highWaterMark: hwm,
  write(chunk, encoding, done) {    // SLOW consumer: har chunk pe \`delay\` ms
    setTimeout(done, delay);
  },
});
`;
const NAMES = `LAB.name(producer, 'producer');      // visualizer ke liye naam
LAB.name(consumer, 'consumer');
`;

export const STREAM_PRESETS = [
  {
    id: 'pipe', group: '✅ Backpressure respected', title: 'pipe(): fast producer → slow consumer',
    params: { hwm: 4096, chunkSize: 1024, chunks: 24, delay: 8 },
    code: `const { Readable, Writable } = require('stream');\n${HEAD}\n${PRODUCER}\n${CONSUMER}${NAMES}\nproducer.pipe(consumer);            // pipe() backpressure khud handle karta hai\nconsumer.on('finish', () => console.log('all data consumed ✔'));\n`,
  },
  {
    id: 'pipeline', group: '✅ Backpressure respected', title: 'stream.pipeline() (+ error handling)',
    params: { hwm: 4096, chunkSize: 1024, chunks: 24, delay: 8 },
    code: `const { Readable, Writable, pipeline } = require('stream');\n${HEAD}\n${PRODUCER}\n${CONSUMER}${NAMES}\n// pipeline = pipe() + error pe sab streams destroy + final callback\npipeline(producer, consumer, (err) => {\n  console.log(err ? 'pipeline failed: ' + err.message : 'pipeline done ✔');\n});\n`,
  },
  {
    id: 'manual', group: '✅ Backpressure respected', title: "Manual: write() false → pause, 'drain' → resume",
    params: { hwm: 4096, chunkSize: 1024, chunks: 24, delay: 8 },
    code: `const { Readable, Writable } = require('stream');\n${HEAD}\n${PRODUCER}\n${CONSUMER}${NAMES}\nproducer.on('data', (chunk) => {\n  const ok = consumer.write(chunk);\n  if (!ok) {                         // buffer >= hwm → backpressure!\n    producer.pause();\n    consumer.once('drain', () => producer.resume());\n  }\n});\nproducer.on('end', () => consumer.end());\nconsumer.on('finish', () => console.log('done ✔'));\n`,
  },
  {
    id: 'await-drain', group: '✅ Backpressure respected', title: 'async loop: await once(stream, "drain")',
    params: { hwm: 4096, chunkSize: 1024, chunks: 24, delay: 8 },
    code: `const { Writable } = require('stream');\nconst { once } = require('events');\n${HEAD}\n${CONSUMER}LAB.name(consumer, 'consumer');\n\nasync function produce() {\n  for (let i = 0; i < chunks; i++) {\n    const ok = consumer.write(Buffer.alloc(chunkSize, i));\n    if (!ok) await once(consumer, 'drain');   // ✅ ruko jab tak buffer khaali na ho\n  }\n  consumer.end();\n}\nproduce();\nconsumer.on('finish', () => console.log('finished ✔'));\n`,
  },
  {
    id: 'naive-data', group: '❌ Backpressure ignored', title: "Naive: on('data') → write() (return ignored)",
    params: { hwm: 4096, chunkSize: 1024, chunks: 40, delay: 8 },
    code: `const { Readable, Writable } = require('stream');\n${HEAD}\n${PRODUCER}\n${CONSUMER}${NAMES}\n// ❌ write() ka return value ignore — producer kabhi nahi rukta\nproducer.on('data', (chunk) => consumer.write(chunk));\nproducer.on('end', () => consumer.end());\nconsumer.on('finish', () => console.log('finished (but memory dekho!)'));\n`,
  },
  {
    id: 'naive-loop', group: '❌ Backpressure ignored', title: 'Naive: for-loop mein write() (sab ek saath)',
    params: { hwm: 4096, chunkSize: 4096, chunks: 200, delay: 2 },
    code: `const { Writable } = require('stream');\n${HEAD}\n${CONSUMER}LAB.name(consumer, 'consumer');\n\n// ❌ Classic galti: saara data ek hi tick mein write → sab buffer (RAM) mein\nfor (let i = 0; i < chunks; i++) {\n  consumer.write(Buffer.alloc(chunkSize, i));\n}\nconsumer.end();\nconsumer.on('finish', () => console.log('finished'));\n`,
  },
  {
    id: 'transform', group: '🔗 Multi-stage', title: 'Readable → Transform → Writable (pipeline)',
    params: { hwm: 2048, chunkSize: 512, chunks: 20, delay: 10 },
    code: `const { Readable, Transform, Writable, pipeline } = require('stream');\n${HEAD}\nlet i = 0;\nconst producer = new Readable({\n  highWaterMark: hwm,\n  read() {\n    if (i >= chunks) return this.push(null);\n    i++;\n    this.push(Buffer.from('chunk-' + i + ' '.repeat(chunkSize)));\n  },\n});\n\nconst upper = new Transform({         // beech ka stage: dono buffers hain (readable + writable)\n  highWaterMark: hwm,\n  transform(chunk, encoding, done) {\n    setTimeout(() => done(null, chunk.toString().toUpperCase()), delay / 4);\n  },\n});\n\n${CONSUMER}LAB.name(producer, 'producer');\nLAB.name(upper, 'upper');\nLAB.name(consumer, 'consumer');\n\npipeline(producer, upper, consumer, (err) => console.log(err ? 'failed: ' + err.message : 'done ✔'));\n`,
  },
  {
    id: 'file', group: '🔗 Multi-stage', title: 'fs.createReadStream → slow writer',
    params: { hwm: 4096, chunkSize: 2048, chunks: 24, delay: 8 },
    code: `const fs = require('fs');\nconst { Writable, pipeline } = require('stream');\n${HEAD}\n// ek file banao (chunks × chunkSize bytes)\nfs.writeFileSync('data.txt', 'x'.repeat(chunks * chunkSize));\n\n// highWaterMark yahan = ek read() kitne bytes padhe (har read = thread pool pe fs.read)\nconst file = fs.createReadStream('data.txt', { highWaterMark: chunkSize });\n${CONSUMER}LAB.name(file, 'file');\nLAB.name(consumer, 'consumer');\n\npipeline(file, consumer, (err) => console.log(err ? err.message : 'file copied ✔'));\n`,
  },
  {
    id: 'error', group: '🔗 Multi-stage', title: 'Error mid-stream: pipe() vs pipeline()',
    params: { hwm: 4096, chunkSize: 1024, chunks: 12, delay: 5 },
    code: `const { Readable, Writable, pipeline } = require('stream');\n${HEAD}\nlet i = 0;\nconst producer = new Readable({\n  highWaterMark: hwm,\n  read() {\n    i++;\n    if (i === 6) return this.destroy(new Error('disk read failed'));  // 💥 beech mein error\n    this.push(Buffer.alloc(chunkSize, i));\n  },\n});\n${CONSUMER}${NAMES}\npipeline(producer, consumer, (err) => {\n  console.log('pipeline callback:', err ? err.message : 'ok');\n  console.log('consumer destroyed?', consumer.destroyed);   // pipeline ne cleanup kiya\n});\n`,
  },
];


/* ------------------------------------------------------------------ modules */
export const MODULE_PRESETS = [
  {
    id: 'circular', title: 'Circular dependency (a ↔ b) — Node docs example',
    files: {
      'index.js': `console.log('main starting');\nconst a = require('./a.js');\nconst b = require('./b.js');\nconsole.log('in main, a.done = %j, b.done = %j', a.done, b.done);\n`,
      'a.js': `console.log('a starting');\nexports.done = false;\nconst b = require('./b.js');        // b.js load hoga… aur wo a.js ko require karega!\nconsole.log('in a, b.done = %j', b.done);\nexports.done = true;\nconsole.log('a done');\n`,
      'b.js': `console.log('b starting');\nexports.done = false;\nconst a = require('./a.js');        // cycle: a.js abhi adha load hua hai\nconsole.log('in b, a.done = %j', a.done);\nexports.done = true;\nconsole.log('b done');\n`,
    },
  },
  {
    id: 'circular-bug', title: 'Cycle bug: module.exports = {…} replace (stale object)',
    files: {
      'index.js': `require('./user');\nconst { formatOrder } = require('./order');\nconsole.log(formatOrder(42));\n`,
      'user.js': `const { formatOrder } = require('./order');   // order.js wapas user.js maangega (cycle)\n\nfunction createUser(name) {\n  return { name };\n}\n\n// ❗ module.exports ko NAYA object assign kiya —\n// order.js ke paas jo purana (khaali) object hai, wo update nahi hoga\nmodule.exports = { createUser };\nconsole.log('user.js loaded, formatOrder is', typeof formatOrder);\n`,
      'order.js': `const user = require('./user');     // cycle → user.js ka abhi tak ka exports = {}\nconsole.log('order.js got user exports:', user);\n\nfunction formatOrder(id) {\n  const who = user.createUser ? user.createUser('ana').name : '??? createUser undefined';\n  return 'Order #' + id + ' by ' + who;\n}\nmodule.exports = { formatOrder };\n`,
    },
  },
  {
    id: 'cache', title: 'Module cache: require twice → same object (singleton)',
    files: {
      'index.js': `const c1 = require('./counter');\nconst c2 = require('./counter');      // cache hit → file dobara NAHI chalegi\nc1.increment();\nc1.increment();\nconsole.log('c2.count =', c2.count, '| same object?', c1 === c2);\n\n// cache entry hatao → agla require file ko DOBARA execute karega\ndelete require.cache[require.resolve('./counter')];\nconst c3 = require('./counter');\nconsole.log('c3.count =', c3.count, '| c1 === c3 ?', c1 === c3);\n`,
      'counter.js': `console.log('counter.js module body executing');\nlet count = 0;                       // module-private state\nmodule.exports = {\n  get count() { return count; },\n  increment() { count++; },\n};\n`,
    },
  },
  {
    id: 'exports', title: 'exports vs module.exports gotcha',
    files: {
      'index.js': `const good = require('./good');\nconst bad = require('./bad');\nconst mixed = require('./mixed');\nconsole.log('good :', typeof good);\nconsole.log('bad  :', typeof bad, bad, '  ← function kahan gaya?!');\nconsole.log('mixed:', mixed);\n`,
      'good.js': `module.exports = function hello() {   // ✅ module.exports ko replace\n  return 'hi';\n};\n`,
      'bad.js': `exports = function hello() {          // ❌ sirf LOCAL variable 'exports' badla\n  return 'hi';\n};\n// require() hamesha module.exports return karta hai → {}\n`,
      'mixed.js': `exports.a = 1;                // ✅ same object pe property\nmodule.exports.b = 2;         // ✅ same object\nmodule.exports = { c: 3 };    // ❗ naya object → a, b chale gaye\nexports.d = 4;                // ❌ 'exports' ab bhi PURANE object ko point karta hai\n`,
    },
  },
  {
    id: 'resolution', title: 'Resolution: core vs relative vs package vs JSON',
    files: {
      'index.js': `const fs = require('fs');                 // core module\nconst path = require('node:path');        // core (explicit node: prefix)\nconst utils = require('./utils');         // relative, extension nahi → utils.js\nconst data = require('./data.json');      // JSON → JSON.parse\nconst greet = require('greet');           // bare name → node_modules/greet\nconsole.log(utils.add(2, 3), data.name, greet('Node'));\n\ntry {\n  require('lodash');                      // node_modules mein hai hi nahi\n} catch (err) {\n  console.log('❌', err.code);\n}\n`,
      'utils.js': `exports.add = (a, b) => a + b;\n`,
      'data.json': `{ "name": "runtime-lab", "version": 1 }\n`,
      'node_modules/greet/index.js': `// ek "package": bare require('greet') → node_modules/greet/index.js\nmodule.exports = (name) => 'Hello, ' + name + '!';\n`,
    },
  },
  {
    id: 'order', title: 'Execution order: depth-first, each module once',
    files: {
      'index.js': `console.log('index: start');\nrequire('./a');\nrequire('./b');\nconsole.log('index: end');\n`,
      'a.js': `console.log('  a: start');\nrequire('./c');\nconsole.log('  a: end');\n`,
      'b.js': `console.log('  b: start');\nrequire('./c');            // c already cached → dobara nahi chalega\nconsole.log('  b: end');\n`,
      'c.js': `console.log('    c: executed (sirf ek baar!)');\n`,
    },
  },
  {
    id: 'wrapper', title: 'The module wrapper is real (arguments, this, scope)',
    files: {
      'index.js': `// Har CommonJS file ek function ke ANDAR chalti hai:\n// (function (exports, require, module, __filename, __dirname) { …code… })\nconsole.log('arguments.length =', arguments.length);          // 5 → wrapper ke params!\nconsole.log('this === module.exports ?', this === module.exports);\nconsole.log('exports === module.exports ?', exports === module.exports);\nconsole.log('__filename =', require('path').basename(__filename));\nconsole.log('require.main === module ?', require.main === module);\n\nvar secret = 42;                 // module scope — global NAHI\nconsole.log('globalThis.secret =', globalThis.secret);\nrequire('./other');\n`,
      'other.js': `console.log('other.js: typeof secret =', typeof secret);   // har file ka apna scope\nconsole.log('other.js: require.main === module ?', require.main === module);\n`,
    },
  },
  {
    id: 'flaky', title: 'Module throws while loading → removed from cache',
    files: {
      'index.js': `try {\n  require('./flaky');\n} catch (err) {\n  console.log('caught:', err.message);\n}\nconst inCache = Object.keys(require.cache).some((f) => f.endsWith('flaky.js'));\nconsole.log('flaky.js still in require.cache?', inCache);\n\nconst again = require('./flaky');   // dobara execute hoga\nconsole.log('second try:', again);\n`,
      'flaky.js': `console.log('flaky.js running');\nglobalThis.attempts = (globalThis.attempts || 0) + 1;\nif (globalThis.attempts === 1) throw new Error('first load failed');\nmodule.exports = { ok: true, attempts: globalThis.attempts };\n`,
    },
  },
];


/* ------------------------------------------------------------------ workers */
export const PRIMES = `// CPU-heavy kaam: n se chhote primes gino (jaan-boojh ke slow trial division).
// Ye SAME function main thread pe bhi chalega aur Worker thread mein bhi.
module.exports = function work(n) {
  let count = 0;
  for (let i = 2; i < n; i++) {
    let prime = true;
    for (let j = 2; j * j <= i; j++) {
      if (i % j === 0) { prime = false; break; }
    }
    if (prime) count++;
  }
  return count;
};
`;
const FIB = `// Recursive fibonacci — pure CPU, koi I/O nahi.
function fib(n) {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}
module.exports = function work(n) {
  return fib(n);
};
`;
const SPIN = `// Busy-wait: exactly n milliseconds tak CPU ghumao (sync).
module.exports = function work(n) {
  const end = Date.now() + n;
  let spins = 0;
  while (Date.now() < end) spins++;
  return spins;
};
`;

export const WORKER_PRESETS = [
  { id: 'primes', group: '🔥 Main thread vs Worker', title: 'Count primes < 3M (≈0.4 s CPU)', exp: 'block', params: { n: 3000000, hbMs: 10, modes: ['main', 'worker'] }, work: PRIMES },
  { id: 'fib', group: '🔥 Main thread vs Worker', title: 'Recursive fib(32)', exp: 'block', params: { n: 32, hbMs: 10, modes: ['main', 'worker'] }, work: FIB },
  { id: 'spin', group: '🔥 Main thread vs Worker', title: 'Busy-wait 300 ms (sync)', exp: 'block', params: { n: 300, hbMs: 10, modes: ['main', 'worker'] }, work: SPIN },
  { id: 'tiny', group: '🔥 Main thread vs Worker', title: 'Tiny work → worker boot cost dominates', exp: 'block', params: { n: 20000, hbMs: 5, modes: ['main', 'worker'] }, work: PRIMES },
  { id: 'msg-buf', group: '✉ postMessage cost', title: '4 MB Buffer: clone vs transfer', exp: 'message', params: { payload: 'buffer', bytes: 4 * 1024 * 1024, count: 4 } },
  { id: 'msg-big', group: '✉ postMessage cost', title: '16 MB Buffer: clone vs transfer', exp: 'message', params: { payload: 'buffer', bytes: 16 * 1024 * 1024, count: 3 } },
  { id: 'msg-obj', group: '✉ postMessage cost', title: '~1 MB of small objects (structured clone)', exp: 'message', params: { payload: 'object', bytes: 1024 * 1024, count: 4 } },
  { id: 'msg-small', group: '✉ postMessage cost', title: '1 KB message (latency floor)', exp: 'message', params: { payload: 'buffer', bytes: 1024, count: 6 } },
  { id: 'race', group: '🔢 SharedArrayBuffer', title: '4 workers × 1M: plain ++ vs Atomics.add', exp: 'atomics', params: { workers: 4, iterations: 1000000, modes: ['plain', 'atomic'] } },
  { id: 'race8', group: '🔢 SharedArrayBuffer', title: '8 workers × 500k', exp: 'atomics', params: { workers: 8, iterations: 500000, modes: ['plain', 'atomic'] } },
  { id: 'race1', group: '🔢 SharedArrayBuffer', title: '1 worker (no race possible)', exp: 'atomics', params: { workers: 1, iterations: 1000000, modes: ['plain', 'atomic'] } },
];

export const MSG_CODE = `// ── MAIN thread ──────────────────────────────────────────
const payload = new Uint8Array(size);
worker.postMessage({ i, payload });                   // clone: yahin serialize/COPY
worker.postMessage({ i, payload }, [payload.buffer]); // transfer: ownership MOVE (zero-copy)
payload.byteLength;                                   // transfer ke baad → 0 (detached)

// ── WORKER thread ────────────────────────────────────────
parentPort.on('message', (m) => {                     // deserialize ke baad fire hota hai
  parentPort.postMessage({ i: m.i, recv: now() });    // chhota ack wapas
});`;
export const ATOMIC_CODE = `const arr = new Int32Array(workerData.sab);  // SAME memory, sab threads
Atomics.wait(arr, 1, 0);                     // "GO" signal ka wait
if (mode === 'atomic')
  for (let i = 0; i < N; i++) Atomics.add(arr, 0, 1);  // ✅ atomic
else
  for (let i = 0; i < N; i++) arr[0]++;   // ❌ read→add→write: race`;

