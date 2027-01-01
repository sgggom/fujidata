#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile, execFileSync, spawn } = require('node:child_process');

const ROOT_DIR = __dirname;
const NATIVE_SWIFT = path.join(ROOT_DIR, 'native', 'raf-decode.swift');
const NATIVE_BIN = path.join(ROOT_DIR, 'native', 'raf-decode');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function ensureNativeRafBinary() {
  if (fs.existsSync(NATIVE_BIN)) return true;
  if (process.platform !== 'darwin' || !fs.existsSync(NATIVE_SWIFT)) return false;
  try {
    execFileSync('swiftc', ['-O', NATIVE_SWIFT, '-o', NATIVE_BIN], { stdio: 'ignore' });
    return fs.existsSync(NATIVE_BIN);
  } catch (_) {
    return false;
  }
}

const HAS_NATIVE_RAF = ensureNativeRafBinary();

function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function handleRequest(req, res) {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(parsedUrl.pathname);

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, nativeRafFallback: HAS_NATIVE_RAF, firmware: 'X-T5 4.32 V3' });
  }

  if (req.method === 'GET' && pathname === '/api/samples') {
    return sendJson(res, 200, { samples: [] });
  }

  if (req.method === 'POST' && pathname === '/api/decode-raf') {
    if (!HAS_NATIVE_RAF) {
      return sendJson(res, 501, { error: 'macOS CoreImage CIRAWFilter helper unavailable on this platform' });
    }
    const maxDim = Math.max(0, Math.min(8192, Number(parsedUrl.searchParams.get('maxDim') || '1280')));
    const extName = (parsedUrl.searchParams.get('ext') || '.RAF').replace(/[^a-zA-Z0-9.]/g, '') || '.RAF';
    const tmpId = crypto.randomBytes(8).toString('hex');
    const tmpIn = path.join(os.tmpdir(), `xt5-in-${tmpId}${extName}`);
    const tmpOut = path.join(os.tmpdir(), `xt5-out-${tmpId}.bin`);
    const cleanup = () => {
      try { fs.unlinkSync(tmpIn); } catch (_) {}
      try { fs.unlinkSync(tmpOut); } catch (_) {}
    };

    const ws = fs.createWriteStream(tmpIn);
    req.pipe(ws);
    ws.on('error', err => { cleanup(); sendJson(res, 500, { error: String(err) }); });
    ws.on('finish', () => {
      execFile(NATIVE_BIN, [tmpIn, tmpOut, String(maxDim)], { timeout: 60000 }, (err, stdout, stderr) => {
        if (err) { cleanup(); return sendJson(res, 422, { error: stderr || err.message }); }
        try {
          const meta = JSON.parse(stdout.trim());
          const payload = fs.readFileSync(tmpOut).subarray(8);
          cleanup();
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': payload.length,
            'X-Width': String(meta.width),
            'X-Height': String(meta.height),
            'X-Native-Width': String(meta.nativeWidth || meta.width),
            'X-Native-Height': String(meta.nativeHeight || meta.height),
            'X-Neutral-Temp': String(Math.round(meta.neutralTemperature || 5500)),
          });
          res.end(payload);
        } catch (e) { cleanup(); sendJson(res, 500, { error: String(e) }); }
      });
    });
    return;
  }

  if (req.method === 'GET') {
    const rel = (pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, ''));
    const target = path.resolve(ROOT_DIR, rel);
    if (!target.startsWith(ROOT_DIR + path.sep) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      return sendJson(res, 404, { error: 'Not found' });
    }
    const ext = path.extname(target).toLowerCase();
    const data = fs.readFileSync(target);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    return res.end(data);
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}

const args = process.argv.slice(2);
let port = Number(process.env.PORT || 5175);
let shouldOpen = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port' && args[i + 1]) port = Number(args[++i]);
  if (args[i] === '--open') shouldOpen = true;
}

const server = http.createServer(handleRequest);
server.on('error', err => {
  if (err.code === 'EADDRINUSE' && port < 5200) { port++; server.listen(port, '127.0.0.1'); }
  else { console.error(err); process.exit(1); }
});
server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}`;
  console.log(`FUJIFILM X-T5 V3 Film Studio running at ${url}`);
  console.log(`  macOS CoreImage compressed RAF fallback: ${HAS_NATIVE_RAF ? 'enabled' : 'unavailable (static embedded fallback active)'}`);
  if (shouldOpen && process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
});
