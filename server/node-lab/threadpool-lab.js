// libuv Thread Pool — server side.
//   POST /api/node/threadpool/run     { kind, n, pool, iterations?, scryptLog2?, sizeMB?, httpN?, httpHost?, heartbeat? }
//   POST /api/node/threadpool/sync    { n, pool, iterations }
//   POST /api/node/threadpool/custom  { code, pool }      → traced run of your own code
import path from 'node:path';
import { runNode, route, v, clientSignal, EXPERIMENTS, LabError, msg } from './runner.js';
import { traceRun } from './eventloop-lab.js';

const HARNESS = path.join(EXPERIMENTS, 'threadpool.cjs');
const KINDS = ['pbkdf2', 'scrypt', 'fs', 'zlib', 'dns'];

async function experiment(params, pool, signal) {
  const r = await runNode({
    entry: HARNESS,
    env: { UV_THREADPOOL_SIZE: String(pool), RTLAB_PARAMS: JSON.stringify({ ...params, limitMs: 15000 }) },
    timeoutMs: 15000,
    signal,
  });
  const result = r.events.find((e) => e.e === 'result');
  const err = r.events.find((e) => e.e === 'err');
  if (!result) {
    if (r.timedOut) throw new LabError(504, msg('The experiment did not finish within 15 s — lower the work size or the task count.', 'Experiment 15 s mein khatam nahi hua — work size ya task count kam karo.'));
    const why = err?.msg || r.stderr.slice(0, 400) || `exit ${r.exitCode}`;
    throw new LabError(500, msg(`The experiment failed: ${why}`, `Experiment fail hua: ${why}`));
  }
  return { ...result, node: r.node, platform: r.platform, durationMs: r.durationMs };
}

export default [
  route('POST', '/api/node/threadpool/run', async (b, ctx) => {
    const kind = v.oneOf(b.kind, 'kind', KINDS);
    const params = {
      mode: 'pool',
      kind,
      n: v.int(b.n, 'n', { min: 1, max: 16, def: 8 }),
      iterations: v.int(b.iterations, 'iterations', { min: 10000, max: 500000, def: 100000 }),
      scryptLog2: v.int(b.scryptLog2, 'scryptLog2', { min: 12, max: 15, def: 14 }),
      sizeMB: v.int(b.sizeMB, 'sizeMB', { min: 1, max: kind === 'fs' ? 32 : 8, def: kind === 'fs' ? 8 : 2 }),
      httpN: v.int(b.httpN, 'httpN', { min: 0, max: 8, def: 0 }),
      httpHost: v.oneOf(b.httpHost, 'httpHost', ['127.0.0.1', 'localhost'], { def: '127.0.0.1' }),
      heartbeat: v.int(b.heartbeat, 'heartbeat', { min: 0, max: 50, def: 5 }),
    };
    const pool = v.int(b.pool, 'pool', { min: 1, max: 16, def: 4 });
    return experiment(params, pool, clientSignal(ctx));
  }),

  route('POST', '/api/node/threadpool/sync', async (b, ctx) => {
    const params = {
      mode: 'sync',
      n: v.int(b.n, 'n', { min: 1, max: 8, def: 4 }),
      iterations: v.int(b.iterations, 'iterations', { min: 10000, max: 300000, def: 100000 }),
      heartbeat: 5,
    };
    const pool = v.int(b.pool, 'pool', { min: 1, max: 16, def: 4 });
    return experiment(params, pool, clientSignal(ctx));
  }),

  route('POST', '/api/node/threadpool/custom', async (b, ctx) => {
    const code = v.str(b.code, 'code', { max: 60000, allowEmpty: false });
    const pool = v.int(b.pool, 'pool', { min: 1, max: 16, def: 4 });
    const r = await traceRun({ code, timeoutMs: 10000, env: { UV_THREADPOOL_SIZE: String(pool) }, signal: clientSignal(ctx) });
    return { ...r, pool };
  }),
];
