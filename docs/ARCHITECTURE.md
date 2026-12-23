# Runtime Lab — Architecture & module contract

Zero npm dependencies. Plain ES modules in the browser (no build step), plain Node on the server.
Runs on Windows / macOS / Linux with Node.js ≥ 18 and any modern browser (Chrome, Edge, Firefox, Safari).

```
server.js                 static server + auto-loads server/routes/*.js (+ security: localhost-only, token)
server/routes/*.js        each `export default [{ method, path, handler(ctx) }]`  → mounted as-is (use /api/... paths)
server/<feature>/         server-side helpers for a feature (runners, tracers, experiments)
public/index.html         app shell (token is injected into <meta name="lab-token">)
public/app.js             sidebar + hash router (#/<group>/<module>) + home + language switch + "Ask Claude"
public/shared/i18n.js     English ⇄ Hinglish: L(), bi(), T(), getLang(), setLang(), onLangChange()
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
  /** @param {HTMLElement} el empty container  @param {{route, meta, lang, restore}} ctx */
  async mount(el, ctx) {
    // build UI into el … if ctx.restore is set, bring back that state (see "Language switch")
    return {
      unmount() { /* clear timers, listeners, workers; player.destroy() */ },
      getContext() { /* plain text for "Ask Claude": code, current step, key state */ },
      getState() { /* JSON-able state to keep across a language switch: code, preset, tab, params, step… */ },
    };
  },
};
```

## The core idea: record → replay

Every simulation first **records a full trace** (array of steps). Each step is a self-contained
**snapshot** (everything needed to draw that moment) plus an explanation:

```js
{ line: 7, title: 'Promise.then callback → microtask queue', text: bi('English with `code`', 'Hinglish with `code`'), kind: 'micro', ...state }
```

`Player` then gives play / pause / step back / scrub / continue-to-breakpoint for free.
Snapshots must be immutable copies (don't share mutable objects between steps). Cap traces (e.g. 5 000 steps)
and show a friendly "trace too long / infinite loop?" message when the cap is hit.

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
- Every user-facing text exists in **English and Hinglish** (Roman Hindi + English technical terms). See below.
- Accuracy first: behaviour must match the real spec / V8 / Node / React. When something is simplified,
  say so in the UI ("simplified model").
- Every interactive element should be inspectable: clicking a stack frame / heap object / fiber / queue item
  shows its details.
- Untrusted text (user code, program output) is inserted as text (`h()` children / `textContent`), never as HTML.

## Language switch (English ⇄ Hinglish)

The topbar **EN / HI** switch changes the language of the whole app. English is the default; the choice is
saved in `localStorage` (`?lang=hi` in the URL also works). Rules:

- Use `L('English', 'Hinglish')` when building UI at mount/render time.
- **Never call `L()` at module top level** — ES modules are evaluated once, so the text would be stuck in the
  first language. Keep `bi('English', 'Hinglish')` values in top-level constants (presets, registries, theory)
  and in recorded traces; they are resolved at render time.
- The shared kit resolves `bi()` values for you: `h()` children and attributes, `rich()`, `page()`, `panel()`,
  `explainBox().set()`, `helpTip()`, `toast()`, `modal()`, `chip()`, `button()`, `select()`, `tabs()`, `legend()`.
  Elsewhere call `T(value)` (e.g. `textContent = T(x)`, SVG text built by hand, strings you concatenate).
- On a switch the shell re-mounts the current module with `ctx.restore = previousInstance.getState()`.
  Restore the user's code (if it was an unmodified preset, load that preset in the new language), preset,
  tab, parameters and player step. Rebuild the trace from cached raw data where possible instead of re-running
  real experiments, then `player.goto(step)`.
- Code samples: comments inside preset code are translated too (preset `code` may be `bi(en, hi)`).
- Server routes get `ctx.lang` (`'en' | 'hi'`) and `ctx.L(en, hi)` — `api()` sends the `x-lab-lang` header.
- `withLang(lang, fn)` runs `fn` synchronously in a given language. Engines use it to build a bilingual value from
  one template, e.g. `bi(withLang('en', make), withLang('hi', make))` (see `modules/browser/engine/lang.js`).
- Tests run in English by default; use `withLang('hi', fn)` to check the other language.

## Server routes

```js
// server/routes/example.js
export default [
  { method: 'POST', path: '/api/example/run', handler: async (ctx) => ctx.json({ ok: true, got: ctx.body }) },
];
```
`ctx = { req, res, body, query, root, lang, L(en, hi), json(obj, status), error(status, msg) }`. The browser calls it with
`api('/api/example/run', { code })` from `shared/ui.js` (adds the security token).
Child processes: always `process.execPath`, never a shell; enforce timeouts and output caps; clean temp dirs.
