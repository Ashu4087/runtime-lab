// Tiny zero-dependency JS/JSX syntax highlighter → HTML string.
// Good enough for teaching snippets; not a full lexer (regex literals are not special-cased).

const KEYWORDS = new Set(
  ('break case catch class const continue debugger default delete do else export extends finally for from function ' +
    'if import in instanceof let new of return super switch this throw try typeof var void while with yield async await ' +
    'static get set true false null undefined NaN Infinity').split(' ')
);
const BUILTINS = new Set(
  ('console Promise setTimeout setInterval clearTimeout clearInterval setImmediate clearImmediate queueMicrotask ' +
    'requestAnimationFrame cancelAnimationFrame fetch process require module exports Math JSON Object Array String Number ' +
    'Boolean Symbol Map Set WeakMap WeakSet Date Error TypeError RegExp document window globalThis structuredClone ' +
    'React useState useEffect useLayoutEffect useMemo useCallback useRef useContext useReducer useTransition ' +
    'useDeferredValue createContext memo Suspense lazy Buffer fs http path os crypto stream events')
    .split(' ')
);

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[\s\S])*`?)|(\b(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?n?)\b)|(<\/?)([A-Za-z][\w.\-:]*)|([A-Za-z_$][\w$]*)|([\s\S])/gi;
const CALL_RE = /\s*\(/y; // is the identifier followed by "(" → function call

/**
 * @param {string} code
 * @param {{jsx?: boolean}} [opts]
 * @returns {string} HTML
 */
export function highlight(code, opts = {}) {
  const jsx = opts.jsx !== false;
  let out = '';
  let m;
  let inTag = false; // inside a JSX opening tag → identifiers are attributes
  let braceDepth = 0; // { … } nesting inside a JSX tag (attribute expressions)
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(code))) {
    const [all, com, str, num, lt, tag, ident, other] = m;
    if (com) out += `<span class="tok-com">${escapeHtml(com)}</span>`;
    else if (str) out += `<span class="tok-str">${escapeHtml(str)}</span>`;
    else if (num) out += `<span class="tok-num">${num}</span>`;
    else if (lt !== undefined) {
      const prev = code.slice(0, m.index).trimEnd().slice(-1);
      const looksJsx = jsx && (lt === '</' || /[(,=:?&|{}>;\[]|^$/.test(prev) || /return$/.test(code.slice(0, m.index).trimEnd()));
      if (looksJsx) {
        out += `${escapeHtml(lt)}<span class="tok-tag">${escapeHtml(tag)}</span>`;
        inTag = lt === '<';
        braceDepth = 0;
      } else {
        out += escapeHtml(lt);
        TOKEN_RE.lastIndex = m.index + lt.length; // re-scan the identifier normally
      }
    } else if (ident) {
      if (inTag && braceDepth === 0) out += `<span class="tok-attr">${ident}</span>`;
      else if (KEYWORDS.has(ident)) out += `<span class="tok-kw">${ident}</span>`;
      else if (BUILTINS.has(ident)) out += `<span class="tok-bi">${ident}</span>`;
      else {
        CALL_RE.lastIndex = TOKEN_RE.lastIndex;
        out += CALL_RE.test(code) ? `<span class="tok-fn">${ident}</span>` : ident;
      }
    } else {
      if (inTag) {
        if (other === '{') braceDepth++;
        else if (other === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (other === '>' && braceDepth === 0) inTag = false;
      }
      out += escapeHtml(all);
    }
  }
  return out;
}
