import { once } from 'node:events';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

export function close(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

export function startLoopback(handler) {
  const server = createServer(handler);
  return listen(server).then((origin) => ({
    server,
    origin,
    close: () => close(server),
  }));
}

export function sendJson(response, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': String(body.length),
    ...headers,
  });
  response.end(body);
}

export function sendGzipJson(response, status, payload, headers = {}) {
  const body = gzipSync(Buffer.from(JSON.stringify(payload)));
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Encoding': 'gzip',
    ...headers,
  });
  response.end(body);
}
