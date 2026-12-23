// Node.js Runtime → Streams, Modules & Workers (three tabs). Every tab runs REAL Node child processes:
//   Streams  → /api/node/streams/run  (node:stream instrumented)       — smw-streams.js
//   Modules  → /api/node/modules/run  (CommonJS loader instrumented)   — smw-modules.js
//   Workers  → /api/node/workers/run  (worker_threads experiments)     — smw-workers.js
import { page, tabs, loadCss, store, h, bi } from '../../shared/ui.js';
import { loadNodeCss, nodeInfo } from './common.js';
import { createStreamsTab } from './smw-streams.js';
import { createModulesTab } from './smw-modules.js';
import { createWorkersTab } from './smw-workers.js';

const THEORY = bi(
  `
<p>All three topics are different sides of the same idea: <b>Node has one main thread</b> — so how are big things (lots of data, many files, CPU-heavy work) handled without blocking it?</p>
<pre>
 Streams  → big DATA in chunks, with a buffer limit (highWaterMark) + backpressure — bounded memory
 Modules  → how CODE gets loaded: require() is synchronous, runs once, is cached, handles cycles
 Workers  → big CPU WORK on a separate thread — the main event loop stays responsive
</pre>
<p>In every tab the code/params run in a <b>real Node.js</b> child process; a small piece of instrumentation (a preload script) records the real events, and you replay them here with ◀ ▶. Anything that is <b>inferred</b> carries an <span class="nx-inferred" style="padding-right:6px">inferred</span> badge.</p>`,
  `
<p>Teeno topics ek hi baat ke alag pehlu hain: <b>Node ka main thread ek hai</b>, aur badi cheezein (bada data, bahut saari files, CPU-heavy kaam) usko atkaaye bina kaise handle hoti hain.</p>
<pre>
 Streams  → bada DATA chunks mein, buffer limit (highWaterMark) + backpressure ke saath — memory bounded
 Modules  → CODE kaise load hota hai: require() synchronous, ek baar execute, cache, cycles
 Workers  → bada CPU KAAM alag thread pe — main event loop responsive rehta hai
</pre>
<p>Har tab mein code/params <b>asli Node.js</b> child process mein chalte hain; chhota sa instrumentation (preload script) real events record karta hai, phir yahan ◀ ▶ se replay karo. Jo cheez <b>infer</b> ki gayi hai uspe <span class="nx-inferred" style="padding-right:6px">inferred</span> badge hai.</p>`
);

export default {
  /** @param {HTMLElement} el  @param {{restore?: {tab?: string, tabs?: object}}} [ctx] */
  async mount(el, ctx = {}) {
    await Promise.all([loadNodeCss(), loadCss(new URL('./node-smw.css', import.meta.url))]);
    // Language switch: ctx.restore = previous getState() → { tab, tabs: { streams, modules, workers } }.
    // Each tab gets its own state back (code, params, the raw run result and the step) — nothing is re-run.
    const restore = ctx.restore && typeof ctx.restore === 'object' ? ctx.restore : null;
    const restored = { ...(restore?.tabs || {}) };
    const p = page({
      eyebrow: 'Node.js Runtime',
      title: 'Streams, Modules & Workers',
      tagline: bi(
        'Watch **backpressure** live, trace `require()`\'s cache + circular deps, and keep the main thread free with **worker_threads** — all in real Node.',
        '**Backpressure** live dekho, `require()` ka cache + circular deps trace karo, aur **worker_threads** se main thread ko free rakho — sab real Node mein.'
      ),
      theory: THEORY,
    });
    const env = h('span', { class: 'nx-env' });
    p.actions.append(env);
    nodeInfo().then((i) => {
      if (i) env.textContent = `Node ${i.node} · ${i.platform}/${i.arch} · ${i.cpus} CPUs`;
    });

    const inst = {};
    const makers = { streams: createStreamsTab, modules: createModulesTab, workers: createWorkersTab };
    const get = (id) => {
      if (!inst[id]) {
        inst[id] = makers[id](restored[id] || null);
        delete restored[id]; // from now on the live tab reports its own state
      }
      return inst[id];
    };
    let current = null;
    const t = tabs(
      [
        { id: 'streams', label: '🌊 Streams & backpressure', render: () => get('streams').root },
        { id: 'modules', label: '📦 Modules (require)', render: () => get('modules').root },
        { id: 'workers', label: '🧵 Workers', render: () => get('workers').root },
      ],
      {
        initial: restore?.tab || store.get('nx-smw-tab', 'streams'),
        onChange: (id) => {
          current = id;
          store.set('nx-smw-tab', id);
          // let the tab's DOM attach first (tabs() appends after render)
          queueMicrotask(() => inst[id]?.activate?.());
        },
      }
    );
    t.root.classList.add('nx-smw-tabs');
    p.body.append(t.root);
    el.append(p.root);

    return {
      unmount() {
        for (const k of Object.keys(inst)) {
          try {
            inst[k].destroy();
          } catch (err) {
            console.error(err);
          }
        }
      },
      getContext() {
        const tab = inst[current];
        return `Page: Streams, Modules & Workers\n${tab ? tab.getContext() : ''}`;
      },
      /** Kept across a language switch: the open tab + every opened tab's state (tabs never opened keep what they had). */
      getState() {
        const tabsState = { ...restored };
        for (const [k, tab] of Object.entries(inst)) {
          try {
            tabsState[k] = tab.getState();
          } catch (err) {
            console.error('getState failed for tab', k, err);
          }
        }
        return { tab: current, tabs: tabsState };
      },
    };
  },
};
