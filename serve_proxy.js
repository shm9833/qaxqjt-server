/* 本地验收代理：静态站 + /api → 127.0.0.1:3901（隔离后端）
 * 仅用于本地兼容性测试。 */
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const url = require('url');

const ROOT = process.cwd();
const API_HOST = '127.0.0.1';
const API_PORT = 3901;
const PORT = 18090;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};

function proxyApi(req, res) {
  const targetPath = req.url.replace(/^\/api/, '') || '/';
  const opt = {
    hostname: API_HOST,
    port: API_PORT,
    path: targetPath,
    method: req.method,
    headers: { ...req.headers, host: `${API_HOST}:${API_PORT}` }
  };
  const p = http.request(opt, r => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  p.on('error', e => {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('proxy error: ' + e.message);
  });
  req.pipe(p);
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/') || req.url === '/api') {
    proxyApi(req, res);
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.parse(req.url).pathname);
  } catch (_) {
    res.writeHead(400); res.end('bad path'); return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.join(ROOT, pathname);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      fs.readFile(path.join(ROOT, '404.html'), (e2, d2) => {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(e2 ? 'Not Found' : d2);
      });
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/ws')) { socket.destroy(); return; }
  const upstream = net.connect(3902, '127.0.0.1', () => {
    const headers = Object.entries(req.headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}\r\n\r\n`);
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`STATIC_PROXY http://127.0.0.1:${PORT}  root=${ROOT}  api=${API_HOST}:${API_PORT}`);
});
