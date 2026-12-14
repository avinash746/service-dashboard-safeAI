'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { load, dashboard } = require('./lib/data');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const data = load(path.join(__dirname, 'data', 'service-usage.json'));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });

  try {
    if (url.pathname === '/api/meta') {
      const { services, regions, minDate, maxDate } = data.meta;
      return json(res, 200, { services, regions, minDate, maxDate });
    }
    if (url.pathname === '/api/dashboard') {
      return json(res, 200, dashboard(data, Object.fromEntries(url.searchParams)));
    }
    if (url.pathname === '/api/data-quality') {
      return json(res, 200, { rows: data.rows.length, issues: data.issues });
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: 'internal error' });
  }

  // static files (path traversal safe)
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Dashboard running at http://localhost:${PORT}  (${data.rows.length} clean rows, ${data.issues.length} data-quality notes)`));
}
module.exports = server;
