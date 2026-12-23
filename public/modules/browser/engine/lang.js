// Runtime Lab — Browser engine: English ⇄ Hinglish helpers (DOM-free, works in node:test).
//
// Recorded steps keep bilingual { en, hi } values (see shared/i18n.js) so a trace can be shown in either
// language without re-running it. B(fn) evaluates fn once per language: inside fn use L(en, hi) for
// the text and T(x) for nested bilingual parts (notes, frame reasons…).
import { bi, T, L, withLang } from '../../../shared/i18n.js';

export { bi, T, L };

/** B(() => L(`English ${x}`, `Hinglish ${x}`)) → { en, hi } */
export function B(fn) {
  return bi(withLang('en', fn), withLang('hi', fn));
}
