// Test helpers for the mini-React engine (in-memory host, no DOM).
import { createLab } from '../../public/modules/react/engine/runtime.js';
import { createMemoryHost } from '../../public/modules/react/engine/hosts.js';
import { T } from '../../public/shared/i18n.js';

/**
 * Run a JSX program and (optionally) a script of input events.
 * @returns lab + helpers: logs() user console lines, errors() React/runtime errors, text()
 */
export async function run(code, { script = [], level = 1, horizon = 3000, maxSteps = 20000 } = {}) {
  const host = createMemoryHost();
  const container = host.createContainer();
  const lab = createLab({ code, host, container, level, horizon, maxSteps });
  if (!lab.ok) throw new Error('compile failed: ' + lab.error.message);
  await lab.start();
  if (script.length) await lab.runScript(script);
  return wrap(lab, host, container);
}

export function wrap(lab, host, container) {
  return {
    lab,
    host,
    container,
    // console lines / step titles may be bilingual bi(en, hi) values → resolve for the current language
    logs: () => lab.tracer.console.filter((c) => c.source === 'user').map((c) => T(c.text)),
    errors: () => lab.tracer.console.filter((c) => c.kind === 'error' && c.source !== 'user').map((c) => T(c.text)),
    text: () => host.textContent(container),
    steps: () => lab.tracer.steps.map((s) => ({ ...s, title: T(s.title), text: T(s.text) })),
    rawSteps: () => lab.tracer.steps,
    kinds: () => lab.tracer.steps.map((s) => s.kind),
    renders: (name) => lab.tracer.renderLog.filter((r) => !r.skipped && !r.discarded && (!name || r.name === name)),
    click: (target) => lab.runScript([{ type: 'click', target }]),
    find: (sel) => lab.findTarget(sel),
  };
}
