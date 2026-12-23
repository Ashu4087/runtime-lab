// Runtime Lab — app shell: sidebar, hash router, home page, language switch, "Ask Claude", theme.
import { h, mount, modal, copyText, toast, store, legend, rich, L, T, getLang, setLang, onLangChange } from './shared/ui.js';
import { initLayoutPrefs, enhanceLayout, setMode, getMode, focusColumn, exitFocus } from './shared/layout.js';
import browser from './modules/browser/index.js';
import node from './modules/node/index.js';
import react from './modules/react/index.js';

const GROUPS = [browser, node, react];
const $ = (sel) => document.querySelector(sel);
const app = $('#app');
const main = $('#main');
const nav = $('#nav');
const crumbs = $('#crumbs');

let current = null; // { instance, group, module }
let stopLayout = null; // cleanup for shared/layout.js enhancements of the mounted module
let mountSeq = 0;

/* ------------------------------------------------------------------ sidebar */
function renderNav(active) {
  let n = 0;
  mount(
    nav,
    h(
      'a',
      { class: `nav-item nav-home${!active ? ' active' : ''}`, href: '#/' },
      h('span', { class: 'nav-item__num' }, '⌂'),
      h('span', null, L('Home — big picture', 'Home — big picture'))
    ),
    GROUPS.map((g) =>
      h(
        'div',
        { class: 'nav-group' },
        h('div', { class: 'nav-group__title' }, h('span', null, g.icon), g.title),
        g.modules.map((m) => {
          n++;
          const isActive = active && active.group === g.id && active.module === m.id;
          return h(
            'a',
            { class: `nav-item${isActive ? ' active' : ''}`, href: `#/${g.id}/${m.id}` },
            h('span', { class: 'nav-item__num' }, String(n)),
            h('span', null, m.title, h('span', { class: 'nav-item__sub' }, m.summary))
          );
        })
      )
    )
  );
}

/* ------------------------------------------------------------------ router */
/**
 * Mount the module for the current hash.
 * @param {{restore?: any, scrollTop?: number}} [opts] used when re-mounting after a language switch
 */
async function route(opts = {}) {
  const hash = location.hash.replace(/^#\/?/, '');
  const [gid, mid] = hash.split('/');
  const seq = ++mountSeq;

  // tear down the previous module
  stopLayout?.();
  stopLayout = null;
  if (current?.instance?.unmount) {
    try {
      current.instance.unmount();
    } catch (err) {
      console.error('unmount failed', err);
    }
  }
  current = null;
  app.classList.remove('nav-open');

  const group = GROUPS.find((g) => g.id === gid);
  const mod = group?.modules.find((m) => m.id === mid);
  app.classList.toggle('is-home', !group || !mod);
  if (!group || !mod) {
    renderNav(null);
    crumbs.replaceChildren();
    renderHome();
    document.title = 'Runtime Lab — JS · Node.js · React internals';
    if (opts.scrollTop) main.scrollTop = opts.scrollTop;
    return;
  }

  renderNav({ group: group.id, module: mod.id });
  mount(crumbs, `${group.icon} `, group.title, ' › ', h('b', null, mod.title));
  document.title = `${T(mod.title)} · Runtime Lab`;
  const container = h('div', { class: 'module-root' });
  mount(main, h('div', { class: 'page' }, h('span', { class: 'spinner' }), L(' loading…', ' load ho raha hai…')));
  main.scrollTop = 0;

  try {
    const loaded = await mod.load();
    if (seq !== mountSeq) return; // user navigated away meanwhile
    mount(main, container);
    const ctx = {
      route: { group: group.id, module: mod.id },
      meta: { title: T(mod.title), groupTitle: T(group.title) },
      lang: getLang(),
      restore: opts.restore, // whatever the previous instance's getState() returned (language switch)
    };
    const instance = (await loaded.default.mount(container, ctx)) || {};
    if (seq !== mountSeq) {
      instance.unmount?.();
      return;
    }
    current = { instance, group, module: mod };
    stopLayout = enhanceLayout(container); // draggable divider + ⛶ full-screen buttons
    if (opts.scrollTop) requestAnimationFrame(() => (main.scrollTop = opts.scrollTop));
  } catch (err) {
    console.error(err);
    if (seq !== mountSeq) return;
    mount(
      main,
      h(
        'div',
        { class: 'page' },
        h(
          'div',
          { class: 'error-box' },
          h('h3', null, L(`⚠️ "${T(mod.title)}" could not be loaded`, `⚠️ "${T(mod.title)}" load nahi ho paya`)),
          h(
            'p',
            { class: 'muted' },
            L(
              'The browser console (F12) shows the full error. You can paste this message into Claude Code and ask about it.',
              'Browser console (F12) mein poora error dikhega. Ye message Claude Code mein paste karke poochh sakte ho.'
            )
          ),
          h('pre', null, String(err?.stack || err))
        )
      )
    );
  }
}

/* ------------------------------------------------------------------ home */
function renderHome() {
  const kindOf = { browser: 'stack', node: 'micro', react: 'react' };
  let n = 0;
  const flow = (title, kind, lines) =>
    h(
      'div',
      { class: `card k-${kind}`, style: 'cursor:default' },
      h('div', { class: 'card__title' }, title),
      h('div', { class: 'card__sub' }, rich(lines))
    );

  mount(
    main,
    h(
      'div',
      { class: 'page' },
      h(
        'div',
        { class: 'hero' },
        h('h1', null, 'Runtime Lab 🔬'),
        h(
          'p',
          { class: 'muted', style: 'max-width:900px' },
          rich(
            L(
              'See what **really** happens inside JavaScript by running it yourself, **step by step**: call stack, queues, event loop, V8, libuv, Fiber tree, hooks and more. ' +
                'In every module, edit the code, press **Run**, then time-travel with ◀ ▶, set breakpoints by clicking the gutter, and read the explanation for each step.',
              'JavaScript ke andar actually kya hota hai, ye yahan **khud chala ke, step-by-step** dekho: call stack, queues, event loop, V8, libuv, Fiber tree, hooks sab kuch. ' +
                'Har module mein code edit karo, **Run** dabao, phir ◀ ▶ se time-travel karo, gutter pe click karke breakpoint lagao, aur har step ka explanation padho.'
            )
          )
        ),
        h(
          'div',
          { class: 'row wrap gap-16 small muted', style: 'margin-top:10px' },
          h('span', null, '▶ ', h('b', null, 'Run'), L(' = record a trace', ' = trace record')),
          h('span', null, h('kbd', null, '←'), ' ', h('kbd', null, '→'), ' step'),
          h('span', null, h('kbd', null, 'Space'), ' play/pause'),
          h('span', null, '🔴 gutter click = breakpoint'),
          h('span', null, h('b', null, 'EN / HI'), L(' = switch language', ' = language badlo')),
          h('span', null, '💬 ', h('b', null, 'Ask Claude'), L(' = copy context → paste into Claude Code', ' = context copy → Claude Code mein paste'))
        )
      ),

      h('div', { class: 'section-title' }, L('Big picture — how everything fits together', 'Big picture — sab ek dusre se kaise jude hain')),
      h(
        'div',
        { class: 'cards' },
        flow(
          '1 · JS Engine (V8)',
          'stack',
          L(
            'Your code goes **parse → bytecode → optimized machine code**. The engine only has a **call stack + heap**. It knows nothing about `setTimeout`, `fetch` or `fs`; the **host** provides those.',
            'Tumhara code **parse → bytecode → optimized machine code** banta hai. Engine ke paas sirf **Call Stack + Heap** hai. Engine ko `setTimeout`, `fetch`, `fs` ka pata hi nahi hota; ye sab **host** deta hai.'
          )
        ),
        flow(
          '2 · Host: Browser',
          'webapi',
          L(
            'The browser gives the engine **Web APIs** (timers, fetch, DOM events), a **task queue**, a **microtask queue** and **rendering** (rAF → style → layout → paint). The event loop coordinates all of them.',
            'Browser engine ko **Web APIs** (timers, fetch, DOM events), **task queue**, **microtask queue** aur **rendering** (rAF → style → layout → paint) deta hai. Event loop inhi ko coordinate karta hai.'
          )
        ),
        flow(
          '3 · Host: Node.js',
          'io',
          L(
            "Node runs the same engine (V8) with **libuv**: the event loop's **6 phases**, `nextTick` + microtasks, OS async I/O, and a **thread pool** for `fs` / `crypto` / `dns`.",
            'Node mein yahi engine (V8) **libuv** ke saath chalta hai: event loop ke **6 phases**, `nextTick` + microtasks, OS async I/O, aur `fs`/`crypto`/`dns` ke liye **thread pool**.'
          )
        ),
        flow(
          '4 · React (library)',
          'react',
          L(
            "React runs **on top of** the browser runtime. Your components become a **Fiber tree**, get **reconciled (diffed)**, and the DOM changes in the **commit** phase. The scheduler time-slices this work around the browser's event loop.",
            'React browser runtime ke **upar** chalta hai. Tumhare components se **Fiber tree** banta hai, **reconcile/diff** hota hai, phir **commit** mein DOM update hota hai. Scheduler isko browser ke event loop ke saath time-slice karta hai.'
          )
        )
      ),

      h('div', { class: 'section-title' }, L('Color language (same in every module)', 'Color language (har module mein same)')),
      h(
        'div',
        { class: 'panel' },
        h(
          'div',
          { class: 'panel__body' },
          legend([
            ['Call stack / running JS', 'stack'],
            ['Web APIs / timers', 'webapi'],
            ['Task (macrotask) queue', 'macro'],
            ['Microtask queue', 'micro'],
            ['Rendering', 'render'],
            ['process.nextTick', 'tick'],
            ['I/O · poll', 'io'],
            ['check · setImmediate', 'check'],
            ['close callbacks', 'close'],
            ['Thread pool / workers', 'thread'],
            ['Heap / memory', 'heap'],
            ['React render', 'react'],
            ['React commit', 'commit'],
            ['Effects', 'effect'],
          ])
        )
      ),

      GROUPS.map((g) => [
        h('div', { class: 'section-title' }, h('span', null, g.icon), g.title),
        g.description ? h('p', { class: 'muted', style: 'margin-top:-4px' }, rich(g.description)) : null,
        h(
          'div',
          { class: 'cards' },
          g.modules.map((m) => {
            n++;
            return h(
              'a',
              { class: `card k-${kindOf[g.id] || 'stack'}`, href: `#/${g.id}/${m.id}` },
              h('div', { class: 'card__title' }, h('span', { class: 'nav-item__num' }, String(n)), m.title),
              h('div', { class: 'card__sub' }, m.summary)
            );
          })
        ),
      ]),

      h('div', { class: 'section-title' }, L('Suggested learning path', 'Suggested learning path')),
      h(
        'ol',
        { class: 'muted', style: 'line-height:1.9' },
        h('li', null, rich(L('**Execution context & memory** → stack, heap, scope, closures (everything builds on this)', '**Execution context & memory** → stack, heap, scope, closures (sab kuch isi pe khada hai)'))),
        h('li', null, rich('**Event loop core** (browser) → tasks vs microtasks')),
        h('li', null, rich(L('**Rendering pipeline** → frame budget, rAF, why jank happens', '**Rendering pipeline** → frame budget, rAF, jank kyun hota hai'))),
        h('li', null, rich('**V8 internals** → JIT, hidden classes, deopt')),
        h('li', null, rich(L('**Node event loop phases** → how it differs from the browser', '**Node event loop phases** → browser se kya alag hai'))),
        h('li', null, rich('**libuv thread pool → HTTP lifecycle → streams/modules/workers**')),
        h('li', null, rich('**React: reconciliation → hooks → re-render debugging → concurrent**'))
      )
    )
  );
}

/* ------------------------------------------------------------------ Ask Claude */
function askClaude() {
  let context = '';
  if (current) {
    try {
      context = current.instance.getContext?.() || '';
    } catch (err) {
      context = `(module context error: ${err.message})`;
    }
  }
  const where = current ? `"${T(current.group.title)} → ${T(current.module.title)}"` : 'Home page';
  const text =
    L(`I'm exploring ${where} in Runtime Lab (a local visualizer app).\n`, `Main Runtime Lab (local visualizer app) mein ${where} explore kar raha hoon.\n`) +
    (context ? `\n--- Lab context ---\n${context.trim()}\n--- end ---\n` : '') +
    L('\nMy question: ', '\nMera sawaal (Hinglish mein samjhao): ');
  const ta = h('textarea', { class: 'input' });
  ta.value = text;
  const close = modal({
    title: L('💬 Ask Claude — copy the context', '💬 Ask Claude — context copy karo'),
    body: h(
      'div',
      { class: 'col gap-8' },
      h(
        'p',
        { class: 'muted small' },
        rich(
          L(
            'Copy this text, paste it into **Claude Code (terminal)** and type your question at the end. It already contains the current code, step and state, so Claude gets the full context.',
            'Ye text copy hoke **Claude Code (terminal)** mein paste karo, end mein apna sawaal likho. Isme current code, step aur state already hai, toh Claude ko poora context mil jayega.'
          )
        )
      ),
      ta
    ),
    actions: [
      { label: L('Cancel', 'Cancel') },
      {
        label: '📋 Copy',
        variant: 'primary',
        onClick: async (done) => {
          const ok = await copyText(ta.value);
          toast(
            ok
              ? L('Copied ✓ — now paste it into Claude Code', 'Copied ✓ — ab Claude Code mein paste karo')
              : L('Copy failed — select the text and copy it manually', 'Copy fail hua — text manually select karke copy karo'),
            ok ? 'ok' : 'err'
          );
          if (ok) done();
        },
      },
    ],
  });
  setTimeout(() => {
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, 30);
  return close;
}

function showKeys() {
  modal({
    title: L('⌨ Keyboard shortcuts', '⌨ Keyboard shortcuts'),
    body: h(
      'table',
      { class: 'data-table' },
      h(
        'tbody',
        null,
        [
          ['→ / ←', L('One step forward / back (time travel)', 'Ek step aage / peeche (time travel)')],
          ['Space', 'Play / pause'],
          ['Home / End', L('Jump to the start / end of the trace', 'Trace ke start / end pe jao')],
          ['Ctrl/Cmd + Enter', L('In the editor: Run', 'Editor mein: Run')],
          ['Tab / Shift+Tab', L('In the editor: indent / outdent', 'Editor mein: indent / outdent')],
          ['Gutter click', L('Toggle a breakpoint, then ⏩ runs to the next one', 'Breakpoint toggle, phir ⏩ se next breakpoint tak jao')],
          ['Divider drag', L('Resize code | visualizer (double-click = reset, focus it and use ← →)', 'Code | visualizer ka size badlo (double-click = reset, focus karke ← →)')],
          ['⛶ (topbar / panel)', L('Show code, visualizer or any panel full screen; ← → Space still work there', 'Code, visualizer ya koi bhi panel full screen; wahan bhi ← → Space chalte hain')],
          ['Esc', L('Leave full screen', 'Full screen se wapas')],
          ['EN / HI', L('Switch language (English / Hinglish); your code and step are kept', 'Language badlo (English / Hinglish); tumhara code aur step waise hi rehte hain')],
        ].map(([k, v]) => h('tr', null, h('td', null, h('kbd', null, k)), h('td', null, v)))
      )
    ),
  });
}

/* ------------------------------------------------------------------ language */
/** Topbar tooltips live in index.html; keep them in the current language. */
function applyShellText() {
  const titles = {
    '#nav-toggle': L('Show / hide sidebar', 'Sidebar dikhao / chhupao'),
    '[data-layout-mode="split"]': L('Side-by-side: code | visualizer (drag the divider to resize)', 'Side-by-side: code | visualizer (beech ka divider drag karke size badlo)'),
    '[data-layout-mode="stack"]': L('Stacked: code on top, visualizer below — both full width', 'Stacked: code upar, visualizer neeche — dono full width'),
    '#focus-code': L('Code section full screen (Esc = back)', 'Code section full screen (Esc = wapas)'),
    '#focus-vis': L('Visualizer full screen (Esc = back)', 'Visualizer full screen (Esc = wapas)'),
    '#ask-btn': L("Copy this module's context, then paste it into Claude Code and ask your question", 'Current module ka context copy karo, phir Claude Code mein paste karke sawaal poochho'),
    '#keys-btn': L('Keyboard shortcuts', 'Keyboard shortcuts'),
    '#theme-btn': L('Light / dark theme', 'Light / dark theme'),
  };
  for (const [sel, title] of Object.entries(titles)) {
    const el = $(sel);
    if (el) el.title = title;
  }
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === getLang()));
}

for (const b of document.querySelectorAll('[data-lang]')) b.addEventListener('click', () => setLang(b.dataset.lang));

onLangChange(() => {
  applyShellText();
  // Re-mount the current page in the new language, keeping the module's state (code, preset, step…).
  let restore;
  try {
    restore = current?.instance?.getState?.();
  } catch (err) {
    console.error('getState failed', err);
  }
  route({ restore, scrollTop: main.scrollTop });
});

/* ------------------------------------------------------------------ boot */
$('#ask-btn').addEventListener('click', askClaude);
$('#keys-btn').addEventListener('click', showKeys);
$('#theme-btn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  store.set('theme', next);
});
$('#nav-toggle').addEventListener('click', () => {
  if (window.matchMedia('(max-width: 820px)').matches) app.classList.toggle('nav-open');
  else {
    app.classList.toggle('nav-collapsed');
    store.set('nav.collapsed', app.classList.contains('nav-collapsed'));
  }
  setTimeout(() => window.dispatchEvent(new Event('resize')), 50); // let visualizations re-measure
});
if (store.get('nav.collapsed', false)) app.classList.add('nav-collapsed');

// layout: side-by-side vs stacked, full-screen code / visualizer
initLayoutPrefs();
const modeButtons = [...document.querySelectorAll('[data-layout-mode]')];
const syncModeButtons = () => modeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layoutMode === getMode())));
modeButtons.forEach((b) =>
  b.addEventListener('click', () => {
    exitFocus();
    setMode(b.dataset.layoutMode);
    syncModeButtons();
  })
);
syncModeButtons();
const focusOr = (which) => () => {
  if (!focusColumn(which)) toast(L('This page has no code | visualizer layout.', 'Is page pe code | visualizer layout nahi mila.'), 'warn');
};
$('#focus-code').addEventListener('click', focusOr('code'));
$('#focus-vis').addEventListener('click', focusOr('visualizer'));
applyShellText();
window.addEventListener('hashchange', () => route());
route();
