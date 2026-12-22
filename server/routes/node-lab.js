// Runtime Lab — Node.js Runtime section routes (/api/node/...).
// Each feature lives in server/node-lab/<feature>-lab.js and default-exports an array of routes.
// They are imported one by one so a broken feature can't take the others down.
import os from 'node:os';
import { gateStats, LIMITS } from '../node-lab/runner.js';

const FEATURES = ['eventloop-lab.js', 'threadpool-lab.js', 'http-lab.js', 'smw-lab.js'];

const routes = [
  {
    method: 'GET',
    path: '/api/node/info',
    handler: (ctx) =>
      ctx.json({
        node: process.version,
        versions: { v8: process.versions.v8, uv: process.versions.uv, llhttp: process.versions.llhttp },
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus()?.length || null,
        cpuModel: os.cpus()?.[0]?.model || null,
        defaultPool: 4,
        limits: { timeoutMs: LIMITS.defaultTimeoutMs, maxTimeoutMs: LIMITS.maxTimeoutMs, maxEvents: LIMITS.maxEvents },
        gate: gateStats(),
      }),
  },
];

for (const f of FEATURES) {
  try {
    const mod = await import(new URL(`../node-lab/${f}`, import.meta.url));
    if (Array.isArray(mod.default)) routes.push(...mod.default);
  } catch (err) {
    console.error(`  ✗ node-lab: failed to load ${f}:`, err.message);
  }
}

export default routes;
