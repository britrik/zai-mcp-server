import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { SafeError, toSafeError } from './errors.js';
import metadata from './metadata.cjs';
import { getProviderAdapter, providerDefinitions } from './providers.js';
import {
  classifyToolName,
  listTools,
  searchMigrationResult,
  toolErrorResult,
  toolTextResult,
  validateAndBuildOperation,
} from './tools.js';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

function capabilityProfile(overrides = {}) {
  return {
    provider: 'zai',
    maxOutputTokens: 4000,
    providerMaxOutputTokens: 131072,
    temperature: { supported: true, min: 0, max: 1, value: 0.7, explicit: false },
    ...overrides,
  };
}

function providerConfig(overrides = {}) {
  return Object.freeze({
    provider: 'zai',
    credential: 'dummy-test-credential-123',
    model: 'glm-5.4',
    maxOutputTokens: 4000,
    providerMaxOutputTokens: 131072,
    temperature: Object.freeze({ supported: true, min: 0, max: 1, value: 0.7, explicit: false }),
    ...overrides,
  });
}

function operationConfig(overrides = {}) {
  return {
    maxOutputTokens: 4000,
    maxInputBytes: 1024,
    temperature: { supported: true, min: 0, max: 2, value: 0.7, explicit: false },
    ...overrides,
  };
}

test('safe errors preserve only fixed code and message', () => {
  const fixed = new SafeError('TOOL_NOT_FOUND', 'Tool is not available.');
  assert.equal(toSafeError(fixed), fixed);
  const converted = toSafeError(new Error('private upstream detail'));
  assert.deepEqual(
    { name: converted.name, code: converted.code, message: converted.message },
    { name: 'SafeError', code: 'INTERNAL_ERROR', message: 'Internal server error' },
  );
  assert.equal(Object.hasOwn(converted, 'cause'), false);
});

test('package metadata bridge agrees with package.json', () => {
  assert.deepEqual(metadata, { name: pkg.name, version: pkg.version });
  assert.deepEqual(metadata, { name: 'private-model-gateway', version: '2.0.0' });
  assert.equal(Object.isFrozen(metadata), true);
});

test('runtime registry contains only the two supported providers', () => {
  assert.deepEqual(Object.keys(providerDefinitions).sort(), ['openai-compatible', 'zai']);
  assert.equal(Object.hasOwn(providerDefinitions, 'anthropic'), false);
  assert.equal(getProviderAdapter('zai'), getProviderAdapter('openai-compatible'));
  assert.throws(
    () => getProviderAdapter('anthropic'),
    (error) => error instanceof SafeError && error.code === 'CONFIG_INVALID' &&
      !error.message.includes('anthropic'),
  );
});

test('Z.ai capabilities are exact and non-secret', () => {
  const adapter = getProviderAdapter('zai');
  const profile = capabilityProfile();
  assert.deepEqual(Object.keys(profile).sort(), [
    'maxOutputTokens', 'provider', 'providerMaxOutputTokens', 'temperature',
  ]);
  assert.deepEqual(adapter.capabilities(profile), {
    maxTokens: 4000,
    temperature: { supported: true, min: 0, max: 1 },
  });
  assert.deepEqual(adapter.capabilities(capabilityProfile({ maxOutputTokens: 200000 })), {
    maxTokens: 131072,
    temperature: { supported: true, min: 0, max: 1 },
  });
});

test('custom capabilities honour the concrete safe-integer ceiling', () => {
  const adapter = getProviderAdapter('openai-compatible');
  assert.deepEqual(adapter.capabilities(capabilityProfile({
    provider: 'openai-compatible',
    maxOutputTokens: 200000,
    providerMaxOutputTokens: Number.MAX_SAFE_INTEGER,
    temperature: { supported: true, min: 0, max: 2, value: 0.7, explicit: false },
  })), {
    maxTokens: 200000,
    temperature: { supported: true, min: 0, max: 2 },
  });
  assert.deepEqual(adapter.capabilities(capabilityProfile({
    provider: 'openai-compatible',
    maxOutputTokens: Number.MAX_SAFE_INTEGER,
    providerMaxOutputTokens: Number.MAX_SAFE_INTEGER,
    temperature: { supported: false, min: 0, max: 2, value: 0.7, explicit: false },
  })), {
    maxTokens: Number.MAX_SAFE_INTEGER,
    temperature: { supported: false },
  });
});

test('adapter validation requires a model and Z.ai credential only', () => {
  const adapter = getProviderAdapter('zai');
  adapter.validateConfig(providerConfig());
  assert.throws(
    () => adapter.validateConfig(providerConfig({ credential: undefined })),
    (error) => error.code === 'CONFIG_INVALID' && !error.message.includes('dummy-test'),
  );
  assert.throws(
    () => adapter.validateConfig(providerConfig({ model: '' })),
    (error) => error.code === 'CONFIG_INVALID',
  );
  adapter.validateConfig(providerConfig({
    provider: 'openai-compatible',
    credential: undefined,
    model: 'custom-model',
  }));
});

test('shared adapter body has exact fields and no caller spreading', () => {
  const adapter = getProviderAdapter('zai');
  const config = providerConfig();
  const operation = {
    kind: 'chat',
    userMessage: 'hello',
    systemPrompt: 'be concise',
    maxTokens: 123,
    temperature: 0.2,
    apiKey: 'must-not-spread',
  };
  const body = adapter.buildBody(operation, config);
  assert.deepEqual(body, {
    model: 'glm-5.4',
    messages: [
      { role: 'system', content: 'be concise' },
      { role: 'user', content: 'hello' },
    ],
    max_tokens: 123,
    temperature: 0.2,
    stream: false,
  });
  assert.deepEqual(adapter.buildBody({ ...operation, systemPrompt: undefined, temperature: undefined }, config), {
    model: 'glm-5.4',
    messages: [{ role: 'user', content: 'hello' }],
    max_tokens: 123,
    stream: false,
  });
  assert.deepEqual(adapter.providerHeaders(config), {});
  assert.deepEqual(adapter.allowedProviderHeaders, []);
});

test('shared response parser returns only usable text', () => {
  const adapter = getProviderAdapter('openai-compatible');
  assert.equal(adapter.parseResponse({
    choices: [{ message: { content: '  answer\n' } }],
    extra: 'ignored',
  }), '  answer\n');
  for (const payload of [
    {},
    { choices: [] },
    { choices: [{}] },
    { choices: [{ message: { content: 3 } }] },
    { choices: [{ message: { content: '   ' } }] },
    { choices: [{ message: { refusal: 'no' } }] },
  ]) {
    assert.throws(
      () => adapter.parseResponse(payload),
      (error) => error instanceof SafeError && error.code === 'UPSTREAM_INVALID_RESPONSE',
    );
  }
});

test('tool discovery is canonical, ordered, and capability-derived', () => {
  const capabilities = {
    maxTokens: 200000,
    temperature: { supported: true, min: 0, max: 2 },
  };
  const tools = listTools(capabilities);
  assert.deepEqual(tools.map((tool) => tool.name), ['llm_chat', 'llm_summarize']);
  const [chat, summary] = tools;
  assert.deepEqual(chat.inputSchema.required, ['message']);
  assert.deepEqual(summary.inputSchema.required, ['text']);
  assert.equal(chat.inputSchema.additionalProperties, false);
  assert.equal(summary.inputSchema.additionalProperties, false);
  assert.deepEqual(chat.inputSchema.properties.max_tokens, {
    type: 'integer',
    minimum: 1,
    maximum: 200000,
    description: 'Maximum number of tokens in the response.',
  });
  assert.deepEqual(chat.inputSchema.properties.temperature, {
    type: 'number',
    minimum: 0,
    maximum: 2,
    description: 'Sampling temperature within the provider-supported range.',
  });
  assert.deepEqual(summary.inputSchema.properties.length.enum, ['short', 'medium', 'long']);
  assert.deepEqual(summary.inputSchema.properties.style.enum, ['bullets', 'paragraph', 'technical']);
  const serialized = JSON.stringify(tools);
  for (const forbidden of ['glm-5.4', 'https://', 'credential', 'zai_chat', 'zai_search']) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test('unsupported temperature is omitted from discovery', () => {
  const [chat] = listTools({ maxTokens: 123, temperature: { supported: false } });
  assert.equal(Object.hasOwn(chat.inputSchema.properties, 'temperature'), false);
  assert.equal(chat.inputSchema.properties.max_tokens.maximum, 123);
});

test('tool-name classification distinguishes canonical, alias, search, and unknown', () => {
  for (const name of ['llm_chat', 'llm_summarize']) {
    assert.deepEqual(classifyToolName(name, false), { kind: 'canonical', canonicalName: name });
  }
  assert.deepEqual(classifyToolName('zai_chat', true), { kind: 'alias', canonicalName: 'llm_chat' });
  assert.deepEqual(classifyToolName('zai_summarize', true), {
    kind: 'alias', canonicalName: 'llm_summarize',
  });
  assert.deepEqual(classifyToolName('zai_chat', false), { kind: 'unknown', canonicalName: undefined });
  assert.deepEqual(classifyToolName('zai_search', false), { kind: 'search', canonicalName: undefined });
  assert.deepEqual(classifyToolName('zai_search', true), { kind: 'search', canonicalName: undefined });
  assert.deepEqual(classifyToolName('unknown', true), { kind: 'unknown', canonicalName: undefined });
  assert.deepEqual(classifyToolName(undefined, true), { kind: 'unknown', canonicalName: undefined });
  assert.deepEqual(searchMigrationResult(), {
    content: [{
      type: 'text',
      text: 'Error [TOOL_RETIRED]: zai_search has been removed. Use web_search_prime for Z.ai or a separately configured search MCP for other providers.',
    }],
    isError: true,
  });
});

test('chat operations validate fields, bytes, tokens, and temperature', () => {
  const config = operationConfig({ maxInputBytes: 5, maxOutputTokens: 100 });
  assert.deepEqual(validateAndBuildOperation('llm_chat', {
    message: 'hello', system_prompt: '', max_tokens: 100, temperature: 0,
  }, config), {
    kind: 'chat',
    userMessage: 'hello',
    systemPrompt: undefined,
    maxTokens: 100,
    temperature: 0,
  });
  assert.deepEqual(validateAndBuildOperation('llm_chat', {
    message: 'abcd', system_prompt: 'e',
  }, config), {
    kind: 'chat', userMessage: 'abcd', systemPrompt: 'e', maxTokens: 100, temperature: 0.7,
  });
  assert.throws(
    () => validateAndBuildOperation('llm_chat', { message: 'abcd', system_prompt: 'ef' }, config),
    (error) => error.code === 'TOOL_INVALID_ARGUMENTS' &&
      error.message === 'input exceeds LLM_MAX_INPUT_BYTES (5)',
  );
  assert.equal(validateAndBuildOperation('llm_chat', { message: '   ' }, config).userMessage, '   ');

  for (const args of [
    {},
    { message: '' },
    { message: 3 },
    { message: 'ok', system_prompt: 3 },
    { message: 'ok', max_tokens: 0 },
    { message: 'ok', max_tokens: 101 },
    { message: 'ok', max_tokens: 1.5 },
    { message: 'ok', max_tokens: '10' },
    { message: 'ok', temperature: -0.1 },
    { message: 'ok', temperature: 2.1 },
    { message: 'ok', temperature: '0.5' },
    { message: 'ok', temperature: NaN },
    { message: 'ok', temperature: Infinity },
  ]) {
    assert.throws(
      () => validateAndBuildOperation('llm_chat', args, config),
      (error) => error.code === 'TOOL_INVALID_ARGUMENTS',
    );
  }

  const unsupported = operationConfig({
    temperature: { supported: false, min: 0, max: 0, value: 0, explicit: false },
  });
  assert.equal(validateAndBuildOperation('llm_chat', { message: 'ok' }, unsupported).temperature, undefined);
  assert.throws(
    () => validateAndBuildOperation('llm_chat', { message: 'ok', temperature: undefined }, unsupported),
    (error) => error.code === 'TOOL_INVALID_ARGUMENTS', 
  );
});

test('summary operations apply defaults, fixed 0.5 temperature, and byte limits', () => {
  const config = operationConfig({ maxInputBytes: 4 });
  assert.deepEqual(validateAndBuildOperation('llm_summarize', { text: 'abcd' }, config), {
    kind: 'summary',
    systemPrompt: 'You are a summarization assistant. Create a medium summary in paragraph format.',
    userMessage: 'Please summarize the following text:\n\nabcd',
    maxTokens: 4000,
    temperature: 0.5,
  });
  assert.deepEqual(validateAndBuildOperation('llm_summarize', {
    text: 'abcd', length: 'short', style: 'bullets',
  }, config), {
    kind: 'summary',
    systemPrompt: 'You are a summarization assistant. Create a short summary in bullets format.',
    userMessage: 'Please summarize the following text:\n\nabcd',
    maxTokens: 4000,
    temperature: 0.5,
  });
  assert.throws(
    () => validateAndBuildOperation('llm_summarize', { text: 'abcde' }, config),
    (error) => error.code === 'TOOL_INVALID_ARGUMENTS',
  );
  for (const args of [
    { text: 'ok', length: 'huge' },
    { text: 'ok', style: 'poem' },
    { text: 'ok', max_tokens: 10 },
  ]) {
    assert.throws(
      () => validateAndBuildOperation('llm_summarize', args, config),
      (error) => error.code === 'TOOL_INVALID_ARGUMENTS',
    );
  }
  const unsupported = operationConfig({
    temperature: { supported: false, min: 0, max: 0, value: 0, explicit: false },
  });
  assert.equal(
    validateAndBuildOperation('llm_summarize', { text: 'ok' }, unsupported).temperature,
    undefined,
  );
});

test('operation validation rejects unknown and malformed containers without echoing', () => {
  const secret = 'runtime-built-secret-value';
  for (const args of [null, [], 'text', 3]) {
    assert.throws(
      () => validateAndBuildOperation('llm_chat', args, operationConfig()),
      (error) => error.code === 'TOOL_INVALID_ARGUMENTS',
    );
  }
  for (const args of [
    { message: 'ok', api_key: secret },
    { message: 'ok', base_url: secret },
    { message: 'ok', model: secret },
    { message: 'ok', headers: { x: secret } },
    { message: 'ok', stream: true },
    { message: 'ok', provider_options: { secret } },
  ]) {
    assert.throws(
      () => validateAndBuildOperation('llm_chat', args, operationConfig()),
      (error) => error.code === 'TOOL_INVALID_ARGUMENTS' &&
        error.message === 'only the documented fields are accepted' &&
        !error.message.includes(secret),
    );
  }
});

test('tool result helpers format fixed safe errors and text', () => {
  assert.deepEqual(toolTextResult('answer'), { content: [{ type: 'text', text: 'answer' }] });
  assert.deepEqual(toolErrorResult(new SafeError('TOOL_NOT_FOUND', 'Tool is not available.')), {
    content: [{ type: 'text', text: 'Error [TOOL_NOT_FOUND]: Tool is not available.' }],
    isError: true,
  });
  const internal = toolErrorResult(new Error('private detail'));
  assert.deepEqual(internal, {
    content: [{ type: 'text', text: 'Error [INTERNAL_ERROR]: Internal server error' }],
    isError: true,
  });
});
