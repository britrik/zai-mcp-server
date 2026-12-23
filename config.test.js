import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isZaiToolAliasEnabled,
  loadConfig,
  loadMcpHttpConfig,
  loadProviderProfile,
} from './config.js';

const credential = 'dummy-test-credential-123';

function expectConfigError(fn, variable, forbidden = []) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, 'CONFIG_INVALID');
    assert.match(error.message, new RegExp(variable.replace(/_/g, '_')));
    for (const value of forbidden) {
      assert.equal(error.message.includes(value), false, `leaked ${value}`);
    }
    return true;
  });
}

test('Z.ai defaults use the documented base, model, and limits', () => {
  const config = loadConfig({ LLM_ZAI_API_KEY: credential });
  assert.equal(config.provider, 'zai');
  assert.equal(config.credential, credential);
  assert.equal(config.model, 'glm-5.4');
  assert.equal(config.endpointUrl, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(config.maxOutputTokens, 4000);
  assert.equal(config.providerMaxOutputTokens, 131072);
  assert.equal(config.maxInputBytes, 131072);
  assert.equal(config.requestTimeoutMs, 60000);
  assert.deepEqual(config.temperature, {
    supported: true, min: 0, max: 1, value: 0.7, explicit: false,
  });
  assert.deepEqual(config.warnings, []);
});

test('provider aliases are scoped and canonical values win', () => {
  const zai = loadConfig({
    LLM_ZAI_API_KEY: 'canonical-credential',
    ZAI_API_KEY: 'alias-credential',
    LLM_MODEL: 'canonical-model',
    ZAI_MODEL: 'alias-model',
    LLM_MAX_TOKENS: '10',
    ZAI_MAX_TOKENS: '20',
    LLM_TEMPERATURE: '0.2',
    ZAI_TEMPERATURE: '0.3',
  });
  assert.equal(zai.credential, 'canonical-credential');
  assert.equal(zai.model, 'canonical-model');
  assert.equal(zai.maxOutputTokens, 10);
  assert.equal(zai.temperature.value, 0.2);
  assert.equal(zai.temperature.explicit, true);
  assert.equal(zai.warnings.length, 4);
  for (const warning of zai.warnings) {
    assert.match(warning, /^Configuration warning: LLM_[A-Z_]+ overrides ZAI_[A-Z_]+\.$/);
  }

  const custom = loadConfig({
    LLM_PROVIDER: 'openai-compatible',
    LLM_OPENAI_COMPATIBLE_API_KEY: 'custom-credential',
    LLM_BASE_URL: 'https://gateway.example.com/v1',
    LLM_MODEL: 'custom-model',
    LLM_ZAI_API_KEY: 'zai-only-credential',
    ZAI_API_KEY: 'zai-alias-credential',
    ZAI_MODEL: 'zai-model',
    ZAI_MAX_TOKENS: '99',
    ZAI_TEMPERATURE: '1',
    OPENAI_API_KEY: 'never-read',
  });
  assert.equal(custom.credential, 'custom-credential');
  assert.equal(custom.model, 'custom-model');
  assert.equal(custom.maxOutputTokens, 4000);
  assert.equal(custom.temperature.value, 0.7);
  assert.deepEqual(custom.providerConfig, {
    provider: 'openai-compatible',
    credential: 'custom-credential',
    model: 'custom-model',
    maxOutputTokens: 4000,
    providerMaxOutputTokens: Number.MAX_SAFE_INTEGER,
    temperature: { supported: true, min: 0, max: 2, value: 0.7, explicit: false },
  });
  assert.equal(Object.isFrozen(custom.providerConfig), true);
  assert.equal(Object.isFrozen(custom.providerConfig.temperature), true);
  assert.equal(Object.hasOwn(custom.providerConfig, 'ZAI_API_KEY'), false);
  assert.equal(Object.hasOwn(custom.providerConfig, 'OPENAI_API_KEY'), false);
});

test('credentials with leading or trailing whitespace are rejected', () => {
  for (const value of [' padded-credential ', '\tpadded-credential', 'padded-credential\t']) {
    expectConfigError(
      () => loadConfig({ LLM_ZAI_API_KEY: value }),
      'LLM_ZAI_API_KEY',
      [value],
    );
    expectConfigError(
      () => loadConfig({ ZAI_API_KEY: value }),
      'LLM_ZAI_API_KEY',
      [value],
    );
    expectConfigError(
      () => loadConfig({
        LLM_PROVIDER: 'openai-compatible',
        LLM_BASE_URL: 'https://gateway.example.com/v1',
        LLM_MODEL: 'custom-model',
        LLM_OPENAI_COMPATIBLE_API_KEY: value,
      }),
      'LLM_OPENAI_COMPATIBLE_API_KEY',
      [value],
    );
  }
});

test('keyless custom providers are valid and Z.ai requires a credential', () => {
  const custom = loadConfig({
    LLM_PROVIDER: 'openai-compatible',
    LLM_BASE_URL: 'https://gateway.example.com/v1',
    LLM_MODEL: 'custom-model',
  });
  assert.equal(custom.credential, undefined);
  assert.equal(custom.providerConfig.credential, undefined);
  assert.deepEqual(custom.warnings, []);

  expectConfigError(
    () => loadConfig({}),
    'LLM_ZAI_API_KEY',
    ['https://api.z.ai'],
  );
  expectConfigError(
    () => loadConfig({ LLM_ZAI_API_KEY: '   ' }),
    'LLM_ZAI_API_KEY',
    ['   '],
  );
});

test('custom max tokens accepts 200000 and exact safe-integer boundaries', () => {
  const base = {
    LLM_PROVIDER: 'openai-compatible',
    LLM_BASE_URL: 'https://gateway.example.com/v1',
    LLM_MODEL: 'custom-model',
  };
  assert.equal(loadConfig({ ...base, LLM_MAX_TOKENS: '200000' }).maxOutputTokens, 200000);
  assert.equal(
    loadConfig({ ...base, LLM_MAX_TOKENS: String(Number.MAX_SAFE_INTEGER) }).maxOutputTokens,
    Number.MAX_SAFE_INTEGER,
  );
  expectConfigError(
    () => loadConfig({ ...base, LLM_MAX_TOKENS: String(Number.MAX_SAFE_INTEGER + 1) }),
    'LLM_MAX_TOKENS',
  );
  for (const invalid of ['0', '-1', '1.5', '1e3', '0x10', 'NaN', 'Infinity', ' 10', '10 ']) {
    expectConfigError(() => loadConfig({ ...base, LLM_MAX_TOKENS: invalid }), 'LLM_MAX_TOKENS');
  }
  expectConfigError(
    () => loadConfig({ LLM_ZAI_API_KEY: credential, LLM_MAX_TOKENS: '131073' }),
    'LLM_MAX_TOKENS',
  );
  assert.equal(
    loadConfig({ LLM_ZAI_API_KEY: credential, LLM_MAX_TOKENS: '131072' }).maxOutputTokens,
    131072,
  );
});

test('temperature grammar, ranges, and capability switches are exact', () => {
  const base = {
    LLM_PROVIDER: 'openai-compatible',
    LLM_BASE_URL: 'https://gateway.example.com/v1',
    LLM_MODEL: 'custom-model',
  };
  for (const [value, expected] of [['0', 0], ['.5', 0.5], ['1.', 1], ['+0.25', 0.25], ['1e-1', 0.1]]) {
    assert.equal(loadConfig({ ...base, LLM_TEMPERATURE: value }).temperature.value, expected);
  }
  for (const invalid of ['   ', 'abc', 'NaN', 'Infinity', '0x1', '1,2']) {
    expectConfigError(() => loadConfig({ ...base, LLM_TEMPERATURE: invalid }), 'LLM_TEMPERATURE');
  }
  expectConfigError(() => loadConfig({ ...base, LLM_TEMPERATURE: '2.1' }), 'LLM_TEMPERATURE');
  expectConfigError(
    () => loadConfig({ LLM_ZAI_API_KEY: credential, LLM_TEMPERATURE: '1.1' }),
    'LLM_TEMPERATURE',
  );
  for (const invalid of ['false', 'true', '1']) {
    expectConfigError(
      () => loadConfig({ LLM_ZAI_API_KEY: credential, LLM_SUPPORTS_TEMPERATURE: invalid }),
      'LLM_SUPPORTS_TEMPERATURE',
    );
  }

  const disabled = loadConfig({ ...base, LLM_SUPPORTS_TEMPERATURE: 'false' });
  assert.deepEqual(disabled.temperature, {
    supported: false, min: 0, max: 2, value: 0.7, explicit: false,
  });
  expectConfigError(
    () => loadConfig({ ...base, LLM_SUPPORTS_TEMPERATURE: 'false', LLM_TEMPERATURE: '0.5' }),
    'LLM_TEMPERATURE',
  );
  for (const value of ['FALSE', 'true', '1']) {
    assert.equal(
      loadConfig({ ...base, LLM_SUPPORTS_TEMPERATURE: value }).temperature.supported,
      true,
    );
  }
});

test('endpoint resolution handles base paths, full endpoints, and ignored unused values', () => {
  const base = { LLM_ZAI_API_KEY: credential, LLM_BASE_URL: 'https://gateway.example.com/root/' };
  assert.equal(
    loadConfig({ ...base, LLM_ENDPOINT_PATH: 'v1/chat' }).endpointUrl,
    'https://gateway.example.com/root/v1/chat',
  );
  assert.equal(
    loadConfig({ ...base, LLM_ENDPOINT_PATH: '/v1/chat' }).endpointUrl,
    'https://gateway.example.com/root/v1/chat',
  );
  assert.equal(
    loadConfig({ ...base, LLM_ENDPOINT_URL: 'https://other.example.com/custom' }).endpointUrl,
    'https://other.example.com/custom',
  );
  assert.equal(
    loadConfig({
      LLM_ZAI_API_KEY: credential,
      LLM_ENDPOINT_URL: 'https://other.example.com/custom',
      LLM_BASE_URL: 'not a url',
      LLM_ENDPOINT_PATH: '//bad path',
    }).endpointUrl,
    'https://other.example.com/custom',
  );
  expectConfigError(
    () => loadConfig({ LLM_ZAI_API_KEY: credential, LLM_PROVIDER: 'openai-compatible', LLM_MODEL: 'm' }),
    'LLM_BASE_URL',
  );
  expectConfigError(
    () => loadConfig({
      LLM_PROVIDER: 'openai-compatible',
      LLM_BASE_URL: 'https://gateway.example.com/v1',
    }),
    'LLM_MODEL',
  );
});

test('URL validation rejects authority, traversal, and encoded-separator bypasses', () => {
  const base = { LLM_ZAI_API_KEY: credential };
  for (const url of [
    'https://user:pass@example.com/path',
    'https://@example.com/path',
    'https:////@example.com/path',
    'https:////user:pass@example.com/path',
    'https:@example.com/path',
    'https:///example.com/path',
    'https://example.com/a/../b',
    'https://example.com/%2e%2e/b',
    'https://example.com/%252e%252e/b',
    'https://example.com/%25252e%25252e/b',
    'https://example.com/a%2fb',
    'https://example.com/a%252fb',
    'https://example.com/a%5cb',
    'https://example.com/a%255cb',
    'https://example.com\\@other.example.com/path',
    'https://example.com/path?x=1',
    'https://example.com/path#fragment',
    'https://example.com/path?',
    'https://example.com/path#',
    'https://example.com/path\n',
    'https://example.com/path\t',
    'https://example.com/path\r',
    'https://example.com/path with space',
    'https://example.com/path\u0001',
    'ftp://example.com/path',
    'not a url',
  ]) {
    expectConfigError(() => loadConfig({ ...base, LLM_BASE_URL: url }), 'LLM_BASE_URL', [url]);
  }
  assert.equal(
    loadConfig({ ...base, LLM_BASE_URL: 'https://example.com/a@b' }).endpointUrl,
    'https://example.com/a@b/chat/completions',
  );
  for (const path of [
    '//other.example.com/x',
    'https://other.example.com/x',
    'a/../b',
    '%2e/x',
    '%252e%252e/admin',
    'a%252fb',
    'a%255cb',
    'a?b',
    'a#b',
    'a\\b',
    'a b',
    'a\nb',
    'a\tb',
    'a\rb',
    'a\u0001b',
  ]) {
    expectConfigError(
      () => loadConfig({ ...base, LLM_BASE_URL: 'https://example.com/root', LLM_ENDPOINT_PATH: path }),
      'LLM_ENDPOINT_PATH',
      [path],
    );
  }
  for (const url of [
    'https://other.example.com/%252e%252e/x',
    'https://other.example.com/a%252fb',
    'https://other.example.com/a%255cb',
    'https://other.example.com/custom?',
    'https://other.example.com/custom#',
    'https://other.example.com/custom\n',
  ]) {
    expectConfigError(
      () => loadConfig({ ...base, LLM_ENDPOINT_URL: url }),
      'LLM_ENDPOINT_URL',
      [url],
    );
  }
});

test('full endpoint protocol failures name LLM_ENDPOINT_URL, not LLM_BASE_URL', () => {
  const base = { LLM_ZAI_API_KEY: credential };
  assert.throws(
    () => loadConfig({ ...base, LLM_ENDPOINT_URL: 'http://gateway.example.com/custom' }),
    (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.match(error.message, /LLM_ENDPOINT_URL/);
      assert.doesNotMatch(error.message, /LLM_BASE_URL/);
      return true;
    },
  );
});

test('HTTP is restricted to loopback unless explicitly allowed', () => {
  const base = { LLM_ZAI_API_KEY: credential };
  for (const url of [
    'http://127.0.0.1:8080/v1',
    'http://127.1:8080/v1',
    'http://localhost:8080/v1',
    'http://model.localhost:8080/v1',
    'http://[::1]:8080/v1',
  ]) {
    assert.equal(loadConfig({ ...base, LLM_BASE_URL: url }).endpointUrl.startsWith('http://'), true, url);
  }
  for (const url of [
    'http://example.com/v1',
    'http://localhost.:8080/v1',
    'http://127.0.0.1.example.com/v1',
    'http://.localhost/v1',
  ]) {
    expectConfigError(() => loadConfig({ ...base, LLM_BASE_URL: url }), 'LLM_BASE_URL', [url]);
  }
  const allowed = loadConfig({
    ...base,
    LLM_BASE_URL: 'http://gateway.example.com/v1',
    LLM_ALLOW_INSECURE_HTTP: 'true',
  });
  assert.equal(allowed.allowInsecureHttp, true);
  for (const value of ['TRUE', '1', 'false']) {
    expectConfigError(
      () => loadConfig({ ...base, LLM_BASE_URL: 'http://gateway.example.com/v1', LLM_ALLOW_INSECURE_HTTP: value }),
      'LLM_BASE_URL',
    );
  }
});

test('retired Z.ai template migration is narrow and fixed', () => {
  const migrated = loadConfig({
    ZAI_API_KEY: credential,
    ZAI_BASE_URL: 'https://api.z.ai',
    ZAI_MODEL: 'claude-3-sonnet-20240229',
  });
  assert.equal(migrated.model, 'glm-5.4');
  assert.equal(migrated.endpointUrl, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(migrated.warnings.length, 2);
  for (const warning of migrated.warnings) {
    assert.match(warning, /^Configuration warning: retired Z\.ai/);
    assert.match(warning, /LLM_/);
    assert.doesNotMatch(warning, /api\.z\.ai|claude-3-sonnet-20240229|glm-5\.4|https?:\/\//);
  }

  const withEndpoint = loadConfig({
    ZAI_API_KEY: credential,
    ZAI_BASE_URL: 'https://api.z.ai/',
    ZAI_MODEL: 'claude-3-sonnet-20240229',
    LLM_ENDPOINT_URL: 'https://gateway.example.com/custom',
  });
  assert.equal(withEndpoint.model, 'glm-5.4');
  assert.equal(withEndpoint.endpointUrl, 'https://gateway.example.com/custom');

  const gateway = loadConfig({
    ZAI_API_KEY: credential,
    ZAI_BASE_URL: 'https://gateway.example.com/v1',
    ZAI_MODEL: 'claude-3-sonnet-20240229',
  });
  assert.equal(gateway.model, 'claude-3-sonnet-20240229');
  assert.equal(gateway.warnings.some((warning) => /retired/.test(warning)), false);

  const customModel = loadConfig({
    ZAI_API_KEY: credential,
    ZAI_BASE_URL: 'https://api.z.ai',
    ZAI_MODEL: 'custom-model',
  });
  assert.equal(customModel.model, 'custom-model');
  assert.equal(customModel.warnings.length, 1);
});

test('non-default credential destinations warn without values', () => {
  const zai = loadConfig({
    LLM_ZAI_API_KEY: credential,
    LLM_BASE_URL: 'https://gateway.example.com/v1',
  });
  assert.deepEqual(zai.warnings, [
    'Configuration warning: provider credential is used with a non-default base URL.',
  ]);
  const fullEndpoint = loadConfig({
    LLM_ZAI_API_KEY: credential,
    LLM_ENDPOINT_URL: 'https://gateway.example.com/v1',
  });
  assert.deepEqual(fullEndpoint.warnings, [
    'Configuration warning: provider credential is used with a non-default base URL.',
  ]);
  const custom = loadConfig({
    LLM_PROVIDER: 'openai-compatible',
    LLM_OPENAI_COMPATIBLE_API_KEY: credential,
    LLM_BASE_URL: 'https://gateway.example.com/v1',
    LLM_MODEL: 'custom-model',
  });
  assert.deepEqual(custom.warnings, [
    'Configuration warning: provider credential is used with a non-default base URL.',
  ]);
});

test('providerConfig is a frozen, isolated adapter input', () => {
  const config = loadConfig({
    LLM_ZAI_API_KEY: credential,
    LLM_OPENAI_COMPATIBLE_API_KEY: 'other-provider-credential',
  });
  assert.deepEqual(Object.keys(config.providerConfig).sort(), [
    'credential', 'maxOutputTokens', 'model', 'provider', 'providerMaxOutputTokens', 'temperature',
  ]);
  assert.deepEqual(Object.keys(config.providerConfig.temperature).sort(), [
    'explicit', 'max', 'min', 'supported', 'value',
  ]);
  assert.equal(Object.isFrozen(config.providerConfig), true);
  assert.equal(Object.isFrozen(config.providerConfig.temperature), true);
  assert.equal(JSON.stringify(config.providerConfig).includes('other-provider-credential'), false);
  assert.equal(Object.hasOwn(config.providerConfig, 'endpointUrl'), false);
  assert.equal(Object.hasOwn(config.providerConfig, 'env'), false);
});

test('unknown providers fail before provider-specific settings', () => {
  for (const provider of ['anthropic', 'unknown', 'ZAI']) {
    expectConfigError(
      () => loadConfig({ LLM_PROVIDER: provider, LLM_ZAI_API_KEY: credential }),
      'LLM_PROVIDER',
      [provider, credential],
    );
  }
  assert.equal(loadProviderProfile({ LLM_PROVIDER: 'openai-compatible' }).provider, 'openai-compatible');
});

test('input, timeout, and HTTP limits use exact decimal boundaries', () => {
  const base = { LLM_ZAI_API_KEY: credential };
  assert.equal(loadConfig({ ...base, LLM_MAX_INPUT_BYTES: '1024' }).maxInputBytes, 1024);
  assert.equal(loadConfig({ ...base, LLM_MAX_INPUT_BYTES: '1048576' }).maxInputBytes, 1048576);
  for (const value of ['1023', '1048577', '1.5', '0x100']) {
    expectConfigError(() => loadConfig({ ...base, LLM_MAX_INPUT_BYTES: value }), 'LLM_MAX_INPUT_BYTES');
  }
  assert.equal(loadConfig({ ...base, LLM_REQUEST_TIMEOUT_MS: '1000' }).requestTimeoutMs, 1000);
  assert.equal(loadConfig({ ...base, LLM_REQUEST_TIMEOUT_MS: '600000' }).requestTimeoutMs, 600000);
  for (const value of ['999', '600001', '1.5']) {
    expectConfigError(() => loadConfig({ ...base, LLM_REQUEST_TIMEOUT_MS: value }), 'LLM_REQUEST_TIMEOUT_MS');
  }

  assert.deepEqual(loadMcpHttpConfig({}), { maxRequestBytes: 262144 });
  assert.deepEqual(loadMcpHttpConfig({ MCP_MAX_REQUEST_BYTES: '1024' }), { maxRequestBytes: 1024 });
  assert.deepEqual(loadMcpHttpConfig({ MCP_MAX_REQUEST_BYTES: '1048576' }), { maxRequestBytes: 1048576 });
  for (const value of ['1023', '1048577', '1.5', 'abc']) {
    expectConfigError(() => loadMcpHttpConfig({ MCP_MAX_REQUEST_BYTES: value }), 'MCP_MAX_REQUEST_BYTES');
  }
});

test('legacy tool aliases default on and only exact false disables them', () => {
  for (const value of [undefined, '', 'true', 'FALSE', '0', '1']) {
    const env = value === undefined ? {} : { LLM_ENABLE_ZAI_TOOL_ALIASES: value };
    assert.equal(isZaiToolAliasEnabled(env), true);
  }
  assert.equal(isZaiToolAliasEnabled({ LLM_ENABLE_ZAI_TOOL_ALIASES: 'false' }), false);
});
