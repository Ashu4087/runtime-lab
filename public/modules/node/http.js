// Node.js Runtime → HTTP Request Lifecycle.
// Two REAL Node processes (client harness + server running YOUR handler) record every lifecycle event;
// we replay the merged timeline: sequence diagram, layer stack, requests timeline, raw bytes.
// Step building lives in engine/http-model.js (pure, bilingual, tested in Node).
import { h, s, page, panel, chip, renderKeyed, explainBox, consoleView, button, rich, loadCss, store, badge, L, T, bi } from '../../shared/ui.js';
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
  isPresetCode,
} from './common.js';
import { buildSteps } from './engine/http-model.js';

/* ================================================================== presets */
// Preset code: only the comments are translated (same line count in both languages, so trace line numbers
// stay valid across a language switch); console output strings stay English in both versions.
const SIMPLE = `// handler.js — runs inside a real http.Server (server process)
module.exports = (req, res) => {
  console.log('got request:', req.method, req.url);
  res.setHeader('content-type', 'text/plain');
  res.end('hello from ' + req.url + '\\n');
};
`;
// Older versions shipped this text (Hinglish console string); treat it as the unmodified preset.
const SIMPLE_LEGACY = SIMPLE.replace("'got request:'", "'request aayi:'");

export const PRESETS = [
  {
    id: 'simple-get',
    group: 'Basics',
    title: 'Simple GET → 200',
    code: SIMPLE,
    legacy: SIMPLE_LEGACY,
    params: { method: 'GET', path: '/hello', requests: 1, keepAlive: true },
    note: bi(
      'The full journey of one request: TCP accept → llhttp parse → `request` event → handler → bytes on the wire → client `response`.',
      'Ek request ka poora safar: TCP accept → llhttp parse → `request` event → handler → bytes wire pe → client `response`.'
    ),
  },
  {
    id: 'post-body',
    group: 'Basics',
    title: "POST body in chunks (req 'data')",
    code: bi(
      `// The body is a STREAM: 'data' chunks arrive, then 'end'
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
      `// Body ek STREAM hai: 'data' chunks aate hain, phir 'end'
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
`
    ),
    params: { method: 'POST', path: '/upload', bodySize: 48 * 1024, bodyChunks: 3, bodyGapMs: 30, requests: 1, keepAlive: true },
    note: bi(
      'The client sends the body in 3 writes (no Content-Length → `Transfer-Encoding: chunked`). On the server every piece becomes a `data` event on `req`.',
      'Client body 3 writes mein bhejta hai (bina Content-Length → `Transfer-Encoding: chunked`). Server pe har piece `req` ka `data` event banta hai.'
    ),
  },
  {
    id: 'keepalive-on',
    group: 'Connections',
    title: 'Keep-alive ON: 3 requests, 1 TCP socket',
    code: SIMPLE,
    legacy: SIMPLE_LEGACY,
    params: { method: 'GET', path: '/item', requests: 3, mode: 'sequential', keepAlive: true },
    note: bi(
      'The Agent keeps the free socket in its pool → requests #2 and #3 go over the same socket (no new handshake).',
      'Agent free socket ko pool mein rakhta hai → request #2, #3 usi socket pe (naya handshake nahi).'
    ),
  },
  {
    id: 'keepalive-off',
    group: 'Connections',
    title: 'Keep-alive OFF: new connection per request',
    code: SIMPLE,
    legacy: SIMPLE_LEGACY,
    params: { method: 'GET', path: '/item', requests: 3, mode: 'sequential', keepAlive: false },
    note: bi(
      '`Connection: close` → the socket closes after every response, and every request gets a new TCP connection (C1, C2, C3).',
      '`Connection: close` → har response ke baad socket band, har request ke liye naya TCP connection (C1, C2, C3).'
    ),
  },
  {
    id: 'chunked-stream',
    group: 'Response',
    title: 'Streaming response (res.write → chunked)',
    code: bi(
      `// res.write() several times, no Content-Length → Transfer-Encoding: chunked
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
  }, lab.delay); // lab.delay = "Handler delay" in Client settings
};
`,
      `// res.write() multiple baar, Content-Length nahi → Transfer-Encoding: chunked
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
`
    ),
    params: { method: 'GET', path: '/stream', requests: 1, keepAlive: true, delay: 120 },
    note: bi(
      'Every `res.write()` sends one chunk (hex size + `\\r\\n` + data + `\\r\\n`) on the wire; the client gets `data` events right away. At the end: `0\\r\\n\\r\\n`.',
      'Har `res.write()` ek chunk (hex size + `\\r\\n` + data + `\\r\\n`) wire pe bhejta hai; client ko `data` events turant milte hain. End mein `0\\r\\n\\r\\n`.'
    ),
  },
  {
    id: 'content-length',
    group: 'Response',
    title: 'Content-Length vs chunked (fixed length)',
    code: bi(
      `// Content-Length is declared up front → NO chunked framing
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
      `// Content-Length pehle se bata diya → chunked framing NAHI lagega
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
`
    ),
    params: { method: 'GET', path: '/fixed', requests: 1, keepAlive: true },
    note: bi(
      'Compare the raw response bytes with the "Streaming" preset: here the body goes out as is, without hex sizes, and the client detects the end from the length.',
      'Raw response bytes compare karo "Streaming" preset se: yahan body bina hex sizes ke seedha jaata hai, client length se end pehchanta hai.'
    ),
  },
  {
    id: 'backpressure',
    group: 'Response',
    title: 'Big response: write() → false + drain',
    code: bi(
      `// Send 8 MB and respect the return value of write() (backpressure)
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
      `// 8 MB bhejo, write() ka return value respect karo (backpressure)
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
`
    ),
    params: { method: 'GET', path: '/big', requests: 1, keepAlive: true },
    note: bi(
      'When `res.write()` returns `false`, the socket buffer is above `highWaterMark`. Stop, and continue on `drain` — otherwise memory keeps growing.',
      '`res.write()` jab `false` de: socket ka buffer `highWaterMark` se upar. Ruk jao, `drain` pe aage badho — warna memory phoolti hai.'
    ),
  },
  {
    id: 'slow-async',
    group: 'Concurrency',
    title: 'Slow ASYNC handler × 3 concurrent (overlap)',
    code: bi(
      `// await a timer = event loop FREE → other requests keep getting handled
module.exports = async (req, res) => {
  console.log('start', req.url);
  await lab.sleep(lab.delay); // non-blocking wait
  console.log('done ', req.url);
  res.end('ok ' + req.url + '\\n');
};
`,
      `// await timer = event loop FREE → doosri requests bhi handle hoti rahengi
module.exports = async (req, res) => {
  console.log('start', req.url);
  await lab.sleep(lab.delay); // non-blocking wait
  console.log('done ', req.url);
  res.end('ok ' + req.url + '\\n');
};
`
    ),
    params: { method: 'GET', path: '/slow', requests: 3, mode: 'concurrent', keepAlive: true, delay: 400 },
    note: bi(
      'All three handlers start almost together; the loop is free while they wait. Total ≈ 1 × delay.',
      'Teeno handlers lagbhag saath start hote hain; wait ke dauraan loop free hai. Total ≈ 1 × delay.'
    ),
  },
  {
    id: 'slow-sync',
    group: 'Concurrency',
    title: 'Slow SYNC (CPU-blocking) handler × 3 → serialized!',
    code: bi(
      `// CPU busy-loop = main thread BLOCKED → no other request can be handled
module.exports = (req, res) => {
  console.log('start', req.url);
  const t = Date.now();
  while (Date.now() - t < lab.delay) {} // ❌ blocks the event loop
  console.log('done ', req.url);
  res.end('ok ' + req.url + '\\n');
};
`,
      `// CPU busy-loop = main thread BLOCKED → koi aur request handle nahi ho sakti
module.exports = (req, res) => {
  console.log('start', req.url);
  const t = Date.now();
  while (Date.now() - t < lab.delay) {} // ❌ blocks the event loop
  console.log('done ', req.url);
  res.end('ok ' + req.url + '\\n');
};
`
    ),
    params: { method: 'GET', path: '/slow', requests: 3, mode: 'concurrent', keepAlive: true, delay: 400 },
    note: bi(
      'The client sends all three requests together, but the server handles them one by one. The last client waits ≈ 3 × delay. Look at the "Requests timeline".',
      'Client teeno requests saath bhejta hai, par server ek-ek karke handle karta hai. Last client ≈ 3 × delay wait karta hai. "Requests timeline" dekho.'
    ),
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
    note: bi(
      'Request #1: the server crashes → the client gets `ECONNRESET: socket hang up`. Request #2: nobody is listening anymore → `ECONNREFUSED`.',
      'Request #1: server crash → client ko `ECONNRESET: socket hang up`. Request #2: koi sun hi nahi raha → `ECONNREFUSED`.'
    ),
  },
  {
    id: 'try-catch-500',
    group: 'Errors',
    title: 'Error caught → 500 (server survives)',
    code: bi(
      `// try/catch → 500 response; the process stays alive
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
      `// try/catch → 500 response; process zinda rehta hai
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
`
    ),
    params: { method: 'GET', path: '/boom', requests: 2, mode: 'sequential', keepAlive: true },
    note: bi('Both requests get a `500`, and the connection is reused too — no crash.', 'Dono requests ko `500` milta hai, connection bhi reuse hota hai — crash nahi.'),
  },
  {
    id: 'forgot-end',
    group: 'Errors',
    title: 'Forgot res.end() → client hangs',
    code: bi(
      `// The response never ends → the client keeps waiting
module.exports = (req, res) => {
  console.log('got', req.url, '— but never responding…');
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.write('partial...');
  // forgot res.end()!
};
`,
      `// Response kabhi end nahi hua → client wait karta reh jata hai
module.exports = (req, res) => {
  console.log('got', req.url, '— but never responding…');
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.write('partial...');
  // res.end() bhool gaye!
};
`
    ),
    params: { method: 'GET', path: '/hang', requests: 1, keepAlive: true },
    note: bi(
      "Headers + a partial body arrived, but never `end` → the client's `end` event never comes. The lab cancels the request at its deadline.",
      'Headers + partial body aa gaye, par `end` kabhi nahi → client ka `end` event nahi aata. Lab deadline pe request cancel karta hai.'
    ),
  },
  {
    id: 'routing-404',
    group: 'Basics',
    title: 'Routing, 404 & headers',
    code: bi(
      `// Simple router: set status/headers based on url + method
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
      `// Simple router: url + method dekh ke status/headers set karo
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
`
    ),
    params: { method: 'GET', path: '/missing?x=1', requests: 1, keepAlive: true, headers: [['x-demo', 'hello'], ['accept', 'application/json']] },
    note: bi(
      'Request headers (`x-demo`) reach the handler via `req.headers` (lowercase keys); look at the response headers in the raw bytes.',
      'Request headers (`x-demo`) handler mein `req.headers` (lowercase keys) se milte hain; response headers raw bytes mein dekho.'
    ),
  },
];

const DEFAULTS = { method: 'GET', path: '/', headers: [], bodySize: 0, bodyChunks: 1, bodyGapMs: 30, keepAlive: true, maxSockets: 0, requests: 1, mode: 'sequential', delay: 300 };

const presetById = (id) => PRESETS.find((x) => x.id === id);
/** true when `code` is the preset's own code (any language, or an older shipped version). */
const isPristine = (code, pr) => !!pr && (isPresetCode(code, pr.code) || (pr.legacy != null && code === pr.legacy));
/** Code for the editor: the user's edit stays; null / an unmodified preset → the preset in the current language. */
const codeFor = (code, pr) => (code == null || isPristine(code, pr) ? T(pr.code) : code);

/* ================================================================== layers */
const LAYERS = [
  {
    name: 'your code',
    c: 'http.request() · response listeners',
    s: 'handler(req, res)',
    info: bi(
      "Your JavaScript — it runs on the main thread. On the server side this is the handler; on the client side it is the lab's harness.",
      'Tumhara JavaScript — main thread pe chalta hai. Server side pe ye handler hai, client side pe lab ka harness.'
    ),
  },
  {
    name: 'http objects',
    c: 'ClientRequest · IncomingMessage',
    s: 'IncomingMessage · ServerResponse',
    info: bi(
      "Node's `lib/_http_*.js` layer: it exposes request/response as streams and takes care of headers, keep-alive and chunked framing.",
      'Node ki `lib/_http_*.js` layer: request/response ko streams ki tarah expose karti hai, headers/keep-alive/chunked framing sambhalti hai.'
    ),
  },
  {
    name: 'llhttp parser',
    c: 'parses the response (C++)',
    s: 'parses the request (C++)',
    info: bi(
      "llhttp — the HTTP/1.1 parser written in C (built into Node). It finds the request line, headers and body boundaries in the bytes and calls JS callbacks (`onHeadersComplete`, `onBody`, `onMessageComplete`).",
      'llhttp — C mein likha HTTP/1.1 parser (Node ka built-in). Bytes se request-line, headers, body boundaries nikalta hai aur JS callbacks (`onHeadersComplete`, `onBody`, `onMessageComplete`) chalata hai.'
    ),
  },
  {
    name: 'net.Socket',
    c: 'JS stream over the TCP handle',
    s: 'JS stream over the TCP handle',
    info: bi(
      '`net.Socket` = a Duplex stream over the TCP handle. **On the server side it is bypassed for reads**: the http server hands the bytes straight to the C++ parser via `parser.consume(handle)` (that is why the server socket emits no JS `data` event). Writes do go through it.',
      '`net.Socket` = TCP handle ke upar Duplex stream. **Server side pe reads ke liye ye bypass hota hai**: http server `parser.consume(handle)` se bytes seedha C++ parser ko deta hai (isliye server socket pe JS `data` event nahi aata). Writes isi se jaate hain.'
    ),
  },
  {
    name: 'libuv',
    c: 'uv_tcp_t · epoll / kqueue / IOCP',
    s: 'uv_tcp_t · poll phase',
    info: bi(
      "libuv registers the TCP handle (`uv_tcp_t`) with the OS readiness/completion API (Linux epoll, macOS kqueue, Windows IOCP). Accept/read callbacks run in the event loop's **poll phase**. Writes: first `uv_try_write` (immediately), the rest is queued.",
      'libuv TCP handle (`uv_tcp_t`) ko OS ke readiness/completion API (Linux epoll, macOS kqueue, Windows IOCP) pe register karta hai. Event loop ke **poll phase** mein accept/read callbacks chalte hain. Writes: pehle `uv_try_write` (turant), baaki queue.'
    ),
  },
  {
    name: 'kernel TCP',
    c: 'send / recv buffers',
    s: 'listen backlog · buffers',
    info: bi(
      'The OS kernel: 3-way handshake, retransmits, send/receive buffers, listen backlog — all of it happens here. Node only gets "readable/writable" notifications.',
      'OS kernel: 3-way handshake, retransmits, send/receive buffers, listen backlog — sab yahin. Node ko sirf "readable/writable" notifications milti hain.'
    ),
  },
];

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
      const lbl = `··· ${fmtMs(gp.dt)} — ${L('no events', 'koi event nahi')} ···`;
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
      row.append(s('title', null, `${e.ms.toFixed(3)} ms — ${T(e.title)}`));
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
        scroll.replaceChildren(
          h(
            'div',
            { class: 'nx-empty', style: 'padding:14px' },
            L('Press Run — every event between the client and the server shows up here as a sequence diagram.', 'Run dabao — client aur server ke beech ka har event yahan sequence diagram mein dikhega.')
          )
        );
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
    const boxes = LAYERS.map((ly, i) =>
      h(
        'div',
        { class: 'nx-http-layer', 'data-i': i, onClick: () => onInspect(side, i) },
        h('div', { class: 'nx-http-layer__name' }, ly.name),
        h('div', { class: 'nx-http-layer__sub' }, side === 'c' ? ly.c : ly.s),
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
      for (const [side, tower] of [['c', C], ['s', S]]) {
        const m = step?.lmap;
        const on = m && m[side] ? m[side] : [];
        const by = m && m.bypass && side === (m.s ? 's' : 'c') ? m.bypass : [];
        tower.boxes.forEach((b, i) => {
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
const THEORY_EN = `
<h4>What happens in this lab?</h4>
<p>When you press <b>Run</b>, two <b>real Node.js processes</b> start: the <b>client</b> (the lab's harness — sends requests with <code>http.request()</code>) and the <b>server</b> (<code>http.createServer()</code> + <b>your handler</b>, on a free port of <code>127.0.0.1</code>). Both record every lifecycle event with a timestamp, and the two timelines are merged on one monotonic clock (<code>process.hrtime</code>). Why separate processes? Just like in the real world: a CPU-blocking server handler does not freeze the client, and when the server crashes the client gets a real <code>socket hang up</code>.</p>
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
<p><code>server.listen(0, '127.0.0.1')</code> → libuv asks the kernel for <code>socket() → bind() → listen()</code>. When the client's <code>connect()</code> arrives, <b>the kernel does the 3-way handshake (SYN → SYN-ACK → ACK) by itself</b> — JS does not even notice. The finished connection waits in the kernel's <b>accept queue (backlog)</b>. When the server's event loop hears "listening socket ready" from epoll / kqueue / IOCP in the <b>poll phase</b>, libuv calls <code>accept()</code> → Node creates a new <code>net.Socket</code> → <code>'connection'</code> event.</p>
<h4>2 · bytes → llhttp → 'request'</h4>
<p>The request bytes (request line + headers + body) arrive in the server kernel's receive buffer; libuv reads them in the poll phase. The HTTP server lets the <b>C++ llhttp parser "consume" the socket directly</b> (<code>parser.consume(handle)</code>) — that is why no JS <code>'data'</code> events happen on the server-side socket. As soon as the headers are complete (<code>\\r\\n\\r\\n</code>), the parser creates <code>IncomingMessage</code> (req) + <code>ServerResponse</code> (res) and emits <code>'request'</code>. <b>Your handler runs synchronously, inside the parser's callback</b> — the body has not necessarily arrived by then.</p>
<h4>3 · the body is a stream</h4>
<p>Body pieces arrive through <code>req.on('data')</code> (following the TCP reads), then <code>'end'</code>. If the client sends no <code>Content-Length</code>, the body arrives <b>chunked</b>: each chunk = <code>&lt;hex size&gt;\\r\\n&lt;data&gt;\\r\\n</code>, ending with <code>0\\r\\n\\r\\n</code>. If the handler sends a response without reading the body, Node discards (dumps) the rest of the body.</p>
<h4>4 · response: headers → body → end → finish</h4>
<ul>
<li><code>res.setHeader()</code> / <code>writeHead()</code> → the headers only live in memory for now. With the first <code>write()</code>/<code>end()</code> the status line + headers go on the wire (if you never called writeHead, Node calls it "implicitly").</li>
<li><code>res.end(data)</code> with the whole body at once → Node adds <b>Content-Length</b> itself. <code>res.write()</code> several times (without Content-Length) → <b>Transfer-Encoding: chunked</b>.</li>
<li><code>'finish'</code> = all data was handed to the OS (kernel). It does <b>not</b> mean the client has read it.</li>
</ul>
<h4>5 · backpressure</h4>
<p><code>res.write()</code> returns <code>false</code> = the socket's user-space buffer is above <code>writableHighWaterMark</code> (default <b>16 KB on Node 18</b>, <b>64 KB on Node 22+</b>). The right way: stop and wait for <code>'drain'</code> — otherwise a slow client = a big buffer in server memory. <code>stream.pipeline()</code> / <code>pipe()</code> do this for you.</p>
<h4>6 · keep-alive (connection reuse)</h4>
<p>In HTTP/1.1 connections are persistent by default. After a response the server keeps the socket open — and closes it if no new request arrives within <code>server.keepAliveTimeout</code> (default <b>5 s</b>). On the client side <code>http.Agent({ keepAlive: true })</code> keeps the free socket in its pool and sends the next request over it — <b>no new TCP handshake</b>. <code>new http.Agent()</code> defaults to <code>keepAlive: false</code>; since <b>Node 19</b>, <code>http.globalAgent</code> (used by <code>http.get()</code> by default) comes with <code>keepAlive: true</code> (false on Node 18). Keep-alive off + <code>maxSockets: ∞</code> → the client sends <code>Connection: close</code> → every request = a new connection. (Subtle: with keepAlive off but a finite <code>maxSockets</code>, Node still sends <code>Connection: keep-alive</code> so that queued requests can reuse the socket.)</p>
<h4>7 · slow handler: async vs sync (the most important part!)</h4>
<p>The server's JS runs on <b>a single main thread</b>. During <code>await lab.sleep(300)</code> (a timer) the event loop is <b>free</b> → other connections keep being accepted / parsed / handled (the requests overlap). But a CPU loop like <code>while (Date.now() - t &lt; 300) {}</code> <b>blocks</b> the event loop — other clients' bytes sit in the kernel buffer, and their <code>'request'</code> event simply does not come until it ends. 3 concurrent requests × 300 ms ⇒ the third client waits ~900 ms. Fix: move CPU-heavy work to <code>worker_threads</code>, or split it into small pieces (yield with <code>setImmediate</code>).</p>
<h4>8 · handler throws</h4>
<p>An uncaught exception in the handler → thrown inside the <code>'request'</code> event → <b>the whole server process crashes</b> (exit code 1). The kernel closes that process's sockets → an in-flight client gets <code>ECONNRESET: socket hang up</code>, later connects get <code>ECONNREFUSED</code>. A rejected Promise from an async handler → <code>unhandledRejection</code> → also a crash on Node 15+. That is why <code>try/catch</code> → <code>500</code> (the server stays alive); in production a process manager (systemd / pm2 / Kubernetes) restarts it.</p>
<h4>What is measured, what is inferred?</h4>
<p>All events and timestamps are <b>real</b> (recorded in both processes, flushed right away). Raw <b>request</b> bytes = what the client wrote to the socket; raw <b>response</b> bytes = what arrived at the client socket. The time of response events (<code>write/end</code>) = the time of the call. The "Layers" highlight is <b>inferred</b> from the event type — JS cannot look inside libuv or the kernel. To match requests the lab adds an <code>x-lab-req</code> header (visible in the raw bytes) and gives the handler <code>lab.delay</code> / <code>lab.sleep(ms)</code>.</p>
`;

const THEORY_HI = `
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
const THEORY = bi(THEORY_EN, THEORY_HI);

const BODY_SIZES = [0, 1024, 16 * 1024, 48 * 1024, 256 * 1024, 1024 * 1024];

export default {
  /** @param {HTMLElement} el  @param {{restore?: any}} [ctx] */
  async mount(el, ctx = {}) {
    await Promise.all([loadNodeCss(), loadCss(new URL('./node-http.css', import.meta.url))]);
    // ctx.restore (language switch) wins over the saved state; both have the same shape for presetId/params/code
    const restore = ctx.restore && typeof ctx.restore === 'object' ? ctx.restore : null;
    const saved = restore || store.get('node-http:v1', null);
    let presetId = saved?.presetId && presetById(saved.presetId) ? saved.presetId : 'simple-get';
    let params = { ...DEFAULTS, ...(saved?.params || presetById(presetId).params) };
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
      tagline: bi(
        'TCP accept → llhttp parse → `request` → **your handler** → bytes on the wire → `response`. Runs in two real Node processes (client ↔ server) — every event with a real timestamp.',
        'TCP accept → llhttp parse → `request` → **your handler** → bytes on the wire → `response`. Do asli Node processes (client ↔ server) mein chalta hai — har event real timestamp ke saath.'
      ),
      theory: THEORY,
      actions: [versionPill],
    });
    el.append(p.root);

    /* ---------------- editor + presets */
    const editor = new CodeEditor({
      value: codeFor(saved?.code, presetById(presetId)),
      jsx: false,
      onRun: () => run(),
      onChange: () => persist(),
      maxHeight: '330px',
    });
    const presetNote = h('div', { class: 'nx-http-hint' });
    const setNote = () => presetNote.replaceChildren(rich(presetById(presetId)?.note || ''));
    setNote();
    const presetSel = presetSelect(PRESETS, presetId, (id) => applyPreset(id));
    const runBtn = button('▶ Run', () => run(), { variant: 'primary', title: 'Ctrl+Enter' });
    const resetBtn = button('↺', () => applyPreset(presetId), { small: true, icon: true, title: L("Restore the preset's original code + settings", 'Preset ka original code + settings wapas lao') });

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
      // an unmodified preset is saved as code: null → it reloads in whatever language is active then
      const code = editor.getValue();
      store.set('node-http:v1', { presetId, params, code: isPristine(code, presetById(presetId)) ? null : code });
    }
    function applyPreset(id) {
      const pr = presetById(id);
      if (!pr) return;
      presetId = id;
      presetSel.value = id;
      params = { ...DEFAULTS, ...pr.params };
      editor.setValue(T(pr.code));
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
      field(
        'Mode',
        modeSel,
        bi(
          'sequential = the next request starts after the previous response has finished. concurrent = all requests at once (separate sockets or the Agent queue).',
          'sequential = pichla response khatam hone ke baad agla. concurrent = saari requests ek saath (alag sockets ya Agent queue).'
        )
      ),
      field('Keep-alive', h('label', { class: 'nx-http-check' }, kaChk, 'Agent keepAlive'), bi('Whether the Agent keeps a free socket in its pool (reuse) or destroys it.', 'Agent free socket ko pool mein rakhe (reuse) ya destroy kare.')),
      field('Agent maxSockets', maxSockSel, bi('Max sockets per host. Concurrent requests above the limit wait in the Agent queue.', 'Ek host ke liye max sockets. Limit se zyada concurrent requests Agent ki queue mein wait karti hain.')),
      field('Request body', bodySel),
      field(
        'Body writes',
        chunkSlider.root,
        bi(
          'How many `req.write()` calls the body is split into (30 ms gap in between). >1 → chunked encoding, several `data` events on the server.',
          'Body kitne `req.write()` mein jaye (beech mein 30 ms gap). >1 → chunked encoding, server pe multiple `data` events.'
        )
      ),
      field(
        'Handler delay (lab.delay)',
        delaySlider.root,
        bi(
          'The value of `lab.delay` in the handler code. `await lab.sleep(lab.delay)` = non-blocking; a busy-loop = blocking.',
          'Handler code mein `lab.delay` ki value. `await lab.sleep(lab.delay)` = non-blocking; busy-loop = blocking.'
        )
      ),
      h('div', { class: 'nx-http-wide' }, field('Extra request headers (Name: value per line)', headersTa))
    );

    /* ---------------- left column */
    const player = new Player({ onStep: (st, i) => drawStep(st, i), label: (st) => T(st.title) });
    player.isBreak = (st) => st.line != null && editor.breakpoints.has(st.line);
    const explainEl = explainBox(L('Choose a preset (or edit the handler) → **▶ Run**. Then step through every event with ◀ ▶.', 'Preset choose karo (ya handler edit karo) → **▶ Run**. Phir ◀ ▶ se har event step-by-step dekho.'));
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
      help: bi(
        'This file is `require()`d in the server process and passed to `http.createServer(handler)`. CommonJS: `module.exports = (req, res) => {…}`. Globals: `lab.delay` (the "Handler delay" setting), `lab.sleep(ms)` (Promise timer).',
        'Ye file server process mein `require()` hoti hai aur `http.createServer(handler)` ko di jaati hai. CommonJS: `module.exports = (req, res) => {…}`. Globals: `lab.delay` (toolbar ka handler delay), `lab.sleep(ms)` (Promise timer).'
      ),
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
    const conPanel = panel({
      title: 'Console (server process)',
      kind: 'stack',
      help: bi(
        "The handler's `console.*` output (with line numbers) + client/server errors. Only the output up to the current step is shown.",
        'Handler ke `console.*` (line number ke saath) + client/server errors. Sirf current step tak ka output dikhta hai.'
      ),
    });
    conPanel.body.append(con.root);
    const left = h('div', { class: 'nx-stack' }, edPanel.root, problemsEl, player.root, explainEl.root, conPanel.root);

    /* ---------------- right column */
    const kpis = h('div', { class: 'nx-kpis' });
    const connsEl = h('div', { class: 'nx-http-conns' });
    const seqPanel = panel({
      title: 'Sequence diagram',
      kind: 'io',
      flush: true,
      help: bi(
        'Each row = one real event (time in ms since the run started). Arrows = bytes that went over the wire (TCP loopback). Click a row → jump to that step.',
        'Har row = ek real event (time ms mein, run start se). Arrows = bytes jo wire pe gaye (TCP loopback). Row pe click → us step pe jao.'
      ),
      actions: [chartLegend([['bytes / socket', 'io', 'line'], ['your JS', 'stack', 'line'], ['close', 'close', 'line'], ['error', 'err', 'line']])] });
    const seq = seqDiagram(seqPanel.body, { onPick: (i) => player.goto(i) });
    seq.set([]);

    const inspBase = inspector({ empty: L('Click a sequence row, a layer box or a request row — the details show up here.', 'Sequence row, layer box ya request row pe click karo — details yahan.') });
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
      const ly = LAYERS[i];
      insp.show(`${side === 'c' ? 'Client' : 'Server'} · ${ly.name}`, [['side', side === 'c' ? 'client process' : 'server process'], ['what', side === 'c' ? ly.c : ly.s]], ly.info, 'io');
    });
    const layerPanel = panel({
      title: bi('Layers — where is the data right now?', 'Layers — data abhi kahan hai?'),
      kind: 'io',
      actions: [
        inferredBadge(
          bi(
            'Which layer is active is **inferred from the event type** (e.g. server `request` event = kernel → libuv → llhttp → IncomingMessage → handler). The timestamps are real, but JS cannot look inside libuv or the kernel.',
            'Kaunsi layer active hai, ye **event type se infer** kiya gaya hai (e.g. server `request` event = kernel → libuv → llhttp → IncomingMessage → handler). Timestamps real hain, par libuv/kernel ke andar JS se dekhna possible nahi.'
          )
        ),
      ],
    });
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
    const tlPanel = panel({
      title: 'Requests timeline (t=0 = first http.request)',
      kind: 'stack',
      help: bi(
        'Time-scaled view. Dashed = waiting (network / queue / async wait), solid = work. The "server JS" row shows when the main thread was running handler code — with a sync handler it is one long solid bar (the others wait).',
        'Time-scaled view. Dashed = wait (network / queue / async wait), solid = kaam. "server JS" row dikhata hai main thread kab handler code chala raha tha — sync handler mein ye ek lamba solid bar hota hai (doosre wait karte hain).'
      ),
    });
    tlPanel.body.append(
      h('div', { class: 'col gap-8' }, tlHost, chartLegend([['wait (connect / send / queued)', 'io', 'wait'], ['handler sync JS', 'stack'], ['handler awaiting (loop free)', 'micro', 'wait'], ['response transfer', 'io'], ['error', 'err']]), h('div', { class: 'nx-http-tablewrap' }, reqTable))
    );

    const rawPre = h('pre', { class: 'nx-http-raw', 'data-empty': L('No bytes on the wire up to this step.', 'Is step tak koi bytes nahi gaye.') });
    const rawSel = h('select', { onChange: (e) => { selR = Number(e.target.value); drawRaw(); } });
    const segReq = h('button', { type: 'button', onClick: () => { rawDir = 'req'; drawRaw(); } }, 'Request ↑ (client → server)');
    const segRes = h('button', { type: 'button', onClick: () => { rawDir = 'res'; drawRaw(); } }, 'Response ↓ (as received)');
    const rawInfo = h('span', { class: 'small faint' });
    const rawPanel = panel({
      title: 'Raw bytes on the wire',
      kind: 'io',
      help: bi(
        'The exact HTTP/1.1 text. `\\r\\n` = CRLF (line end). Request = what the client wrote to the socket; Response = what arrived at the client socket. Only the bytes **up to the current step**; the new bytes of this step are highlighted.',
        'Exact HTTP/1.1 text. `\\r\\n` = CRLF (line end). Request = jo client ne socket pe likha; Response = jo client socket pe aaya. **Sirf current step tak** ke bytes; is step ke naye bytes highlighted.'
      ),
    });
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
    let runCode = null; // handler.js source of the shown result (kept for rebuilding steps after a language switch)
    async function run() {
      if (rc.busy) return;
      editor.clearMarks();
      problemsEl.replaceChildren();
      runBtn.disabled = true;
      status.running(L('Client + server — 2 real Node processes are running…', 'Client + server — 2 real Node processes chal rahe hain…'));
      try {
        const code = editor.getValue();
        const body = { handler: code, ...params, headers: (params.headers || []).filter(([k]) => k) };
        const data = await rc.call('/api/node/http/run', body);
        if (!data || destroyed) return;
        showResult(data, code);
      } catch (err) {
        if (!destroyed) status.error(err.message);
      } finally {
        runBtn.disabled = false;
      }
    }

    /**
     * Show a raw server result: problems, steps, diagrams, status. Also used to rebuild everything in the new
     * language after a switch (ctx.restore) — the steps come from the cached raw result, nothing is re-run.
     */
    function showResult(data, code, { startAt = 0 } = {}) {
      result = data;
      runCode = code;
      const pb = problemBox(
        { syntaxError: data.syntaxError, events: (data.errors || []).map((e) => ({ e: 'err', ...e })), timedOut: data.timedOut, timeoutMs: data.timeoutMs, traceCapped: data.traceCapped, outputCapped: data.outputCapped },
        { editor, file: 'handler.js', timeoutHint: L("The lab's overall timeout was hit — the server/client did not shut down.", 'Lab ka overall timeout hit hua — server/client band nahi hue.') }
      );
      const extra = [];
      if (data.events?.some((e) => e.k === 'badHandler'))
        extra.push(h('div', { class: 'nx-problem' }, h('b', null, L('handler.js must export a function', 'handler.js ko function export karna chahiye')), h('div', { class: 'small muted' }, rich('`module.exports = (req, res) => { … }`'))));
      else if (data.startupError) extra.push(h('div', { class: 'nx-problem' }, h('b', null, L('The server did not start', 'Server start nahi hua')), h('pre', { class: 'nx-problem__code' }, data.startupError)));
      problemsEl.replaceChildren(...[pb, ...extra].filter(Boolean));
      if (data.syntaxError) {
        status.error(`Syntax error — line ${data.syntaxError.line ?? '?'}`);
        steps = [];
        seq.set([]);
        player.load([]);
        drawKpis();
        return;
      }
      steps = buildSteps(data, code);
      selR = data.requests[0]?.r ?? null;
      rawSel.replaceChildren(...data.requests.map((q) => h('option', { value: q.r }, `#${q.r}`)));
      seq.set(steps);
      if (tl) tl.destroy();
      tl = gantt(tlHost, ganttOpts(data, null));
      drawKpis();
      const crashed = data.server?.crashed;
      status[crashed ? 'error' : 'ok'](`${steps.length} events · ${data.requests.length} request${data.requests.length > 1 ? 's' : ''} · ${data.conns.length} TCP connection${data.conns.length === 1 ? '' : 's'}${crashed ? ' · server crashed 💥' : ''} · Node ${data.node}`);
      player.load(steps, { startAt });
    }

    /* ---------------- per-step drawing */
    function drawStep(st, i) {
      curStep = st;
      seq.go(i);
      const crashAt = steps.findIndex((x) => x.k === 'crash' || (x.k === 'sexit' && x.code));
      tw.set(st, crashAt >= 0 && crashAt <= i);
      explainEl.set({ title: `${st.icon || ''} ${T(st.title)}`, text: `${T(st.expl)}\n\n⏱ t = ${st.ms.toFixed(3)} ms · ${st.s === 'c' ? 'client' : 'server'} process`, kind: st.kind });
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
      if (!d) connsEl.replaceChildren(h('span', { class: 'nx-http-conns__label' }, 'Connections'), h('span', { class: 'nx-empty' }, L('none yet', 'abhi koi nahi')));
    }

    const connLabel = h('span', { class: 'nx-http-conns__label' }, 'Connections');
    const connBox = h('div', { class: 'nx-http-conns', style: 'min-height:0' });
    function drawConns(st) {
      const list = st?.conns || [];
      if (connsEl.firstChild !== connLabel) connsEl.replaceChildren(connLabel, connBox);
      if (!list.length) {
        connBox.replaceChildren(h('span', { class: 'nx-empty' }, L('no TCP connection up to this step', 'is step tak koi TCP connection nahi')));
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
              L(
                'One TCP connection = (client IP:port ↔ server IP:port). With keep-alive, several requests go over one connection one after another (HTTP/1.1: one at a time).',
                'Ek TCP connection = (client IP:port ↔ server IP:port). Keep-alive pe ek connection pe kai requests ek ke baad ek jaati hain (HTTP/1.1 mein ek waqt pe ek).'
              ),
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
        q.error ? L(`The client got an error: \`${q.error}\`.`, `Client ko error mila: \`${q.error}\`.`) : null,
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
      if (cut) nodes.push(h('span', { class: 'nx-http-esc' }, L('\n… (the remaining bytes were cut for display)', '\n… (baaki bytes display ke liye kaate gaye)')));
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
        if (tReq != null && tReq > t0) segs.push({ x0: t0, x1: tReq, kind: 'io', style: 'wait', title: `#${q.r}: http.request() → server 'request' event (${fmtMs(tReq - t0)}) — ${L('connect, send, or server busy (queue)', 'connect, send, ya server busy (queue)')}`, q });
        if (q.tHandler != null) {
          const hs = B(q.tHandler);
          const hEnd = B(q.tHandlerRet ?? q.tHandler);
          segs.push({ x0: hs, x1: hEnd, kind: q.threw ? 'err' : 'stack', title: `#${q.r}: handler sync JS ${fmtMs(hEnd - hs)}`, q, label: hEnd - hs > xMax / 12 ? 'handler' : '' });
          const endCall = B(q.tEndCall);
          if (q.async && endCall != null && endCall > hEnd) segs.push({ x0: hEnd, x1: endCall, kind: 'micro', style: 'wait', title: `#${q.r}: awaiting (event loop free) ${fmtMs(endCall - hEnd)}`, q, label: endCall - hEnd > xMax / 10 ? 'await…' : '' });
          else if (!q.async && endCall != null && endCall > hEnd + 0.05) segs.push({ x0: hEnd, x1: endCall, kind: 'micro', style: 'wait', title: `#${q.r}: ${L('response after a timer/callback', 'timer/callback ke baad response')} (${fmtMs(endCall - hEnd)}) — loop free`, q });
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
      lines.push(`Preset: ${T(presetById(presetId)?.title) || 'custom'}`);
      lines.push(`Client params: ${params.method} ${params.path} · requests=${params.requests} (${params.mode}) · keepAlive=${params.keepAlive} · maxSockets=${params.maxSockets || '∞'} · body=${fmtBytes(params.bodySize)} in ${params.bodyChunks} write(s) · lab.delay=${params.delay}ms${params.headers?.length ? ` · headers: ${params.headers.map(([k, v]) => `${k}: ${v}`).join('; ')}` : ''}`);
      lines.push('', 'handler.js:', editor.getValue());
      if (result && !result.syntaxError) {
        lines.push('', `Run: ${steps.length} events, ${result.conns.length} TCP connection(s), server ${result.server?.crashed ? `CRASHED (exit ${result.server.exit?.code})` : 'ok'}`);
        for (const q of result.requests) lines.push(`  #${q.r}: conn C${q.conn ?? '?'}${q.reused ? ' (reused)' : ''} status=${q.status ?? '-'} handler=${q.handlerMs != null ? q.handlerMs.toFixed(2) + 'ms' : '-'} total=${q.tEnd != null && q.tStart != null ? (q.tEnd - q.tStart).toFixed(1) + 'ms' : '-'} ↑${q.reqBytes}B ↓${q.resBytes}B${q.error ? ` error=${q.error}` : ''}`);
        if (curStep) {
          lines.push('', `Current step ${curStep.i + 1}/${steps.length} at t=${curStep.ms.toFixed(3)}ms (${curStep.s === 'c' ? 'client' : 'server'} process): ${T(curStep.title)}`);
          lines.push(`  ${String(T(curStep.expl) || '').replace(/\*\*/g, '')}`);
          if (curStep.line) lines.push(`  handler.js line ${curStep.line}`);
          const q = result.requests.find((x) => x.r === selR);
          if (q) lines.push('', `Raw request #${q.r} bytes (first 600):`, (q.reqRaw || '').replace(/\n/g, '').slice(0, 600), `Raw response #${q.r} bytes (first 600):`, (q.resRaw || '').replace(/\n/g, '').slice(0, 600));
        }
        if (result.errors.length) lines.push('', `Server error: ${result.errors[0].name}: ${result.errors[0].msg} at handler.js:${result.errors[0].frames?.[0]?.l ?? '?'}`);
      } else if (result?.syntaxError) lines.push('', `Syntax error: ${result.syntaxError.message} (line ${result.syntaxError.line})`);
      return lines.join('\n');
    }

    /* ---------------- language switch: bring back the previous state (NO re-run) */
    if (restore) {
      if (Array.isArray(restore.bps)) {
        editor.breakpoints = new Set(restore.bps);
        editor.setValue(editor.getValue()); // re-renders the gutter (keeps only valid lines)
      }
      if (restore.rawDir === 'req' || restore.rawDir === 'res') rawDir = restore.rawDir;
      if (restore.detailsOpen) formDetails.open = true;
      if (restore.result) {
        try {
          // rebuild steps/diagrams from the cached raw result in the new language, then jump to the same step
          showResult(restore.result, restore.runCode ?? editor.getValue(), { startAt: Math.max(0, restore.step ?? 0) });
          if (restore.selR != null && curStep?.r == null && result?.requests?.some((q) => q.r === restore.selR)) {
            selR = restore.selR;
            rawSel.value = String(selR);
            drawRaw();
            drawTable(curStep);
            tl?.update({ selected: `r${selR}` });
          }
        } catch (err) {
          console.error('http: could not rebuild the previous run', err);
          status.info(L('The previous run could not be shown again — press **▶ Run**.', 'Pichla run dobara nahi dikha paaye — **▶ Run** dabao.'));
        }
      }
    }

    return {
      /** JSON-able state for a language switch (app.js re-mounts with ctx.restore = this). */
      getState() {
        return {
          presetId,
          params,
          code: editor.getValue(),
          bps: [...editor.breakpoints],
          result, // raw server result → steps are rebuilt in the new language, no new run
          runCode,
          step: player.index,
          selR,
          rawDir,
          detailsOpen: formDetails.open,
        };
      },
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
