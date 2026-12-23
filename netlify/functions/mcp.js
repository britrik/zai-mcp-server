import { createHash, timingSafeEqual, webcrypto } from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import fetch from 'node-fetch';
import { loadMcpHttpConfig } from '../../config.js';
import { toSafeError } from '../../errors.js';
import { createMCPServer } from '../../index.js';

// The SDK reads crypto.randomUUID() when opening a stream. Node 18 can lack the global.
if (typeof globalThis.crypto === 'undefined') {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

export const config = { path: '/mcp' };

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
  'Cache-Control': 'no-store',
};

function errorResponse(status, message, extraHeaders = {}, code = -32000) {
  return Response.json({
    jsonrpc: '2.0',
    id: null,
    error: { code, message },
  }, { status, headers: { ...headers, ...extraHeaders } });
}

async function readBoundedBody(request, maxRequestBytes) {
  if (request.body === null) {
    return { bytes: new Uint8Array(0) };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxRequestBytes) {
        try { await reader.cancel(); } catch { /* ignore cancellation */ }
        return { overflow: true };
      }
      chunks.push(chunk);
    }
  } catch {
    try { await reader.cancel(); } catch { /* ignore cancellation */ }
    return { error: true };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes };
}

function decodeForBatchCheck(bytes) {
  // Match the SDK's default request-body decoding: non-fatal UTF-8, BOM strip.
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function rebuildRequest(request, bytes) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete('Content-Length');
  requestHeaders.delete('Transfer-Encoding');
  requestHeaders.delete('Connection');
  return new Request(request.url, {
    method: 'POST',
    headers: requestHeaders,
    body: bytes,
    signal: request.signal,
  });
}

export function createHttpHandler({ env = process.env, fetchImpl = fetch } = {}) {
  return async function handler(req) {
    const token = env.MCP_AUTH_TOKEN;
    if (token === undefined || token === '') {
      return errorResponse(500, 'Server configuration error: MCP_AUTH_TOKEN is required');
    }
    if (typeof token !== 'string' || !/^\S+$/.test(token)) {
      return errorResponse(
        500,
        'Server configuration error: MCP_AUTH_TOKEN must be a nonempty bearer token without whitespace',
      );
    }

    const match = /^Bearer +(\S+) *$/i.exec(req.headers.get('Authorization') || '');
    const digest = (value) => createHash('sha256').update(value).digest();
    if (!match || !timingSafeEqual(digest(match[1]), digest(token))) {
      return errorResponse(401, 'Unauthorized', { 'WWW-Authenticate': 'Bearer' });
    }

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (req.method !== 'POST') {
      return errorResponse(405, 'Method not allowed', { Allow: 'POST, OPTIONS' });
    }

    let maxRequestBytes;
    try {
      ({ maxRequestBytes } = loadMcpHttpConfig(env));
    } catch (error) {
      const safe = toSafeError(error);
      return errorResponse(500, safe.message);
    }

    const preflight = await readBoundedBody(req, maxRequestBytes);
    if (preflight.overflow) {
      return errorResponse(
        413,
        `Payload Too Large: Request body must not exceed ${maxRequestBytes} bytes`,
      );
    }
    if (preflight.error) {
      return errorResponse(400, 'Invalid request body');
    }

    if (Array.isArray(decodeForBatchCheck(preflight.bytes))) {
      return errorResponse(400, 'Batch requests are not supported.', {}, -32600);
    }

    let server;
    try {
      server = createMCPServer({ env, fetchImpl });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: maxRequestBytes,
      });
      await server.connect(transport);
      const response = await transport.handleRequest(rebuildRequest(req, preflight.bytes));
      const body = await response.arrayBuffer();
      const responseHeaders = new Headers(response.headers);
      for (const [name, value] of Object.entries(headers)) {
        responseHeaders.set(name, value);
      }
      return new Response(response.status === 202 || response.status === 204 ? null : body, {
        status: response.status,
        headers: responseHeaders,
      });
    } catch (error) {
      const safe = toSafeError(error);
      console.error(`MCP function error: ${safe.code}`);
      return errorResponse(500, 'Internal server error');
    } finally {
      if (server) {
        try { await server.close(); } catch { /* close failures are not logged */ }
      }
    }
  };
}

export default createHttpHandler();
