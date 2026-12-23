import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test, { beforeEach } from 'node:test';
import { Response } from 'node-fetch';
import handler, { config, createHttpHandler } from './netlify/functions/mcp.js';

const token = 'local-test-token';
const credential = 'dummy-test-credential-123';
const origin = 'https://example.com/mcp';
const listMessage = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

beforeEach((t) => {
  const originalToken = process.env.MCP_AUTH_TOKEN;
  const originalFlag = process.env.ZAI_DISABLE_CUSTOM_SEARCH;
  process.env.MCP_AUTH_TOKEN = token;
  delete process.env.ZAI_DISABLE_CUSTOM_SEARCH;
  t.after(() => {
    for (const [name, value] of [
      ['MCP_AUTH_TOKEN', originalToken],
      ['ZAI_DISABLE_CUSTOM_SEARCH', originalFlag],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
});

function envWith(overrides = {}) {
  return {
    MCP_AUTH_TOKEN: token,
    LLM_ZAI_API_KEY: credential,
    ...overrides,
  };
}

function request({
  method = 'POST',
  authorization = `Bearer ${token}`,
  body,
  rawBody,
  headers: extraHeaders = {},
  url = origin,
} = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...extraHeaders,
  };
  if (authorization !== null) headers.Authorization = authorization;
  let requestBody;
  if (method === 'POST') {
    if (rawBody !== undefined) requestBody = rawBody;
    else requestBody = JSON.stringify(body ?? listMessage);
  }
  return new Request(url, { method, headers, body: requestBody });
}

function streamRequest(chunks, { headers = {}, errorAfter = false } = {}) {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        const chunk = chunks[index++];
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
        if (errorAfter && index === chunks.length) {
          controller.error(new Error('private stream failure'));
        }
      } else {
        controller.close();
      }
    },
  });
  return new Request(origin, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      ...headers,
    },
    body: stream,
    duplex: 'half',
  });
}

function assertCorsAndNoStore(response) {
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
}

async function responseJson(response) {
  return response.json();
}

test('HTTP transport uses Node Web Crypto when the global is absent', () => {
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { webcrypto } from 'node:crypto';
    delete globalThis.crypto;
    await import('./netlify/functions/mcp.js');
    assert.equal(globalThis.crypto, webcrypto);
  `], { cwd: new URL('.', import.meta.url), stdio: 'pipe' });
});

test('Functions v2 config maps /mcp', () => {
  assert.deepEqual(config, { path: '/mcp' });
});

test('unset and empty tokens fail closed before serving tools', async () => {
  for (const value of [undefined, '']) {
    const env = envWith();
    if (value === undefined) delete env.MCP_AUTH_TOKEN;
    else env.MCP_AUTH_TOKEN = value;
    let fetches = 0;
    const localHandler = createHttpHandler({
      env,
      fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
    });
    const response = await localHandler(request({ authorization: null }));
    assert.equal(response.status, 500);
    assert.match((await responseJson(response)).error.message, /MCP_AUTH_TOKEN is required/);
    assertCorsAndNoStore(response);
    assert.equal(fetches, 0);
  }
});

test('whitespace-bearing tokens are invalid configuration and are never logged', async (t) => {
  const logged = [];
  const originalError = console.error;
  console.error = (line) => logged.push(String(line));
  t.after(() => { console.error = originalError; });

  for (const invalid of ['   ', ' token ', 'two words', '\t']) {
    const env = envWith({ MCP_AUTH_TOKEN: invalid });
    let fetches = 0;
    const localHandler = createHttpHandler({
      env,
      fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
    });
    const response = await localHandler(request({ authorization: `Bearer ${invalid}` }));
    assert.equal(response.status, 500);
    assert.equal(
      (await responseJson(response)).error.message,
      'Server configuration error: MCP_AUTH_TOKEN must be a nonempty bearer token without whitespace',
    );
    assertCorsAndNoStore(response);
    assert.equal(fetches, 0);
    assert.equal(logged.join('\n').includes(invalid), false);
  }
});

for (const authorization of [null, '', 'Bearer wrong', token, 'Basic local-test-token']) {
  test(`rejects missing or wrong bearer credentials: ${JSON.stringify(authorization)}`, async () => {
    const response = await handler(request({ authorization }));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('WWW-Authenticate'), 'Bearer');
    assert.equal((await responseJson(response)).error.message, 'Unauthorized');
    assertCorsAndNoStore(response);
  });
}

test('provider credentials are not accepted as caller bearer tokens', async () => {
  const response = await handler(request({ authorization: `Bearer ${credential}` }));
  assert.equal(response.status, 401);
});

test('OPTIONS preflight fails closed without a server token', async () => {
  delete process.env.MCP_AUTH_TOKEN;
  const response = await handler(request({ method: 'OPTIONS', authorization: null }));
  assert.equal(response.status, 500);
  assert.match((await responseJson(response)).error.message, /MCP_AUTH_TOKEN is required/);
  assertCorsAndNoStore(response);
});

test('OPTIONS preflight requires a matching bearer token', async () => {
  const response = await handler(request({ method: 'OPTIONS', authorization: null }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('WWW-Authenticate'), 'Bearer');
  assert.equal((await responseJson(response)).error.message, 'Unauthorized');
  assertCorsAndNoStore(response);
});

test('authenticated OPTIONS preflight returns only CORS headers', async () => {
  const response = await handler(request({ method: 'OPTIONS' }));
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(response.headers.get('Access-Control-Allow-Headers'), /Authorization/);
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

for (const method of ['GET', 'DELETE', 'PUT']) {
  test(`${method} returns an authenticated JSON-RPC 405`, async () => {
    const response = await handler(request({ method }));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'POST, OPTIONS');
    const body = await responseJson(response);
    assert.equal(body.jsonrpc, '2.0');
    assert.equal(body.id, null);
    assert.equal(typeof body.error.code, 'number');
    assertCorsAndNoStore(response);
  });
}

test('initialize and discovery identify server 2.0.0 without sessions', async () => {
  const init = await handler(request({ body: {
    jsonrpc: '2.0', id: 7, method: 'initialize', params: {
      protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    },
  } }));
  assert.equal(init.status, 200);
  assert.equal(init.headers.get('Mcp-Session-Id'), null);
  assertCorsAndNoStore(init);
  const initBody = await responseJson(init);
  assert.equal(initBody.id, 7);
  assert.equal(initBody.result.serverInfo.name, 'private-model-gateway');
  assert.equal(initBody.result.serverInfo.version, '2.0.0');
  assert.ok(initBody.result.capabilities.tools);

  const response = await handler(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Mcp-Session-Id'), null);
  assertCorsAndNoStore(response);
  const body = await responseJson(response);
  assert.deepEqual(body.result.tools.map((tool) => tool.name), ['llm_chat', 'llm_summarize']);
});

test('HTTP tool calls keep provider credentials server-side', async () => {
  let observed;
  const localHandler = createHttpHandler({
    env: envWith(),
    fetchImpl: async (url, options) => {
      observed = { url, headers: options.headers, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'hosted answer' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const response = await localHandler(request({ body: {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'llm_chat', arguments: { message: 'hello' } },
  } }));
  assert.equal(response.status, 200);
  const body = await responseJson(response);
  assert.deepEqual(body.result, { content: [{ type: 'text', text: 'hosted answer' }] });
  assert.equal(observed.url, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(observed.headers.Authorization, `Bearer ${credential}`);
  assert.equal(JSON.stringify(body).includes(credential), false);
});

test('reflected provider credentials become a fixed safe error in hosted output and logs', async (t) => {
  const logged = [];
  const originalError = console.error;
  console.error = (line) => logged.push(String(line));
  t.after(() => { console.error = originalError; });

  const localHandler = createHttpHandler({
    env: envWith(),
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: `provider echoed ${credential}` } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  const response = await localHandler(request({ body: {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'llm_chat', arguments: { message: 'hello' } },
  } }));

  assert.equal(response.status, 200);
  const body = await responseJson(response);
  assert.deepEqual(body.result, {
    content: [{
      type: 'text',
      text: 'Error [UPSTREAM_INVALID_RESPONSE]: Provider returned an unusable response.',
    }],
    isError: true,
  });
  assert.equal(JSON.stringify(body).includes(credential), false);
  assert.equal(logged.join('\n').includes(credential), false);
});

test('malformed JSON receives the SDK protocol error', async () => {
  const validRequest = request();
  const response = await handler(new Request(validRequest.url, {
    method: 'POST', headers: validRequest.headers, body: '{',
  }));
  assert.equal(response.status, 400);
  assert.equal((await responseJson(response)).error.code, -32700);
  assertCorsAndNoStore(response);
});

test('actual-byte limit accepts equality and rejects overflow regardless of framing', async () => {
  const env = envWith({ MCP_MAX_REQUEST_BYTES: '1024' });
  let fetches = 0;
  const localHandler = createHttpHandler({
    env,
    fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
  });
  const base = JSON.stringify(listMessage);
  const exactBody = base + ' '.repeat(1024 - Buffer.byteLength(base));
  assert.equal(Buffer.byteLength(exactBody), 1024);

  const exact = await localHandler(request({
    rawBody: exactBody,
    headers: { 'Content-Length': '1024' },
  }));
  assert.equal(exact.status, 200);
  assertCorsAndNoStore(exact);

  const oversized = await localHandler(request({
    rawBody: `${exactBody} `,
    headers: { 'Content-Length': '1' },
  }));
  assert.equal(oversized.status, 413);
  assert.equal(
    (await responseJson(oversized)).error.message,
    'Payload Too Large: Request body must not exceed 1024 bytes',
  );
  assertCorsAndNoStore(oversized);
  assert.equal(fetches, 0);

  const noLength = await localHandler(request({ rawBody: `${exactBody} ` }));
  assert.equal(noLength.status, 413);
});

test('lying-high Content-Length is ignored in favour of actual bytes', async () => {
  let observed = 0;
  const localHandler = createHttpHandler({
    env: envWith(),
    fetchImpl: async () => {
      observed += 1;
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const response = await localHandler(request({
    headers: { 'Content-Length': '999999' },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual((await responseJson(response)).result.tools.map((tool) => tool.name), [
    'llm_chat', 'llm_summarize',
  ]);
  assert.equal(observed, 0);
});

test('chunked and no-length bodies obey the same actual-byte limit', async () => {
  const env = envWith({ MCP_MAX_REQUEST_BYTES: '1024' });
  const localHandler = createHttpHandler({ env, fetchImpl: async () => new Response('{}') });
  const base = JSON.stringify(listMessage);
  const exactBody = base + ' '.repeat(1024 - Buffer.byteLength(base));

  const chunked = await localHandler(streamRequest([exactBody.slice(0, 20), exactBody.slice(20)]));
  assert.equal(chunked.status, 200);

  const overflow = await localHandler(streamRequest([`${exactBody} `]));
  assert.equal(overflow.status, 413);
  assertCorsAndNoStore(overflow);
});

test('JSON-RPC batches are rejected before dispatch with zero provider calls', async () => {
  let fetches = 0;
  const localHandler = createHttpHandler({
    env: envWith(),
    fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
  });
  const batch = [
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'llm_chat', arguments: { message: 'hello' } },
    },
  ];
  const response = await localHandler(request({ body: batch }));
  assert.equal(response.status, 400);
  assert.deepEqual(await responseJson(response), {
    jsonrpc: '2.0',
    id: null,
    error: { code: -32600, message: 'Batch requests are not supported.' },
  });
  assertCorsAndNoStore(response);
  assert.equal(fetches, 0);
});

test('BOM-prefixed and invalid-UTF-8 batches receive the same fixed rejection', async () => {
  for (const rawBody of [
    Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])),
    ]),
    Buffer.concat([
      Buffer.from('[{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"llm_chat","arguments":{"message":"', 'utf8'),
      Buffer.from([0xff]),
      Buffer.from('"}}}]', 'utf8'),
    ]),
  ]) {
    let fetches = 0;
    const localHandler = createHttpHandler({
      env: envWith(),
      fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
    });
    const response = await localHandler(request({ rawBody }));
    assert.equal(response.status, 400);
    assert.deepEqual(await responseJson(response), {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Batch requests are not supported.' },
    });
    assertCorsAndNoStore(response);
    assert.equal(fetches, 0);
  }
});

test('BOM-prefixed single requests are processed normally', async () => {
  const rawBody = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(JSON.stringify(listMessage)),
  ]);
  const response = await handler(request({ rawBody }));
  assert.equal(response.status, 200);
  assert.deepEqual((await responseJson(response)).result.tools.map((tool) => tool.name), [
    'llm_chat', 'llm_summarize',
  ]);
});

test('body-stream failures produce a safe 400 without provider calls', async () => {
  let fetches = 0;
  const localHandler = createHttpHandler({
    env: envWith(),
    fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
  });
  const response = await localHandler(streamRequest(
    [JSON.stringify(listMessage)],
    { errorAfter: true },
  ));
  assert.equal(response.status, 400);
  assert.deepEqual(await responseJson(response), {
    jsonrpc: '2.0',
    id: null,
    error: { code: -32000, message: 'Invalid request body' },
  });
  assertCorsAndNoStore(response);
  assert.equal(fetches, 0);
});

test('invalid HTTP byte-limit configuration names only the variable and range', async () => {
  for (const value of ['1023', '1048577', 'abc']) {
    let fetches = 0;
    const localHandler = createHttpHandler({
      env: envWith({ MCP_MAX_REQUEST_BYTES: value }),
      fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
    });
    const response = await localHandler(request());
    assert.equal(response.status, 500);
    const message = (await responseJson(response)).error.message;
    assert.match(message, /MCP_MAX_REQUEST_BYTES/);
    assert.equal(message.includes(value), false);
    assertCorsAndNoStore(response);
    assert.equal(fetches, 0);
  }
});

test('unexpected handler failures log only the fixed safe code', async (t) => {
  const secret = 'runtime-built-request-secret';
  const logged = [];
  const originalError = console.error;
  console.error = (line) => logged.push(String(line));
  t.after(() => { console.error = originalError; });

  const req = request();
  Object.defineProperty(req, 'signal', {
    get() { throw new Error(secret); },
  });
  const response = await handler(req);
  assert.equal(response.status, 500);
  assert.deepEqual(await responseJson(response), {
    jsonrpc: '2.0',
    id: null,
    error: { code: -32000, message: 'Internal server error' },
  });
  assertCorsAndNoStore(response);
  assert.deepEqual(logged, ['MCP function error: INTERNAL_ERROR']);
  assert.equal(logged.join('\n').includes(secret), false);
});

for (const authorization of [`bearer ${token}`, `BEARER   ${token}`, `Bearer ${token} `]) {
  test(`accepts case-insensitive scheme and extra spaces: ${JSON.stringify(authorization)}`, async () => {
    const response = await handler(request({ authorization }));
    assert.equal(response.status, 200);
  });
}
