# Runtime Lab — Architecture & module contract

Zero npm dependencies. Plain ES modules in the browser (no build step), plain Node on the server.
Runs on Windows / macOS / Linux with Node.js ≥ 18 and any modern browser (Chrome, Edge, Firefox, Safari).

```
server.js                 static server + auto-loads server/routes/*.js (+ security: localhost-only, token)
server/routes/*.js        each `export default [{ method, path, handler(ctx) }]`  → mounted as-is (use /api/... paths)
server/<feature>/         server-side helpers for a feature (runners, tracers, experiments)
public/index.html         app shell (token is injected into <meta name="lab-token">)
public/app.js             sidebar + hash router (#/<group>/<module>) + home + "Ask Claude"
public/shared/ui.js       DOM helpers & components (h, panel, page, chip, lane, tabs, explainBox, consoleView, api, …)
public/shared/editor.js   CodeEditor (highlight overlay, breakpoints, active line)
public/shared/player.js   Player (time-travel over precomputed steps)
public/shared/layout.js   page layout tools: draggable divider for every `.lab`, side-by-side/stacked mode,
                          ⛶ full-screen focus for columns/panels (+ mini player bar). Applied by app.js — modules need no code.
public/shared/styles.css  design system (colors with meaning, layout classes)
public/vendor/            acorn (JS parser) + acorn-jsx (ESM)  — MIT
public/modules/<group>/   index.js (registry) + one file per module + any engine/ code
tests/<group>/            node:test tests for engines, files named *.test.mjs (run: npm test  →  node --test)
```

## Module contract

`public/modules/<group>/index.js` lists modules with a lazy `load()`. A module file's default export:

```js
export default {
  /** @param {HTMLElement} el empty container  @param {{route, meta}} ctx */
  async mount(el, ctx) {
    // build UI into el …
    return {
      unmount() { /* clear timers, listeners, workers; player.destroy() */ },
      getContext() { /* plain text for "Ask Claude": code, current step, key state */ },
    };
  },
};
```

## The core idea: record → replay

Every simulation first **records a full trace** (array of steps). Each step is a self-contained
**snapshot** (everything needed to draw that moment) plus an explanation:

```js
{ line: 7, title: 'Promise.then callback → microtask queue', text: 'Hinglish explanation with `code`', kind: 'micro', ...state }
```

`Player` then gives play / pause / step back / scrub / continue-to-breakpoint for free.
Snapshots must be immutable copies (don't share mutable objects between steps). Cap traces (e.g. 5 000 steps)
and show a friendly "trace bahut lamba hai / infinite loop?" message when the cap is hit.

## Typical page

```js
import { page, panel, lane, chip, renderKeyed, explainBox, consoleView, button, select, helpTip, h } from '../../shared/ui.js';
import { CodeEditor } from '../../shared/editor.js';
import { Player } from '../../shared/player.js';

const p = page({ eyebrow: 'Browser JS Runtime', title: 'Event Loop Core', tagline: '…', theory: '<h4>…</h4><p>…</p>' });
const editor = new CodeEditor({ value: PRESETS[0].code, jsx: false, onRun: run });
const player = new Player({ onStep: draw });
player.isBreak = (s) => editor.breakpoints.has(s.line);
// layout: <div class="lab"> left column (editor, presets, Run, player, explainBox) | right column (visual panels) </div>
```

## Layout contract (so the shared layout tools work)

- Put the code column and the visualizer column as the **two direct children** of a `.lab` element.
  app.js then adds the draggable divider, the stacked mode and ⛶ Code / ⛶ Visualizer automatically.
- Build panels with `panel()` so they get the hover ⛶ full-screen button.
- If a visualization measures its container, re-measure on `window` `resize` (the layout tools dispatch
  one after dragging, switching mode, entering/leaving full screen).

## Design rules

- **Colors carry meaning** (see the top of `styles.css`): use `chip(label, kind)`, `panel({kind})`, `.k-<kind>` classes —
  never invent new colors for the same concept.
- Module-specific CSS: `loadCss(new URL('./x.css', import.meta.url))`, selectors prefixed (`.bx-`, `.nx-`, `.rx-`).
  Gotcha: `.k-<kind>` classes work by setting `--k`. A module rule like `.nx-box { --k: … }` has the same
  specificity and silently overrides `.k-micro` etc. — don't set `--k` on your own classes, or raise `.k-*` specificity.
- Shared kit modules (`ui.js`, `player.js`, `highlight.js`) can be imported in Node (no DOM touched at import time),
  but engines meant for `node:test` should still stay DOM-free.
- Explanations & theory in **Hinglish** (Roman Hindi + English technical terms). Labels may be English.
- Accuracy first: behaviour must match the real spec / V8 / Node / React. When something is simplified,
  say so in the UI ("simplified model").
- Every interactive element should be inspectable: clicking a stack frame / heap object / fiber / queue item
  shows its details.
- Untrusted text (user code, program output) is inserted as text (`h()` children / `textContent`), never as HTML.

## Server routes

```js
// server/routes/example.js
export default [
  { method: 'POST', path: '/api/example/run', handler: async (ctx) => ctx.json({ ok: true, got: ctx.body }) },
];
```
`ctx = { req, res, body, query, root, json(obj, status), error(status, msg) }`. The browser calls it with
`api('/api/example/run', { code })` from `shared/ui.js` (adds the security token).
Child processes: always `process.execPath`, never a shell; enforce timeouts and output caps; clean temp dirs.
