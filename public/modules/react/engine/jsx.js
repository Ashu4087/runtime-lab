// JSX → createElement transform for the mini-React lab (zero deps: acorn + acorn-jsx).
//
//   transformJSX(src) → { ok:true, code, clean, components:[{name,line,endLine}], defaultExport, warnings }
//                     | { ok:false, error:{ message, line, column } }
//
// - JSX becomes `__jsx(line, type, props, ...children)` (runtime = React.createElement + source line).
//   `clean` is the same program with `React.createElement(type, props, ...children)` for the "compiled" view.
// - Line numbers are preserved (newlines kept in place) so errors / highlights map back to the editor.
// - Instrumentation (only in `code`): `__L(n);` before every statement (→ "which line ran last"),
//   concise arrow bodies become `(__L(n), body)`, loops get `__G()` guards (infinite-loop protection).
// - `import … from 'react'` lines are removed (hooks are injected), aliases become `var x = __React.y`.
// - `export default function App` / `export default App` / `export const …` are supported.
import { Parser } from '../../../vendor/acorn.mjs';
import jsx from '../../../vendor/acorn-jsx.mjs';
import { bi } from './text.js';

const JSXParser = Parser.extend(jsx());

const KNOWN_MODULES = new Set(['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'scheduler']);

export function transformJSX(src) {
  let ast;
  try {
    ast = JSXParser.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true });
  } catch (err) {
    const loc = err.loc || {};
    return {
      ok: false,
      error: { message: `SyntaxError: ${String(err.message).replace(/\s*\(\d+:\d+\)$/, '')}`, line: loc.line ?? null, column: loc.column ?? null },
    };
  }

  const events = []; // { pos, kind:'ins'|'rep', text?, instr?, node?, end?, gen? }
  const components = [];
  const warnings = [];
  let defaultExport = null;

  const ins = (pos, text, instr = true) => events.push({ pos, kind: 'ins', text, instr });
  const rep = (start, end, gen) => events.push({ pos: start, kind: 'rep', end, gen });

  const lineOf = (pos) => {
    let n = 1;
    for (let i = 0; i < pos; i++) if (src.charCodeAt(i) === 10) n++;
    return n;
  };
  const nl = (a, b) => {
    let n = 0;
    for (let i = a; i < b; i++) if (src.charCodeAt(i) === 10) n++;
    return n;
  };

  /* ---------------------------------------------------------- walk */
  function isNode(x) {
    return x && typeof x === 'object' && typeof x.type === 'string';
  }
  function children(node) {
    const out = [];
    for (const key in node) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue;
      const v = node[key];
      if (Array.isArray(v)) for (const x of v) isNode(x) && out.push(x);
      else if (isNode(v)) out.push(v);
    }
    return out;
  }

  function addStatementLines(list) {
    for (const st of list) {
      if (!st || st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration' || st.type === 'EmptyStatement') continue;
      if (st.type === 'ImportDeclaration' || st.type.startsWith('Export')) continue;
      ins(st.start, `__L(${st.loc.start.line});`);
    }
  }

  function noteComponent(name, node) {
    if (name && /^[A-Z]/.test(name)) components.push({ name, line: node.loc.start.line, endLine: node.loc.end.line });
  }

  function walk(node, parent) {
    switch (node.type) {
      case 'JSXElement':
      case 'JSXFragment':
        rep(node.start, node.end, (mode) => genJSX(node, mode));
        break;
      case 'Program':
      case 'BlockStatement':
      case 'StaticBlock':
        addStatementLines(node.body);
        break;
      case 'SwitchCase':
        addStatementLines(node.consequent);
        break;
      case 'ArrowFunctionExpression':
        if (node.expression) {
          ins(node.body.start, `(__L(${node.body.loc.start.line}), `);
          ins(node.body.end, `)`);
        }
        break;
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
        if (node.body.type === 'BlockStatement') ins(node.body.start + 1, '__G();');
        else {
          ins(node.body.start, '{__G();');
          ins(node.body.end, '}');
        }
        break;
      case 'FunctionDeclaration':
        noteComponent(node.id?.name, node);
        break;
      case 'VariableDeclarator':
        if (node.id.type === 'Identifier' && node.init && /Function|Call/.test(node.init.type)) noteComponent(node.id.name, node);
        break;
      case 'ImportDeclaration': {
        const mod = node.source.value;
        const lines = nl(node.start, node.end);
        const decls = [];
        if (KNOWN_MODULES.has(mod)) {
          for (const sp of node.specifiers) {
            const local = sp.local.name;
            if (sp.type === 'ImportSpecifier') {
              const imported = sp.imported.name ?? sp.imported.value;
              if (imported !== local) decls.push(`var ${local} = __React.${imported};`);
            } else if (local !== 'React' && local !== 'ReactDOM') {
              decls.push(`var ${local} = __React;`);
            }
          }
        } else if (!/\.(css|scss|less|svg|png)$/.test(mod)) {
          warnings.push({ line: node.loc.start.line, message: bi(`import from '${mod}' ignored — only 'react' / 'react-dom' are available in the lab.`, `import from '${mod}' ignore kiya — lab mein sirf 'react' / 'react-dom' available hai.`) });
        }
        rep(node.start, node.end, () => decls.join(' ') + '\n'.repeat(lines));
        return; // don't descend
      }
      case 'ExportDefaultDeclaration': {
        const d = node.declaration;
        if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) {
          defaultExport = d.id.name;
          rep(node.start, d.start, () => '');
        } else if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') {
          // anonymous `export default function () {}` → give it a name so DevTools-style views can show it
          defaultExport = 'App';
          rep(node.start, d.start, () => '');
          const kw = d.type === 'FunctionDeclaration' ? (d.async ? 'async function' : 'function') : 'class';
          const kwEnd = src.indexOf(kw, d.start) + kw.length + (d.generator ? 1 : 0);
          ins(kwEnd, ' App', false);
          components.push({ name: 'App', line: d.loc.start.line, endLine: d.loc.end.line });
        } else if (d.type === 'Identifier') {
          defaultExport = d.name;
          rep(node.start, node.end, () => '');
          return;
        } else {
          defaultExport = '__default';
          rep(node.start, d.start, () => 'var __default = ');
        }
        break;
      }
      case 'ExportNamedDeclaration':
        if (node.declaration) rep(node.start, node.declaration.start, () => '');
        else {
          rep(node.start, node.end, () => '\n'.repeat(nl(node.start, node.end)));
          return;
        }
        break;
      default:
        break;
    }
    for (const c of children(node)) walk(c, node);
  }
  walk(ast, null);

  // sort: by position; at equal positions insertions come before replacements
  events.sort((a, b) => a.pos - b.pos || (a.kind === b.kind ? 0 : a.kind === 'ins' ? -1 : 1));

  function firstEventAt(pos) {
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].pos < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** emit source range [start, end) applying insertions and replacements (JSX, import/export) */
  function emit(start, end, mode) {
    let out = '';
    let pos = start;
    let i = firstEventAt(start);
    while (i < events.length) {
      const ev = events[i];
      if (ev.pos > end || (ev.kind === 'rep' && ev.pos >= end)) break;
      if (ev.pos < pos) {
        i++;
        continue;
      }
      out += src.slice(pos, ev.pos);
      pos = ev.pos;
      if (ev.kind === 'ins') {
        if (mode === 'code' || !ev.instr) out += ev.text;
        i++;
      } else {
        // pick the outermost replacement starting here
        let best = ev;
        let j = i + 1;
        while (j < events.length && events[j].pos === ev.pos) {
          if (events[j].kind === 'rep' && events[j].end > best.end) best = events[j];
          j++;
        }
        out += best.gen(mode);
        pos = best.end;
        i = firstEventAt(pos);
        // skip insertions strictly inside the replaced node (they were emitted by gen)
        while (i < events.length && events[i].pos < pos) i++;
      }
    }
    if (pos < end) out += src.slice(pos, end);
    return out;
  }

  /* ---------------------------------------------------------- JSX generation */
  function tagExpr(n) {
    if (n.type === 'JSXIdentifier') {
      const name = n.name;
      if (/^[a-z]/.test(name) || name.includes('-')) return JSON.stringify(name);
      return name;
    }
    if (n.type === 'JSXMemberExpression') return `${tagExpr(n.object).replace(/^"|"$/g, '')}.${n.property.name}`;
    if (n.type === 'JSXNamespacedName') return JSON.stringify(`${n.namespace.name}:${n.name.name}`);
    return 'undefined';
  }
  function propKey(name) {
    if (name.type === 'JSXNamespacedName') return JSON.stringify(`${name.namespace.name}:${name.name.name}`);
    return /^[A-Za-z_$][\w$]*$/.test(name.name) ? name.name : JSON.stringify(name.name);
  }

  /** Babel's cleanJSXElementLiteralChild */
  function cleanText(value) {
    const lines = value.split(/\r\n|\n|\r/);
    let lastNonEmpty = 0;
    for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) lastNonEmpty = i;
    let str = '';
    for (let i = 0; i < lines.length; i++) {
      let t = lines[i].replace(/\t/g, ' ');
      if (i !== 0) t = t.replace(/^[ ]+/, '');
      if (i !== lines.length - 1) t = t.replace(/[ ]+$/, '');
      if (t) {
        if (i !== lastNonEmpty) t += ' ';
        str += t;
      }
    }
    return str;
  }

  function genJSX(node, mode) {
    // line-preserving writer: parts are emitted in source order, newlines re-inserted as we go
    let out = '';
    let line = node.loc.start.line;
    const at = (srcLine) => {
      if (srcLine > line) {
        out += '\n'.repeat(srcLine - line);
        line = srcLine;
      }
    };
    const put = (text) => {
      out += text;
      for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
    };

    const isFrag = node.type === 'JSXFragment';
    const opening = isFrag ? node.openingFragment : node.openingElement;
    const callee = mode === 'code' ? `__jsx(${node.loc.start.line}, ` : 'React.createElement(';
    put(callee);
    put(isFrag ? (mode === 'code' ? '__React.Fragment' : 'React.Fragment') : tagExpr(opening.name));
    put(', ');

    // props
    const attrs = isFrag ? [] : opening.attributes;
    if (!attrs.length) put('null');
    else {
      put('{');
      attrs.forEach((a, idx) => {
        at(a.loc.start.line);
        if (idx) put(', ');
        if (a.type === 'JSXSpreadAttribute') {
          put('...');
          put(emit(a.argument.start, a.argument.end, mode));
        } else {
          put(propKey(a.name));
          put(': ');
          const v = a.value;
          if (v == null) put('true');
          else if (v.type === 'Literal') put(JSON.stringify(v.value));
          else if (v.type === 'JSXExpressionContainer') {
            at(v.expression.loc.start.line);
            put(v.expression.type === 'JSXEmptyExpression' ? 'undefined' : emit(v.expression.start, v.expression.end, mode));
          } else if (v.type === 'JSXElement' || v.type === 'JSXFragment') put(genJSX(v, mode));
        }
      });
      put('}');
    }

    // children
    for (const c of node.children) {
      if (c.type === 'JSXText') {
        const text = cleanText(c.value);
        if (text) {
          put(', ');
          put(JSON.stringify(text));
        }
        continue;
      }
      if (c.type === 'JSXExpressionContainer') {
        if (c.expression.type === 'JSXEmptyExpression') continue;
        at(c.expression.loc.start.line);
        put(', ');
        put(emit(c.expression.start, c.expression.end, mode));
        continue;
      }
      if (c.type === 'JSXSpreadChild') {
        at(c.expression.loc.start.line);
        put(', ...');
        put(emit(c.expression.start, c.expression.end, mode));
        continue;
      }
      // nested element / fragment
      at(c.loc.start.line);
      put(', ');
      put(genJSX(c, mode));
    }
    at(node.loc.end.line);
    put(')');
    return out;
  }

  const code = emit(0, src.length, 'code');
  const clean = emit(0, src.length, 'clean');
  return { ok: true, code, clean, components, defaultExport, warnings, lineCount: lineOf(src.length) };
}
