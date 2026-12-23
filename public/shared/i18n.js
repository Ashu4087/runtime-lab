// Runtime Lab — language switch: English ('en', default) ⇄ Hinglish ('hi').
//
// Works in the browser and in Node (engine tests): no DOM required.
//
//   L('English text', 'Hinglish text')   → string for the current language (evaluate at render time)
//   bi('English', 'Hinglish')            → { en, hi } value that is resolved later with T()
//   T(value)                             → resolves { en, hi } to a string; any other value passes through unchanged
//
// IMPORTANT: module top-level constants are evaluated ONCE (ES module cache), so never call L() at the
// top level of a module — store bi(...) values there and resolve them with T() (h(), rich(), page(),
// panel(), explainBox(), chip(), button(), select(), tabs(), toast(), modal() all call T() for you).
//
// When the user switches language the shell re-mounts the current module, passing
// ctx.restore = instance.getState() so the module can keep the user's code, preset and step.

const KEY = 'rtlab:lang';
export const LANGS = Object.freeze([
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'hi', label: 'Hinglish', short: 'HI' },
]);
const valid = (v) => v === 'en' || v === 'hi';

function initialLang() {
  try {
    const fromUrl = new URLSearchParams(globalThis.location?.search || '').get('lang');
    if (valid(fromUrl)) return fromUrl;
  } catch {}
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null');
    if (valid(saved)) return saved;
  } catch {}
  if (valid(globalThis.__RTLAB_LANG)) return globalThis.__RTLAB_LANG; // tests can preset this
  return 'en';
}

let lang = initialLang();
const listeners = new Set();

export const getLang = () => lang;

/** Change the language, persist it, and notify listeners (the shell re-mounts the module). */
export function setLang(next, { persist = true } = {}) {
  if (!valid(next) || next === lang) return;
  lang = next;
  if (persist) {
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
    } catch {}
  }
  if (globalThis.document) document.documentElement.lang = next === 'hi' ? 'hi-Latn' : 'en';
  for (const fn of [...listeners]) {
    try {
      fn(lang);
    } catch (err) {
      console.error('language listener failed', err);
    }
  }
}

/** Subscribe to language changes. Returns an unsubscribe function. */
export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Text for the current language. Hinglish falls back to English when missing. */
export const L = (en, hi) => (lang === 'hi' && hi != null ? hi : en);

/** A bilingual value, resolved later by T(). Safe to keep in module-level constants and traces. */
export const bi = (en, hi) => ({ en, hi });

/** true for a plain { en, hi } object produced by bi() or written inline. */
export function isBi(v) {
  return v != null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && 'en' in v && Object.keys(v).every((k) => k === 'en' || k === 'hi');
}

/** Resolve a value for the current language: { en, hi } → string; anything else is returned unchanged. */
export function T(v) {
  if (isBi(v)) return lang === 'hi' && v.hi != null ? v.hi : v.en;
  return v;
}

/** Run fn synchronously with a temporary language (not persisted), e.g. to build bi() values from one template, or in tests. */
export function withLang(temp, fn) {
  const prev = lang;
  lang = valid(temp) ? temp : prev;
  try {
    return fn();
  } finally {
    lang = prev;
  }
}

if (globalThis.document) document.documentElement.lang = lang === 'hi' ? 'hi-Latn' : 'en';
