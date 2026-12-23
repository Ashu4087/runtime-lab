// Browser JS Runtime — module registry. Each `load` lazily imports a module file whose default
// export is { mount(container, ctx) → { unmount?(), getContext?(), getState?() } }. See docs/ARCHITECTURE.md.
// Texts are bilingual bi(en, hi) values: this file is evaluated once, the shell resolves them at render time.
import { bi } from '../../shared/i18n.js';

export default {
  id: 'browser',
  title: 'Browser JS Runtime',
  icon: '🌐',
  description: bi(
    'V8 engine + browser host: execution contexts, call stack, heap, Web APIs, task/microtask queues and the rendering pipeline.',
    'V8 engine + browser host: execution contexts, call stack, heap, Web APIs, task/microtask queues aur rendering pipeline.'
  ),
  modules: [
    { id: 'exec-context', title: 'Execution Context & Memory', summary: 'Hoisting, scope chain, closures, stack vs heap, GC', load: () => import('./exec-context.js') },
    { id: 'event-loop', title: 'Event Loop Core', summary: 'Call stack, Web APIs, task & microtask queues', load: () => import('./event-loop.js') },
    { id: 'rendering', title: 'Rendering Pipeline', summary: 'rAF → style → layout → paint, frame budget, jank', load: () => import('./rendering.js') },
    { id: 'v8', title: 'V8 Engine Internals', summary: 'Parse → AST → bytecode → TurboFan, hidden classes, deopt', load: () => import('./v8.js') },
  ],
};
