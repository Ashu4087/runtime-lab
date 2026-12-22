'use strict';
// Runtime Lab — CommonJS module-system instrumentation (preloaded with --require into the child).
//
// Wraps the real loader functions of node:module (same ones `require()` uses):
//   Module._load            → {e:'require'} … {e:'requireEnd', fresh|cached|builtin, partial, exports snapshot}
//   Module._resolveFilename → {e:'resolve', req → to}   (skipped by Node for repeat relative requires: it has its own relativeResolveCache)
//   Module.prototype._compile → {e:'exec'} / {e:'execEnd'}  (module body = the wrapper function running)
//   Module._extensions['.json'] → {e:'json'}
// Nothing here changes behaviour; we only observe arguments / return values.
const cap = require('../capture.cjs');
const { rec } = cap;
const Module = require('module');
const path = require('path');
const util = require('util');

const builtinSet = new Set(Module.builtinModules || []);
const isBuiltin = (r) => (typeof Module.isBuiltin === 'function' ? Module.isBuiltin(r) : builtinSet.has(String(r).replace(/^node:/, '')) || String(r).startsWith('node:'));

const APP = process.env.RTLAB_DIR ? path.resolve(process.env.RTLAB_DIR) : '';
function rel(f) {
  if (!f) return null;
  const r = cap.userRel(f);
  if (r) return r;
  return isBuiltin(f) ? String(f) : '…/' + String(f).split(/[\\/]/).slice(-2).join('/');
}
function relDir(d) {
  // show node_modules lookup dirs relative to the project: ./node_modules, ../node_modules, ../../node_modules …
  const s = String(d);
  if (!APP) return s;
  const r = path.relative(APP, s).replace(/\\/g, '/');
  if (!r) return '.';
  return r.startsWith('..') ? r : './' + r;
}

function site() {
  const s = cap.siteInfo(site);
  return s.u ? { f: s.f, l: s.l } : null;
}

function preview(v) {
  try {
    const s = util.inspect(v, { depth: 0, breakLength: Infinity, maxArrayLength: 5, maxStringLength: 40, colors: false });
    return s.length > 70 ? s.slice(0, 69) + '…' : s;
  } catch {
    return '?';
  }
}

/** Shallow snapshot of an exports value at this exact moment. */
function snapshot(v) {
  const type = v === null ? 'null' : typeof v;
  const out = { type };
  if (v && (type === 'object' || type === 'function')) {
    let keys = [];
    try {
      keys = Object.keys(v);
    } catch {}
    out.n = keys.length;
    out.keys = keys.slice(0, 12).map((k) => {
      let val;
      try {
        val = v[k];
      } catch {
        val = '?';
      }
      return [k, preview(val)];
    });
    if (type === 'function') out.fn = v.name || '(anonymous)';
  } else {
    out.value = preview(v);
  }
  return out;
}

let seq = 0;
let depth = 0;
const active = []; // stack of {id, file:null, fresh:false}

/* ------------------------------------------------------------------ resolution */
const origResolve = Module._resolveFilename;
Module._resolveFilename = function _resolveFilename(request, parent, isMain) {
  // Only the FIRST resolve inside a _load (before the module body runs) belongs to that require;
  // anything else is user code calling require.resolve() directly.
  const top = active[active.length - 1];
  const own = top && !top.resolved && !top.file;
  if (own) top.resolved = true;
  const ev = { e: 'resolve', req: parent ? String(request) : rel(request) || cap.stripPaths(String(request)), from: parent && parent.filename ? rel(parent.filename) : null, id: own ? top.id : null, t: rec.now() };
  const bare = !/^(\.{0,2}[\\/]|[a-zA-Z]:[\\/]|\/)/.test(String(request)) && !isBuiltin(request);
  if (bare && parent && Array.isArray(parent.paths)) ev.paths = parent.paths.slice(0, 6).map(relDir);
  try {
    const r = origResolve.apply(this, arguments);
    ev.to = rel(r);
    ev.builtin = isBuiltin(r) ? 1 : 0;
    ev.kind = ev.builtin ? 'core' : bare ? 'package' : 'path';
    rec.emit(ev);
    return r;
  } catch (err) {
    ev.err = err && err.code ? err.code : 'ERROR';
    ev.msg = cap.stripPaths(String((err && err.message) || err)).split('\n')[0].slice(0, 300);
    ev.kind = bare ? 'package' : 'path';
    rec.emit(ev);
    throw err;
  }
};

/* ------------------------------------------------------------------ load (require) */
const origLoad = Module._load;
Module._load = function _load(request, parent, isMain) {
  const id = ++seq;
  depth++;
  const st = site();
  const reqText = isMain ? rel(request) || cap.stripPaths(String(request)) : String(request);
  const ev = { e: 'require', id, req: reqText, from: parent && parent.filename ? rel(parent.filename) : null, depth, main: isMain ? 1 : 0, t: rec.now() };
  if (st) {
    ev.f = st.f;
    ev.l = st.l;
  }
  rec.emit(ev);
  const rec0 = { id, file: null, fresh: false, resolved: false };
  active.push(rec0);
  let ok = false;
  let ret;
  try {
    ret = origLoad.apply(this, arguments);
    ok = true;
    return ret;
  } catch (err) {
    rec.emit({ e: 'requireErr', id, code: (err && err.code) || null, msg: cap.stripPaths(String((err && err.message) || err)).split('\n')[0].slice(0, 300), t: rec.now() });
    throw err;
  } finally {
    active.pop();
    depth--;
    if (ok) {
      const builtin = isBuiltin(request);
      let file = rec0.file;
      let mod = file ? Module._cache[file] : null;
      if (!file && !builtin) {
        for (const k of Object.keys(Module._cache)) {
          if (Module._cache[k] && Module._cache[k].exports === ret) {
            file = k;
            mod = Module._cache[k];
            break;
          }
        }
      }
      const end = { e: 'requireEnd', id, req: reqText, to: builtin ? String(request) : rel(file), fresh: rec0.fresh ? 1 : 0, builtin: builtin ? 1 : 0, partial: mod && !mod.loaded ? 1 : 0, exp: snapshot(ret), t: rec.now() };
      rec.emit(end);
    }
  }
};

/* ------------------------------------------------------------------ module body execution */
const origCompile = Module.prototype._compile;
Module.prototype._compile = function _compile(content, filename) {
  const r = rel(filename);
  const top = active[active.length - 1];
  if (top && !top.file) {
    top.file = filename;
    top.fresh = true;
  }
  const lines = String(content).split('\n').length;
  rec.emit({ e: 'exec', f: r, id: top ? top.id : null, lines, depth, t: rec.now() });
  rec.flush(); // if this module body never finishes (infinite loop), we still know which one it was
  const before = this.exports;
  let ok = 0;
  try {
    const out = origCompile.apply(this, arguments);
    ok = 1;
    return out;
  } finally {
    rec.emit({ e: 'execEnd', f: r, id: top ? top.id : null, ok, replaced: this.exports !== before ? 1 : 0, exp: snapshot(this.exports), t: rec.now() });
  }
};

const origJson = Module._extensions['.json'];
Module._extensions['.json'] = function json(module, filename) {
  const top = active[active.length - 1];
  if (top && !top.file) {
    top.file = filename;
    top.fresh = true;
  }
  rec.emit({ e: 'json', f: rel(filename), id: top ? top.id : null, t: rec.now() });
  return origJson.apply(this, arguments);
};

rec.emit({ e: 'wrapper', text: Array.isArray(Module.wrapper) ? Module.wrapper : null });
cap.exitHook = () => {
  try {
    const files = [];
    const loaded = [];
    for (const [k, m] of Object.entries(Module._cache)) {
      const r = cap.userRel(k);
      if (!r) continue; // our own preload files etc.
      files.push(r);
      loaded.push(m && m.loaded ? 1 : 0);
    }
    rec.emit({ e: 'cache', files, loaded });
  } catch {}
};
