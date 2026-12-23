import assert from 'node:assert/strict';
import test from 'node:test';
import { Response } from 'node-fetch';
import { createMCPServer } from './index.js';

const credential = 'dummy-test-credential-123';
const baseEnv = { LLM_ZAI_API_KEY: credential };

async function request(t, options, method, params = {}) {
  const server = createMCPServer(options);
  t.after(() => server.close());
  let respond;
  const response = new Promise((resolve) => { respond = resolve; });
  const transport = {
    async start() {},
    async close() {},
    async send(message) { respond(message); },
  };
  await server.connect(transport);
  transport.onmessage({ jsonrpc: '2.0', id: 1, method, params });
  return response;
}

function jsonFetch(result) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      choices: [{ message: { content: result } }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { calls, fetchImpl };
}

test('discovery returns exactly the canonical tools without provider credentials', async (t) => {
  const { calls, fetchImpl } = jsonFetch('unused');
  const message = await request(t, {
    env: { LLM_ZAI_API_KEY: '   ' },
    fetchImpl,
    logger: { error() {} },
  }, 'tools/list');
  assert.equal(message.error, undefined);
  const tools = message.result.tools;
  assert.deepEqual(tools.map((tool) => tool.name), ['llm_chat', 'llm_summarize']);
  assert.deepEqual(tools[0].inputSchema.required, ['message']);
  assert.deepEqual(tools[1].inputSchema.required, ['text']);
  assert.equal(tools[0].inputSchema.additionalProperties, false);
  assert.equal(tools[0].inputSchema.properties.max_tokens.maximum, 4000);
  assert.deepEqual(tools[0].inputSchema.properties.temperature, {
    type: 'number',
    minimum: 0,
    maximum: 1,
    description: 'Sampling temperature within the provider-supported range.',
  });
  assert.equal(calls.length, 0);
});

test('discovery failure sanitizes an injected adapter exception', async (t) => {
  const secret = 'runtime-built-adapter-secret';
  const logged = [];
  const message = await request(t, {
    env: {},
    logger: { error(line) { logged.push(line); } },
    adapterFor() {
      return {
        capabilities() { throw new Error(secret); },
      };
    },
  }, 'tools/list');
  assert.equal(
    message.error.message,
    'MCP error -32603: Error [INTERNAL_ERROR]: Internal server error',
  );
  assert.equal(JSON.stringify(message).includes(secret), false);
  assert.deepEqual(logged, []);
});

test('canonical chat uses injected env and fetch with exact upstream body', async (t) => {
  const { calls, fetchImpl } = jsonFetch('answer');
  const message = await request(t, {
    env: {
      ...baseEnv,
      LLM_MODEL: 'glm-5.4',
      LLM_MAX_TOKENS: '500',
      LLM_TEMPERATURE: '0.4',
    },
    fetchImpl,
    logger: { error() {} },
  }, 'tools/call', {
    name: 'llm_chat',
    arguments: { message: 'hello', system_prompt: 'context', max_tokens: 123, temperature: 0 },
  });
  assert.deepEqual(message.result, { content: [{ type: 'text', text: 'answer' }] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(calls[0].options.headers['User-Agent'], 'private-model-gateway/2.0.0');
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${credential}`);
  assert.deepEqual(calls[0].body, {
    model: 'glm-5.4',
    messages: [
      { role: 'system', content: 'context' },
      { role: 'user', content: 'hello' },
    ],
    max_tokens: 123,
    temperature: 0,
    stream: false,
  });
});

test('call validation rejects unknown fields and invalid values without fetch', async (t) => {
  const { calls, fetchImpl } = jsonFetch('unused');
  for (const args of [
    {},
    { message: '' },
    { message: 'ok', api_key: 'private-value' },
    { message: 'ok', model: 'caller-model' },
    { message: 'ok', base_url: 'https://caller.example.com' },
    { message: 'ok', max_tokens: 4001 },
    { message: 'ok', max_tokens: 0 },
    { message: 'ok', max_tokens: 1.5 },
    { message: 'ok', temperature: 1.1 },
  ]) {
    const message = await request(t, {
      env: baseEnv,
      fetchImpl,
      logger: { error() {} },
    }, 'tools/call', { name: 'llm_chat', arguments: args });
    assert.equal(message.result.isError, true);
    assert.match(message.result.content[0].text, /^Error \[TOOL_INVALID_ARGUMENTS\]: /);
    assert.equal(message.result.content[0].text.includes('private-value'), false);
    assert.equal(message.result.content[0].text.includes('caller-model'), false);
  }
  assert.equal(calls.length, 0);
});

test('input byte equality is accepted and overflow is rejected before fetch', async (t) => {
  const { calls, fetchImpl } = jsonFetch('ok');
  const env = { ...baseEnv, LLM_MAX_INPUT_BYTES: '1024' };
  const exact = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
    name: 'llm_chat', arguments: { message: 'a'.repeat(1024) },
  });
  assert.equal(exact.result.isError, undefined);
  const overflow = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
    name: 'llm_chat', arguments: { message: 'a'.repeat(1025) },
  });
  assert.equal(overflow.result.isError, true);
  assert.equal(overflow.result.content[0].text, 'Error [TOOL_INVALID_ARGUMENTS]: input exceeds LLM_MAX_INPUT_BYTES (1024)');
  assert.equal(calls.length, 1);
});

test('output ceiling rejects larger callers and allows exact and lower values', async (t) => {
  const { calls, fetchImpl } = jsonFetch('ok');
  const env = { ...baseEnv, LLM_MAX_TOKENS: '200000', LLM_PROVIDER: 'openai-compatible', LLM_BASE_URL: 'https://gateway.example.com/v1', LLM_MODEL: 'custom-model' };
  const exact = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
    name: 'llm_chat', arguments: { message: 'ok', max_tokens: 200000 },
  });
  assert.equal(exact.result.isError, undefined);
  assert.equal(calls[0].body.max_tokens, 200000);
  const lower = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
    name: 'llm_chat', arguments: { message: 'ok', max_tokens: 2 },
  });
  assert.equal(lower.result.isError, undefined);
  assert.equal(calls[1].body.max_tokens, 2);
  const rejected = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
    name: 'llm_chat', arguments: { message: 'ok', max_tokens: 200001 },
  });
  assert.equal(rejected.result.isError, true);
  assert.equal(calls.length, 2);
});

test('temperature boundaries follow the selected provider', async (t) => {
  const { calls, fetchImpl } = jsonFetch('ok');
  const env = {
    LLM_PROVIDER: 'openai-compatible',
    LLM_BASE_URL: 'https://gateway.example.com/v1',
    LLM_MODEL: 'custom-model',
  };
  for (const temperature of [0, 2]) {
    const message = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
      name: 'llm_chat', arguments: { message: 'ok', temperature },
    });
    assert.equal(message.result.isError, undefined);
    assert.equal(calls.at(-1).body.temperature, temperature);
  }
  const rejected = await request(t, { env, fetchImpl, logger: { error() {} } }, 'tools/call', {
    name: 'llm_chat', arguments: { message: 'ok', temperature: 2.01 },
  });
  assert.equal(rejected.result.isError, true);
});

test('aliases follow the switch and do not add advertised tools', async (t) => {
  const { calls, fetchImpl } = jsonFetch('alias answer');
  const enabled = await request(t, {
    env: { ...baseEnv, LLM_ENABLE_ZAI_TOOL_ALIASES: 'true' },
    fetchImpl,
    logger: { error() {} },
  }, 'tools/call', { name: 'zai_chat', arguments: { message: 'hello' } });
  assert.equal(enabled.result.content[0].text, 'alias answer');
  assert.equal(calls.length, 1);

  const disabled = await request(t, {
    env: { ...baseEnv, LLM_ENABLE_ZAI_TOOL_ALIASES: 'false' },
    fetchImpl,
    logger: { error() {} },
  }, 'tools/call', { name: 'zai_chat', arguments: { message: 'hello' } });
  assert.deepEqual(disabled.result, {
    content: [{ type: 'text', text: 'Error [TOOL_NOT_FOUND]: Tool is not available.' }],
    isError: true,
  });
  assert.equal(calls.length, 1);

  const list = await request(t, {
    env: { ...baseEnv, LLM_ENABLE_ZAI_TOOL_ALIASES: 'true' },
    fetchImpl,
    logger: { error() {} },
  }, 'tools/list');
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['llm_chat', 'llm_summarize']);
});

test('summary operations ignore caller ceilings and use fixed generation settings', async (t) => {
  const { calls, fetchImpl } = jsonFetch('summary');
  const message = await request(t, {
    env: { ...baseEnv, LLM_MAX_TOKENS: '777', LLM_TEMPERATURE: '0.9' },
    fetchImpl,
    logger: { error() {} },
  }, 'tools/call', {
    name: 'llm_summarize',
    arguments: { text: 'long text', length: 'short', style: 'bullets' },
  });
  assert.equal(message.result.content[0].text, 'summary');
  assert.deepEqual(calls[0].body, {
    model: 'glm-5.4',
    messages: [
      {
        role: 'system',
        content: 'You are a summarization assistant. Create a short summary in bullets format.',
      },
      { role: 'user', content: 'Please summarize the following text:\n\nlong text' },
    ],
    max_tokens: 777,
    temperature: 0.5,
    stream: false,
  });
  const invalid = await request(t, {
    env: baseEnv,
    fetchImpl,
    logger: { error() {} },
  }, 'tools/call', {
    name: 'llm_summarize', arguments: { text: 'text', max_tokens: 5 },
  });
  assert.equal(invalid.result.isError, true);
  assert.equal(calls.length, 1);
});

test('missing provider configuration is a safe per-call error', async (t) => {
  const { calls, fetchImpl } = jsonFetch('unused');
  const message = await request(t, {
    env: {},
    fetchImpl,
    logger: { error() {} },
  }, 'tools/call', { name: 'llm_chat', arguments: { message: 'hello' } });
  assert.deepEqual(message.result, {
    content: [{
      type: 'text',
      text: 'Error [CONFIG_INVALID]: Server configuration error: LLM_ZAI_API_KEY is required',
    }],
    isError: true,
  });
  assert.equal(calls.length, 0);
});
