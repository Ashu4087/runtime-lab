// Node.js Runtime → Streams, Modules & Workers (three tabs). Every tab runs REAL Node child processes:
//   Streams  → /api/node/streams/run  (node:stream instrumented)       — smw-streams.js
//   Modules  → /api/node/modules/run  (CommonJS loader instrumented)   — smw-modules.js
//   Workers  → /api/node/workers/run  (worker_threads experiments)     — smw-workers.js
import { page, tabs, loadCss, store, h } from '../../shared/ui.js';
import { loadNodeCss, nodeInfo } from './common.js';
import { createStreamsTab } from './smw-streams.js';
import { createModulesTab } from './smw-modules.js';
import { createWorkersTab } from './smw-workers.js';

const THEORY = `
<p>Teeno topics ek hi baat ke alag pehlu hain: <b>Node ka main thread ek hai</b>, aur badi cheezein (bada data, bahut saari files, CPU-heavy kaam) usko atkaaye bina kaise handle hoti hain.</p>
<pre>
 Streams  → bada DATA chunks mein, buffer limit (highWaterMark) + backpressure ke saath — memory bounded
 Modules  → CODE kaise load hota hai: require() synchronous, ek baar execute, cache, cycles
 Workers  → bada CPU KAAM alag thread pe — main event loop responsive rehta hai
</pre>
<p>Har tab mein code/params <b>asli Node.js</b> child process mein chalte hain; chhota sa instrumentation (preload script) real events record karta hai, phir yahan ◀ ▶ se replay karo. Jo cheez <b>infer</b> ki gayi hai uspe <span class="nx-inferred" style="padding-right:6px">inferred</span> badge hai.</p>`;

export default {
  async mount(el) {
    await Promise.all([loadNodeCss(), loadCss(new URL('./node-smw.css', import.meta.url))]);
    const p = page({
      eyebrow: 'Node.js Runtime',
      title: 'Streams, Modules & Workers',
      tagline: '**Backpressure** live dekho, `require()` ka cache + circular deps trace karo, aur **worker_threads** se main thread ko free rakho — sab real Node mein.',
      theory: THEORY,
    });
    const env = h('span', { class: 'nx-env' });
    p.actions.append(env);
    nodeInfo().then((i) => {
      if (i) env.textContent = `Node ${i.node} · ${i.platform}/${i.arch} · ${i.cpus} CPUs`;
    });

    const inst = {};
    const makers = { streams: createStreamsTab, modules: createModulesTab, workers: createWorkersTab };
    const get = (id) => (inst[id] ||= makers[id]());
    let current = null;
    const t = tabs(
      [
        { id: 'streams', label: '🌊 Streams & backpressure', render: () => get('streams').root },
        { id: 'modules', label: '📦 Modules (require)', render: () => get('modules').root },
        { id: 'workers', label: '🧵 Workers', render: () => get('workers').root },
      ],
      {
        initial: store.get('nx-smw-tab', 'streams'),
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
    };
  },
};
