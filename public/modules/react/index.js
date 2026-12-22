// React.js — module registry. Powered by an instrumented mini-React (Fiber + hooks + scheduler)
// that follows React's real architecture and records every step. See docs/ARCHITECTURE.md.
export default {
  id: 'react',
  title: 'React.js Internals',
  icon: '⚛️',
  description: 'JSX se Fiber tree, reconciliation, render vs commit phase, hooks ki internal queues, re-render ke reasons, aur concurrent scheduler. Ek instrumented **mini-React** ke through, jo React ke real architecture ko follow karta hai.',
  modules: [
    { id: 'reconciliation', title: 'Render & Reconciliation', summary: 'JSX → Fiber tree → diff (keys) → commit', load: () => import('./reconciliation.js') },
    { id: 'hooks', title: 'Hooks Internals', summary: 'useState queue, batching, effect timing, stale closures', load: () => import('./hooks.js') },
    { id: 'rerender', title: 'Re-render Debugging', summary: 'Kaun kyun re-render hua, memo/useMemo/useCallback, Context', load: () => import('./rerender.js') },
    { id: 'concurrent', title: 'Concurrent & Scheduler', summary: 'Lanes, time slicing, useTransition, Suspense', load: () => import('./concurrent.js') },
  ],
};
