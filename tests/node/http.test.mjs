// HTTP Request Lifecycle experiment — runs the real two-process harness (client ↔ server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import httpRoutes, { runHttpExperiment, parseParams } from '../../server/node-lab/http-lab.js';
import { errorText } from '../../server/node-lab/runner.js';
import { buildSteps } from '../../public/modules/node/engine/http-model.js';
import { PRESETS } from '../../public/modules/node/http.js';
import { T, withLang } from '../../public/shared/i18n.js';

const SIMPLE = `module.exports = (req, res) => {
  console.log('got', req.method, req.url);
  res.setHeader('content-type', 'text/plain');
  res.end('hello ' + req.url);
};`;

const idx = (r, k, pred = () => true) => r.events.findIndex((e) => e.k === k && pred(e));
const count = (r, k, pred = () => true) => r.events.filter((e) => e.k === k && pred(e)).length;

test('simple GET: result shape + lifecycle order on both sides', async () => {
  const r = await runHttpExperiment({ handler: SIMPLE, method: 'GET', path: '/hi', requests: 1, keepAlive: true });
  assert.equal(r.timedOut, false);
  assert.ok(Array.isArray(r.events) && r.events.length > 10);
  for (const e of r.events) {
    assert.equal(typeof e.ms, 'number');
    assert.ok(e.s === 'c' || e.s === 's');
  }
  // sorted on the shared clock
  for (let i = 1; i < r.events.length; i++) assert.ok(r.events[i].ms >= r.events[i - 1].ms);
  const order = ['listen', 'sconn', 'sreq', 'hstart', 'send2', 'sfinish'].map((k) => idx(r, k));
  order.forEach((i) => assert.ok(i >= 0, `missing event ${JSON.stringify(order)}`));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'connection → request → handler → end → finish');
  assert.ok(idx(r, 'creq') < idx(r, 'sreq'));
  assert.ok(idx(r, 'cresponse') > idx(r, 'sraw'));
  assert.ok(idx(r, 'cend') > idx(r, 'cresponse'));
  const q = r.requests[0];
  assert.equal(q.status, 200);
  assert.equal(q.bodyIn, 'hello /hi'.length);
  assert.match(q.reqRaw, /^GET \/hi HTTP\/1\.1\\r\\n/);
  assert.match(q.resRaw, /^HTTP\/1\.1 200 OK\\r\\n/);
  assert.match(q.resRaw, /Content-Length: 9/);
  // console.log inside the handler is recorded with its line
  assert.deepEqual(r.logs.map((l) => [l.text, l.l]), [['got GET /hi', 2]]);
  // res.end call site is mapped to handler.js line 4
  assert.equal(r.events.find((e) => e.k === 'send2').l, 4);
  assert.equal(r.server.crashed, false);
});

test('keep-alive ON: 3 sequential requests reuse ONE socket', async () => {
  const r = await runHttpExperiment({ handler: SIMPLE, requests: 3, keepAlive: true, mode: 'sequential' });
  assert.equal(count(r, 'sconn'), 1);
  assert.deepEqual(r.events.filter((e) => e.k === 'csocket').map((e) => e.reused), [false, true, true]);
  assert.deepEqual(r.requests.map((q) => q.nth), [1, 2, 3]);
  assert.equal(r.conns.length, 1);
});

test('keep-alive OFF: every request opens a new TCP connection', async () => {
  const r = await runHttpExperiment({ handler: SIMPLE, requests: 3, keepAlive: false, mode: 'sequential' });
  assert.equal(count(r, 'sconn'), 3);
  assert.equal(r.conns.length, 3);
  assert.match(r.requests[0].reqRaw, /Connection: close/i);
});

test('POST body sent in chunks arrives as several req data chunks', async () => {
  const handler = `module.exports = (req, res) => {
  let n = 0;
  req.on('data', (c) => { n += c.length; });
  req.on('end', () => res.end(String(n)));
};`;
  const r = await runHttpExperiment({ handler, method: 'POST', path: '/up', bodySize: 30000, bodyChunks: 3, bodyGapMs: 30 });
  assert.ok(count(r, 'sdata') >= 3, `sdata=${count(r, 'sdata')}`);
  const total = r.events.filter((e) => e.k === 'sdata').reduce((a, e) => a + e.n, 0);
  assert.equal(total, 30000);
  assert.equal(r.requests[0].bodyIn, String(30000).length);
  assert.match(r.requests[0].reqRaw, /Transfer-Encoding: chunked/);
});

test('sync-blocking handler serializes concurrent clients; async one overlaps', async () => {
  const sync = `module.exports = (req, res) => {
  const t = Date.now();
  while (Date.now() - t < lab.delay) {}
  res.end('ok');
};`;
  const asyncH = `module.exports = async (req, res) => {
  await lab.sleep(lab.delay);
  res.end('ok');
};`;
  const a = await runHttpExperiment({ handler: sync, requests: 3, mode: 'concurrent', delay: 120 });
  const starts = a.events.filter((e) => e.k === 'hstart').map((e) => e.ms);
  const rets = a.events.filter((e) => e.k === 'hret').map((e) => e.ms);
  assert.equal(starts.length, 3);
  for (let i = 1; i < 3; i++) assert.ok(starts[i] >= rets[i - 1], 'next handler starts only after previous returned');
  assert.ok(rets[2] - starts[0] >= 3 * 115);

  const b = await runHttpExperiment({ handler: asyncH, requests: 3, mode: 'concurrent', delay: 200 });
  const bs = b.events.filter((e) => e.k === 'hstart').map((e) => e.ms);
  const be = b.events.filter((e) => e.k === 'hsettle').map((e) => e.ms);
  assert.equal(be.length, 3);
  assert.ok(Math.max(...bs) < Math.min(...be), 'all handlers started before any finished (overlap)');
});

test('handler throws → server process crashes, error mapped to handler line, client sees socket hang up', async () => {
  const handler = `module.exports = (req, res) => {
  const user = undefined;
  res.end('hi ' + user.name);
};`;
  const r = await runHttpExperiment({ handler, requests: 2, mode: 'sequential' });
  assert.equal(r.server.crashed, true);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].frames[0].f, 'handler.js');
  assert.equal(r.errors[0].frames[0].l, 3);
  const errs = r.events.filter((e) => e.k === 'cerror').map((e) => e.code);
  assert.equal(errs[0], 'ECONNRESET');
  assert.equal(errs[1], 'ECONNREFUSED');
  assert.ok(!r.errors[0].stack.includes(os.tmpdir()), 'temp paths are stripped');
});

test('syntax error is reported with line, nothing runs', async () => {
  const r = await runHttpExperiment({ handler: 'module.exports = (req, res) => {\n  res.end(\n};' });
  assert.ok(r.syntaxError);
  assert.equal(r.syntaxError.line, 3);
  assert.equal(r.events.length, 0);
});

test('handler that never responds → client gives up at the deadline, run still completes', async () => {
  const r = await runHttpExperiment({ handler: 'module.exports = (req, res) => {\n  // forgot res.end()\n};', requests: 1 });
  assert.equal(r.timedOut, false);
  assert.ok(idx(r, 'cdeadline') >= 0);
  assert.ok(r.events.some((e) => e.k === 'cerror'));
});

test('validation: bad header / path / caps → 400', () => {
  assert.throws(() => parseParams({ handler: 'x', headers: [['bad name', 'v']] }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', headers: [['x-a', 'line\r\nInjected: 1']] }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', headers: [['Content-Length', '5']] }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', path: 'no-slash' }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', requests: 11 }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', bodySize: 2 * 1024 * 1024 }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', delay: 3001 }), (e) => e.status === 400);
  assert.throws(() => parseParams({ handler: 'x', requests: 10, delay: 3000 }), (e) => e.status === 400);
  const ok = parseParams({ handler: 'x', headers: [['x-demo', 'hello']] });
  assert.deepEqual(ok.params.headers, [['x-demo', 'hello']]);
  assert.ok(ok.timeoutMs <= 20000);
});

test('no temp dirs left behind', () => {
  const left = fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith('rtlab-node-'));
  // other suites may run concurrently; only assert our runs cleaned up eventually
  assert.ok(left.length < 5, `leftover: ${left.join(',')}`);
});

/* ------------------------------------------------------------------ language (English default, Hinglish via 'hi') */

const HINGLISH = /\b(hai|hain|karo|nahi|mein|kyunki|abhi|yahan|wala|raha|gaya|dekho|pehle|toh|aur|kya|jab|sirf|bhi|lekin|isliye|hota|kuch|tumhara|hua|kiya|chahiye|bahut|baad|saath)\b/i;

test('language: validation errors are English by default, Hinglish via err.hi / errorText(err, "hi")', () => {
  let err;
  try {
    parseParams({ handler: 'x', path: 'no-slash' });
  } catch (e) {
    err = e;
  }
  assert.equal(err.status, 400);
  assert.match(err.message, /must start with "\/"/);
  assert.doesNotMatch(err.message, HINGLISH);
  assert.match(err.hi, /shuru hona chahiye/);
  assert.equal(errorText(err), err.message);
  assert.equal(errorText(err, 'hi'), err.hi);
  for (const bad of [{ headers: [['Host', 'x']] }, { requests: 10, delay: 3000 }]) {
    try {
      parseParams({ handler: 'x', ...bad });
      assert.fail('should throw');
    } catch (e) {
      assert.doesNotMatch(e.message, HINGLISH, e.message);
      assert.ok(e.hi && e.hi !== e.message, 'has a Hinglish version');
    }
  }
});

test('language: the route answers in the caller language (ctx.lang)', async () => {
  const r = httpRoutes.find((x) => x.path === '/api/node/http/run');
  const call = async (lang) => {
    let out;
    const ctx = { body: { handler: 'x', path: 'bad' }, lang, res: { headersSent: false, destroyed: false, on() {} }, json: (obj, status) => (out = { obj, status }) };
    await r.handler(ctx);
    return out;
  };
  const en = await call('en');
  const hi = await call('hi');
  assert.equal(en.status, 400);
  assert.match(en.obj.error, /must start with/);
  assert.match(hi.obj.error, /se shuru hona chahiye/);
});

test('language: step explanations are English by default and Hinglish with withLang("hi")', async () => {
  const r = await runHttpExperiment({ handler: SIMPLE, method: 'GET', path: '/x', requests: 2, keepAlive: true });
  const steps = buildSteps(r, SIMPLE);
  assert.ok(steps.length > 20);
  let bilingual = 0;
  for (const st of steps) {
    const en = T(st.expl);
    assert.doesNotMatch(en, HINGLISH, `${st.k}: ${en}`);
    assert.doesNotMatch(String(T(st.title)), HINGLISH, `${st.k} title`);
    if (st.expl && st.expl.en) {
      bilingual++;
      const hi = withLang('hi', () => T(st.expl));
      assert.equal(hi, st.expl.hi);
      assert.notEqual(hi, en, `${st.k} has a different Hinglish text`);
    }
  }
  assert.equal(bilingual, steps.filter((s) => s.expl).length, 'every non-empty explanation is bilingual');
  const listen = steps.find((s) => s.k === 'listen');
  assert.match(T(listen.expl), /The server process called/);
  assert.match(withLang('hi', () => T(listen.expl)), /Server process ne/);
});

test('language: preset code — only comments differ, same line count in both languages', () => {
  for (const p of PRESETS) {
    if (typeof p.code === 'string') continue;
    const en = p.code.en.split('\n');
    const hi = p.code.hi.split('\n');
    assert.equal(en.length, hi.length, `${p.id}: line count`);
    en.forEach((l, i) => {
      if (l !== hi[i]) assert.match(l, /\/\//, `${p.id} line ${i + 1}: only comment lines may differ`);
    });
    assert.doesNotMatch(p.code.en.replace(/'[^']*'/g, ''), HINGLISH, p.id);
    assert.doesNotMatch(T(p.note), HINGLISH, `${p.id} note`);
  }
});
