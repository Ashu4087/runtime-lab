// libuv thread pool experiments (real child processes) + the pure inference model.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runNode, EXPERIMENTS } from '../../server/node-lab/runner.js';
import routes from '../../server/node-lab/threadpool-lab.js';
import { expandJobs, assignThreads, taskSegments, countWaves } from '../../public/modules/node/engine/pool-model.js';

async function experiment(params, pool) {
  const r = await runNode({
    entry: path.join(EXPERIMENTS, 'threadpool.cjs'),
    env: { UV_THREADPOOL_SIZE: String(pool), RTLAB_PARAMS: JSON.stringify(params) },
    timeoutMs: 20000,
  });
  const res = r.events.find((e) => e.e === 'result');
  assert.ok(res, `experiment produced a result (stderr: ${r.stderr.slice(0, 300)})`);
  return res;
}

/** Call a route handler like server.js would. */
async function callRoute(p, body) {
  const rt = routes.find((x) => x.path === p);
  let out;
  let status = 200;
  const res = { headersSent: false, destroyed: false, writableFinished: false, on() {} };
  await rt.handler({ body, res, req: {}, json: (o, s = 200) => ((out = o), (status = s)), error: (s, m) => ((out = { error: m }), (status = s)) });
  return { out, status };
}

test('pool-model: FIFO assignment over P threads', () => {
  const jobs = assignThreads(expandJobs([0, 1, 2, 3].map((i) => ({ type: 'PBKDF2REQUEST', task: i, t0: 0, done: [10 * (i + 1)] }))), 2);
  assert.deepEqual(jobs.map((j) => j.start), [0, 0, 10, 20]);
  assert.deepEqual(jobs.map((j) => j.waited), [0, 0, 10, 20]);
  assert.equal(new Set(jobs.map((j) => j.thread)).size, 2);
  const segs = taskSegments({ i: 3, submit: 0, done: 40 }, jobs);
  assert.deepEqual(segs.map((s) => s.style), ['wait', 'solid']);
});

test('pool-model: zlib-style chained jobs (one resource, many completions)', () => {
  const jobs = expandJobs([{ type: 'ZLIB', task: 0, t0: 0, done: [5, 9, 14] }]);
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs.map((j) => j.submit), [0, 5, 9]);
});

test('pool-model: wave counting', () => {
  assert.equal(countWaves([50, 52, 55, 51, 101, 103, 99, 104], 50), 2);
  assert.equal(countWaves([10, 20, 30, 40], 10), 4);
});

test('pbkdf2 ×4 with UV_THREADPOOL_SIZE=1 runs strictly one after another', async () => {
  const res = await experiment({ mode: 'pool', kind: 'pbkdf2', n: 4, iterations: 40000, heartbeat: 0 }, 1);
  assert.equal(res.pool, 1);
  const jobs = assignThreads(expandJobs(res.reqs), 1);
  assert.equal(jobs.length, 4);
  assert.ok(jobs.every((j) => j.thread === 0));
  const done = res.tasks.map((t) => t.done).sort((a, b) => a - b);
  const run0 = done[0];
  for (let i = 1; i < done.length; i++) assert.ok(done[i] - done[i - 1] > run0 * 0.4, `serial gap ${i}: ${(done[i] - done[i - 1]).toFixed(1)}ms vs single ${run0.toFixed(1)}ms`);
});

test('pbkdf2 ×4 with pool 4 is much faster than with pool 1 (parallel threads)', async () => {
  const p1 = await experiment({ mode: 'pool', kind: 'pbkdf2', n: 4, iterations: 40000, heartbeat: 0 }, 1);
  const p4 = await experiment({ mode: 'pool', kind: 'pbkdf2', n: 4, iterations: 40000, heartbeat: 0 }, 4);
  const total = (r) => Math.max(...r.tasks.map((t) => t.done));
  assert.ok(total(p4) < total(p1) * 0.75, `pool4 ${total(p4).toFixed(1)}ms vs pool1 ${total(p1).toFixed(1)}ms`);
});

test("http.get('localhost') needs dns.lookup on the pool; '127.0.0.1' does not", async () => {
  const base = { mode: 'pool', kind: 'pbkdf2', n: 2, iterations: 30000, heartbeat: 0, httpN: 2 };
  const viaName = await experiment({ ...base, httpHost: 'localhost' }, 2);
  const dnsJobs = viaName.reqs.filter((r) => typeof r.task === 'string' && r.type === 'GETADDRINFOREQWRAP');
  assert.equal(dnsJobs.length, 2, 'one getaddrinfo pool job per request');
  assert.ok(viaName.http.every((h) => !h.err && h.end > h.start));
  const viaIp = await experiment({ ...base, httpHost: '127.0.0.1' }, 2);
  assert.equal(viaIp.reqs.filter((r) => typeof r.task === 'string').length, 0, 'no pool work for an IP');
});

test('zlib.gzip uses many pool jobs per task (one per chunk)', async () => {
  const res = await experiment({ mode: 'pool', kind: 'zlib', n: 2, sizeMB: 1, heartbeat: 0 }, 2);
  const z = res.reqs.filter((r) => r.type === 'ZLIB');
  assert.equal(z.length, 2);
  assert.ok(z.every((r) => r.done.length > 5), `chunks: ${z.map((r) => r.done.length)}`);
});

test('fs.readFile = several pool requests (open/fstat/read/close)', async () => {
  const res = await experiment({ mode: 'pool', kind: 'fs', n: 1, sizeMB: 1, heartbeat: 0 }, 4);
  const fsReqs = res.reqs.filter((r) => r.type === 'FSREQCALLBACK' && r.task === 0);
  assert.ok(fsReqs.length >= 4, `fs requests: ${fsReqs.length}`);
});

test('sync pbkdf2 blocks the event loop; async does not (monitorEventLoopDelay + heartbeat)', async () => {
  const res = await experiment({ mode: 'sync', n: 2, iterations: 60000, heartbeat: 5 }, 4);
  const syncDur = res.sync.end - res.sync.start;
  assert.ok(res.sync.eld.max > syncDur * 0.6, `sync ELD max ${res.sync.eld.max.toFixed(1)} vs block ${syncDur.toFixed(1)}`);
  assert.ok(res.async.eld.max < res.sync.eld.max / 2, `async ELD max ${res.async.eld.max.toFixed(1)}`);
  assert.ok(res.heartbeat.length > 10);
});

test('route: validates the body', async () => {
  const bad = await callRoute('/api/node/threadpool/run', { kind: 'rm -rf', n: 2 });
  assert.equal(bad.status, 400);
  assert.match(bad.out.error, /kind must be one of/);
  const big = await callRoute('/api/node/threadpool/run', { kind: 'pbkdf2', n: 999 });
  assert.equal(big.status, 400);
});

test('route: custom code is traced with the requested pool size', async () => {
  const code = "require('crypto').pbkdf2('a', 'b', 1000, 16, 'sha256', () => console.log('done'));";
  const { out, status } = await callRoute('/api/node/threadpool/custom', { code, pool: 2 });
  assert.equal(status, 200);
  assert.equal(out.pool, 2);
  assert.ok(out.events.some((e) => e.e === 'init' && e.type === 'PBKDF2REQUEST' && e.u === 1 && e.l === 1));
  assert.ok(out.events.some((e) => e.e === 'start' && e.pool === '2'));
});

test('i18n: thread-pool + event-loop presets are bilingual; code differs only in comments (same line count)', async () => {
  const { isBi } = await import('../../public/shared/i18n.js');
  const el = await import('../../public/modules/node/event-loop.js');
  const tp = await import('../../public/modules/node/threadpool.js');
  const all = [...el.PRESETS, ...tp.PRESETS, ...tp.CUSTOM_PRESETS];
  const hinglish = /\b(hai|hain|karo|nahi|mein|ke|ki|ka|se|aur|bhi|toh|wala|jab|sirf)\b/i;
  for (const p of all) {
    if (isBi(p.code)) {
      const en = p.code.en.split('\n');
      const hi = p.code.hi.split('\n');
      assert.equal(en.length, hi.length, `${p.id}: same line count`);
      en.forEach((line, i) => {
        if (line !== hi[i]) assert.ok(line.includes('//') && hi[i].includes('//'), `${p.id} line ${i + 1}: only comments may differ`);
      });
      assert.doesNotMatch(p.code.en, hinglish, `${p.id}: English code has no Hinglish comments`);
    } else if (p.code) assert.doesNotMatch(p.code, hinglish, `${p.id}: shared code is language-neutral`);
    if (p.note && isBi(p.note)) assert.ok(p.note.en && p.note.hi && p.note.en !== p.note.hi, `${p.id}: note has both languages`);
    if (typeof p.note === 'string') assert.doesNotMatch(p.note, hinglish, `${p.id}: plain note must be language-neutral`);
  }
  for (const [k, info] of Object.entries(tp.KIND_INFO)) assert.ok(isBi(info.note), `${k}: note is bilingual`);
});
