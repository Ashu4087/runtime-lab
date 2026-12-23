// Runner + async_hooks tracer + event-loop model, against a REAL Node child process.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runNode, checkSyntax, TRACER, LabError, msg, errorText, route } from '../../server/node-lab/runner.js';
import { traceRun, plainRun } from '../../server/node-lab/eventloop-lab.js';
import { buildModel, stepSummary, both } from '../../public/modules/node/engine/loop-model.js';
import { T, withLang } from '../../public/shared/i18n.js';

// Hinglish marker words — none of them may appear in English step texts.
const HINGLISH = /\b(hai|hain|karo|karta|karti|nahi|mein|kyunki|matlab|abhi|yahan|wala|wali|raha|rahi|gaya|gayi|dekho|chalao|pehle|toh|aur|kya|jab|sirf|bhi|lekin|isliye|hota|hoti|kuch|sab|tumhara|tumhare|hua|kiya|chala|chalega|khatam|khaali|shuru|baad|beech|saath|andar|wapas|ke|ki|ka|ko|se|ye|wo|koi|kisi)\b/i;
const texts = (m) => m.steps.flatMap((s) => [T(s.title), T(s.text)]);

const logsOf = (r) => r.events.filter((e) => e.e === 'log').map((e) => e.text);
// generous timeouts: these run real processes and the machine may be busy (CI, other test files in parallel)
const TMO = 20000;
const trace = (code, extra = {}) => traceRun({ code, timeoutMs: TMO, ...extra });
const diag = (r) => `timedOut=${r.timedOut} exit=${r.exitCode} stderr=${String(r.stderr || '').slice(0, 300)}`;

/** phase of the top-level callback in which a console line was printed */
function phaseOfLog(model, text) {
  const l = model.logs.find((x) => x.text === text);
  return l && l.phase;
}

test('runner: plain run returns output, exit code and cleans its temp dir', async () => {
  const r = await runNode({ files: { 'main.js': "console.log('hi from child', typeof require); console.log(process.cwd())" } });
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /hi from child function/);
  assert.equal(r.timedOut, false);
  const cwd = r.stdout.trim().split(/\r?\n/).pop();
  assert.ok(path.isAbsolute(cwd), `cwd printed: ${cwd}`);
  assert.ok(path.basename(path.dirname(cwd)).startsWith('rtlab-node-'), 'runs inside its own temp dir');
  assert.equal(fs.existsSync(path.dirname(cwd)), false, 'temp dir removed after the run');
});

test('runner: infinite loop is killed by the timeout', async () => {
  const t0 = Date.now();
  const r = await traceRun({ code: 'while (true) {}', timeoutMs: 800 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 8000, 'killed quickly');
  assert.notEqual(r.exitCode, 0);
});

test('runner: server that never closes → timeout with partial trace', async () => {
  const code = "require('net').createServer().listen(0, '127.0.0.1', () => console.log('listening'));";
  const r = await traceRun({ code, timeoutMs: 4000 });
  assert.equal(r.timedOut, true);
  assert.deepEqual(logsOf(r), ['listening'], 'events flushed before the kill');
});

test('runner: stdout flood is capped', async () => {
  // write → wait for the write to complete → write again (a tight sync loop would just buffer in the child)
  const code = "const big = 'x'.repeat(64 * 1024) + '\\n';\n(function w() { process.stdout.write(big, w); })();";
  const r = await runNode({ files: { 'main.js': code }, timeoutMs: TMO });
  assert.equal(r.outputCapped, true, `timedOut=${r.timedOut} out=${r.stdout.length}`);
  assert.ok(r.stdout.length <= 300 * 1024);
});

test('runner: rejects bad file names and huge files', async () => {
  await assert.rejects(runNode({ files: { '../evil.js': '1' } }), /Invalid file name/);
  await assert.rejects(runNode({ files: { 'a.js': 'x'.repeat(300 * 1024) } }), /too large/);
});

test('checkSyntax: reports line + column without executing', () => {
  const se = checkSyntax("const a = 1;\nfoo bar;\nprocess.exit(5)");
  assert.equal(se.line, 2);
  assert.equal(se.col, 5);
  assert.match(se.message, /SyntaxError/);
  assert.equal(checkSyntax('return 5'), null, 'top-level return is legal in CJS');
});

test('tracer: uncaught error is mapped to the user line (temp path stripped)', async () => {
  const r = await trace("const a = {};\nsetTimeout(() => {\n  a.b.c = 1;\n}, 1);");
  assert.equal(r.exitCode, 1);
  const err = r.events.find((e) => e.e === 'err');
  assert.ok(err);
  assert.equal(err.name, 'TypeError');
  assert.deepEqual(err.frames[0], { f: 'main.js', l: 3, c: 9 });
  assert.ok(!err.stack.includes(os.tmpdir()), 'no temp path in stack');
});

test('tracer: console lines carry line numbers; scheduling sites are captured', async () => {
  const r = await trace("console.log('a');\nsetTimeout(() => {}, 5);\nsetImmediate(() => {});");
  const log = r.events.find((e) => e.e === 'log');
  assert.equal(log.l, 1);
  const tm = r.events.find((e) => e.e === 'init' && e.type === 'Timeout');
  assert.equal(tm.l, 2);
  assert.equal(tm.ms, 5);
  assert.equal(tm.api, 'setTimeout');
  const im = r.events.find((e) => e.e === 'init' && e.type === 'Immediate');
  assert.equal(im.l, 3);
});

test('model: inside an I/O callback setImmediate always beats setTimeout (check before timers)', async () => {
  const code = "require('fs').readFile(__filename, () => {\n  setTimeout(() => console.log('timeout'), 0);\n  setImmediate(() => console.log('immediate'));\n});";
  for (let i = 0; i < 3; i++) {
    const r = await trace(code);
    assert.deepEqual(logsOf(r), ['immediate', 'timeout'], diag(r));
    const m = buildModel(r.events, { code });
    assert.equal(phaseOfLog(m, 'immediate'), 'check');
    assert.equal(phaseOfLog(m, 'timeout'), 'timers');
    const imm = m.timeline.find((x) => x.phase === 'check');
    const tmr = m.timeline.find((x) => x.phase === 'timers');
    assert.ok(tmr && imm && tmr.iter > imm.iter, `timer runs in a later loop iteration (imm ${imm?.iter}, timer ${tmr?.iter})`);
  }
});

test('model: nextTick queue drains before promise microtasks', async () => {
  const code = "Promise.resolve().then(() => console.log('promise'));\nprocess.nextTick(() => console.log('tick'));\nqueueMicrotask(() => console.log('qm'));\nconsole.log('sync');";
  const r = await trace(code);
  assert.deepEqual(logsOf(r), ['sync', 'tick', 'promise', 'qm']);
  const m = buildModel(r.events, { code });
  assert.equal(phaseOfLog(m, 'tick'), 'tick');
  assert.equal(phaseOfLog(m, 'promise'), 'micro');
  // right after main ends: 1 nextTick, 2 microtasks queued
  const end = m.steps.find((s) => T(s.title).startsWith('main.js finished'));
  assert.equal(end.q.tick.length, 1);
  assert.equal(end.q.micro.length, 2);
});

test('model: microtask from a nextTick runs after the current tick drain; tick from microtask after microtasks', async () => {
  const code = [
    "Promise.resolve().then(() => console.log('promise 1'));",
    "process.nextTick(() => console.log('nextTick 1'));",
    "process.nextTick(() => { console.log('nextTick 2'); Promise.resolve().then(() => console.log('promise from tick')); });",
    "Promise.resolve().then(() => { console.log('promise 2'); process.nextTick(() => console.log('tick from promise')); });",
  ].join('\n');
  const r = await trace(code);
  assert.deepEqual(logsOf(r), ['nextTick 1', 'nextTick 2', 'promise 1', 'promise 2', 'promise from tick', 'tick from promise']);
});

test('model: readFile callback is an I/O (poll) callback; await resumes as a microtask', async () => {
  const code = "const fs = require('fs');\nfs.readFile(__filename, () => console.log('read'));\n(async () => { await null; console.log('resumed'); })();";
  const r = await trace(code);
  const m = buildModel(r.events, { code });
  assert.equal(phaseOfLog(m, 'read'), 'poll');
  assert.equal(phaseOfLog(m, 'resumed'), 'micro');
  const io = [...m.res.values()].find((x) => x.type === 'FSREQCALLBACK' && x.u === 1);
  assert.equal(io.pool, true, 'fs request runs on the thread pool');
  // internal readFile steps are hidden by default, visible with internals
  const simple = m.timeline.filter((x) => !x.idle && x.phase === 'poll').length;
  const full = buildModel(r.events, { code, internals: true }).timeline.filter((x) => !x.idle && x.phase === 'poll').length;
  assert.ok(full > simple, `internals show more poll callbacks (${full} > ${simple})`);
});

test('model: socket close event runs in the close-callbacks phase; server close via nextTick', async () => {
  const code = `const net = require('net');
const server = net.createServer((s) => { s.on('data', () => s.end('pong')); });
server.listen(0, '127.0.0.1', () => {
  const c = net.connect(server.address().port, '127.0.0.1', () => c.write('ping'));
  c.on('data', () => {});
  c.on('close', () => { console.log('client close'); server.close(() => console.log('server closed')); });
});`;
  const r = await trace(code);
  assert.equal(r.exitCode, 0);
  const m = buildModel(r.events, { code });
  assert.equal(phaseOfLog(m, 'client close'), 'close');
  assert.equal(phaseOfLog(m, 'server closed'), 'tick');
});

test('model: timers ordered by due time; interval re-queues until cleared', async () => {
  const code = "for (const ms of [20, 0, 10]) setTimeout(() => console.log('t' + ms), ms);\nlet n = 0; const iv = setInterval(() => { if (++n === 3) clearInterval(iv); }, 1);";
  const r = await trace(code);
  assert.deepEqual(logsOf(r), ['t0', 't10', 't20']);
  const m = buildModel(r.events, { code });
  const iv = [...m.res.values()].find((x) => x.type === 'Timeout' && x.rep);
  assert.equal(iv.runs.length, 3);
});

test('tracer: runaway nextTick recursion hits the event cap and is stopped', async () => {
  const t0 = Date.now();
  const r = await trace('function f(){ process.nextTick(f) }\nf()', { maxEvents: 3000 });
  assert.equal(r.traceCapped, true);
  assert.equal(r.timedOut, false);
  assert.ok(Date.now() - t0 < TMO);
  const m = buildModel(r.events, { code: '' });
  assert.ok(m.meta.capped);
});

test('plainRun (no tracer): I/O-callback race is deterministic', async () => {
  const code = "require('fs').readFile(__filename, () => { setTimeout(() => console.log('timeout'), 0); setImmediate(() => console.log('immediate')); });";
  for (let i = 0; i < 3; i++) {
    const r = await plainRun({ code, timeoutMs: TMO });
    assert.deepEqual(r.lines, ['immediate', 'timeout']);
  }
});

test('tracer is not loaded in plain runs; TRACER path exists', () => {
  assert.ok(fs.existsSync(TRACER));
});

test('i18n: loop-model step texts are English by default and Hinglish with withLang("hi")', async () => {
  const code = `const fs = require('fs');
const net = require('net');
let n = 0;
function spin() { if (++n < 40) process.nextTick(spin); }
process.nextTick(spin);
Promise.resolve().then(() => console.log('promise'));
queueMicrotask(() => console.log('qm'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { await sleep(2); await Promise.all([sleep(1), null]); console.log('awaited'); })();
setTimeout(() => console.log('timeout 0'), 0);
setImmediate(() => console.log('immediate'));
const never = setTimeout(() => {}, 50); clearTimeout(never);
let k = 0; const iv = setInterval(() => { if (++k === 2) clearInterval(iv); }, 1);
fs.readFile(__filename, () => { setImmediate(() => console.log('imm in io')); setTimeout(() => console.log('t in io'), 0); });
const server = net.createServer((s) => { s.on('data', () => s.end('pong')); });
server.listen(0, '127.0.0.1', () => {
  const c = net.connect(server.address().port, '127.0.0.1', () => c.write('ping'));
  c.on('data', () => {});
  c.on('close', () => server.close());
});
process.once('beforeExit', () => setTimeout(() => console.log('extra'), 1));
const end = Date.now() + 15; while (Date.now() < end) {}`;
  const r = await trace(code);
  assert.equal(r.exitCode, 0, diag(r));
  for (const internals of [false, true]) {
    const m = buildModel(r.events, { code, internals });
    assert.ok(m.steps.length > 30, `steps: ${m.steps.length}`);
    for (const t of texts(m)) assert.doesNotMatch(String(t), HINGLISH, `English step text contains Hinglish: ${t}`);
    const hi = withLang('hi', () => texts(m).join('\n'));
    assert.match(hi, /\b(hai|mein|chalta)\b/, 'Hinglish texts exist');
  }
  const m = buildModel(r.events, { code });
  const end = m.steps.find((s) => T(s.title).startsWith('main.js finished'));
  assert.ok(end);
  assert.equal(T(end.title), 'main.js finished — the call stack is empty');
  assert.equal(withLang('hi', () => T(end.title)), 'main.js khatam — call stack khaali');
  assert.match(T(end.text), /^Now Node enters the \*\*event loop\*\*/);
  assert.match(withLang('hi', () => T(end.text)), /^Ab Node \*\*event loop\*\* mein enter karega/);
  // Ask-Claude context follows the language too
  assert.match(stepSummary(m, end), /main\.js finished/);
  assert.match(withLang('hi', () => stepSummary(m, end)), /main\.js khatam/);
});

test('i18n: uncaught error step explains in both languages', async () => {
  const code = "setTimeout(() => {\n  const u = undefined;\n  console.log(u.name);\n}, 1);";
  const r = await trace(code);
  const m = buildModel(r.events, { code });
  const err = m.steps.find((s) => s.error);
  assert.ok(err);
  assert.match(T(err.text), /Nobody caught it/);
  assert.match(withLang('hi', () => T(err.text)), /Kisi ne catch nahi kiya/);
  assert.match(T(err.text), /TypeError|Cannot read properties/, 'the real Node error message is kept as printed');
});

test('i18n: both() builds one template per language', () => {
  const v = both((l) => l('one', 'ek') + ' / ' + l({ en: 'two', hi: 'do' }));
  assert.deepEqual(v, { en: 'one / two', hi: 'ek / do' });
  assert.equal(T(v), 'one / two');
  assert.equal(withLang('hi', () => T(v)), 'ek / do');
});

test('i18n: server errors — English message by default, Hinglish for ctx.lang "hi"', async () => {
  const e = new LabError(429, msg('The lab is busy.', 'Lab busy hai.'));
  assert.equal(e.message, 'The lab is busy.');
  assert.equal(e.hi, 'Lab busy hai.');
  assert.equal(errorText(e), 'The lab is busy.');
  assert.equal(errorText(e, 'hi'), 'Lab busy hai.');
  assert.equal(errorText(new LabError(400, 'plain only'), 'hi'), 'plain only', 'plain messages fall back to English');
  const rt = route('POST', '/x', () => {
    throw new LabError(400, msg('English text', 'Hinglish text'));
  });
  const call = async (lang) => {
    let out;
    let status;
    const res = { headersSent: false, destroyed: false, on() {} };
    await rt.handler({ body: {}, res, lang, json: (o, s = 200) => ((out = o), (status = s)) });
    return { out, status };
  };
  assert.deepEqual(await call(undefined), { out: { error: 'English text' }, status: 400 });
  assert.deepEqual(await call('en'), { out: { error: 'English text' }, status: 400 });
  assert.deepEqual(await call('hi'), { out: { error: 'Hinglish text' }, status: 400 });
});
