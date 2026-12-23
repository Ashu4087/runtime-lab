// Bilingual text helpers for the mini-React engine (DOM-free, works in node:test).
// Trace steps / console lines store bi(en, hi) values; the UI resolves them with T() at render time,
// so a recorded trace can be shown in either language. See public/shared/i18n.js.
import { bi, T, L, isBi, getLang, withLang } from '../../../shared/i18n.js';

export { bi, T, L, isBi, getLang, withLang };

/** Resolve a value for a given language ('en' | 'hi') without touching the global language. */
export function pick(v, lang) {
  if (!isBi(v)) return v;
  return lang === 'hi' && v.hi != null ? v.hi : v.en;
}

/** Build a bi value from a function of the language: both((l) => `… ${pick(x, l)} …`). */
export const both = (fn) => bi(fn('en'), fn('hi'));

/** Concatenate strings and bi values. Returns a plain string when no part is bilingual. */
export function bcat(...parts) {
  const flat = parts.flat(Infinity).filter((p) => p != null && p !== false);
  if (!flat.some(isBi)) return flat.join('');
  return bi(flat.map((p) => pick(p, 'en')).join(''), flat.map((p) => pick(p, 'hi')).join(''));
}

/** Join a list of strings / bi values with a separator (which may itself be bi). */
export function bjoin(list, sep = '') {
  const out = [];
  list.forEach((x, i) => {
    if (i) out.push(sep);
    out.push(x);
  });
  return bcat(out);
}

/** Plain text for logs / "Ask Claude" context: resolve bi and strip **bold** markers. */
export const plain = (v) => String(T(v) ?? '').replace(/\*\*/g, '');
