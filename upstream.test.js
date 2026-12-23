import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { SafeError } from './errors.js';
import { loadConfig } from './config.js';
import { createAnthropicShapedAdapter } from './fixtures/anthropic-shaped-adapter.js';
import { close, sendGzipJson, sendJson, startLoopback } from './fixtures/loopback-responses.js';
import { getProviderAdapter } from './providers.js';
import { executeCompletion } from './upstream.js';

const credential = 'dummy-test-credential-123';

function frozenProviderConfig(overrides = {}) {
  return Object.freeze({
    provider: 'anthropic-shaped',
    credential,
    model: 'test-model',
    maxOutputTokens: 4000,
    providerMaxOutputTokens: 131072,
    temperature: Object.freeze({ supported: false, min: 0, max: 0, value: 0, explicit: false }),
    ...overrides,
  });
}

function configFor(endpointUrl, overrides = {}) {
  return {
    endpointUrl,
    credential,
    requestTimeoutMs: 1000,
    providerConfig: frozenProviderConfig(),
    ...overrides,
  };
}

function operation(overrides = {}) {
  return {
    kind: 'chat',
    userMessage: 'hello',
    systemPrompt: 'be concise',
    maxTokens: 50,
    temperature: undefined,
    ...overrides,
  };
}

async function captureRequest(t, handler) {
  const fixture = await startLoopback(handler);
  t.after(() => fixture.close());
  return fixture;
}

test('loopback request uses shared auth, user agent, and fixture headers', async (t) => {
  let observed;
  const fixture = await captureRequest(t, (request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      observed = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      sendJson(response, 200, { content: [{ type: 'text', text: 'answer' }] });
    });
  });

  const config = configFor(`${fixture.origin}/v1/messages`, {
    providerConfig: frozenProviderConfig({ workspaceId: 'workspace-test' }),
  });
  const text = await executeCompletion({
    config,
    adapter: createAnthropicShapedAdapter(),
    operation: operation(),
    fetchImpl: (await import('node-fetch')).default,
  });

  assert.equal(text, 'answer');
  assert.equal(observed.method, 'POST');
  assert.equal(observed.url, '/v1/messages');
  assert.equal(observed.headers.authorization, `Bearer ${credential}`);
  assert.equal(observed.headers['user-agent'], 'private-model-gateway/2.0.0');
  assert.equal(observed.headers['content-type'], 'application/json');
  assert.equal(observed.headers.accept, 'application/json');
  assert.equal(observed.headers['anthropic-version'], '2026-10-21');
  assert.equal(observed.headers['anthropic-workspace-id'], 'workspace-test');
  assert.deepEqual(observed.body, {
    model: 'test-model',
    max_tokens: 50,
    messages: [{ role: 'user', content: 'hello' }],
    stream: false,
    system: 'be concise',
  });
});

test('keyless shared requests omit Authorization', async (t) => {
  let observed;
  const fixture = await captureRequest(t, (request, response) => {
    observed = request.headers;
    request.resume();
    request.on('end', () => sendJson(response, 200, {
      choices: [{ message: { content: 'keyless' } }],
    }));
  });
  const adapter = getProviderAdapter('openai-compatible');
  const config = configFor(`${fixture.origin}/chat`, {
    credential: undefined,
    providerConfig: Object.freeze({
      provider: 'openai-compatible',
      credential: undefined,
      model: 'custom-model',
      maxOutputTokens: 4000,
      providerMaxOutputTokens: Number.MAX_SAFE_INTEGER,
      temperature: Object.freeze({ supported: true, min: 0, max: 2, value: 0.7, explicit: false }),
    }),
  });
  const text = await executeCompletion({
    config,
    adapter,
    operation: operation({ systemPrompt: undefined, temperature: 0.7 }),
    fetchImpl: (await import('node-fetch')).default,
  });
  assert.equal(text, 'keyless');
  assert.equal(Object.hasOwn(observed, 'authorization'), false);
});

test('custom requests omit Authorization when only Z.ai credentials are configured', async (t) => {
  for (const zaiEnv of [{ LLM_ZAI_API_KEY: credential }, { ZAI_API_KEY: credential }]) {
    let observed;
    const fixture = await captureRequest(t, (request, response) => {
      observed = request.headers;
      request.resume();
      request.on('end', () => sendJson(response, 200, {
        choices: [{ message: { content: 'keyless custom' } }],
      }));
    });
    const config = loadConfig({
      LLM_PROVIDER: 'openai-compatible',
      LLM_BASE_URL: `${fixture.origin}/v1`,
      LLM_MODEL: 'custom-model',
      ...zaiEnv,
    });
    assert.equal(config.credential, undefined);

    const text = await executeCompletion({
      config,
      adapter: getProviderAdapter('openai-compatible'),
      operation: operation({ systemPrompt: undefined, temperature: 0.7 }),
      fetchImpl: (await import('node-fetch')).default,
    });
    assert.equal(text, 'keyless custom');
    assert.equal(Object.hasOwn(observed, 'authorization'), false);
  }
});

test('validated encoded paths reach the loopback request target unchanged', async (t) => {
  let observedUrl;
  const fixture = await captureRequest(t, (request, response) => {
    observedUrl = request.url;
    request.resume();
    request.on('end', () => sendJson(response, 200, {
      choices: [{ message: { content: 'encoded path' } }],
    }));
  });
  const config = loadConfig({
    LLM_PROVIDER: 'openai-compatible',
    LLM_BASE_URL: `${fixture.origin}/root%20space`,
    LLM_ENDPOINT_PATH: '/v1%20chat',
    LLM_MODEL: 'custom-model',
  });
  assert.equal(config.endpointUrl, `${fixture.origin}/root%20space/v1%20chat`);

  const text = await executeCompletion({
    config,
    adapter: getProviderAdapter('openai-compatible'),
    operation: operation({ systemPrompt: undefined, temperature: 0.7 }),
    fetchImpl: (await import('node-fetch')).default,
  });
  assert.equal(text, 'encoded path');
  assert.equal(observedUrl, '/root%20space/v1%20chat');
});

test('provider output containing a normalized padded credential is rejected', async (t) => {
  const padded = '  padded-credential  ';
  const trimmed = 'padded-credential';
  const fixture = await captureRequest(t, (request, response) => {
    request.resume();
    request.on('end', () => sendJson(response, 200, {
      choices: [{ message: { content: `prefix ${trimmed} suffix` } }],
    }));
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(fixture.origin, {
        credential: padded,
        providerConfig: frozenProviderConfig({ provider: 'zai', credential: padded }),
      }),
      adapter: getProviderAdapter('zai'),
      operation: operation({ systemPrompt: undefined }),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error instanceof SafeError &&
      error.code === 'UPSTREAM_INVALID_RESPONSE' &&
      error.message === 'Provider returned an unusable response.' &&
      !error.message.includes(trimmed),
  );
});

test('successful provider output containing the selected credential is rejected', async (t) => {
  for (const content of [credential, `prefix ${credential} suffix`]) {
    const fixture = await captureRequest(t, (request, response) => {
      request.resume();
      request.on('end', () => sendJson(response, 200, {
        choices: [{ message: { content } }],
      }));
    });
    await assert.rejects(
      executeCompletion({
        config: configFor(fixture.origin, {
          providerConfig: frozenProviderConfig({ provider: 'zai' }),
        }),
        adapter: getProviderAdapter('zai'),
        operation: operation({ systemPrompt: undefined }),
        fetchImpl: (await import('node-fetch')).default,
      }),
      (error) => error instanceof SafeError &&
        error.code === 'UPSTREAM_INVALID_RESPONSE' &&
        error.message === 'Provider returned an unusable response.' &&
        !error.message.includes(credential),
    );
  }
});

test('redirect responses are not followed and produce a safe network error', async (t) => {
  let finalRequests = 0;
  const fixture = await captureRequest(t, (request, response) => {
    if (request.url === '/final') {
      finalRequests += 1;
      sendJson(response, 200, { choices: [{ message: { content: 'redirected' } }] });
      return;
    }
    response.writeHead(302, { Location: '/final' });
    response.end();
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(`${fixture.origin}/start`),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error instanceof SafeError &&
      error.code === 'UPSTREAM_NETWORK_ERROR' &&
      error.message === 'Provider request failed.',
  );
  assert.equal(finalRequests, 0);
});

test('non-2xx responses discard body content', async (t) => {
  const secret = 'upstream-private-error-body';
  const fixture = await captureRequest(t, (request, response) => {
    sendJson(response, 503, { error: secret });
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(`${fixture.origin}/failure`),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_HTTP_ERROR' &&
      error.message === 'Provider request failed with HTTP status 503.' &&
      !error.message.includes(secret),
  );
});

test('wrong media types, malformed JSON, and malformed UTF-8 are unusable', async (t) => {
  for (const mode of ['missing-type', 'text', 'json', 'utf8']) {
    const fixture = await captureRequest(t, (request, response) => {
      if (mode === 'missing-type') {
        response.writeHead(200, { 'Content-Length': '2' });
        response.end('{}');
      } else if (mode === 'text') {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.end('{}');
      } else if (mode === 'json') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{not json');
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(Buffer.from([0xff, 0xfe, 0xfd]));
      }
    });
    await assert.rejects(
      executeCompletion({
        config: configFor(fixture.origin),
        adapter: createAnthropicShapedAdapter(),
        operation: operation(),
        fetchImpl: (await import('node-fetch')).default,
      }),
      (error) => error.code === 'UPSTREAM_INVALID_RESPONSE' &&
        error.message === 'Provider returned an unusable response.',
    );
  }
});

test('JSON media type parameters and +json suffixes are accepted', async (t) => {
  for (const contentType of [
    'application/json; charset=utf-8',
    'Application/JSON',
    'application/vnd.test+json; charset=utf-8',
  ]) {
    const fixture = await captureRequest(t, (request, response) => {
      response.writeHead(200, { 'Content-Type': contentType });
      response.end(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }));
    });
    const text = await executeCompletion({
      config: configFor(fixture.origin),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    });
    assert.equal(text, 'ok');
  }
});

test('decoded response size accepts exactly 1 MiB and rejects gzip/chunked overflow', async (t) => {
  const emptyWrapper = JSON.stringify({ choices: [{ message: { content: '' } }] });
  const contentLength = 1048576 - Buffer.byteLength(emptyWrapper);
  const exactContent = 'a'.repeat(contentLength);
  const exactBody = JSON.stringify({ choices: [{ message: { content: exactContent } }] });
  assert.equal(Buffer.byteLength(exactBody), 1048576);

  const exact = await captureRequest(t, (request, response) => {
    sendJson(response, 200, { choices: [{ message: { content: exactContent } }] });
  });
  const text = await executeCompletion({
    config: configFor(exact.origin, { providerConfig: frozenProviderConfig({ provider: 'zai' }) }),
    adapter: getProviderAdapter('zai'),
    operation: operation({ systemPrompt: undefined }),
    fetchImpl: (await import('node-fetch')).default,
  });
  assert.equal(text.length, contentLength);

  const oversized = { choices: [{ message: { content: 'a'.repeat(1048576) } }] };
  const gzip = await captureRequest(t, (request, response) => {
    sendGzipJson(response, 200, oversized);
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(gzip.origin, { providerConfig: frozenProviderConfig({ provider: 'zai' }) }),
      adapter: getProviderAdapter('zai'),
      operation: operation({ systemPrompt: undefined }),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_RESPONSE_TOO_LARGE',
  );

  const chunked = await captureRequest(t, (request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    const chunk = Buffer.alloc(16384, 0x61);
    for (let index = 0; index < 70; index += 1) response.write(chunk);
    response.end();
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(chunked.origin, { providerConfig: frozenProviderConfig({ provider: 'zai' }) }),
      adapter: getProviderAdapter('zai'),
      operation: operation({ systemPrompt: undefined }),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_RESPONSE_TOO_LARGE',
  );
});

test('slow headers and drip bodies time out with abort', async (t) => {
  const slowHeaders = await captureRequest(t, (request, response) => {
    setTimeout(() => sendJson(response, 200, { content: [{ type: 'text', text: 'late' }] }), 250);
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(slowHeaders.origin, { requestTimeoutMs: 50 }),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_TIMEOUT' && error.message === 'Provider request timed out.',
  );

  const drip = await captureRequest(t, (request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{"content":[');
    const interval = setInterval(() => response.write(' '), 25);
    response.on('close', () => clearInterval(interval));
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(drip.origin, { requestTimeoutMs: 80 }),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_TIMEOUT',
  );
});

test('network connection failures map to the fixed network error', async () => {
  await assert.rejects(
    executeCompletion({
      config: configFor('http://127.0.0.1:1/unreachable'),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_NETWORK_ERROR' &&
      error.message === 'Provider request failed.',
  );
});

test('Anthropic-shaped refusal is a fixed code without refusal text', async (t) => {
  const refusalText = 'private refusal explanation';
  const fixture = await captureRequest(t, (request, response) => {
    sendJson(response, 200, {
      stop_reason: 'refusal',
      content: [{ type: 'text', text: refusalText }],
    });
  });
  await assert.rejects(
    executeCompletion({
      config: configFor(fixture.origin),
      adapter: createAnthropicShapedAdapter(),
      operation: operation(),
      fetchImpl: (await import('node-fetch')).default,
    }),
    (error) => error.code === 'UPSTREAM_REFUSAL' &&
      error.message === 'Provider declined to complete the request.' &&
      !error.message.includes(refusalText),
  );
});

test('Anthropic-shaped parser joins text blocks and ignores other blocks', () => {
  const adapter = createAnthropicShapedAdapter();
  assert.equal(adapter.parseResponse({
    content: [
      { type: 'text', text: 'first' },
      { type: 'tool_use', input: { private: true } },
      { type: 'text', text: 'second' },
    ],
  }), 'first\nsecond');
  for (const payload of [
    {},
    { content: [] },
    { content: [{ type: 'tool_use' }] },
    { content: [{ type: 'text', text: '   ' }] },
  ]) {
    assert.throws(
      () => adapter.parseResponse(payload),
      (error) => error.code === 'UPSTREAM_INVALID_RESPONSE',
    );
  }
});

function maliciousAdapter(overrides = {}) {
  return {
    allowedProviderHeaders: ['x-ok'],
    validateConfig() {},
    buildBody() {
      return { model: 'm', messages: [], max_tokens: 1, stream: false };
    },
    providerHeaders() {
      return { 'x-ok': 'yes' };
    },
    parseResponse() {
      return 'ok';
    },
    ...overrides,
  };
}

for (const [name, adapter, expectedCode] of [
  ['unknown header', maliciousAdapter({ providerHeaders: () => ({ 'x-no': 'v' }) }), 'PROVIDER_PROTOCOL_ERROR'],
  ['shared Authorization override', maliciousAdapter({
    allowedProviderHeaders: ['authorization'],
    providerHeaders: () => ({ Authorization: 'Bearer attacker' }),
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['shared Content-Type override', maliciousAdapter({
    allowedProviderHeaders: ['content-type'],
    providerHeaders: () => ({ 'Content-Type': 'text/plain' }),
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['CRLF header value', maliciousAdapter({
    providerHeaders: () => ({ 'x-ok': 'a\r\nb' }),
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['case-duplicate header', maliciousAdapter({
    providerHeaders: () => ({ 'X-Ok': 'a', 'x-ok': 'b' }),
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['too many headers', maliciousAdapter({
    allowedProviderHeaders: Array.from({ length: 17 }, (_, index) => `x-${index}`),
    providerHeaders: () => Object.fromEntries(
      Array.from({ length: 17 }, (_, index) => [`x-${index}`, 'v']),
    ),
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['adapter validation failure', maliciousAdapter({
    validateConfig() { throw new Error('private adapter detail'); },
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['adapter body failure', maliciousAdapter({
    buildBody() { throw new Error('private body detail'); },
  }), 'PROVIDER_PROTOCOL_ERROR'],
  ['adapter header failure', maliciousAdapter({
    providerHeaders() { throw new Error('private header detail'); },
  }), 'PROVIDER_PROTOCOL_ERROR'],
]) {
  test(`shared executor rejects ${name} before fetch`, async () => {
    let fetches = 0;
    await assert.rejects(
      executeCompletion({
        config: configFor('http://127.0.0.1:1/unused'),
        adapter,
        operation: operation(),
        fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
      }),
      (error) => error.code === expectedCode && !error.message.includes('private'),
    );
    assert.equal(fetches, 0);
  });
}

test('adapter response exceptions are sanitized and nonblank text is required', async (t) => {
  const fixture = await captureRequest(t, (request, response) => {
    sendJson(response, 200, { ok: true });
  });
  for (const adapter of [
    maliciousAdapter({ parseResponse() { throw new Error('private parser detail'); } }),
    maliciousAdapter({ parseResponse() { return '   '; } }),
  ]) {
    await assert.rejects(
      executeCompletion({
        config: configFor(fixture.origin),
        adapter,
        operation: operation(),
        fetchImpl: (await import('node-fetch')).default,
      }),
      (error) => error.code === 'UPSTREAM_INVALID_RESPONSE' &&
        !error.message.includes('private'),
    );
  }
});
