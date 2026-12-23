#!/usr/bin/env node
/**
 * Runtime Lab — local server (zero npm dependencies).
 *
 *   node server.js            → starts on http://127.0.0.1:4747 and opens your browser
 *   node server.js --no-open  → starts without opening a browser
 *   PORT=5000 node server.js  → custom port
 *
 * What it does:
 *   1. Serves the UI from ./public (static files).
 *   2. Loads every file in ./server/routes/*.js — each exports `default` = array of
 *      { method, path, handler(ctx) } — and mounts them under /api/...
 *
 * Security: some API routes execute code in a real Node child process, so:
 *   - we listen on 127.0.0.1 only (not reachable from your network),
 *   - we reject requests whose Host header isn't localhost (blocks DNS-rebinding),
 *   - every /api call must carry the per-launch random token in `x-lab-token`
 *     (other websites can't read it, so they can't call the API).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const ROUTES_DIR = path.join(ROOT, 'server', 'routes');
const HOST = '127.0.0.1';
const START_PORT = Number(process.env.PORT) || 4747;
const TOKEN = crypto.randomBytes(16).toString('hex');
const NO_OPEN = process.argv.includes('--no-open') || !!process.env.NO_OPEN;
const MAX_BODY = 1024 * 1024; // 1 MiB of JSON is plenty for code snippets

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

// ---------------------------------------------------------------- routes
/** @type {Map<string, Function>} key = "METHOD /path" */
const routes = new Map();

async function loadRoutes() {
  if (!fs.existsSync(ROUTES_DIR)) return;
  const files = fs.readdirSync(ROUTES_DIR).filter((f) => /\.m?js$/.test(f)).sort();
  for (const file of files) {
    try {
      const mod = await import(pathToFileURL(path.join(ROUTES_DIR, file)).href);
      const list = Array.isArray(mod.default) ? mod.default : [];
      for (const r of list) {
        const key = `${(r.method || 'GET').toUpperCase()} ${r.path}`;
        routes.set(key, r.handler);
      }
      console.log(`  ✓ routes: ${file} (${list.length})`);
    } catch (err) {
      console.error(`  ✗ failed to load routes from ${file}:`, err.message);
    }
  }
}

routes.set('GET /api/health', (ctx) =>
  ctx.json({ ok: true, node: process.version, platform: process.platform, arch: process.arch, pid: process.pid })
);

// ---------------------------------------------------------------- helpers
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function hostAllowed(req, port) {
  const host = (req.headers.host || '').toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function originAllowed(req, port) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin GETs and non-browser clients
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

// ---------------------------------------------------------------- static
function serveStatic(req, res, urlPath) {
  let rel;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400).end('Bad path');
    return;
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': MIME['.txt'] }).end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.html') data = Buffer.from(data.toString('utf8').replaceAll('%%LAB_TOKEN%%', TOKEN));
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------- server
function createServer(port) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}:${port}`);

    if (!hostAllowed(req, port)) {
      res.writeHead(403).end('Forbidden host');
      return;
    }

    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405).end('Method not allowed');
        return;
      }
      serveStatic(req, res, url.pathname);
      return;
    }

    // ---- API
    if (!originAllowed(req, port) || req.headers['x-lab-token'] !== TOKEN) {
      const hi = req.headers['x-lab-lang'] === 'hi';
      sendJson(res, 403, {
        error: hi ? 'Forbidden: lab token galat hai ya missing hai. Page reload karo.' : 'Forbidden: missing or wrong lab token. Reload the page.',
      });
      return;
    }
    const handler = routes.get(`${req.method} ${url.pathname}`);
    if (!handler) {
      sendJson(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
      return;
    }
    try {
      let body = null;
      if (req.method === 'POST' || req.method === 'PUT') {
        const raw = await readBody(req);
        body = raw ? JSON.parse(raw) : {};
      }
      // UI language sent by shared/ui.js api(): 'en' (default) or 'hi' (Hinglish).
      const lang = req.headers['x-lab-lang'] === 'hi' ? 'hi' : 'en';
      const ctx = {
        req,
        res,
        body,
        query: url.searchParams,
        root: ROOT,
        lang,
        /** Pick a message for the caller's language: ctx.L('English', 'Hinglish'). */
        L: (en, hi) => (lang === 'hi' && hi != null ? hi : en),
        json: (obj, status = 200) => sendJson(res, status, obj),
        error: (status, message) => sendJson(res, status, { error: message }),
      };
      await handler(ctx);
    } catch (err) {
      console.error(`[api] ${req.method} ${url.pathname} failed:`, err);
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || String(err) });
      else res.end();
    }
  });
}

function listen(port, attemptsLeft = 20) {
  return new Promise((resolve, reject) => {
    const server = createServer(port);
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
        resolve(listen(port + 1, attemptsLeft - 1));
      } else reject(err);
    });
    server.listen(port, HOST, () => resolve({ server, port }));
  });
}

function openBrowser(url) {
  const platform = process.platform;
  const [cmd, args] =
    platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]] // '' = empty window title (Node quotes it as "")
      : platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {}); // no browser opener available — user can click the URL
    child.unref();
  } catch {
    /* ignore */
  }
}

async function main() {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 18) {
    console.error(`Runtime Lab needs Node.js 18 or newer (you have ${process.version}).`);
    process.exit(1);
  }
  console.log('\n  Runtime Lab — starting…');
  await loadRoutes();
  const { server, port } = await listen(START_PORT);
  const url = `http://127.0.0.1:${port}/`;
  console.log(`\n  ▶ Open: ${url}`);
  console.log('  (Ctrl+C to stop)\n');
  if (!NO_OPEN) openBrowser(url);

  const shutdown = () => {
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
