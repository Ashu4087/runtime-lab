// Runtime Lab — V8 module: DOM-free source helpers shared by the browser UI and the server route.
//
//   maskNatives(code)          → same-length copy where `%Foo(` (V8 natives syntax) becomes `$Foo(`
//                                 so acorn can parse it; offsets/lines stay identical.
//   analyzeSource(code, acorn) → { ok, ast, tokens, error, functionNames, topLevel }
//   lineColOf(code, offset)    → { line, column }  (1-based line, 0-based column)

import { L } from '../../../shared/i18n.js';

export const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

/** Native-call starts: `%` + Name + `(` in expression-start position (not `a %b(c)` modulo). */
export function findNatives(code) {
  const out = [];
  const re = /%([A-Za-z_][\w]*)\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    let j = m.index - 1;
    while (j >= 0 && /[ \t]/.test(code[j])) j--;
    const prev = j >= 0 ? code[j] : '';
    // after an identifier/number/closing bracket it's the modulo operator
    if (prev && /[\w$)\]'"`.]/.test(prev)) continue;
    out.push({ start: m.index, name: m[1] });
  }
  return out;
}

export function maskNatives(code) {
  const natives = findNatives(code);
  if (!natives.length) return { masked: code, natives };
  const arr = code.split('');
  for (const n of natives) arr[n.start] = '$';
  return { masked: arr.join(''), natives };
}

export function lineColOf(code, offset) {
  let line = 1;
  let last = 0;
  const end = Math.min(offset, code.length);
  for (let i = 0; i < end; i++) {
    if (code.charCodeAt(i) === 10) {
      line++;
      last = i + 1;
    }
  }
  return { line, column: end - last };
}

/**
 * Parse with acorn (script goal, like a CommonJS file / classic <script>).
 * @param {string} code
 * @param {{Parser:any, tokenizer?:any}} acorn  the acorn module (passed in so this file has no import path issues)
 */
export function analyzeSource(code, acorn, { tokens: wantTokens = false } = {}) {
  const { masked, natives } = maskNatives(code);
  const nativeStarts = new Set(natives.map((n) => n.start));
  let ast;
  try {
    ast = acorn.Parser.parse(masked, { ecmaVersion: 'latest', sourceType: 'script', locations: true, ranges: true, allowReturnOutsideFunction: true });
  } catch (err) {
    const loc = err.loc || (err.pos != null ? lineColOf(code, err.pos) : null);
    let message = String(err.message || err).replace(/\s*\(\d+:\d+\)$/, '');
    if (/'import' and 'export' may appear only/.test(message))
      message += L(
        ' — code here runs as CommonJS / a classic script: remove import/export (you can use require).',
        ' — yahan code CommonJS/classic script ki tarah chalta hai, import/export hata do (require use kar sakte ho).'
      );
    return { ok: false, error: { message, line: loc?.line ?? null, column: loc?.column ?? null, pos: err.pos ?? null }, natives };
  }
  let tokens = null;
  if (wantTokens && acorn.tokenizer) {
    tokens = [];
    try {
      for (const t of acorn.tokenizer(masked, { ecmaVersion: 'latest', locations: true, ranges: true, allowReturnOutsideFunction: true })) {
        tokens.push(t);
        if (tokens.length > 4000) break;
      }
    } catch {
      /* tokens are optional */
    }
  }
  return { ok: true, ast, tokens, natives, nativeStarts, functionNames: collectFunctionNames(ast), topLevel: collectTopLevel(ast) };
}

/** Every name V8 would give a SharedFunctionInfo (declarations, named expressions, inferred names, methods, classes). */
export function collectFunctionNames(ast) {
  const names = [];
  const seen = new Set();
  const add = (n, node, kind) => {
    if (!n || !IDENT_RE.test(n) || seen.has(n)) return;
    seen.add(n);
    names.push({ name: n, line: node?.loc?.start.line ?? null, kind });
  };
  walk(ast, (node, parent) => {
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        if (node.id) add(node.id.name, node, node.type === 'FunctionDeclaration' ? 'function' : 'function expression');
        break;
      case 'VariableDeclarator':
        if (node.id.type === 'Identifier' && node.init && /Function|Class/.test(node.init.type) && !node.init.id) add(node.id.name, node, node.init.type === 'ArrowFunctionExpression' ? 'arrow' : 'function');
        break;
      case 'AssignmentExpression':
        if (node.left.type === 'Identifier' && /FunctionExpression|ArrowFunctionExpression/.test(node.right.type) && !node.right.id) add(node.left.name, node, 'function');
        break;
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (node.id) add(node.id.name, node, 'class');
        break;
      case 'MethodDefinition':
      case 'Property':
        if (node.key && node.key.type === 'Identifier' && !node.computed && node.value && /Function/.test(node.value.type) && node.kind !== 'constructor')
          add(node.key.name, node, 'method');
        break;
    }
  });
  return names;
}

/** Top-level bindings (for the natives probe): functions/classes and variables. */
export function collectTopLevel(ast) {
  const functions = [];
  const variables = [];
  for (const st of ast.body) {
    if (st.type === 'FunctionDeclaration' && st.id) functions.push(st.id.name);
    else if (st.type === 'ClassDeclaration' && st.id) functions.push(st.id.name);
    else if (st.type === 'VariableDeclaration') {
      for (const d of st.declarations) {
        if (d.id.type !== 'Identifier') continue;
        if (d.init && /Function/.test(d.init.type)) functions.push(d.id.name);
        else if (d.init && d.init.type === 'ClassExpression') functions.push(d.id.name);
        else variables.push(d.id.name);
      }
    }
  }
  return { functions: [...new Set(functions)], variables: [...new Set(variables)] };
}

/** Minimal AST walker: visit(node, parent). */
export function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === 'string') walk(c, visit, node);
    } else if (v && typeof v.type === 'string') walk(v, visit, node);
  }
}
