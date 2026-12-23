// Node.js Runtime — module registry. These modules run YOUR code in a real Node child process
// (via /api/node/* routes) and replay the recorded trace. See docs/ARCHITECTURE.md.
import { bi } from '../../shared/i18n.js';

export default {
  id: 'node',
  title: 'Node.js Runtime',
  icon: '🟩',
  description: bi(
    'V8 + libuv: the 6 phases of the event loop, nextTick/microtasks, the thread pool, the journey of an HTTP request, streams, modules and workers. Here your code runs in **real Node.js**.',
    'V8 + libuv: event loop ke 6 phases, nextTick/microtasks, thread pool, HTTP request ka safar, streams, modules aur workers. Yahan code **asli Node.js** mein chalta hai.'
  ),
  modules: [
    { id: 'event-loop', title: 'Event Loop Phases', summary: 'timers → poll → check → close, nextTick vs Promise', load: () => import('./event-loop.js') },
    { id: 'threadpool', title: 'libuv Thread Pool', summary: 'fs/crypto/dns on 4 threads, UV_THREADPOOL_SIZE', load: () => import('./threadpool.js') },
    { id: 'http', title: 'HTTP Request Lifecycle', summary: 'socket → parser → handler → response stream', load: () => import('./http.js') },
    { id: 'streams-modules-workers', title: 'Streams, Modules & Workers', summary: 'Backpressure, require/ESM cache, worker_threads', load: () => import('./streams-modules-workers.js') },
  ],
};
