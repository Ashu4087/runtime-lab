// HTTP Request Lifecycle — pure model: raw merged events (server/node-lab/http-lab.js buildResult) → Player steps.
// No DOM (imported by http.js AND by tests/node/http.test.mjs). Step titles/texts are bilingual bi(en, hi)
// values, resolved with T() at render time — so a language switch just re-renders (no re-run needed).
import { bi } from '../../../shared/i18n.js';
import { fmtMs, fmtBytes } from '../common.js';

// Which layers are active for each event kind (INFERRED from the event type — JS can't see inside libuv/kernel).
// Layer indexes: 0 your code · 1 http objects · 2 llhttp · 3 net.Socket · 4 libuv · 5 kernel TCP (see LAYERS in http.js).
export const LMAP = {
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

const SKIP = new Set(['clock', 'spawn', 'sstderr', 'stimeout']);
const MERGE = new Set(['craw', 'sraw', 'cbytes']);

export function kindOf(e) {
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

/**
 * Raw events → player steps (consecutive byte writes/reads of the same request merged).
 * @param {{events:any[], requests:any[], errors:any[], server?:any}} res  result of POST /api/node/http/run
 * @param {string} code  handler.js source that was run (used to find the handler line)
 */
export function buildSteps(res, code) {
  const evs = (res.events || []).filter((e) => !SKIP.has(e.k));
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
    const lines = String(code || '').split('\n');
    const i = lines.findIndex((l) => /module\.exports|exports\.handler/.test(l));
    return i >= 0 ? i + 1 : null;
  })();
  const reqInfo = new Map((res.requests || []).map((q) => [q.r, q]));
  const crashLine = res.errors?.[0]?.frames?.find((f) => f.f === 'handler.js')?.l ?? null;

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
      const set = (state, k) => connState.set(e.c, { state: state + (k === 'close' ? '' : who), kind: k, who: e.r != null ? ` · #${e.r}` : prev?.who || '' });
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
    st.title = ex.title; // string or bi(en, hi)
    st.expl = ex.text; // bi(en, hi) (or '')
    st.icon = ex.icon;
    st.label = shortLabel(st);
    steps.push(st);
  });
  return steps;
}

/** Short (technical, same in both languages) label used in the sequence diagram + inspector title. */
export function shortLabel(e) {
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

/* ================================================================== explanations (English + Hinglish) */
export function explain(e, res, reqInfo) {
  const q = e.r != null ? reqInfo.get(e.r) : null;
  const R = e.r != null ? `Request #${e.r}` : '';
  const C = e.c != null ? ` (connection C${e.c})` : '';
  const ms = (x) => fmtMs(x);
  switch (e.k) {
    case 'listen':
      return {
        icon: '👂',
        title: 'Server listening',
        text: bi(
          `The server process called \`server.listen(0, '127.0.0.1')\` → libuv asked the kernel for \`socket() → bind() → listen()\`. Port \`0\` was given, so the OS picked a free (ephemeral) port **${e.port}**. From now on the kernel keeps incoming connections for this port in the **backlog** queue. Defaults: \`keepAliveTimeout\` ${e.kaTimeout} ms, \`headersTimeout\` ${e.headersTimeout} ms, \`requestTimeout\` ${e.requestTimeout} ms.`,
          `Server process ne \`server.listen(0, '127.0.0.1')\` kiya → libuv ne kernel se \`socket() → bind() → listen()\` karwaya. Port \`0\` diya tha, isliye OS ne free (ephemeral) port **${e.port}** diya. Ab kernel is port pe aane wale connections ko **backlog** queue mein rakhega. Defaults: \`keepAliveTimeout\` ${e.kaTimeout} ms, \`headersTimeout\` ${e.headersTimeout} ms, \`requestTimeout\` ${e.requestTimeout} ms.`
        ),
      };
    case 'cagent': {
      const agent = `new http.Agent({ keepAlive: ${e.keepAlive}${e.maxSockets ? `, maxSockets: ${e.maxSockets}` : ''} })`;
      return {
        icon: '🧰',
        title: 'Client: http.Agent',
        text: bi(
          `The client created \`${agent}\`. Agent = **socket pool manager**: it gives each request a socket, and ${e.keepAlive ? 'after the response it keeps the free socket in its pool (for the next request).' : 'since keep-alive is off, it destroys the socket after the response.'}`,
          `Client ne \`${agent}\` banaya. Agent = **socket pool manager**: request ko socket deta hai, aur ${e.keepAlive ? 'response ke baad free socket ko pool mein rakhta hai (agli request ke liye).' : 'keep-alive off hai, toh response ke baad socket destroy kar deta hai.'}`
        ),
      };
    }
    case 'creq': {
      const body = e.body ? ` Body: ${fmtBytes(e.body)} (${e.chunks} write${e.chunks > 1 ? 's' : ''}).` : '';
      return {
        icon: '📝',
        title: `${R}: http.request()`,
        text: bi(
          `The client called \`http.request({ method: '${e.method}', path: '${e.path}' })\` → a **ClientRequest** object was created.${body} Nothing has gone over the network yet — first the Agent hands out a socket (on the next tick).`,
          `Client ne \`http.request({ method: '${e.method}', path: '${e.path}' })\` call kiya → ek **ClientRequest** object bana.${body} Abhi network pe kuch nahi gaya — pehle Agent se socket milega (agle tick mein).`
        ),
      };
    }
    case 'csocket':
      return e.reused
        ? {
            icon: '♻️',
            title: `${R}: socket REUSED${C}`,
            text: bi(
              "**Keep-alive pays off!** The Agent's pool had a free socket from the previous request → this request got it. No new TCP handshake and no new `'connection'` event — the bytes can be sent right away.",
              "**Keep-alive ka fayda!** Agent ke pool mein pichli request ka free socket pada tha → wahi mil gaya. Naya TCP handshake nahi, naya `'connection'` event bhi nahi — bytes seedha bhej sakte hain."
            ),
          }
        : {
            icon: '🔌',
            title: `${R}: new socket`,
            text: bi(
              'The Agent had no free socket → a new TCP socket via `net.connect()`. Connecting is **async**: the kernel sends SYN, and JS keeps going until the answer arrives.',
              'Agent ke paas free socket nahi tha → `net.connect()` se naya TCP socket. Connect **async** hai: kernel SYN bhejega, jawab aane tak JS aage badhta rehta hai.'
            ),
          };
    case 'craw': {
      const queued = e.connected === false;
      const what = e.first ? 'request line + headers' + (e.parts > 1 ? ' (+ body pieces)' : '') : `body ${e.parts > 1 ? `(${e.parts} pieces: chunk-size line + data + \\r\\n)` : 'chunk'}`;
      return {
        icon: '📤',
        title: `${R}: client writes ${fmtBytes(e.n)}`,
        text: bi(
          `The client wrote **${e.n} bytes** to the socket — ${what}. ${queued ? 'The TCP connect is still pending, so these bytes first wait in the **writable buffer** of `net.Socket`; they go to the kernel as soon as it connects.' : 'Bytes go `net.Socket` → libuv (`uv_try_write`) → kernel send buffer → loopback.'} See the exact text in the **Raw bytes** panel.`,
          `Client ne socket pe **${e.n} bytes** likhe — ${what}. ${queued ? 'TCP connect abhi pending hai, toh ye bytes pehle `net.Socket` ke **writable buffer** mein queue hue; connect hote hi kernel ko jayenge.' : 'Bytes `net.Socket` → libuv (`uv_try_write`) → kernel send buffer → loopback.'} **Raw bytes** panel mein exact text dekho.`
        ),
      };
    }
    case 'sconn':
      return {
        icon: '🤝',
        title: `Server: 'connection'${C}`,
        text: bi(
          "The 3-way handshake (SYN → SYN-ACK → ACK) was done **by the kernel itself**, and the connection was put in the backlog. In the server event loop's **poll phase** libuv saw the listening socket become \"readable\" → `accept()` → Node created a new `net.Socket` → `'connection'` event. The HTTP server immediately attached this socket to the **llhttp parser**.",
          "3-way handshake (SYN → SYN-ACK → ACK) **kernel ne khud** kiya aur connection backlog mein rakha. Server ke event loop ke **poll phase** mein libuv ne listening socket \"readable\" dekha → `accept()` → Node ne naya `net.Socket` banaya → `'connection'` event. HTTP server ne turant is socket ko **llhttp parser** se jod diya."
        ),
      };
    case 'cconnect':
      return {
        icon: '✅',
        title: `Client: 'connect'${C}`,
        text: bi(
          "The client-side TCP connect is complete (the socket became writable in the client's poll phase). Request bytes waiting in the buffer are flushed now.",
          'Client side TCP connect complete (client ke poll phase mein socket writable hua). Buffer mein pade request bytes ab flush ho jayenge.'
        ),
      };
    case 'cfinish':
      return {
        icon: '📨',
        title: `${R}: request 'finish'`,
        text: bi(
          "The client has handed the whole request (headers + body) to the socket. Now it waits for the response — the client's event loop is free.",
          'Client ne poori request (headers + body) socket ko de di. Ab response ka intezaar — client ka event loop free hai.'
        ),
      };
    case 'sreq': {
      const line = `${e.method} ${e.url} HTTP/${e.hv}`;
      return {
        icon: '📬',
        title: `${R}: server 'request' event`,
        text: bi(
          `Bytes kernel → libuv read → straight into the **C++ llhttp parser** (the server socket is consumed with \`parser.consume()\` — the JS \`'data'\` path is bypassed). As soon as the request line \`${line}\` + headers (up to \`\\r\\n\\r\\n\`) are parsed, the parser creates **IncomingMessage** (\`req\`) + **ServerResponse** (\`res\`) and emits \`'request'\`.${e.nth > 1 ? ` This is request **number ${e.nth}** on this connection (keep-alive reuse).` : ''} Note: the body may not have arrived yet!`,
          `Bytes kernel → libuv read → seedha **C++ llhttp parser** (server socket \`parser.consume()\` se consumed hai — JS \`'data'\` path bypass). Request line \`${line}\` + headers (\`\\r\\n\\r\\n\` tak) parse hote hi parser ne **IncomingMessage** (\`req\`) + **ServerResponse** (\`res\`) banaye aur \`'request'\` emit kiya.${e.nth > 1 ? ` Ye is connection pe **${e.nth}th request** hai (keep-alive reuse).` : ''} Dhyan do: body abhi aana baaki ho sakta hai!`
        ),
      };
    }
    case 'hstart':
      return {
        icon: '▶️',
        title: `${R}: your handler runs`,
        text: bi(
          "Your `handler(req, res)` now runs on the **server's main thread** — **synchronously, inside** the parser's `onHeadersComplete` callback. While this sync code runs, the server's event loop can do nothing else (no new connections, no other requests).",
          'Tumhara `handler(req, res)` ab **server ke main thread** pe chal raha hai — parser ke `onHeadersComplete` callback ke **andar hi, synchronously**. Jab tak ye sync code chalega, server ka event loop kuch aur nahi kar sakta (na naye connections, na doosri requests).'
        ),
      };
    case 'hret': {
      if (e.async)
        return {
          icon: '⏳',
          title: `${R}: handler returned a Promise`,
          text: bi(
            `The sync part of the handler finished in **${ms(e.dur)}**; its Promise is still pending (\`await\`). The event loop is now **free** → other requests/connections can be handled. The response is sent later.`,
            `Handler ka sync hissa **${ms(e.dur)}** mein khatam, Promise pending hai (\`await\`). Ab event loop **free** hai → doosri requests/connections handle ho sakti hain. Response baad mein jayega.`
          ),
        };
      const ended = q && q.tEndCall != null && q.tEndCall <= e.ms + 1e-9;
      return {
        icon: '↩️',
        title: `${R}: handler returned (${ms(e.dur)})`,
        text: bi(
          `The handler function returned — the main thread was busy for **${ms(e.dur)}**.${e.dur > 50 ? " **The event loop was blocked all that time** — other clients' bytes were waiting in the kernel buffer!" : ''} ${ended ? '' : 'If `res.end()` has not been called yet, the connection stays open — a timer/callback will send the response later.'}`,
          `Handler function return ho gaya — main thread **${ms(e.dur)}** busy raha.${e.dur > 50 ? ' **Itni der event loop blocked tha** — doosre clients ke bytes kernel buffer mein pade intezaar kar rahe the!' : ''} ${ended ? '' : 'Agar `res.end()` abhi tak nahi hua, toh connection open hai — timer/callback baad mein response bhejega.'}`
        ),
      };
    }
    case 'hthrow':
      return {
        icon: '💣',
        title: `${R}: handler THREW ${e.name || ''}`,
        text: bi(
          `The handler threw an exception: \`${e.msg}\`. It escaped from the \`'request'\` event (a parser callback) — nothing caught it → **uncaught exception**.`,
          `Handler ne exception throw kiya: \`${e.msg}\`. Ye \`'request'\` event (parser callback) ke andar se bahar gaya — koi catch nahi → **uncaught exception**.`
        ),
      };
    case 'crash':
      return {
        icon: '💥',
        title: 'Server process crashed',
        text: bi(
          `**${e.name}: ${e.msg}** — nobody caught it, so Node printed the error and shut down **the whole server process** (exit code 1). The kernel closes all sockets of that process → clients get \`ECONNRESET\` / \`ECONNREFUSED\`. Fix: \`try/catch\` → \`500\` (next preset).`,
          `**${e.name}: ${e.msg}** — kisi ne catch nahi kiya, toh Node ne error print karke **poora server process** band kar diya (exit code 1). Kernel us process ke saare sockets band karega → clients ko \`ECONNRESET\` / \`ECONNREFUSED\`. Fix: \`try/catch\` → \`500\` (agla preset).`
        ),
      };
    case 'hsettle':
      return e.ok
        ? {
            icon: '✔️',
            title: `${R}: async handler resolved`,
            text: bi("The handler's Promise resolved (the code after `await` ran from a microtask/timer).", 'Handler ka Promise resolve hua (`await` ke baad wala code microtask/timer se chala).'),
          }
        : {
            icon: '💥',
            title: `${R}: async handler rejected`,
            text: bi(
              `The async handler's Promise was rejected: \`${e.msg}\`. Nobody called \`.catch()\` → **unhandledRejection** → the process crashes on Node 15+.`,
              `Async handler ka Promise reject hua: \`${e.msg}\`. Kisi ne \`.catch()\` nahi kiya → **unhandledRejection** → Node 15+ mein process crash.`
            ),
          };
    case 'log': {
      const out = String(e.text).slice(0, 160);
      return {
        icon: '🖨',
        title: `console.${e.lv === 'error' ? 'error' : 'log'} (line ${e.l ?? '?'})`,
        text: bi(
          `Handler output: \`${out}\`. (The lab patches \`console\`, so this comes from the trace — with a line number — not from the stdout pipe.)`,
          `Handler ka output: \`${out}\`. (Lab console ko patch karta hai, isliye ye stdout pipe se nahi, trace se aata hai — line number ke saath.)`
        ),
      };
    }
    case 'sdata':
      return {
        icon: '🧩',
        title: `${R}: req 'data' ${fmtBytes(e.n)}`,
        text: bi(
          `llhttp pushed a body piece of **${fmtBytes(e.n)}** into \`IncomingMessage\` (total so far ${fmtBytes(e.total)}). The body is a **stream**: it arrives in pieces that follow the TCP reads — your \`req.on('data')\` listener runs for every piece.`,
          `llhttp ne body ka ek piece **${fmtBytes(e.n)}** \`IncomingMessage\` mein push kiya (total ab tak ${fmtBytes(e.total)}). Body ek **stream** hai: TCP reads ke hisaab se tukdon mein aati hai — tumhara \`req.on('data')\` listener har piece pe chalta hai.`
        ),
      };
    case 'sbodyend':
      return {
        icon: '🏁',
        title: `${R}: body complete (parser)`,
        text: bi(
          `The parser saw the end of the message (${e.total ? `${fmtBytes(e.total)} body` : 'no body'}) → \`req.push(null)\`. The stream's \`'end'\` comes next — once someone reads the body (or Node dumps it).`,
          `Parser ne message ka end dekha (${e.total ? `${fmtBytes(e.total)} body` : 'koi body nahi'}) → \`req.push(null)\`. Ab stream ka \`'end'\` aayega — jab koi body padh le (ya Node khud dump kare).`
        ),
      };
    case 'send':
      return {
        icon: '🔚',
        title: `${R}: req 'end'`,
        text: bi(
          `\`'end'\` of the \`req\` stream — the whole body was consumed (${fmtBytes(e.total)}). If the handler does not read the body, Node **dumps** the rest after the response.`,
          `\`req\` stream ka \`'end'\` — poori body consume ho gayi (${fmtBytes(e.total)}). Agar handler body nahi padhta, toh Node response ke baad baaki body ko **dump** kar deta hai.`
        ),
      };
    case 'saborted':
      return { icon: '⚠️', title: `${R}: request aborted`, text: bi('The client broke the connection before the request was complete.', 'Client ne request poori hone se pehle connection tod diya.') };
    case 'swhead':
      return {
        icon: '🏷',
        title: `${R}: res.writeHead(${e.status})`,
        text: bi(
          `Status **${e.status} ${e.msg || ''}** + headers are set${e.chunked ? ' — there is no Content-Length, so **chunked** encoding will be used' : ''}. The headers are only in memory for now; with the first \`write()\`/\`end()\` the status line + headers go to the socket together.`,
          `Status **${e.status} ${e.msg || ''}** + headers set hue${e.chunked ? ' — Content-Length nahi hai, toh **chunked** encoding use hogi' : ''}. Headers abhi memory mein hain; pehle \`write()\`/\`end()\` ke saath status line + headers ek saath socket pe jaayenge.`
        ),
      };
    case 'simplicit':
      return {
        icon: '🏷',
        title: `${R}: implicit headers (${e.status})`,
        text: bi(
          `You did not call \`writeHead()\`, so on the first \`write()/end()\` Node called \`writeHead(${e.status})\` itself ("implicit header"). ${e.chunked ? '`Transfer-Encoding: chunked` will be used.' : '`end(data)` got all the data at once, so Node calculated **Content-Length** itself.'} ${e.ka ? 'The connection stays keep-alive.' : '`Connection: close`.'}`,
          `Tumne \`writeHead()\` nahi bulaya, toh pehle \`write()/end()\` pe Node ne khud \`writeHead(${e.status})\` kiya ("implicit header"). ${e.chunked ? '`Transfer-Encoding: chunked` lagega.' : '`end(data)` ek saath mila, isliye Node ne **Content-Length** khud calculate kiya.'} ${e.ka ? 'Connection keep-alive rahega.' : '`Connection: close`.'}`
        ),
      };
    case 'swrite':
      return e.ret
        ? {
            icon: '✍️',
            title: `${R}: res.write(${fmtBytes(e.n)}) → true`,
            text: bi(
              `A piece of the body was handed to the socket. Return \`true\` = the buffer (${fmtBytes(e.wl)}) is below highWaterMark (${fmtBytes(e.hw)}) — keep writing.${e.chunked ? ' Chunked mode: `<hex size>\\r\\n<data>\\r\\n` goes on the wire.' : ''}`,
              `Body ka piece socket ko diya. Return \`true\` = buffer (${fmtBytes(e.wl)}) highWaterMark (${fmtBytes(e.hw)}) se neeche — aur likhte raho.${e.chunked ? ' Chunked mode: wire pe `<hex size>\\r\\n<data>\\r\\n` jayega.' : ''}`
            ),
          }
        : {
            icon: '🚦',
            title: `${R}: res.write() → FALSE (backpressure!)`,
            text: bi(
              `After this write, **${fmtBytes(e.wl)}** sit in the socket's user-space buffer (not yet handed to the kernel) — more than \`writableHighWaterMark\` (${fmtBytes(e.hw)}). ${e.n >= e.hw ? `Here a single chunk (${fmtBytes(e.n)}) is bigger than the limit, so it returns \`false\` right away.` : 'This means the kernel send buffer is full (the client is not reading that fast).'} The data was still queued (not lost), but it is a signal: **stop** and wait for \`'drain'\` — otherwise memory keeps growing.`,
              `Write ke baad socket ke user-space buffer mein **${fmtBytes(e.wl)}** pade hain (jo abhi kernel ko nahi gaye) — ye \`writableHighWaterMark\` (${fmtBytes(e.hw)}) se zyada hai. ${e.n >= e.hw ? `Yahan ek hi chunk (${fmtBytes(e.n)}) limit se bada hai, isliye turant \`false\`.` : 'Matlab kernel ka send buffer bhar chuka hai (client utni tezi se nahi padh raha).'} Data phir bhi queue ho gaya (lost nahi hua), par signal hai: **ruk jao**, \`'drain'\` ka wait karo — warna memory phoolti jayegi.`
            ),
          };
    case 'send2':
      return {
        icon: '🏁',
        title: `${R}: res.end(${e.n ? fmtBytes(e.n) : ''})`,
        text: bi(
          `The response is marked complete${e.chunked ? ' → in chunked mode the last chunk `0\\r\\n\\r\\n` is sent' : ''}. The bytes go through the socket to the kernel. ${e.ka ? 'Keep-alive: the socket stays open for the next request.' : 'No keep-alive → the server closes the socket after the response.'}`,
          `Response complete mark hua${e.chunked ? ' → chunked mode mein last chunk `0\\r\\n\\r\\n` jayega' : ''}. Bytes socket ke through kernel ko jaate hain. ${e.ka ? 'Keep-alive: socket open rahega agli request ke liye.' : 'Keep-alive nahi → response ke baad server socket band karega.'}`
        ),
      };
    case 'sraw':
      return {
        icon: '📤',
        title: `${R}: server sends ${fmtBytes(e.n)}`,
        text: bi(
          `The server wrote **${e.n} bytes** to the socket${e.parts > 1 ? ` (${e.parts} writes, sent together via cork/uncork)` : ''} → libuv \`uv_try_write\` (as much as can go right away) → kernel send buffer → loopback TCP → the client's kernel.`,
          `Server ne socket pe **${e.n} bytes** likhe${e.parts > 1 ? ` (${e.parts} writes, cork/uncork se ek saath)` : ''} → libuv \`uv_try_write\` (jitna turant jaa sake) → kernel send buffer → loopback TCP → client ka kernel.`
        ),
      };
    case 'sdrain':
      return { icon: '🚰', title: `${R}: res 'drain'`, text: bi('The buffer emptied (the kernel took the data) → `drain` event. It is safe to call `write()` again now.', 'Buffer khali hua (kernel ne data le liya) → `drain` event. Ab dobara `write()` karna safe hai.') };
    case 'sfinish':
      return {
        icon: '📦',
        title: `${R}: res 'finish'`,
        text: bi(
          "On the server side all response data has been **handed to the OS**. This does **not** mean the client has read it — only that Node's job is done.",
          'Server side pe saara response data **OS ko de diya** gaya. Iska matlab ye **nahi** ki client ne padh liya — bas Node ka kaam khatam.'
        ),
      };
    case 'srclose':
      return {
        icon: '🔒',
        title: `${R}: res 'close'`,
        text: bi(
          `\`'close'\` of the ServerResponse — this response's lifecycle is over${e.finished ? ' (fully sent)' : ' (**without being fully sent** — the connection broke!)'}.`,
          `ServerResponse ka \`'close'\` — is response ka lifecycle khatam${e.finished ? ' (poora bheja gaya)' : ' (**poora bheje bina** — connection toot gaya!)'}.`
        ),
      };
    case 'cbytes':
      return {
        icon: '📥',
        title: `${R}: client socket 'data' ${fmtBytes(e.n)}`,
        text: bi(
          `The client's kernel received bytes → in the client loop's **poll phase** libuv read them → \`'data'\` event on \`net.Socket\`${e.parts > 1 ? ` (${e.parts} reads)` : ''} → the client's llhttp parser parses them.`,
          `Client ke kernel ne bytes receive kiye → client loop ke **poll phase** mein libuv ne read kiya → \`net.Socket\` ka \`'data'\` event${e.parts > 1 ? ` (${e.parts} reads)` : ''} → client ka llhttp parser inhe parse karta hai.`
        ),
      };
    case 'cresponse':
      return {
        icon: '📩',
        title: `${R}: 'response' ${e.status}`,
        text: bi(
          `The client's parser parsed the status line + headers → \`IncomingMessage\` → \`'response'\` event: **${e.status} ${e.msg || ''}** (HTTP/${e.hv}). The body streams in next.`,
          `Client ke parser ne status line + headers parse kiye → \`IncomingMessage\` → \`'response'\` event: **${e.status} ${e.msg || ''}** (HTTP/${e.hv}). Body abhi stream hogi.`
        ),
      };
    case 'cdata':
      return { icon: '🧩', title: `${R}: response 'data' ${fmtBytes(e.n)}`, text: bi(`A piece of the response body reached the client code (total ${fmtBytes(e.total)}).`, `Response body ka piece client code ko mila (total ${fmtBytes(e.total)}).`) };
    case 'cend': {
      const took = ms(q && q.tStart != null ? e.ms - q.tStart : null);
      return {
        icon: '🎉',
        title: `${R}: response 'end' ✓`,
        text: bi(
          `The whole response arrived — **${fmtBytes(e.total)}** of body, **${took}** after the request started.${q?.handlerMs != null ? ` Of that, the server handler's sync time was ${ms(q.handlerMs)}.` : ''}`,
          `Poora response mil gaya — **${fmtBytes(e.total)}** body. Request start se ab tak **${took}**.${q?.handlerMs != null ? ` Isme server handler ka sync time ${ms(q.handlerMs)} tha.` : ''}`
        ),
      };
    }
    case 'caborted':
      return { icon: '⚠️', title: `${R}: response aborted`, text: bi('The connection broke before the whole response arrived.', 'Response poora aane se pehle connection toot gaya.') };
    case 'cfree':
      return e.ka
        ? {
            icon: '🅿️',
            title: `Socket free → Agent pool${C}`,
            text: bi(
              "The response is finished and the socket is **idle** → the Agent parked it in its pool. The next request will reuse this socket (before the server's `keepAliveTimeout` runs out).",
              'Response khatam, socket **idle** hai → Agent ne pool mein park kiya. Agli request isi socket ko reuse karegi (server ka `keepAliveTimeout` khatam hone se pehle).'
            ),
          }
        : {
            icon: '🗑',
            title: `Socket free → destroy${C}`,
            text: bi('Keep-alive is off, so the Agent did not keep the free socket in its pool — it destroyed it.', 'Keep-alive off hai, isliye Agent ne free socket ko pool mein nahi rakha — destroy kar diya.'),
          };
    case 'cfin':
      return { icon: '👋', title: `Client: FIN received${C}`, text: bi("The server closed its side of the connection (TCP FIN) → `'end'` event on the client socket.", "Server ne apni taraf se connection band kiya (TCP FIN) → client socket ka `'end'` event.") };
    case 'sfin':
      return { icon: '👋', title: `Server: FIN received${C}`, text: bi("The client closed its side of the connection (TCP FIN) → `'end'` on the server socket.", "Client ne apni taraf se connection band kiya (TCP FIN) → server socket ka `'end'`.") };
    case 'cclose':
    case 'ssclose': {
      const sent = e.k === 'ssclose' && e.total != null;
      return {
        icon: '🔒',
        title: `${e.k === 'cclose' ? 'Client' : 'Server'} socket 'close'${C}`,
        text: bi(
          `The TCP socket is fully closed${e.hadError ? ' (**with an error**)' : ''}. The libuv \`uv_close()\` callback ran in the event loop's **close callbacks phase** → \`'close'\` event. ${sent ? `In total the server sent ${fmtBytes(e.total)} on this connection.` : ''}`,
          `TCP socket poori tarah band${e.hadError ? ' (**error ke saath**)' : ''}. libuv \`uv_close()\` ka callback event loop ke **close callbacks phase** mein chala → \`'close'\` event. ${sent ? `Is connection pe server ne total ${fmtBytes(e.total)} bheje.` : ''}`
        ),
      };
    }
    case 'cerror': {
      const why =
        e.code === 'ECONNRESET'
          ? bi(
              'The server **broke the connection abruptly** (process crash / socket destroy) — before the response arrived. This is the famous **"socket hang up"**.',
              'Server ne connection **abruptly tod diya** (process crash / socket destroy) — response aane se pehle. Yahi famous **"socket hang up"** hai.'
            )
          : e.code === 'ECONNREFUSED'
            ? bi('Nobody is **listening** on the port anymore (the server process has died) → the kernel answered with RST.', 'Port pe koi **listen hi nahi kar raha** (server process mar chuka hai) → kernel ne RST bheja.')
            : /deadline/.test(e.msg || '')
              ? bi('The server did not complete the response in time — the lab cancelled the request.', 'Server ne time pe response complete nahi kiya — lab ne request cancel ki.')
              : null;
      const err = `\`${e.code || ''} ${e.msg || ''}\``;
      return { icon: '❌', title: `${R}: client error ${e.code || ''}`, text: why ? bi(`${err} — ${why.en}`, `${err} — ${why.hi}`) : err };
    }
    case 'serror': {
      const err = `\`${e.code || ''} ${e.msg || ''}\``;
      return {
        icon: '⚠️',
        title: `Server ${e.where} error`,
        text:
          e.where === 'clientError'
            ? bi(
                `${err} — the parser got an invalid/incomplete request (or the connection broke midway). Node answers with \`400 Bad Request\`.`,
                `${err} — parser ko invalid/adhoori request mili (ya connection beech mein toota). Node \`400 Bad Request\` bhejta hai.`
              )
            : err,
      };
    }
    case 'cdeadline':
      return {
        icon: '⏰',
        title: 'Lab deadline',
        text: bi(
          `Some requests did not get a complete response in time (${e.open} open). The lab cancelled them — in a real client this would be a \`timeout\`. Did you forget \`res.end()\` in the handler?`,
          `Kuch requests ka response time pe complete nahi hua (${e.open} open). Lab ne unhe cancel kiya — real client mein ye \`timeout\` hota. Handler mein \`res.end()\` bhool gaye?`
        ),
      };
    case 'cdone':
      return {
        icon: '🏁',
        title: 'Client: all requests done',
        text: bi(
          'All requests finished. Now the lab cleans up: destroy the Agent (closes idle sockets) → send the server a shutdown message.',
          'Saari requests khatam. Ab lab cleanup karega: Agent destroy (idle sockets band) → server ko shutdown message.'
        ),
      };
    case 'shutdown':
      return {
        icon: '🧹',
        title: 'Lab: server.close()',
        text: bi(
          `The lab asked the server to stop: \`server.close()\` (no new connections) + \`closeAllConnections()\` (${e.open} open). This is not part of the real lifecycle — just cleanup.`,
          `Lab ne server ko band karne ko kaha: \`server.close()\` (naye connections band) + \`closeAllConnections()\` (${e.open} open). Ye real lifecycle ka hissa nahi — sirf cleanup.`
        ),
      };
    case 'sclosed':
      return { icon: '🧹', title: "Server 'close'", text: bi("The listening socket is closed and all connections are gone → the server's `close` callback.", 'Listening socket band, saare connections khatam → server ka `close` callback.') };
    case 'sexit':
      return e.code
        ? {
            icon: '☠️',
            title: `Server process exited (code ${e.code})`,
            text: bi('The server process exited with a non-zero code (crash). The client saw this through the `exit` event of `child_process`.', 'Server process non-zero code se band hua (crash). Client ne ye `child_process` ke `exit` event se dekha.'),
          }
        : { icon: '🔚', title: 'Server process exited (0)', text: bi('No work was left in the event loop (no open handles) → the process exited normally.', 'Event loop mein koi kaam nahi bacha (koi handle open nahi) → process normally exit hua.') };
    case 'skill':
      return {
        icon: '🔪',
        title: 'Lab killed the server',
        text: bi(
          "The server did not exit even after the shutdown — probably a timer/interval from the handler was still running (the loop stayed alive). The lab killed the process.",
          'Server shutdown ke baad bhi exit nahi hua — shayad handler ka koi timer/interval abhi bhi chal raha tha (loop zinda). Lab ne process kill kiya.'
        ),
      };
    case 'badHandler':
      return {
        icon: '⚠️',
        title: bi('handler.js exports the wrong thing', 'handler.js export galat hai'),
        text: bi(
          `\`module.exports\` must be a function: \`module.exports = (req, res) => { … }\` (got: ${e.got}).`,
          `\`module.exports\` function hona chahiye: \`module.exports = (req, res) => { … }\` (mila: ${e.got}).`
        ),
      };
    case 'cend2':
      return {
        icon: '✅',
        title: 'Run complete',
        text: bi(
          `The client process finished too. ${res.server?.crashed ? 'The server had **crashed** — see the error above.' : 'Everything shut down cleanly.'}`,
          `Client process bhi khatam. ${res.server?.crashed ? 'Server **crash** hua tha — upar error dekho.' : 'Sab saaf band hua.'}`
        ),
      };
    default:
      return { icon: '•', title: e.k, text: '' };
  }
}
