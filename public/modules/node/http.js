// Node.js Runtime → HTTP Request Lifecycle.
// Two REAL Node processes (client harness + server running YOUR handler) record every lifecycle event;
// we replay the merged timeline: sequence diagram, layer stack, requests timeline, raw bytes.
import { h, s, page, panel, chip, renderKeyed, explainBox, consoleView, button, rich, loadCss, store, badge, helpTip } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';
import {
  loadNodeCss,
  runController,
  statusLine,
  problemBox,
  field,
  slider,
  presetSelect,
  inferredBadge,
  inspector,
  nodeInfo,
  gantt,
  chartLegend,
  fmtMs,
  fmtBytes,
} from './common.js';

/* ================================================================== presets */
const SIMPLE = `// handler.js — runs inside a real http.Server (server process)
module.exports = (req, res) => {
  console.log('request aayi:', req.method, req.url);
  res.setHeader('content-type', 'text/plain');
  res.end('hello from ' + req.url + '\\n');
};
`;

const PRESETS = [
  {
    id: 'simple-get',
    group: 'Basics',
    title: 'Simple GET → 200',
    code: SIMPLE,
    params: { method: 'GET', path: '/hello', requests: 1, keepAlive: true },
    note: 'Ek request ka poora safar: TCP accept → llhttp parse → `request` event → handler → bytes wire pe → client `response`.',
  },
  {
    id: 'post-body',
    group: 'Basics',
    title: "POST body in chunks (req 'data')",
    code: `// Body ek STREAM hai: 'data' chunks aate hain, phir 'end'
module.exports = (req, res) => {
  let bytes = 0;
  let chunks = 0;
  req.on('data', (chunk) => {
    chunks++;
    bytes += chunk.length;
    console.log('chunk', chunks, '→', chunk.length, 'bytes');
  });
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ bytes, chunks }));
  });
};
`,
    params: { method: 'POST', path: '/upload', bodySize: 48 * 1024, bodyChunks: 3, bodyGapMs: 30, requests: 1, keepAlive: true },
    note: 'Client body 3 writes mein bhejta hai (bina Content-Length → `Transfer-Encoding: chunked`). Server pe har piece `req` ka `data` event banta hai.',
  },
  {
    id: 'keepalive-on',
    group: 'Connections',
    title: 'Keep-alive ON: 3 requests, 1 TCP socket',
    code: SIMPLE,
    params: { method: 'GET', path: '/item', requests: 3, mode: 'sequential', keepAlive: true },
    note: 'Agent free socket ko pool mein rakhta hai → request #2, #3 usi socket pe (naya handshake nahi).',
  },
  {
    id: 'keepalive-off',
    group: 'Connections',
    title: 'Keep-alive OFF: new connection per request',
    code: SIMPLE,
    params: { method: 'GET', path: '/item', requests: 3, mode: 'sequential', keepAlive: false },
    note: '`Connection: close` → har response ke baad socket band, har request ke liye naya TCP connection (C1, C2, C3).',
  },
  {
    id: 'chunked-stream',
    group: 'Response',
    title: 'Streaming response (res.write → chunked)',
    code: `// res.write() multiple baar, Content-Length nahi → Transfer-Encoding: chunked
module.exports = (req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  let n = 0;
  const timer = setInterval(() => {
    n++;
    const ok = res.write('chunk ' + n + '\\n');
    console.log('write', n, '→ returned', ok);
    if (n === 4) {
      clearInterval(timer);
      res.end('bye\\n');
    }
  }, lab.delay); // lab.delay = toolbar ka "handler delay"
};
`,
    params: { method: 'GET', path: '/stream', requests: 1, keepAlive: true, delay: 120 },
    note: 'Har `res.write()` ek chunk (hex size + `\\r\\n` + data + `\\r\\n`) wire pe bhejta hai; client ko `data` events turant milte hain. End mein `0\\r\\n\\r\\n`.',
  },
  {
    id: 'content-length',
    group: 'Response',
    title: 'Content-Length vs chunked (fixed length)',
    code: `// Content-Length pehle se bata diya → chunked framing NAHI lagega
module.exports = (req, res) => {
  const body = 'part-1|part-2|part-3\\n';
  res.writeHead(200, {
    'content-type': 'text/plain',
    'content-length': Buffer.byteLength(body),
  });
  res.write(body.slice(0, 7));
  res.write(body.slice(7, 14));
  res.end(body.slice(14));
};
`,
    params: { method: 'GET', path: '/fixed', requests: 1, keepAlive: true },
    note: 'Raw response bytes compare karo "Streaming" preset se: yahan body bina hex sizes ke seedha jaata hai, client length se end pehchanta hai.',
  },
  {
    id: 'backpressure',
    group: 'Response',
    title: 'Big response: write() → false + drain',
    code: `// 8 MB bhejo, write() ka return value respect karo (backpressure)
module.exports = (req, res) => {
  const chunk = Buffer.alloc(256 * 1024, 'x'); // 256 KB
  let left = 32;                                // 32 × 256 KB = 8 MB
  res.setHeader('content-type', 'application/octet-stream');
  const pump = () => {
    while (left > 0) {
      left--;
      const ok = res.write(chunk);
      if (!ok) {
        console.log('write() false — buffer full, wait for drain (left', left, ')');
        res.once('drain', pump);
        return;
      }
    }
    res.end();
  };
  pump();
};
`,
    params: { method: 'GET', path: '/big', requests: 1, keepAlive: true },
    note: '`res.write()` jab `false` de: socket ka buffer `highWaterMark` se upar. Ruk jao, `drain` pe aage badho — warna memory phoolti hai.',
  },
  {
    id: 'slow-async',
    group: 'Concurrency',
    title: 'Slow ASYNC handler × 3 concurrent (overlap)',
    code: `// await timer = event loop FREE → doosri requests bhi handle hoti rahengi
module.exports = async (req, res) => {
  console.log('start', req.url);
  await lab.sleep(lab.delay); // non-blocking wait
  console.log('done ', req.url);
  res.end('ok ' + req.url + '\\n');
};
`,
    params: { method: 'GET', path: '/slow', requests: 3, mode: 'concurrent', keepAlive: true, delay: 400 },
    note: 'Teeno handlers lagbhag saath start hote hain; wait ke dauraan loop free hai. Total ≈ 1 × delay.',
  },
  {
    id: 'slow-sync',
    group: 'Concurrency',
    title: 'Slow SYNC (CPU-blocking) handler × 3 → serialized!',
    code: `// CPU busy-loop = main thread BLOCKED → koi aur request handle nahi ho sakti
module.exports = (req, res) => {
  console.log('start', req.url);
  const t = Date.now();
  while (Date.now() - t < lab.delay) {} // ❌ blocks the event loop
  console.log('done ', req.url);
  res.end('ok ' + req.url + '\\n');
};
`,
    params: { method: 'GET', path: '/slow', requests: 3, mode: 'concurrent', keepAlive: true, delay: 400 },
    note: 'Client teeno requests saath bhejta hai, par server ek-ek karke handle karta hai. Last client ≈ 3 × delay wait karta hai. "Requests timeline" dekho.',
  },
  {
    id: 'throws',
    group: 'Errors',
    title: 'Handler throws → process crash → socket hang up',
    code: `// Uncaught exception inside the 'request' event = SERVER PROCESS CRASH
module.exports = (req, res) => {
  console.log('handling', req.url);
  const user = undefined;
  res.end('hello ' + user.name); // TypeError!
};
`,
    params: { method: 'GET', path: '/boom', requests: 2, mode: 'sequential', keepAlive: true },
    note: 'Request #1: server crash → client ko `ECONNRESET: socket hang up`. Request #2: koi sun hi nahi raha → `ECONNREFUSED`.',
  },
  {
    id: 'try-catch-500',
    group: 'Errors',
    title: 'Error caught → 500 (server survives)',
    code: `// try/catch → 500 response; process zinda rehta hai
module.exports = (req, res) => {
  try {
    const user = undefined;
    res.end('hello ' + user.name);
  } catch (err) {
    console.error('handler error:', err.message);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'internal' }));
  }
};
`,
    params: { method: 'GET', path: '/boom', requests: 2, mode: 'sequential', keepAlive: true },
    note: 'Dono requests ko `500` milta hai, connection bhi reuse hota hai — crash nahi.',
  },
  {
    id: 'forgot-end',
    group: 'Errors',
    title: 'Forgot res.end() → client hangs',
    code: `// Response kabhi end nahi hua → client wait karta reh jata hai
module.exports = (req, res) => {
  console.log('got', req.url, '— but never responding…');
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.write('partial...');
  // res.end() bhool gaye!
};
`,
    params: { method: 'GET', path: '/hang', requests: 1, keepAlive: true },
    note: 'Headers + partial body aa gaye, par `end` kabhi nahi → client ka `end` event nahi aata. Lab deadline pe request cancel karta hai.',
  },
  {
    id: 'routing-404',
    group: 'Basics',
    title: 'Routing, 404 & headers',
    code: `// Simple router: url + method dekh ke status/headers set karo
module.exports = (req, res) => {
  console.log(req.method, req.url, 'x-demo =', req.headers['x-demo']);
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<h1>home</h1>');
  }
  res.writeHead(404, {
    'content-type': 'application/json',
    'x-powered-by': 'runtime-lab',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({ error: 'not found', path: req.url }));
};
`,
    params: { method: 'GET', path: '/missing?x=1', requests: 1, keepAlive: true, headers: [['x-demo', 'hello'], ['accept', 'application/json']] },
    note: 'Request headers (`x-demo`) handler mein `req.headers` (lowercase keys) se milte hain; response headers raw bytes mein dekho.',
  },
];

const DEFAULTS = { method: 'GET', path: '/', headers: [], bodySize: 0, bodyChunks: 1, bodyGapMs: 30, keepAlive: true, maxSockets: 0, requests: 1, mode: 'sequential', delay: 300 };

/* ================================================================== layers */
const LAYERS = [
  { name: 'your code', c: 'http.request() · response listeners', s: 'handler(req, res)', info: 'Tumhara JavaScript — main thread pe chalta hai. Server side pe ye handler hai, client side pe lab ka harness.' },
  { name: 'http objects', c: 'ClientRequest · IncomingMessage', s: 'IncomingMessage · ServerResponse', info: 'Node ki `lib/_http_*.js` layer: request/response ko streams ki tarah expose karti hai, headers/keep-alive/chunked framing sambhalti hai.' },
  { name: 'llhttp parser', c: 'parses the response (C++)', s: 'parses the request (C++)', info: 'llhttp — C mein likha HTTP/1.1 parser (Node ka built-in). Bytes se request-line, headers, body boundaries nikalta hai aur JS callbacks (`onHeadersComplete`, `onBody`, `onMessageComplete`) chalata hai.' },
  { name: 'net.Socket', c: 'JS stream over the TCP handle', s: 'JS stream over the TCP handle', info: '`net.Socket` = TCP handle ke upar Duplex stream. **Server side pe reads ke liye ye bypass hota hai**: http server `parser.consume(handle)` se bytes seedha C++ parser ko deta hai (isliye server socket pe JS `data` event nahi aata). Writes isi se jaate hain.' },
  { name: 'libuv', c: 'uv_tcp_t · epoll / kqueue / IOCP', s: 'uv_tcp_t · poll phase', info: 'libuv TCP handle (`uv_tcp_t`) ko OS ke readiness/completion API (Linux epoll, macOS kqueue, Windows IOCP) pe register karta hai. Event loop ke **poll phase** mein accept/read callbacks chalte hain. Writes: pehle `uv_try_write` (turant), baaki queue.' },
  { name: 'kernel TCP', c: 'send / recv buffers', s: 'listen backlog · buffers', info: 'OS kernel: 3-way handshake, retransmits, send/receive buffers, listen backlog — sab yahin. Node ko sirf "readable/writable" notifications milti hain.' },
];

// Which layers are active for each event kind (INFERRED from the event type — JS can't see inside libuv/kernel).
const LMAP = {
  listen: { s: [4, 5], dir: 'down', note: 'socket() → bind() → listen()' },
  cagent: { c: [0, 1] },
  creq: { c: [0, 1] },
  csocket: { c: [1, 3] },
  craw: { c: [1, 3, 4, 5], dir: 'down', wire: true },
  sconn: { s: [5, 4, 3], dir: 'up', wire: true },
  cconnect: { c: [5, 4, 3], dir: 'up' },
  cfinish: { c: [1, 3] },
  sreq: { s: [5, 4, 2, 1, 0], bypass: [3], dir: 'up' },
  hstart: { s: [0] },
  log: { s: [0] },
  hret: { s: [0] },
  hthrow: { s: [0] },
  hsettle: { s: [0] },
  sdata: { s: [5, 4, 2, 1], bypass: [3], dir: 'up' },
  sbodyend: { s: [2, 1], bypass: [3] },
  send: { s: [1, 0] },
  saborted: { s: [1] },
  swhead: { s: [0, 1] },
  simplicit: { s: [1] },
  swrite: { s: [0, 1, 3] },
  send2: { s: [0, 1, 3] },
  sraw: { s: [1, 3, 4, 5], dir: 'down', wire: true },
  sdrain: { s: [3, 1] },
  sfinish: { s: [1, 3] },
  srclose: { s: [1] },
  cbytes: { c: [5, 4, 3, 2], dir: 'up', wire: true },
  cresponse: { c: [2, 1, 0], dir: 'up' },
  cdata: { c: [2, 1, 0], dir: 'up' },
  cend: { c: [1, 0] },
  caborted: { c: [1, 0] },
  cfree: { c: [1, 3] },
  cfin: { c: [5, 4, 3], dir: 'up', wire: true },
  sfin: { s: [5, 4, 3], dir: 'up', wire: true },
  cclose: { c: [3, 4, 5] },
  ssclose: { s: [3, 4, 5] },
  cerror: { c: [1, 0] },
  serror: { s: [3, 2] },
  crash: { s: [0] },
  shutdown: { s: [4, 5] },
  sclosed: { s: [4] },
  sexit: { s: [] },
};

/* ================================================================== step building */
const SKIP = new Set(['clock', 'spawn', 'sstderr', 'stimeout']);
const MERGE = new Set(['craw', 'sraw', 'cbytes']);

function kindOf(e) {
  switch (e.k) {
    case 'hstart': case 'hret': case 'log': case 'creq': case 'cagent': case 'swhead': case 'simplicit': case 'swrite': case 'send2': case 'cresponse': case 'cend': case 'send': case 'cdone':
      return 'stack';
    case 'hsettle':
      return e.ok ? 'micro' : 'err';
    case 'cclose': case 'ssclose': case 'cfin': case 'sfin': case 'srclose': case 'shutdown': case 'sclosed':
      return 'close';
    case 'cerror': case 'crash': case 'hthrow': case 'serror': case 'cdeadline': case 'skill': case 'badHandler': case 'saborted': case 'caborted':
      return 'err';
    case 'sexit':
      return e.code ? 'err' : 'close';
    case 'sdrain':
      return 'micro';
    default:
      return 'io';
  }
}

/** Raw events → player steps (consecutive byte writes/reads of the same request merged). */
function buildSteps(res, code) {
  const evs = res.events.filter((e) => !SKIP.has(e.k));
  const merged = [];
  for (const e of evs) {
    const last = merged[merged.length - 1];
    if (last && MERGE.has(e.k) && last.k === e.k && last.r === e.r && last.conn === e.conn && e.ms - last.ms < 3) {
      last.n += e.n;
      last.parts++;
      last.text = (last.text || '') + (e.text || '');
      last.cut = last.cut || e.cut;
      last.connected = last.connected === false ? false : e.connected;
      last.msEnd = e.ms;
      last.chunks.push({ text: e.text || '' });
      continue;
    }
    merged.push({ ...e, parts: 1, chunks: [{ text: e.text || '' }] });
  }
  const handlerLine = (() => {
    const lines = code.split('\n');
    const i = lines.findIndex((l) => /module\.exports|exports\.handler/.test(l));
    return i >= 0 ? i + 1 : null;
  })();
  const reqInfo = new Map(res.requests.map((q) => [q.r, q]));
  const crashLine = res.errors[0]?.frames?.find((f) => f.f === 'handler.js')?.l ?? null;

  // incremental state snapshots
  const reqState = new Map();
  const connState = new Map();
  const sentReq = new Map(); // r → bytes written so far (client)
  let logs = 0;
  const steps = [];
  merged.forEach((e, i) => {
    const kind = kindOf(e);
    const st = { i, ...e, kind };
    // ---- request state
    // once the CLIENT saw the end (or an error) the request is finished from the user's point of view
    const setR = (state, k = kind) => {
      if (e.r == null) return;
      const prev = reqState.get(e.r);
      if (prev && prev.final && e.k !== 'cerror') return;
      reqState.set(e.r, { state, kind: k, final: e.k === 'cend' || e.k === 'cerror' });
    };
    switch (e.k) {
      case 'creq': setR('created'); break;
      case 'csocket': setR(e.reused ? 'socket reused' : 'connecting…', 'io'); break;
      case 'craw': setR('sending bytes', 'io'); sentReq.set(e.r, (sentReq.get(e.r) || 0) + e.n); break;
      case 'cfinish': setR('sent · waiting', 'io'); break;
      case 'sreq': setR("server: 'request'", 'io'); break;
      case 'hstart': setR('handler running', 'stack'); break;
      case 'hret': setR(e.async ? 'handler awaiting…' : 'handler returned', e.async ? 'micro' : 'stack'); break;
      case 'hthrow': setR('handler threw!', 'err'); break;
      case 'swrite': setR('streaming response', 'io'); break;
      case 'send2': setR('res.end() called', 'stack'); break;
      case 'sfinish': setR('flushed to OS', 'io'); break;
      case 'cresponse': setR(`headers ${e.status}`, 'io'); break;
      case 'cdata': setR('receiving body', 'io'); break;
      case 'cend': setR(`done ✓ ${reqInfo.get(e.r)?.status ?? ''}`, 'ok'); break;
      case 'cerror': setR(`error ${e.code || ''}`, 'err'); break;
      default:
    }
    // ---- connection state
    if (e.c != null) {
      const prev = connState.get(e.c);
      const who = e.r != null ? ` · #${e.r}` : prev?.who || '';
      const set = (state, kind) => connState.set(e.c, { state: state + (kind === 'close' ? '' : who), kind, who: e.r != null ? ` · #${e.r}` : prev?.who || '' });
      if (e.k === 'csocket') set(e.reused ? 'reused' : 'connecting', e.reused ? 'ok' : 'io');
      else if (e.k === 'sconn' || e.k === 'cconnect') set('open', 'io');
      else if (e.k === 'cfree') connState.set(e.c, e.ka ? { state: 'idle in pool', kind: 'check' } : { state: 'free → destroy', kind: 'close' });
      else if (e.k === 'cclose' || e.k === 'ssclose') connState.set(e.c, { state: 'closed', kind: 'close' });
      else if (!prev) set('open', 'io');
    }
    if (e.k === 'log') logs++;
    st.reqs = [...reqState.entries()].map(([r, v]) => ({ r, ...v }));
    st.conns = [...connState.entries()].map(([c, v]) => ({ c, ...v }));
    st.logs = logs;
    st.lmap = LMAP[e.k] || null;
    // bytes written before TCP connect only sit in net.Socket's writable buffer (not yet in libuv/kernel)
    if (e.k === 'craw' && e.connected === false) st.lmap = { c: [1, 3], dir: 'down' };
    // ---- editor line
    if (e.k === 'log') st.line = e.l ?? null;
    else if (e.k === 'crash') st.line = crashLine;
    else if (e.k === 'hthrow') st.line = crashLine ?? e.l ?? handlerLine;
    else if (e.l != null && (e.k === 'swrite' || e.k === 'send2' || e.k === 'swhead' || e.k === 'simplicit')) st.line = e.l;
    else if (e.k === 'hstart' || e.k === 'hret' || e.k === 'hsettle') st.line = e.l ?? handlerLine;
    else st.line = null;
    // first craw of a request = headers; later = body
    if (e.k === 'craw') st.first = sentReq.get(e.r) === e.n;
    const ex = explain(st, res, reqInfo);
    st.title = ex.title;
    st.expl = ex.text;
    st.icon = ex.icon;
    st.label = shortLabel(st);
    steps.push(st);
  });
  return steps;
}

function shortLabel(e) {
  const t = (x, n = 34) => (String(x).length > n ? String(x).slice(0, n - 1) + '…' : String(x));
  switch (e.k) {
    case 'listen': return `listen 127.0.0.1:${e.port}`;
    case 'cagent': return `new Agent({ keepAlive: ${e.keepAlive} })`;
    case 'creq': return `http.request ${e.method} ${t(e.path, 18)}`;
    case 'csocket': return e.reused ? 'socket REUSED (keep-alive)' : 'new socket → connect()';
    case 'craw': return e.first ? `write request (${e.n} B)` : `write body (${e.n} B)`;
    case 'sconn': return "'connection' (accept)";
    case 'cconnect': return "'connect' ✓ TCP open";
    case 'cfinish': return "req 'finish' (all sent)";
    case 'sreq': return `'request' ${e.method} ${t(e.url, 16)}`;
    case 'hstart': return 'handler() starts';
    case 'hret': return `handler returned (${fmtMs(e.dur)})${e.async ? ' · Promise pending' : ''}`;
    case 'hthrow': return `throw ${e.name || 'Error'}!`;
    case 'hsettle': return e.ok ? 'async handler resolved' : 'async handler REJECTED';
    case 'log': return `console: ${t(e.text, 30)}`;
    case 'sdata': return `req 'data' ${fmtBytes(e.n)}`;
    case 'sbodyend': return 'body complete (parser)';
    case 'send': return "req 'end'";
    case 'saborted': return "req 'aborted'";
    case 'swhead': return `writeHead(${e.status})`;
    case 'simplicit': return `implicit headers (${e.status})`;
    case 'swrite': return `res.write(${fmtBytes(e.n)}) → ${e.ret}`;
    case 'send2': return `res.end(${e.n ? fmtBytes(e.n) : ''})`;
    case 'sraw': return `send response bytes`;
    case 'sdrain': return "res 'drain'";
    case 'sfinish': return "res 'finish'";
    case 'srclose': return "res 'close'";
    case 'cbytes': return `socket 'data' ${fmtBytes(e.n)}`;
    case 'cresponse': return `'response' ${e.status} ${e.msg || ''}`;
    case 'cdata': return `res 'data' ${fmtBytes(e.n)}`;
    case 'cend': return "res 'end' ✓";
    case 'caborted': return "res 'aborted'";
    case 'cfree': return e.ka ? 'socket → Agent pool (idle)' : "'free' → destroy (no keep-alive)";
    case 'cfin': return 'FIN received (server ended)';
    case 'sfin': return 'FIN received (client ended)';
    case 'cclose': return "socket 'close'";
    case 'ssclose': return "socket 'close'";
    case 'cerror': return `error ${e.code || e.msg || ''}`;
    case 'serror': return `${e.where} error ${e.code || ''}`;
    case 'crash': return `💥 uncaught ${e.name}`;
    case 'cdeadline': return 'lab deadline: give up';
    case 'cdone': return 'all requests finished';
    case 'shutdown': return 'lab: shutdown → server.close()';
    case 'sclosed': return "server 'close'";
    case 'sexit': return `process exit (code ${e.code ?? e.signal})`;
    case 'skill': return 'lab: kill server';
    case 'badHandler': return 'handler not a function';
    case 'cend2': return 'run complete';
    default: return e.k;
  }
}

/* ================================================================== explanations (Hinglish) */
function explain(e, res, reqInfo) {
  const q = e.r != null ? reqInfo.get(e.r) : null;
  const R = e.r != null ? `Request #${e.r}` : '';
  const C = e.c != null ? ` (connection C${e.c})` : '';
  const ms = (x) => fmtMs(x);
  switch (e.k) {
    case 'listen':
      return { icon: '👂', title: 'Server listening', text: `Server process ne \`server.listen(0, '127.0.0.1')\` kiya → libuv ne kernel se \`socket() → bind() → listen()\` karwaya. Port \`0\` diya tha, isliye OS ne free (ephemeral) port **${e.port}** diya. Ab kernel is port pe aane wale connections ko **backlog** queue mein rakhega. Defaults: \`keepAliveTimeout\` ${e.kaTimeout} ms, \`headersTimeout\` ${e.headersTimeout} ms, \`requestTimeout\` ${e.requestTimeout} ms.` };
    case 'cagent':
      return { icon: '🧰', title: 'Client: http.Agent', text: `Client ne \`new http.Agent({ keepAlive: ${e.keepAlive}${e.maxSockets ? `, maxSockets: ${e.maxSockets}` : ''} })\` banaya. Agent = **socket pool manager**: request ko socket deta hai, aur ${e.keepAlive ? 'response ke baad free socket ko pool mein rakhta hai (agli request ke liye).' : 'keep-alive off hai, toh response ke baad socket destroy kar deta hai.'}` };
    case 'creq':
      return { icon: '📝', title: `${R}: http.request()`, text: `Client ne \`http.request({ method: '${e.method}', path: '${e.path}' })\` call kiya → ek **ClientRequest** object bana.${e.body ? ` Body: ${fmtBytes(e.body)} (${e.chunks} write${e.chunks > 1 ? 's' : ''}).` : ''} Abhi network pe kuch nahi gaya — pehle Agent se socket milega (agle tick mein).` };
    case 'csocket':
      return e.reused
        ? { icon: '♻️', title: `${R}: socket REUSED${C}`, text: `**Keep-alive ka fayda!** Agent ke pool mein pichli request ka free socket pada tha → wahi mil gaya. Naya TCP handshake nahi, naya \`'connection'\` event bhi nahi — bytes seedha bhej sakte hain.` }
        : { icon: '🔌', title: `${R}: new socket`, text: `Agent ke paas free socket nahi tha → \`net.connect()\` se naya TCP socket. Connect **async** hai: kernel SYN bhejega, jawab aane tak JS aage badhta rehta hai.` };
    case 'craw': {
      const queued = e.connected === false;
      const what = e.first ? 'request line + headers' + (e.parts > 1 ? ' (+ body pieces)' : '') : `body ${e.parts > 1 ? `(${e.parts} pieces: chunk-size line + data + \\r\\n)` : 'chunk'}`;
      return { icon: '📤', title: `${R}: client writes ${fmtBytes(e.n)}`, text: `Client ne socket pe **${e.n} bytes** likhe — ${what}. ${queued ? 'TCP connect abhi pending hai, toh ye bytes pehle `net.Socket` ke **writable buffer** mein queue hue; connect hote hi kernel ko jayenge.' : 'Bytes `net.Socket` → libuv (`uv_try_write`) → kernel send buffer → loopback.'} **Raw bytes** panel mein exact text dekho.` };
    }
    case 'sconn':
      return { icon: '🤝', title: `Server: 'connection'${C}`, text: `3-way handshake (SYN → SYN-ACK → ACK) **kernel ne khud** kiya aur connection backlog mein rakha. Server ke event loop ke **poll phase** mein libuv ne listening socket "readable" dekha → \`accept()\` → Node ne naya \`net.Socket\` banaya → \`'connection'\` event. HTTP server ne turant is socket ko **llhttp parser** se jod diya.` };
    case 'cconnect':
      return { icon: '✅', title: `Client: 'connect'${C}`, text: `Client side TCP connect complete (client ke poll phase mein socket writable hua). Buffer mein pade request bytes ab flush ho jayenge.` };
    case 'cfinish':
      return { icon: '📨', title: `${R}: request 'finish'`, text: `Client ne poori request (headers + body) socket ko de di. Ab response ka intezaar — client ka event loop free hai.` };
    case 'sreq': {
      const nth = e.nth > 1 ? ` Ye is connection pe **${e.nth}th request** hai (keep-alive reuse).` : '';
      return { icon: '📬', title: `${R}: server 'request' event`, text: `Bytes kernel → libuv read → seedha **C++ llhttp parser** (server socket \`parser.consume()\` se consumed hai — JS \`'data'\` path bypass). Request line \`${e.method} ${e.url} HTTP/${e.hv}\` + headers (\`\\r\\n\\r\\n\` tak) parse hote hi parser ne **IncomingMessage** (\`req\`) + **ServerResponse** (\`res\`) banaye aur \`'request'\` emit kiya.${nth} Dhyan do: body abhi aana baaki ho sakta hai!` };
    }
    case 'hstart':
      return { icon: '▶️', title: `${R}: your handler runs`, text: `Tumhara \`handler(req, res)\` ab **server ke main thread** pe chal raha hai — parser ke \`onHeadersComplete\` callback ke **andar hi, synchronously**. Jab tak ye sync code chalega, server ka event loop kuch aur nahi kar sakta (na naye connections, na doosri requests).` };
    case 'hret':
      return e.async
        ? { icon: '⏳', title: `${R}: handler returned a Promise`, text: `Handler ka sync hissa **${ms(e.dur)}** mein khatam, Promise pending hai (\`await\`). Ab event loop **free** hai → doosri requests/connections handle ho sakti hain. Response baad mein jayega.` }
        : { icon: '↩️', title: `${R}: handler returned (${ms(e.dur)})`, text: `Handler function return ho gaya — main thread **${ms(e.dur)}** busy raha.${e.dur > 50 ? ' **Itni der event loop blocked tha** — doosre clients ke bytes kernel buffer mein pade intezaar kar rahe the!' : ''} ${q && q.tEndCall != null && q.tEndCall <= e.ms + 1e-9 ? '' : 'Agar `res.end()` abhi tak nahi hua, toh connection open hai — timer/callback baad mein response bhejega.'}` };
    case 'hthrow':
      return { icon: '💣', title: `${R}: handler THREW ${e.name || ''}`, text: `Handler ne exception throw kiya: \`${e.msg}\`. Ye \`'request'\` event (parser callback) ke andar se bahar gaya — koi catch nahi → **uncaught exception**.` };
    case 'crash':
      return { icon: '💥', title: 'Server process crashed', text: `**${e.name}: ${e.msg}** — kisi ne catch nahi kiya, toh Node ne error print karke **poora server process** band kar diya (exit code 1). Kernel us process ke saare sockets band karega → clients ko \`ECONNRESET\` / \`ECONNREFUSED\`. Fix: \`try/catch\` → \`500\` (agla preset).` };
    case 'hsettle':
      return e.ok
        ? { icon: '✔️', title: `${R}: async handler resolved`, text: `Handler ka Promise resolve hua (\`await\` ke baad wala code microtask/timer se chala).` }
        : { icon: '💥', title: `${R}: async handler rejected`, text: `Async handler ka Promise reject hua: \`${e.msg}\`. Kisi ne \`.catch()\` nahi kiya → **unhandledRejection** → Node 15+ mein process crash.` };
    case 'log':
      return { icon: '🖨', title: `console.${e.lv === 'error' ? 'error' : 'log'} (line ${e.l ?? '?'})`, text: `Handler ka output: \`${String(e.text).slice(0, 160)}\`. (Lab console ko patch karta hai, isliye ye stdout pipe se nahi, trace se aata hai — line number ke saath.)` };
    case 'sdata':
      return { icon: '🧩', title: `${R}: req 'data' ${fmtBytes(e.n)}`, text: `llhttp ne body ka ek piece **${fmtBytes(e.n)}** \`IncomingMessage\` mein push kiya (total ab tak ${fmtBytes(e.total)}). Body ek **stream** hai: TCP reads ke hisaab se tukdon mein aati hai — tumhara \`req.on('data')\` listener har piece pe chalta hai.` };
    case 'sbodyend':
      return { icon: '🏁', title: `${R}: body complete (parser)`, text: `Parser ne message ka end dekha (${e.total ? `${fmtBytes(e.total)} body` : 'koi body nahi'}) → \`req.push(null)\`. Ab stream ka \`'end'\` aayega — jab koi body padh le (ya Node khud dump kare).` };
    case 'send':
      return { icon: '🔚', title: `${R}: req 'end'`, text: `\`req\` stream ka \`'end'\` — poori body consume ho gayi (${fmtBytes(e.total)}). Agar handler body nahi padhta, toh Node response ke baad baaki body ko **dump** kar deta hai.` };
    case 'saborted':
      return { icon: '⚠️', title: `${R}: request aborted`, text: 'Client ne request poori hone se pehle connection tod diya.' };
    case 'swhead':
      return { icon: '🏷', title: `${R}: res.writeHead(${e.status})`, text: `Status **${e.status} ${e.msg || ''}** + headers set hue${e.chunked ? ' — Content-Length nahi hai, toh **chunked** encoding use hogi' : ''}. Headers abhi memory mein hain; pehle \`write()\`/\`end()\` ke saath status line + headers ek saath socket pe jaayenge.` };
    case 'simplicit':
      return { icon: '🏷', title: `${R}: implicit headers (${e.status})`, text: `Tumne \`writeHead()\` nahi bulaya, toh pehle \`write()/end()\` pe Node ne khud \`writeHead(${e.status})\` kiya ("implicit header"). ${e.chunked ? '`Transfer-Encoding: chunked` lagega.' : '`end(data)` ek saath mila, isliye Node ne **Content-Length** khud calculate kiya.'} ${e.ka ? 'Connection keep-alive rahega.' : '`Connection: close`.'}` };
    case 'swrite':
      return e.ret
        ? { icon: '✍️', title: `${R}: res.write(${fmtBytes(e.n)}) → true`, text: `Body ka piece socket ko diya. Return \`true\` = buffer (${fmtBytes(e.wl)}) highWaterMark (${fmtBytes(e.hw)}) se neeche — aur likhte raho.${e.chunked ? ' Chunked mode: wire pe `<hex size>\\r\\n<data>\\r\\n` jayega.' : ''}` }
        : { icon: '🚦', title: `${R}: res.write() → FALSE (backpressure!)`, text: `Write ke baad socket ke user-space buffer mein **${fmtBytes(e.wl)}** pade hain (jo abhi kernel ko nahi gaye) — ye \`writableHighWaterMark\` (${fmtBytes(e.hw)}) se zyada hai. ${e.n >= e.hw ? `Yahan ek hi chunk (${fmtBytes(e.n)}) limit se bada hai, isliye turant \`false\`.` : 'Matlab kernel ka send buffer bhar chuka hai (client utni tezi se nahi padh raha).'} Data phir bhi queue ho gaya (lost nahi hua), par signal hai: **ruk jao**, \`'drain'\` ka wait karo — warna memory phoolti jayegi.` };
    case 'send2':
      return { icon: '🏁', title: `${R}: res.end(${e.n ? fmtBytes(e.n) : ''})`, text: `Response complete mark hua${e.chunked ? ' → chunked mode mein last chunk `0\\r\\n\\r\\n` jayega' : ''}. Bytes socket ke through kernel ko jaate hain. ${e.ka ? 'Keep-alive: socket open rahega agli request ke liye.' : 'Keep-alive nahi → response ke baad server socket band karega.'}` };
    case 'sraw':
      return { icon: '📤', title: `${R}: server sends ${fmtBytes(e.n)}`, text: `Server ne socket pe **${e.n} bytes** likhe${e.parts > 1 ? ` (${e.parts} writes, cork/uncork se ek saath)` : ''} → libuv \`uv_try_write\` (jitna turant jaa sake) → kernel send buffer → loopback TCP → client ka kernel.` };
    case 'sdrain':
      return { icon: '🚰', title: `${R}: res 'drain'`, text: 'Buffer khali hua (kernel ne data le liya) → `drain` event. Ab dobara `write()` karna safe hai.' };
    case 'sfinish':
      return { icon: '📦', title: `${R}: res 'finish'`, text: `Server side pe saara response data **OS ko de diya** gaya. Iska matlab ye **nahi** ki client ne padh liya — bas Node ka kaam khatam.` };
    case 'srclose':
      return { icon: '🔒', title: `${R}: res 'close'`, text: `ServerResponse ka \`'close'\` — is response ka lifecycle khatam${e.finished ? ' (poora bheja gaya)' : ' (**poora bheje bina** — connection toot gaya!)'}.` };
    case 'cbytes':
      return { icon: '📥', title: `${R}: client socket 'data' ${fmtBytes(e.n)}`, text: `Client ke kernel ne bytes receive kiye → client loop ke **poll phase** mein libuv ne read kiya → \`net.Socket\` ka \`'data'\` event${e.parts > 1 ? ` (${e.parts} reads)` : ''} → client ka llhttp parser inhe parse karta hai.` };
    case 'cresponse':
      return { icon: '📩', title: `${R}: 'response' ${e.status}`, text: `Client ke parser ne status line + headers parse kiye → \`IncomingMessage\` → \`'response'\` event: **${e.status} ${e.msg || ''}** (HTTP/${e.hv}). Body abhi stream hogi.` };
    case 'cdata':
      return { icon: '🧩', title: `${R}: response 'data' ${fmtBytes(e.n)}`, text: `Response body ka piece client code ko mila (total ${fmtBytes(e.total)}).` };
    case 'cend':
      return { icon: '🎉', title: `${R}: response 'end' ✓`, text: `Poora response mil gaya — **${fmtBytes(e.total)}** body. Request start se ab tak **${ms(q && q.tStart != null ? e.ms - q.tStart : null)}**.${q?.handlerMs != null ? ` Isme server handler ka sync time ${ms(q.handlerMs)} tha.` : ''}` };
    case 'caborted':
      return { icon: '⚠️', title: `${R}: response aborted`, text: 'Response poora aane se pehle connection toot gaya.' };
    case 'cfree':
      return e.ka
        ? { icon: '🅿️', title: `Socket free → Agent pool${C}`, text: 'Response khatam, socket **idle** hai → Agent ne pool mein park kiya. Agli request isi socket ko reuse karegi (server ka `keepAliveTimeout` khatam hone se pehle).' }
        : { icon: '🗑', title: `Socket free → destroy${C}`, text: "Keep-alive off hai, isliye Agent ne free socket ko pool mein nahi rakha — destroy kar diya." };
    case 'cfin':
      return { icon: '👋', title: `Client: FIN received${C}`, text: "Server ne apni taraf se connection band kiya (TCP FIN) → client socket ka `'end'` event." };
    case 'sfin':
      return { icon: '👋', title: `Server: FIN received${C}`, text: "Client ne apni taraf se connection band kiya (TCP FIN) → server socket ka `'end'`." };
    case 'cclose':
    case 'ssclose':
      return { icon: '🔒', title: `${e.k === 'cclose' ? 'Client' : 'Server'} socket 'close'${C}`, text: `TCP socket poori tarah band${e.hadError ? ' (**error ke saath**)' : ''}. libuv \`uv_close()\` ka callback event loop ke **close callbacks phase** mein chala → \`'close'\` event. ${e.k === 'ssclose' && e.total != null ? `Is connection pe server ne total ${fmtBytes(e.total)} bheje.` : ''}` };
    case 'cerror': {
      const why = e.code === 'ECONNRESET' ? 'Server ne connection **abruptly tod diya** (process crash / socket destroy) — response aane se pehle. Yahi famous **"socket hang up"** hai.' : e.code === 'ECONNREFUSED' ? 'Port pe koi **listen hi nahi kar raha** (server process mar chuka hai) → kernel ne RST bheja.' : /deadline/.test(e.msg || '') ? 'Server ne time pe response complete nahi kiya — lab ne request cancel ki.' : '';
      return { icon: '❌', title: `${R}: client error ${e.code || ''}`, text: `\`${e.code || ''} ${e.msg || ''}\` — ${why}` };
    }
    case 'serror':
      return { icon: '⚠️', title: `Server ${e.where} error`, text: `\`${e.code || ''} ${e.msg || ''}\`${e.where === 'clientError' ? ' — parser ko invalid/adhoori request mili (ya connection beech mein toota). Node `400 Bad Request` bhejta hai.' : ''}` };
    case 'cdeadline':
      return { icon: '⏰', title: 'Lab deadline', text: `Kuch requests ka response time pe complete nahi hua (${e.open} open). Lab ne unhe cancel kiya — real client mein ye \`timeout\` hota. Handler mein \`res.end()\` bhool gaye?` };
    case 'cdone':
      return { icon: '🏁', title: 'Client: all requests done', text: 'Saari requests khatam. Ab lab cleanup karega: Agent destroy (idle sockets band) → server ko shutdown message.' };
    case 'shutdown':
      return { icon: '🧹', title: 'Lab: server.close()', text: `Lab ne server ko band karne ko kaha: \`server.close()\` (naye connections band) + \`closeAllConnections()\` (${e.open} open). Ye real lifecycle ka hissa nahi — sirf cleanup.` };
    case 'sclosed':
      return { icon: '🧹', title: "Server 'close'", text: 'Listening socket band, saare connections khatam → server ka `close` callback.' };
    case 'sexit':
      return e.code
        ? { icon: '☠️', title: `Server process exited (code ${e.code})`, text: 'Server process non-zero code se band hua (crash). Client ne ye `child_process` ke `exit` event se dekha.' }
        : { icon: '🔚', title: 'Server process exited (0)', text: 'Event loop mein koi kaam nahi bacha (koi handle open nahi) → process normally exit hua.' };
    case 'skill':
      return { icon: '🔪', title: 'Lab killed the server', text: 'Server shutdown ke baad bhi exit nahi hua — shayad handler ka koi timer/interval abhi bhi chal raha tha (loop zinda). Lab ne process kill kiya.' };
    case 'badHandler':
      return { icon: '⚠️', title: 'handler.js export galat hai', text: `\`module.exports\` function hona chahiye: \`module.exports = (req, res) => { … }\` (mila: ${e.got}).` };
    case 'cend2':
      return { icon: '✅', title: 'Run complete', text: `Client process bhi khatam. ${res.server?.crashed ? 'Server **crash** hua tha — upar error dekho.' : 'Sab saaf band hua.'}` };
    default:
      return { icon: '•', title: e.k, text: '' };
  }
}

/* ================================================================== sequence diagram (SVG) */
function seqDiagram(host, { onPick }) {
  const head = h('div', { class: 'nx-http-seqhead' });
  const scroll = h('div', { class: 'nx-http-seq' });
  host.append(head, scroll);
  let steps = [];
  let rows = [];
  let cur = -1;
  let lastW = 0;
  let geo = null;
  let ys = [];
  const ROW = 24;
  const GAP = 18;

  function geometry() {
    const W = Math.max(520, scroll.clientWidth || host.clientWidth || 700);
    const timeW = 58;
    const Lw = Math.max(150, Math.min(270, Math.floor((W - timeW - 150) / 2)));
    const xC = timeW + Lw;
    const xS = W - Lw;
    return { W, timeW, Lw, xC, xS };
  }

  function drawHead() {
    const g = geo;
    const svg = s('svg', { width: g.W, height: 40, viewBox: `0 0 ${g.W} 40` });
    svg.append(
      s('text', { x: 8, y: 24, class: 'nx-http-lanesub' }, 'ms'),
      s('text', { x: g.xC, y: 17, class: 'nx-http-lanehead', 'text-anchor': 'end' }, 'CLIENT process'),
      s('text', { x: g.xC, y: 32, class: 'nx-http-lanesub', 'text-anchor': 'end' }, 'http.request · Agent'),
      s('text', { x: (g.xC + g.xS) / 2, y: 17, class: 'nx-http-lanehead', 'text-anchor': 'middle' }, 'kernel · TCP'),
      s('text', { x: (g.xC + g.xS) / 2, y: 32, class: 'nx-http-lanesub', 'text-anchor': 'middle' }, '127.0.0.1 loopback'),
      s('text', { x: g.xS, y: 17, class: 'nx-http-lanehead' }, 'SERVER process'),
      s('text', { x: g.xS, y: 32, class: 'nx-http-lanesub' }, 'http.Server · your handler')
    );
    head.replaceChildren(svg);
  }

  function arrowOf(e) {
    switch (e.k) {
      case 'craw': return { from: 'c', label: fmtBytes(e.n), kind: 'io' };
      case 'sraw': return { from: 's', label: fmtBytes(e.n), kind: 'io' };
      case 'sconn': return { from: 'c', label: 'SYN · SYN-ACK · ACK', kind: 'io', dashed: true };
      case 'cfin': return { from: 's', label: 'FIN', kind: 'close', dashed: true };
      case 'sfin': return { from: 'c', label: 'FIN', kind: 'close', dashed: true };
      case 'cerror': return e.code === 'ECONNRESET' ? { from: 's', label: 'RST', kind: 'err', dashed: true } : e.code === 'ECONNREFUSED' ? { from: 's', label: 'RST (refused)', kind: 'err', dashed: true } : null;
      default: return null;
    }
  }

  function draw() {
    geo = geometry();
    lastW = geo.W;
    drawHead();
    const g = geo;
    // Rows are event-indexed (not time-scaled); long quiet periods get an explicit "gap" band.
    const total = steps.length ? steps[steps.length - 1].ms - steps[0].ms : 0;
    const thr = Math.max(25, total * 0.06);
    ys = [];
    const gaps = [];
    let y = 4;
    steps.forEach((e, i) => {
      if (i > 0 && e.ms - steps[i - 1].ms > thr) {
        gaps.push({ y, dt: e.ms - steps[i - 1].ms });
        y += GAP;
      }
      ys.push(y);
      y += ROW;
    });
    const H = y + 6;
    const svg = s('svg', { width: g.W, height: H, viewBox: `0 0 ${g.W} ${H}` });
    svg.append(s('rect', { x: g.xC, y: 0, width: g.xS - g.xC, height: H, class: 'nx-http-mid' }));
    svg.append(s('line', { x1: g.xC, x2: g.xC, y1: 0, y2: H, class: 'nx-http-lane' }));
    svg.append(s('line', { x1: g.xS, x2: g.xS, y1: 0, y2: H, class: 'nx-http-lane' }));
    for (const gp of gaps) {
      const gy = gp.y + GAP / 2;
      svg.append(s('line', { x1: 8, x2: g.W - 8, y1: gy, y2: gy, class: 'nx-http-gapline' }));
      const lbl = `··· ${fmtMs(gp.dt)} — koi event nahi ···`;
      svg.append(s('rect', { x: (g.xC + g.xS) / 2 - lbl.length * 3.3 - 6, y: gy - 8, width: lbl.length * 6.6 + 12, height: 16, rx: 8, class: 'nx-http-gappill' }));
      svg.append(s('text', { x: (g.xC + g.xS) / 2, y: gy + 4, class: 'nx-http-gaptext', 'text-anchor': 'middle' }, lbl));
    }
    const maxChars = Math.floor((g.Lw - 22) / 6.6);
    rows = steps.map((e, i) => {
      const y = ys[i];
      const cy = y + ROW / 2;
      const side = e.s === 'c' ? 'c' : 's';
      const lx = side === 'c' ? g.xC : g.xS;
      const row = s('g', { class: `nx-http-row k-${e.kind}`, 'data-i': i });
      row.append(s('rect', { x: 0, y, width: g.W, height: ROW, class: 'nx-http-rowbg' }));
      row.append(s('rect', { x: 0, y: y + 3, width: 3, height: ROW - 6, class: 'nx-http-curbar' }));
      row.append(s('text', { x: g.timeW - 8, y: cy + 4, class: 'nx-http-time', 'text-anchor': 'end' }, e.ms.toFixed(e.ms < 100 ? 2 : 1)));
      const a = arrowOf(e);
      if (a) {
        const fromX = a.from === 'c' ? g.xC : g.xS;
        const toX = a.from === 'c' ? g.xS : g.xC;
        const dirx = toX > fromX ? 1 : -1;
        const gk = s('g', { class: `k-${a.kind}` });
        gk.append(s('line', { x1: fromX + dirx * 4, x2: toX - dirx * 9, y1: cy, y2: cy, class: `nx-http-arrow${a.dashed ? ' is-dashed' : ''}` }));
        gk.append(s('path', { d: `M${toX - dirx * 3},${cy} L${toX - dirx * 11},${cy - 4.5} L${toX - dirx * 11},${cy + 4.5} Z`, class: 'nx-http-head' }));
        gk.append(s('text', { x: (g.xC + g.xS) / 2, y: cy - 4, class: 'nx-http-alabel', 'text-anchor': 'middle' }, a.label));
        row.append(gk);
      }
      row.append(s('circle', { cx: lx, cy, r: 4.5, class: 'nx-http-dot' }));
      let label = e.label;
      const rb = e.r != null ? `#${e.r} ` : '';
      if (label.length + rb.length > maxChars) label = label.slice(0, Math.max(4, maxChars - rb.length - 1)) + '…';
      const tx = side === 'c' ? g.xC - 10 : g.xS + 10;
      const text = s('text', { x: tx, y: cy + 4, class: 'nx-http-label', 'text-anchor': side === 'c' ? 'end' : 'start' });
      if (rb) text.append(s('tspan', { class: 'nx-http-rb' }, rb));
      text.append(document.createTextNode(label));
      row.append(text);
      row.append(s('title', null, `${e.ms.toFixed(3)} ms — ${e.title}`));
      row.addEventListener('click', () => onPick(i));
      svg.append(row);
      return row;
    });
    scroll.replaceChildren(svg);
    apply(cur, true);
  }

  function apply(i, force) {
    if (!rows.length) return;
    const prev = cur;
    cur = i;
    rows.forEach((g, j) => {
      g.classList.toggle('is-cur', j === i);
      g.classList.toggle('is-future', j > i);
    });
    if (i >= 0 && (force || prev !== i)) {
      const y = ys[i] ?? 4 + i * ROW;
      if (y < scroll.scrollTop + ROW || y > scroll.scrollTop + scroll.clientHeight - 2 * ROW) scroll.scrollTop = Math.max(0, y - scroll.clientHeight / 3);
    }
  }

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
    const w = scroll.clientWidth;
    if (steps.length && w && Math.abs(w - lastW) > 4) draw();
  }) : null;
  ro?.observe(scroll);

  return {
    set(list) {
      steps = list;
      cur = list.length ? 0 : -1;
      if (!list.length) {
        head.replaceChildren();
        scroll.replaceChildren(h('div', { class: 'nx-empty', style: 'padding:14px' }, 'Run dabao — client aur server ke beech ka har event yahan sequence diagram mein dikhega.'));
        rows = [];
        return;
      }
      draw();
    },
    go: (i) => apply(i),
    destroy() {
      ro?.disconnect();
    },
  };
}

/* ================================================================== layer towers */
function towers(onInspect) {
  const root = h('div');
  const grid = h('div', { class: 'nx-http-towers' });
  const make = (side) => {
    const boxes = LAYERS.map((L, i) =>
      h(
        'div',
        { class: 'nx-http-layer', 'data-i': i, onClick: () => onInspect(side, i) },
        h('div', { class: 'nx-http-layer__name' }, L.name),
        h('div', { class: 'nx-http-layer__sub' }, side === 'c' ? L.c : L.s),
        h('span', { class: 'nx-http-layer__dir' })
      )
    );
    const col = h('div', { class: `nx-http-tower nx-http-tower--${side}` }, h('div', { class: 'nx-http-tower__title' }, side === 'c' ? 'Client' : 'Server'), boxes);
    return { col, boxes };
  };
  const C = make('c');
  const S = make('s');
  const flow = h('div', { class: 'nx-http-flowcol' }, '⇄');
  grid.append(C.col, flow, S.col);
  const wire = h('div', { class: 'nx-http-wire' }, 'TCP · loopback 127.0.0.1');
  root.append(grid, wire);
  return {
    root,
    set(step, crashed) {
      for (const [side, T] of [['c', C], ['s', S]]) {
        const m = step?.lmap;
        const on = m && m[side] ? m[side] : [];
        const by = m && m.bypass && side === (m.s ? 's' : 'c') ? m.bypass : [];
        T.boxes.forEach((b, i) => {
          const isOn = on.includes(i);
          b.className = `nx-http-layer${isOn ? ` is-on k-${step.kind}` : ''}${by.includes(i) ? ` is-bypass k-${step.kind}` : ''}`;
          b.querySelector('.nx-http-layer__dir').textContent = isOn && m.dir ? (m.dir === 'up' ? '↑' : '↓') : '';
        });
      }
      wire.classList.toggle('is-on', !!step?.lmap?.wire);
      grid.classList.toggle('is-crashed', !!crashed);
    },
  };
}

/* ================================================================== page */
const THEORY = `
<h4>Is lab mein kya chal raha hai?</h4>
<p><b>Run</b> dabate hi do <b>asli Node.js processes</b> start hote hain: <b>client</b> (lab ka harness — <code>http.request()</code> se requests bhejta hai) aur <b>server</b> (<code>http.createServer()</code> + <b>tumhara handler</b>, <code>127.0.0.1</code> ke ek free port pe). Dono har lifecycle event timestamp ke saath record karte hain, aur ek hi monotonic clock (<code>process.hrtime</code>) se dono timelines merge hoti hain. Alag processes isliye: real duniya ki tarah — server ka CPU-blocking handler client ko freeze nahi karta, aur server crash ho toh client ko asli <code>socket hang up</code> milta hai.</p>
<pre>
 CLIENT process                               SERVER process
 ┌───────────────────────────────┐            ┌─────────────────────────────────┐
 │ your code: http.request()     │            │ your handler(req, res)          │ ← JS, main thread
 │ ClientRequest / IncomingMsg   │            │ IncomingMessage / ServerResponse│ ← lib/_http_*.js
 │ llhttp  (parses the response) │            │ llhttp  (parses the request)    │ ← C++
 │ net.Socket (Duplex stream)    │            │ net.Socket (reads bypassed!)    │
 │ libuv   uv_tcp_t              │            │ libuv   uv_tcp_t · poll phase   │
 │ kernel  TCP socket + buffers  │◀─loopback─▶│ kernel  TCP socket + backlog    │
 └───────────────────────────────┘            └─────────────────────────────────┘
</pre>
<h4>1 · listen → handshake → accept</h4>
<p><code>server.listen(0, '127.0.0.1')</code> → libuv kernel se <code>socket() → bind() → listen()</code> karwata hai. Client ka <code>connect()</code> aane pe <b>3-way handshake (SYN → SYN-ACK → ACK) kernel khud karta hai</b> — JS ko pata bhi nahi chalta. Complete connection kernel ki <b>accept queue (backlog)</b> mein baith jaata hai. Server ka event loop jab <b>poll phase</b> mein epoll / kqueue / IOCP se "listening socket ready" sunta hai, libuv <code>accept()</code> karta hai → Node naya <code>net.Socket</code> banata hai → <code>'connection'</code> event.</p>
<h4>2 · bytes → llhttp → 'request'</h4>
<p>Request bytes (request line + headers + body) server ke kernel receive buffer mein aate hain; poll phase mein libuv padhta hai. HTTP server socket ko <b>seedha C++ llhttp parser se "consume"</b> karwata hai (<code>parser.consume(handle)</code>) — isliye server-side socket pe JS <code>'data'</code> events nahi bante. Headers complete (<code>\\r\\n\\r\\n</code>) hote hi parser <code>IncomingMessage</code> (req) + <code>ServerResponse</code> (res) banata hai aur <code>'request'</code> emit karta hai. <b>Tumhara handler parser ke callback ke andar, synchronously chalta hai</b> — body us waqt tak aayi ho, zaroori nahi.</p>
<h4>3 · body ek stream hai</h4>
<p>Body pieces <code>req.on('data')</code> se aate hain (TCP reads ke hisaab se), phir <code>'end'</code>. Client <code>Content-Length</code> na de toh body <b>chunked</b> aati hai: har chunk = <code>&lt;hex size&gt;\\r\\n&lt;data&gt;\\r\\n</code>, end mein <code>0\\r\\n\\r\\n</code>. Handler body na padhe aur response bhej de, toh Node baaki body discard (dump) kar deta hai.</p>
<h4>4 · response: headers → body → end → finish</h4>
<ul>
<li><code>res.setHeader()</code> / <code>writeHead()</code> → headers abhi sirf memory mein. Pehle <code>write()</code>/<code>end()</code> ke saath status line + headers wire pe jaate hain (writeHead na bulaya ho toh Node "implicit" bulata hai).</li>
<li><code>res.end(data)</code> ek hi baar mein poora body → Node <b>Content-Length</b> khud laga deta hai. <code>res.write()</code> kai baar (bina Content-Length) → <b>Transfer-Encoding: chunked</b>.</li>
<li><code>'finish'</code> = saara data OS (kernel) ko de diya gaya. Iska matlab ye <b>nahi</b> ki client ne padh liya.</li>
</ul>
<h4>5 · backpressure</h4>
<p><code>res.write()</code> <code>false</code> return kare = socket ka user-space buffer <code>writableHighWaterMark</code> se upar (default <b>16 KB on Node 18</b>, <b>64 KB on Node 22+</b>). Sahi tareeka: ruk jao, <code>'drain'</code> ka wait karo — warna slow client = server memory mein bada buffer. <code>stream.pipeline()</code> / <code>pipe()</code> ye khud karte hain.</p>
<h4>6 · keep-alive (connection reuse)</h4>
<p>HTTP/1.1 mein connection default persistent hai. Server response ke baad socket open rakhta hai — <code>server.keepAliveTimeout</code> (default <b>5 s</b>) tak koi nayi request na aaye toh band. Client side pe <code>http.Agent({ keepAlive: true })</code> free socket ko pool mein rakhta hai aur agli request usi pe bhejta hai — <b>naya TCP handshake nahi</b>. <code>new http.Agent()</code> ka default <code>keepAlive: false</code> hai; <b>Node 19+</b> mein <code>http.globalAgent</code> (jo <code>http.get()</code> default use karta hai) <code>keepAlive: true</code> ke saath aata hai (Node 18 mein false). Keep-alive off + <code>maxSockets: ∞</code> → client <code>Connection: close</code> bhejta hai → har request = naya connection. (Subtle: keepAlive off par <code>maxSockets</code> finite ho toh Node phir bhi <code>Connection: keep-alive</code> bhejta hai, taaki queued requests socket reuse kar sakein.)</p>
<h4>7 · slow handler: async vs sync (sabse important!)</h4>
<p>Server ka JS <b>ek hi main thread</b> pe chalta hai. <code>await lab.sleep(300)</code> (timer) ke dauraan event loop <b>free</b> hai → doosre connections accept / parse / handle hote rehte hain (requests overlap). Lekin <code>while (Date.now() - t &lt; 300) {}</code> jaisa CPU loop event loop ko <b>block</b> karta hai — doosre clients ke bytes kernel buffer mein pade rehte hain, unka <code>'request'</code> event tab tak aata hi nahi. 3 concurrent requests × 300 ms ⇒ teesra client ~900 ms wait karta hai. Fix: CPU-heavy kaam <code>worker_threads</code> mein, ya chhote tukdon mein (<code>setImmediate</code> se yield).</p>
<h4>8 · handler throws</h4>
<p>Handler mein uncaught exception → <code>'request'</code> event ke andar throw → <b>poora server process crash</b> (exit code 1). Kernel us process ke sockets band karta hai → in-flight client ko <code>ECONNRESET: socket hang up</code>, baad wale connects ko <code>ECONNREFUSED</code>. Async handler ka rejected Promise → <code>unhandledRejection</code> → Node 15+ mein bhi crash. Isliye <code>try/catch</code> → <code>500</code> (server zinda rehta hai); production mein process manager (systemd / pm2 / Kubernetes) restart karta hai.</p>
<h4>Kya measured hai, kya inferred?</h4>
<p>Saare events aur timestamps <b>real</b> hain (dono processes mein record, flush turant). Raw <b>request</b> bytes = jo client ne socket pe likhe; raw <b>response</b> bytes = jo client socket pe aaye. Response events (<code>write/end</code>) ka time = call ka time. "Layers" ka highlight event type se <b>inferred</b> hai — libuv/kernel ke andar JS se jhaank nahi sakte. Lab request match karne ke liye <code>x-lab-req</code> header add karta hai (raw bytes mein dikhega) aur handler ko <code>lab.delay</code> / <code>lab.sleep(ms)</code> deta hai.</p>
`;

const BODY_SIZES = [0, 1024, 16 * 1024, 48 * 1024, 256 * 1024, 1024 * 1024];

export default {
  async mount(el) {
    await Promise.all([loadNodeCss(), loadCss(new URL('./node-http.css', import.meta.url))]);
    const saved = store.get('node-http:v1', null);
    let presetId = saved?.presetId && PRESETS.some((p) => p.id === saved.presetId) ? saved.presetId : 'simple-get';
    let params = { ...DEFAULTS, ...(saved?.params || PRESETS.find((p) => p.id === presetId).params) };
    let result = null;
    let steps = [];
    let curStep = null;
    let selR = null; // selected request for raw bytes
    let rawDir = 'req';
    let destroyed = false;

    const rc = runController();
    const status = statusLine();
    const versionPill = h('span', { class: 'nx-pill k-io' }, 'Node …');
    nodeInfo().then((info) => {
      if (info && !destroyed) versionPill.textContent = `Node ${info.node} · ${info.platform}`;
    });

    const p = page({
      eyebrow: 'Node.js Runtime',
      title: 'HTTP Request Lifecycle',
      tagline: 'TCP accept → llhttp parse → `request` → **your handler** → bytes on the wire → `response`. Do asli Node processes (client ↔ server) mein chalta hai — har event real timestamp ke saath.',
      theory: THEORY,
      actions: [versionPill],
    });
    el.append(p.root);

    /* ---------------- editor + presets */
    const editor = new CodeEditor({
      value: saved?.code ?? PRESETS.find((x) => x.id === presetId).code,
      jsx: false,
      onRun: () => run(),
      onChange: () => persist(),
      maxHeight: '330px',
    });
    const presetNote = h('div', { class: 'nx-http-hint' });
    const setNote = () => presetNote.replaceChildren(rich(PRESETS.find((x) => x.id === presetId)?.note || ''));
    setNote();
    const presetSel = presetSelect(PRESETS, presetId, (id) => applyPreset(id));
    const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: 'Ctrl+Enter' });
    const resetBtn = button('↺', () => applyPreset(presetId), { small: true, icon: true, title: 'Preset ka original code + settings wapas lao' });

    /* ---------------- client form */
    const methodSel = h('select', { onChange: (e) => setParam('method', e.target.value) }, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => h('option', { value: m }, m)));
    const pathInp = h('input', { type: 'text', spellcheck: 'false', onInput: (e) => setParam('path', e.target.value) });
    const reqSlider = slider({ min: 1, max: 10, value: params.requests, onInput: (v) => setParam('requests', v), width: '90px' });
    const modeSel = h('select', { onChange: (e) => setParam('mode', e.target.value) }, h('option', { value: 'sequential' }, 'sequential (one by one)'), h('option', { value: 'concurrent' }, 'concurrent (all at once)'));
    const kaChk = h('input', { type: 'checkbox', onChange: (e) => setParam('keepAlive', e.target.checked) });
    const maxSockSel = h('select', { onChange: (e) => setParam('maxSockets', Number(e.target.value)) }, [0, 1, 2, 3, 5].map((n) => h('option', { value: n }, n ? String(n) : '∞ (default)')));
    const bodySel = h('select', { onChange: (e) => setParam('bodySize', Number(e.target.value)) }, BODY_SIZES.map((n) => h('option', { value: n }, n ? fmtBytes(n) : 'none')));
    const chunkSlider = slider({ min: 1, max: 8, value: params.bodyChunks, onInput: (v) => setParam('bodyChunks', v), width: '80px' });
    const delaySlider = slider({ min: 0, max: 3000, step: 50, value: params.delay, onInput: (v) => setParam('delay', v), fmt: (v) => `${v} ms`, width: '110px' });
    const headersTa = h('textarea', { class: 'input nx-http-headers', spellcheck: 'false', placeholder: 'x-demo: hello\naccept: application/json', onInput: () => setParam('headers', parseHeaders(headersTa.value)) });
    function syncForm() {
      methodSel.value = params.method;
      pathInp.value = params.path;
      reqSlider.value = params.requests;
      modeSel.value = params.mode;
      kaChk.checked = !!params.keepAlive;
      maxSockSel.value = String(params.maxSockets || 0);
      bodySel.value = String(BODY_SIZES.includes(params.bodySize) ? params.bodySize : 0);
      chunkSlider.value = params.bodyChunks;
      delaySlider.value = params.delay;
      headersTa.value = (params.headers || []).map(([k, v]) => `${k}: ${v}`).join('\n');
    }
    function parseHeaders(text) {
      return text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const i = l.indexOf(':');
          return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : [l, ''];
        })
        .slice(0, 10);
    }
    function setParam(k, v) {
      params = { ...params, [k]: v };
      persist();
      drawSummary();
    }
    function drawSummary() {
      if (typeof formSummary === 'undefined') return;
      const bits = [
        `${params.method} ${params.path}`,
        `${params.requests} req${params.requests > 1 ? ` · ${params.mode}` : ''}`,
        `keep-alive ${params.keepAlive ? 'on' : 'off'}`,
        params.bodySize ? `body ${fmtBytes(params.bodySize)}${params.bodyChunks > 1 ? ` ×${params.bodyChunks}` : ''}` : null,
        `lab.delay ${params.delay} ms`,
        params.headers?.length ? `+${params.headers.length} header${params.headers.length > 1 ? 's' : ''}` : null,
      ].filter(Boolean);
      formSummary.replaceChildren(...bits.map((b) => h('span', { class: 'nx-pill' }, b)));
    }
    function persist() {
      store.set('node-http:v1', { presetId, params, code: editor.getValue() });
    }
    function applyPreset(id) {
      const pr = PRESETS.find((x) => x.id === id);
      if (!pr) return;
      presetId = id;
      presetSel.value = id;
      params = { ...DEFAULTS, ...pr.params };
      editor.setValue(pr.code);
      editor.clearMarks();
      syncForm();
      setNote();
      persist();
      drawSummary();
    }
    syncForm();

    const form = h(
      'div',
      { class: 'nx-http-form' },
      field('Method', methodSel),
      field('Path', pathInp),
      field('Requests', reqSlider.root),
      field('Mode', modeSel, 'sequential = pichla response khatam hone ke baad agla. concurrent = saari requests ek saath (alag sockets ya Agent queue).'),
      field('Keep-alive', h('label', { class: 'nx-http-check' }, kaChk, 'Agent keepAlive'), 'Agent free socket ko pool mein rakhe (reuse) ya destroy kare.'),
      field('Agent maxSockets', maxSockSel, 'Ek host ke liye max sockets. Limit se zyada concurrent requests Agent ki queue mein wait karti hain.'),
      field('Request body', bodySel),
      field('Body writes', chunkSlider.root, 'Body kitne `req.write()` mein jaye (beech mein 30 ms gap). >1 → chunked encoding, server pe multiple `data` events.'),
      field('Handler delay (lab.delay)', delaySlider.root, 'Handler code mein `lab.delay` ki value. `await lab.sleep(lab.delay)` = non-blocking; busy-loop = blocking.'),
      h('div', { class: 'nx-http-wide' }, field('Extra request headers (Name: value per line)', headersTa))
    );

    /* ---------------- left column */
    const player = new Player({ onStep: (st, i) => drawStep(st, i), label: (st) => st.title });
    player.isBreak = (st) => st.line != null && editor.breakpoints.has(st.line);
    const explainEl = explainBox('Preset choose karo (ya handler edit karo) → **▶ Run**. Phir ◀ ▶ se har event step-by-step dekho.');
    const problemsEl = h('div');
    const con = consoleView({ maxHeight: '200px' });

    const formSummary = h('span', { class: 'nx-http-sum' });
    const formDetails = h(
      'details',
      { class: 'nx-http-details' },
      h('summary', null, h('span', { class: 'nx-http-sumtitle' }, 'Client settings'), formSummary),
      form
    );
    const edPanel = panel({
      title: 'handler.js · server process',
      kind: 'stack',
      help: 'Ye file server process mein `require()` hoti hai aur `http.createServer(handler)` ko di jaati hai. CommonJS: `module.exports = (req, res) => {…}`. Globals: `lab.delay` (toolbar ka handler delay), `lab.sleep(ms)` (Promise timer).',
    });
    edPanel.body.append(
      h(
        'div',
        { class: 'col gap-8' },
        h('div', { class: 'nx-toolbar' }, presetSel, resetBtn, h('span', { class: 'grow' }), runBtn),
        presetNote,
        editor.root,
        formDetails,
        status.root
      )
    );
    const conPanel = panel({ title: 'Console (server process)', kind: 'stack', help: 'Handler ke `console.*` (line number ke saath) + client/server errors. Sirf current step tak ka output dikhta hai.' });
    conPanel.body.append(con.root);
    const left = h('div', { class: 'nx-stack' }, edPanel.root, problemsEl, player.root, explainEl.root, conPanel.root);

    /* ---------------- right column */
    const kpis = h('div', { class: 'nx-kpis' });
    const connsEl = h('div', { class: 'nx-http-conns' });
    const seqPanel = panel({ title: 'Sequence diagram', kind: 'io', flush: true, help: 'Har row = ek real event (time ms mein, run start se). Arrows = bytes jo wire pe gaye (TCP loopback). Row pe click → us step pe jao.', actions: [chartLegend([['bytes / socket', 'io', 'line'], ['your JS', 'stack', 'line'], ['close', 'close', 'line'], ['error', 'err', 'line']])] });
    const seq = seqDiagram(seqPanel.body, { onPick: (i) => player.goto(i) });
    seq.set([]);

    const inspBase = inspector({ empty: 'Sequence row, layer box ya request row pe click karo — details yahan.' });
    // Workaround: shared inspector passes `null` children to replaceChildren() → renders a "null" text node.
    const insp = {
      root: inspBase.root,
      clear: () => inspBase.clear(),
      show(...args) {
        inspBase.show(...args);
        for (const n of [...inspBase.root.childNodes]) if (n.nodeType === 3 && n.textContent === 'null') n.remove();
      },
    };
    const tw = towers((side, i) => {
      const L = LAYERS[i];
      insp.show(`${side === 'c' ? 'Client' : 'Server'} · ${L.name}`, [['side', side === 'c' ? 'client process' : 'server process'], ['what', side === 'c' ? L.c : L.s]], L.info, 'io');
    });
    const layerPanel = panel({ title: 'Layers — data abhi kahan hai?', kind: 'io', actions: [inferredBadge('Kaunsi layer active hai, ye **event type se infer** kiya gaya hai (e.g. server `request` event = kernel → libuv → llhttp → IncomingMessage → handler). Timestamps real hain, par libuv/kernel ke andar JS se dekhna possible nahi.')] });
    layerPanel.body.append(tw.root);
    const inspPanel = panel({ title: 'Inspector', kind: 'heap' });
    inspPanel.body.append(insp.root);

    const tlHost = h('div');
    let tl = null;
    const reqTbody = h('tbody');
    const reqTable = h(
      'table',
      { class: 'nx-table nx-http-table' },
      h('thead', null, h('tr', null, ['#', 'conn', 'request', 'status', 'handler (sync)', 'total', '↑ bytes', '↓ bytes', 'state @ step'].map((x, i) => h('th', { class: i >= 4 && i <= 7 ? 'num' : null }, x)))),
      reqTbody
    );
    const tlPanel = panel({ title: 'Requests timeline (t=0 = first http.request)', kind: 'stack', help: 'Time-scaled view. Dashed = wait (network / queue / async wait), solid = kaam. "server JS thread" row dikhata hai main thread kab handler code chala raha tha — sync handler mein ye ek lamba solid bar hota hai (doosre wait karte hain).' });
    tlPanel.body.append(
      h('div', { class: 'col gap-8' }, tlHost, chartLegend([['wait (connect / send / queued)', 'io', 'wait'], ['handler sync JS', 'stack'], ['handler awaiting (loop free)', 'micro', 'wait'], ['response transfer', 'io'], ['error', 'err']]), h('div', { class: 'nx-http-tablewrap' }, reqTable))
    );

    const rawPre = h('pre', { class: 'nx-http-raw' });
    const rawSel = h('select', { onChange: (e) => { selR = Number(e.target.value); drawRaw(); } });
    const segReq = h('button', { type: 'button', onClick: () => { rawDir = 'req'; drawRaw(); } }, 'Request ↑ (client → server)');
    const segRes = h('button', { type: 'button', onClick: () => { rawDir = 'res'; drawRaw(); } }, 'Response ↓ (as received)');
    const rawInfo = h('span', { class: 'small faint' });
    const rawPanel = panel({ title: 'Raw bytes on the wire', kind: 'io', help: 'Exact HTTP/1.1 text. `\\r\\n` = CRLF (line end). Request = jo client ne socket pe likha; Response = jo client socket pe aaya. **Sirf current step tak** ke bytes; is step ke naye bytes highlighted.' });
    rawPanel.body.append(h('div', { class: 'nx-http-rawbar' }, h('span', { class: 'small muted' }, 'Request'), rawSel, h('div', { class: 'nx-http-seg' }, segReq, segRes), rawInfo), rawPre);

    const right = h(
      'div',
      { class: 'nx-stack' },
      h('div', { class: 'col gap-8' }, kpis, connsEl),
      seqPanel.root,
      h('div', { class: 'nx-grid2' }, layerPanel.root, inspPanel.root),
      tlPanel.root,
      rawPanel.root
    );
    p.body.append(h('div', { class: 'lab' }, left, right));
    drawKpis();
    drawSummary();

    /* ---------------- run */
    async function run() {
      if (rc.busy) return;
      editor.clearMarks();
      problemsEl.replaceChildren();
      runBtn.disabled = true;
      status.running(`Client + server — 2 real Node processes chal rahe hain…`);
      try {
        const body = { handler: editor.getValue(), ...params, headers: (params.headers || []).filter(([k]) => k) };
        const data = await rc.call('/api/node/http/run', body);
        if (!data || destroyed) return;
        result = data;
        const pb = problemBox({ syntaxError: data.syntaxError, events: (data.errors || []).map((e) => ({ e: 'err', ...e })), timedOut: data.timedOut, timeoutMs: data.timeoutMs, traceCapped: data.traceCapped, outputCapped: data.outputCapped }, { editor, file: 'handler.js', timeoutHint: 'Lab ka overall timeout hit hua — server/client band nahi hue.' });
        const extra = [];
        if (data.events?.some((e) => e.k === 'badHandler')) extra.push(h('div', { class: 'nx-problem' }, h('b', null, 'handler.js ko function export karna chahiye'), h('div', { class: 'small muted' }, rich('`module.exports = (req, res) => { … }`'))));
        else if (data.startupError) extra.push(h('div', { class: 'nx-problem' }, h('b', null, 'Server start nahi hua'), h('pre', { class: 'nx-problem__code' }, data.startupError)));
        problemsEl.replaceChildren(...[pb, ...extra].filter(Boolean));
        if (data.syntaxError) {
          status.error(`Syntax error — line ${data.syntaxError.line ?? '?'}`);
          steps = [];
          seq.set([]);
          player.load([]);
          drawKpis();
          return;
        }
        steps = buildSteps(data, editor.getValue());
        selR = data.requests[0]?.r ?? null;
        rawSel.replaceChildren(...data.requests.map((q) => h('option', { value: q.r }, `#${q.r}`)));
        seq.set(steps);
        if (tl) tl.destroy();
        tl = gantt(tlHost, ganttOpts(data, null));
        drawKpis();
        const crashed = data.server?.crashed;
        status[crashed ? 'error' : 'ok'](`${steps.length} events · ${data.requests.length} request${data.requests.length > 1 ? 's' : ''} · ${data.conns.length} TCP connection${data.conns.length === 1 ? '' : 's'}${crashed ? ' · server crashed 💥' : ''} · Node ${data.node}`);
        player.load(steps);
      } catch (err) {
        if (!destroyed) status.error(err.message);
      } finally {
        runBtn.disabled = false;
      }
    }

    /* ---------------- per-step drawing */
    function drawStep(st, i) {
      curStep = st;
      seq.go(i);
      const crashAt = steps.findIndex((x) => x.k === 'crash' || (x.k === 'sexit' && x.code));
      tw.set(st, crashAt >= 0 && crashAt <= i);
      explainEl.set({ title: `${st.icon || ''} ${st.title}`, text: `${st.expl}\n\n⏱ t = ${st.ms.toFixed(3)} ms · ${st.s === 'c' ? 'client' : 'server'} process`, kind: st.kind });
      editor.setActiveLine(st.line ?? null);
      if (st.r != null && result.requests.some((q) => q.r === st.r)) {
        selR = st.r;
        rawSel.value = String(st.r);
        if (st.k === 'craw') rawDir = 'req';
        else if (st.k === 'cbytes') rawDir = 'res';
      }
      drawRaw();
      drawTable(st);
      drawConns(st);
      // console up to this step
      const lines = [];
      for (let j = 0; j <= i; j++) {
        const x = steps[j];
        if (x.k === 'log') lines.push({ kind: x.lv === 'error' ? 'error' : x.lv === 'warn' ? 'warn' : 'log', text: x.text, tag: `L${x.l ?? '?'}` });
        else if (x.k === 'crash') lines.push({ kind: 'error', text: `💥 ${x.name}: ${x.msg}`, tag: 'server' });
        else if (x.k === 'cerror') lines.push({ kind: 'error', text: `#${x.r ?? '?'} ${x.code || ''} ${x.msg || ''}`, tag: 'client' });
        else if (x.k === 'cend') lines.push({ kind: 'sys', text: `#${x.r} response complete (${fmtBytes(x.total)})`, tag: 'client' });
      }
      con.render(lines);
      if (tl) tl.update({ cursor: Math.max(0, st.ms - tlBase), selected: selR != null ? `r${selR}` : null });
      // inspector: the event itself
      const skip = new Set(['i', 'title', 'expl', 'icon', 'label', 'reqs', 'conns', 'logs', 'lmap', 'chunks', 'kind', 'line', 'first', 'parts', 'msEnd', 'headers']);
      const rows = [['event', st.k], ['process', st.s === 'c' ? 'client' : 'server'], ['time', `${st.ms.toFixed(3)} ms`]];
      for (const [k, v] of Object.entries(st)) if (!skip.has(k) && !['k', 's', 'ms', 'text'].includes(k) && v != null && typeof v !== 'object') rows.push([k, String(v)]);
      if (st.k === 'sreq' || st.k === 'cresponse') {
        const hs = st.headers || [];
        for (let j = 0; j + 1 < hs.length; j += 2) rows.push([`  ${hs[j]}`, hs[j + 1]]);
      }
      insp.show(st.label, rows.slice(0, 40), null, st.kind);
    }

    function drawKpis() {
      const d = result;
      const q = d?.requests || [];
      const totals = q.filter((x) => x.tEnd != null && x.tStart != null).map((x) => x.tEnd - x.tStart);
      const hsum = q.reduce((a, x) => a + (x.handlerMs || 0), 0);
      const items = [
        ['requests', d ? String(q.length) : '—', 'stack'],
        ['TCP connections', d ? String(d.conns.length) : '—', 'io'],
        ['slowest request', totals.length ? fmtMs(Math.max(...totals)) : '—', 'macro'],
        ['handler sync JS (sum)', d ? fmtMs(hsum) : '—', 'stack'],
        ['server', d ? (d.server?.crashed ? `crashed (${d.server.exit?.code})` : d.server?.port ? `:${d.server.port}` : '—') : '—', d?.server?.crashed ? 'err' : 'ok'],
      ];
      renderKeyed(kpis, items, (x) => x[0], ([l, v, k]) => h('div', { class: `nx-kpi k-${k}` }, h('div', { class: 'nx-kpi__v' }, v), h('div', { class: 'nx-kpi__l' }, l)));
      if (!d) connsEl.replaceChildren(h('span', { class: 'nx-http-conns__label' }, 'Connections'), h('span', { class: 'nx-empty' }, 'abhi koi nahi'));
    }

    const connLabel = h('span', { class: 'nx-http-conns__label' }, 'Connections');
    const connBox = h('div', { class: 'nx-http-conns', style: 'min-height:0' });
    function drawConns(st) {
      const list = st?.conns || [];
      if (connsEl.firstChild !== connLabel) connsEl.replaceChildren(connLabel, connBox);
      if (!list.length) {
        connBox.replaceChildren(h('span', { class: 'nx-empty' }, 'is step tak koi TCP connection nahi'));
        return;
      }
      renderKeyed(connBox, list, (c) => `c${c.c}`, (c) => {
        const conn = result.conns.find((x) => x.id === c.c);
        return chip(`C${c.c}`, c.kind, {
          sub: c.state,
          active: st.c === c.c,
          title: `client port ${conn?.port ?? '?'}`,
          onClick: () =>
            insp.show(
              `Connection C${c.c}`,
              [['client port', conn?.port ?? '—'], ['opened at', fmtMs(conn?.opened)], ['closed at', fmtMs(conn?.closed)], ['requests on it', (conn?.requests || []).map((r) => `#${r}`).join(', ') || '—'], ['state @ step', c.state]],
              'Ek TCP connection = (client IP:port ↔ server IP:port). Keep-alive pe ek connection pe kai requests ek ke baad ek jaati hain (HTTP/1.1 mein ek waqt pe ek).',
              'io'
            ),
        });
      });
    }

    function drawTable(st) {
      const states = new Map((st?.reqs || []).map((x) => [x.r, x]));
      renderKeyed(reqTbody, result?.requests || [], (q) => `r${q.r}`, (q) => {
        const sNow = states.get(q.r);
        const total = q.tEnd != null && q.tStart != null ? q.tEnd - q.tStart : null;
        const tr = h(
          'tr',
          { class: `${selR === q.r ? 'is-sel' : ''}${st?.r === q.r ? ' is-cur' : ''}`, 'data-click': '1', onClick: () => selectReq(q) },
          h('td', { class: 'mono' }, `#${q.r}`),
          h('td', { class: 'mono' }, q.conn ? `C${q.conn}${q.reused ? ' ♻' : ''}` : '—'),
          h('td', { class: 'mono' }, `${q.method || ''} ${q.path || ''}`),
          h('td', { class: 'mono' }, q.status ? String(q.status) : q.error ? '✗' : '—'),
          h('td', { class: 'num' }, q.handlerMs != null ? fmtMs(q.handlerMs) : '—'),
          h('td', { class: 'num' }, total != null ? fmtMs(total) : '—'),
          h('td', { class: 'num' }, fmtBytes(q.reqBytes)),
          h('td', { class: 'num' }, fmtBytes(q.resBytes)),
          h('td', { class: 'state' }, sNow ? badge(sNow.state, sNow.kind) : h('span', { class: 'faint' }, 'not started'))
        );
        return tr;
      });
    }

    function selectReq(q) {
      selR = q.r;
      rawSel.value = String(q.r);
      drawRaw();
      drawTable(curStep);
      if (tl) tl.update({ selected: `r${q.r}` });
      const total = q.tEnd != null && q.tStart != null ? q.tEnd - q.tStart : null;
      insp.show(
        `Request #${q.r}`,
        [
          ['method / path', `${q.method} ${q.path}`],
          ['connection', q.conn ? `C${q.conn}${q.reused ? ' (reused ♻)' : ' (new)'}` : '—'],
          ['nth on socket', q.nth ?? '—'],
          ['sent → server got', q.tReq != null && q.tStart != null ? fmtMs(q.tReq - q.tStart) : '—'],
          ['handler sync time', q.handlerMs != null ? fmtMs(q.handlerMs) : '—'],
          ['async', q.async ? 'yes (Promise)' : 'no'],
          ['body chunks (server)', `${q.bodyChunks} · ${fmtBytes(q.bodyBytes)}`],
          ['status', q.status ?? '—'],
          ['transfer', q.chunked ? 'chunked' : q.status ? 'Content-Length' : '—'],
          ['total (client view)', total != null ? fmtMs(total) : '—'],
          ['bytes ↑ / ↓', `${fmtBytes(q.reqBytes)} / ${fmtBytes(q.resBytes)}`],
          ['error', q.error || q.threw || '—'],
        ],
        q.error ? `Client ko error mila: \`${q.error}\`.` : null,
        q.error ? 'err' : 'stack'
      );
    }

    function drawRaw() {
      segReq.classList.toggle('on', rawDir === 'req');
      segRes.classList.toggle('on', rawDir === 'res');
      if (!result || selR == null || !curStep) {
        rawPre.replaceChildren();
        rawInfo.textContent = '';
        return;
      }
      const k = rawDir === 'req' ? 'craw' : 'cbytes';
      const nodes = [];
      let bytes = 0;
      let cut = false;
      for (let j = 0; j <= curStep.i; j++) {
        const x = steps[j];
        if (x.k !== k || x.r !== selR) continue;
        bytes += x.n;
        cut = cut || !!x.cut;
        const span = h('span', { class: j === curStep.i ? 'nx-http-new' : null });
        appendRaw(span, x.text || '');
        nodes.push(span);
      }
      if (cut) nodes.push(h('span', { class: 'nx-http-esc' }, '\n… (baaki bytes display ke liye kaate gaye)'));
      rawPre.replaceChildren(...nodes);
      const q = result.requests.find((x) => x.r === selR);
      const total = rawDir === 'req' ? q?.reqBytes : q?.resBytes;
      rawInfo.textContent = `${fmtBytes(bytes)} so far · ${fmtBytes(total)} total`;
      const newEl = rawPre.querySelector('.nx-http-new');
      if (newEl) {
        // scroll only inside the <pre> (scrollIntoView would also scroll the page)
        const top = newEl.offsetTop - rawPre.offsetTop;
        if (top < rawPre.scrollTop || top > rawPre.scrollTop + rawPre.clientHeight - 30) rawPre.scrollTop = Math.max(0, top - 20);
      }
    }

    function appendRaw(parent, text) {
      const parts = text.split(/(\\r|\\n|\\x[0-9a-f]{2})/);
      for (const part of parts) {
        if (!part) continue;
        if (part === '\\r' || part === '\\n' || /^\\x[0-9a-f]{2}$/.test(part)) parent.append(h('span', { class: 'nx-http-esc' }, part));
        else parent.append(document.createTextNode(part));
      }
    }

    let tlBase = 0; // timeline t=0 = first http.request() (process start-up is not interesting here)
    function ganttOpts(d) {
      const reqs = d.requests;
      tlBase = Math.max(0, Math.min(...reqs.map((q) => q.tStart ?? Infinity).filter(Number.isFinite), Infinity));
      if (!Number.isFinite(tlBase)) tlBase = 0;
      const B = (x) => (x == null ? null : x - tlBase);
      const lastEnd = Math.max(1, ...reqs.map((q) => B(q.tEnd ?? q.tFinish ?? q.tHandlerRet ?? q.tReq ?? q.tStart ?? 0)));
      const xMax = lastEnd * 1.04;
      const rows = reqs.map((q) => {
        const segs = [];
        const t0 = B(q.tStart) ?? 0;
        const tReq = B(q.tReq ?? q.tEnd ?? null);
        if (tReq != null && tReq > t0) segs.push({ x0: t0, x1: tReq, kind: 'io', style: 'wait', title: `#${q.r}: http.request() → server 'request' event (${fmtMs(tReq - t0)}) — connect, send, ya server busy (queue)`, q });
        if (q.tHandler != null) {
          const hs = B(q.tHandler);
          const hEnd = B(q.tHandlerRet ?? q.tHandler);
          segs.push({ x0: hs, x1: hEnd, kind: q.threw ? 'err' : 'stack', title: `#${q.r}: handler sync JS ${fmtMs(hEnd - hs)}`, q, label: hEnd - hs > xMax / 12 ? 'handler' : '' });
          const endCall = B(q.tEndCall);
          if (q.async && endCall != null && endCall > hEnd) segs.push({ x0: hEnd, x1: endCall, kind: 'micro', style: 'wait', title: `#${q.r}: awaiting (event loop free) ${fmtMs(endCall - hEnd)}`, q, label: endCall - hEnd > xMax / 10 ? 'await…' : '' });
          else if (!q.async && endCall != null && endCall > hEnd + 0.05) segs.push({ x0: hEnd, x1: endCall, kind: 'micro', style: 'wait', title: `#${q.r}: timer/callback ke baad response (${fmtMs(endCall - hEnd)}) — loop free`, q });
        }
        const rStart = B(q.tEndCall ?? q.tResponse);
        const tEnd = B(q.tEnd);
        if (rStart != null && tEnd != null && tEnd >= rStart) segs.push({ x0: Math.min(rStart, tEnd), x1: tEnd, kind: 'io', title: `#${q.r}: response → client 'end' (${fmtMs(tEnd - rStart)})`, q });
        // every res.write() / res.end() as a thin tick (streaming responses become visible)
        for (const w of d.events) {
          if (w.r === q.r && (w.k === 'swrite' || w.k === 'send2')) segs.push({ x0: B(w.ms), x1: B(w.ms) + xMax / 220, kind: 'io', title: `#${q.r}: ${w.k === 'swrite' ? `res.write(${fmtBytes(w.n)}) → ${w.ret}` : `res.end(${w.n ? fmtBytes(w.n) : ''})`} @ ${fmtMs(B(w.ms))}`, q });
        }
        if (q.error) segs.push({ x0: tEnd ?? lastEnd, x1: (tEnd ?? lastEnd) + xMax / 150, kind: 'err', title: `#${q.r}: ${q.error}`, q });
        return { id: `r${q.r}`, label: `#${q.r} ${q.conn ? `C${q.conn}` : ''}${q.reused ? ' ♻' : ''}`, segments: segs };
      });
      const busy = reqs.filter((q) => q.tHandler != null).map((q) => ({ x0: B(q.tHandler), x1: B(q.tHandlerRet ?? q.tHandler), kind: q.threw ? 'err' : 'stack', title: `handler #${q.r} on the server main thread (${fmtMs((q.tHandlerRet ?? q.tHandler) - q.tHandler)})`, q }));
      rows.push({ id: 'busy', label: 'server JS', segments: busy });
      const markers = [];
      const crash = d.events.find((e) => e.k === 'crash');
      if (crash) markers.push({ x: B(crash.ms), label: '💥 crash', kind: 'err' });
      return {
        rows,
        xMax,
        labelW: 92,
        rowH: 24,
        markers,
        selected: selR != null ? `r${selR}` : null,
        onClick: (seg) => seg.q && selectReq(seg.q),
      };
    }

    /* ---------------- context for Ask Claude */
    function getContext() {
      const lines = [];
      lines.push(`Module: Node.js → HTTP Request Lifecycle (real client + server processes, Node ${result?.node || '?'})`);
      lines.push(`Preset: ${PRESETS.find((x) => x.id === presetId)?.title || 'custom'}`);
      lines.push(`Client params: ${params.method} ${params.path} · requests=${params.requests} (${params.mode}) · keepAlive=${params.keepAlive} · maxSockets=${params.maxSockets || '∞'} · body=${fmtBytes(params.bodySize)} in ${params.bodyChunks} write(s) · lab.delay=${params.delay}ms${params.headers?.length ? ` · headers: ${params.headers.map(([k, v]) => `${k}: ${v}`).join('; ')}` : ''}`);
      lines.push('', 'handler.js:', editor.getValue());
      if (result && !result.syntaxError) {
        lines.push('', `Run: ${steps.length} events, ${result.conns.length} TCP connection(s), server ${result.server?.crashed ? `CRASHED (exit ${result.server.exit?.code})` : 'ok'}`);
        for (const q of result.requests) lines.push(`  #${q.r}: conn C${q.conn ?? '?'}${q.reused ? ' (reused)' : ''} status=${q.status ?? '-'} handler=${q.handlerMs != null ? q.handlerMs.toFixed(2) + 'ms' : '-'} total=${q.tEnd != null && q.tStart != null ? (q.tEnd - q.tStart).toFixed(1) + 'ms' : '-'} ↑${q.reqBytes}B ↓${q.resBytes}B${q.error ? ` error=${q.error}` : ''}`);
        if (curStep) {
          lines.push('', `Current step ${curStep.i + 1}/${steps.length} at t=${curStep.ms.toFixed(3)}ms (${curStep.s === 'c' ? 'client' : 'server'} process): ${curStep.title}`);
          lines.push(`  ${curStep.expl.replace(/\*\*/g, '')}`);
          if (curStep.line) lines.push(`  handler.js line ${curStep.line}`);
          const q = result.requests.find((x) => x.r === selR);
          if (q) lines.push('', `Raw request #${q.r} bytes (first 600):`, (q.reqRaw || '').replace(/\n/g, '').slice(0, 600), `Raw response #${q.r} bytes (first 600):`, (q.resRaw || '').replace(/\n/g, '').slice(0, 600));
        }
        if (result.errors.length) lines.push('', `Server error: ${result.errors[0].name}: ${result.errors[0].msg} at handler.js:${result.errors[0].frames?.[0]?.l ?? '?'}`);
      } else if (result?.syntaxError) lines.push('', `Syntax error: ${result.syntaxError.message} (line ${result.syntaxError.line})`);
      return lines.join('\n');
    }

    return {
      unmount() {
        destroyed = true;
        rc.abort();
        player.destroy();
        status.destroy();
        seq.destroy();
        tl?.destroy();
      },
      getContext,
    };
  },
};
