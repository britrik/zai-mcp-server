import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectOfficialServers } from './official-config.js';

const BASE = 'https://api.z.ai/api/mcp';
const URLS = {
  search: `${BASE}/web_search_prime/mcp`,
  reader: `${BASE}/web_reader/mcp`,
  zread: `${BASE}/zread/mcp`,
};
const DUMMY = 'dummy-test-credential-123';

const remote = (kind, extra = {}) => ({
  type: 'http',
  url: URLS[kind],
  headers: { Authorization: `Bearer ${DUMMY}` },
  ...extra,
});
const vision = (extra = {}) => ({
  type: 'stdio',
  command: 'npx',
  args: ['-y', '@z_ai/mcp-server@0.1.6'],
  env: { Z_AI_API_KEY: DUMMY, Z_AI_MODE: 'ZAI' },
  ...extra,
});
const run = (mcpServers) => inspectOfficialServers({ mcpServers });
const all = (state) => ({ search: state, reader: state, zread: state, vision: state });

test('empty mcpServers reports everything missing with exactly four keys', () => {
  assert.deepEqual(run({}), all('missing'));
});

test('documented configuration is configured, regardless of server names', () => {
  const result = run({
    a: remote('search'),
    b: remote('reader'),
    c: remote('zread'),
    d: vision(),
  });
  assert.deepEqual(result, all('configured'));
  assert.deepEqual(Object.keys(result).sort(), ['reader', 'search', 'vision', 'zread']);
});

test('header name is case-insensitive', () => {
  for (const name of ['authorization', 'AUTHORIZATION', 'AuThOrIzAtIoN']) {
    const r = run({ x: remote('search', { headers: { [name]: `Bearer ${DUMMY}` } }) });
    assert.equal(r.search, 'configured');
  }
});

test('disabled true means disabled', () => {
  const r = run({
    a: remote('search', { disabled: true }),
    b: remote('reader', { disabled: true }),
    c: remote('zread', { disabled: true }),
    d: vision({ disabled: true }),
  });
  assert.deepEqual(r, all('disabled'));
});

test('known endpoint without auth is invalid', () => {
  const r = run({
    a: { type: 'http', url: URLS.search },
    b: { type: 'http', url: URLS.reader, headers: {} },
    c: { type: 'http', url: URLS.zread, headers: { 'X-Other': 'Bearer ' + DUMMY } },
  });
  assert.equal(r.search, 'invalid');
  assert.equal(r.reader, 'invalid');
  assert.equal(r.zread, 'invalid');
});

test('placeholder or malformed auth is invalid', () => {
  for (const value of [
    'Bearer <CODING_PLAN_API_KEY>',
    'Bearer ',
    'Bearer',
    '',
    DUMMY,
    `Basic ${DUMMY}`,
    42,
  ]) {
    const r = run({ x: remote('search', { headers: { Authorization: value } }) });
    assert.equal(r.search, 'invalid', `value: ${typeof value}`);
  }
});

test('known endpoint with wrong type is not configured', () => {
  const r = run({ x: remote('search', { type: 'sse' }) });
  assert.notEqual(r.search, 'configured');
});

test('unexpected domains and URLs with query are ignored as missing', () => {
  const r = run({
    a: { type: 'http', url: 'https://example.invalid/api/mcp/web_search_prime/mcp', headers: { Authorization: `Bearer ${DUMMY}` } },
    b: { type: 'http', url: `${URLS.reader}?Authorization=${DUMMY}`, headers: { Authorization: `Bearer ${DUMMY}` } },
    c: { type: 'http', url: `${URLS.zread}?x=1`, disabled: true },
    d: { type: 'http', url: 'https://api.z.ai.example.invalid/api/mcp/zread/mcp', headers: { Authorization: `Bearer ${DUMMY}` } },
  });
  assert.deepEqual(r, all('missing'));
});

test('vision: placeholder or missing env is invalid', () => {
  for (const env of [
    { Z_AI_API_KEY: '<CODING_PLAN_API_KEY>', Z_AI_MODE: 'ZAI' },
    { Z_AI_API_KEY: '', Z_AI_MODE: 'ZAI' },
    { Z_AI_MODE: 'ZAI' },
    { Z_AI_API_KEY: DUMMY },
    {},
  ]) {
    assert.equal(run({ v: vision({ env }) }).vision, 'invalid');
  }
  const noEnv = vision();
  delete noEnv.env;
  assert.equal(run({ v: noEnv }).vision, 'invalid');
});

test('vision: different command or args is ignored as missing', () => {
  for (const patch of [
    { command: 'node' },
    { args: ['-y', '@z_ai/mcp-server@0.1.5'] },
    { args: ['-y', '@z_ai/mcp-server'] },
    { args: ['@z_ai/mcp-server@0.1.6'] },
    { args: ['-y', '@z_ai/mcp-server@0.1.6', '--extra'] },
  ]) {
    assert.equal(run({ v: vision(patch) }).vision, 'missing');
  }
});

test('duplicates: configured beats disabled and invalid', () => {
  const r = run({
    off: remote('search', { disabled: true }),
    on: remote('search'),
    bad: { type: 'http', url: URLS.search },
    voff: vision({ disabled: true }),
    von: vision(),
  });
  assert.equal(r.search, 'configured');
  assert.equal(r.vision, 'configured');
  const reversed = run({
    on: remote('reader'),
    off: remote('reader', { disabled: true }),
  });
  assert.equal(reversed.reader, 'configured');
});

test('unrelated and non-object server entries are ignored', () => {
  const r = run({ a: null, b: 'text', c: 5, d: [], e: { command: 'other' } });
  assert.deepEqual(r, all('missing'));
});

test('malformed input throws a generic TypeError that does not leak input', () => {
  const secret = 'leak-canary-9f3a';
  const inputs = [
    undefined,
    null,
    'string',
    42,
    [],
    {},
    { mcpServers: null },
    { mcpServers: [] },
    { mcpServers: secret },
    { [secret]: 1 },
  ];
  for (const input of inputs) {
    assert.throws(
      () => inspectOfficialServers(input),
      (err) => {
        assert.ok(err instanceof TypeError);
        assert.ok(!String(err.message).includes(secret));
        assert.ok(!String(err.stack).includes(secret));
        return true;
      },
    );
  }
});

test('results and errors never contain input values', () => {
  const r = run({ x: remote('search') });
  assert.ok(!JSON.stringify(r).includes(DUMMY));
  assert.throws(
    () => inspectOfficialServers({ mcpServers: DUMMY }),
    (err) => err instanceof TypeError && !err.message.includes(DUMMY),
  );
});

test('does not mutate input', () => {
  const config = { mcpServers: { a: remote('search'), v: vision() } };
  const copy = structuredClone(config);
  inspectOfficialServers(config);
  assert.deepEqual(config, copy);
});

test('rejects ambiguous headers, unresolved references and conflicting transports', () => {
  const headers = { Authorization: 'Bearer example', authorization: 'Bearer second' };
  assert.equal(run({ a: remote('search', { headers }) }).search, 'invalid');
  for (const value of ['Bearer ${KEY}', 'Bearer has spaces', 'Bearer key\n']) {
    assert.equal(run({ a: remote('reader', { headers: { Authorization: value } }) }).reader, 'invalid');
  }
  assert.equal(run({ a: vision({ type: 'http' }) }).vision, 'invalid');
  assert.equal(run({ a: remote('search', { command: 'node' }) }).search, 'invalid');
});

test('CLI never echoes malformed JSON or paths', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['check-official.js'], {
    cwd: new URL('.', import.meta.url), input: '{"leak-canary":', encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Expected JSON with an mcpServers object.\n');
});

test('CLI returns only aggregate states for valid JSON and flags template errors', async () => {
  const { spawnSync } = await import('node:child_process');
  for (const [server, state, code] of [
    [remote('reader'), 'configured', 0],
    [remote('reader', { headers: {} }), 'invalid', 1],
    [remote('reader', { disabled: true, headers: {} }), 'disabled', 0],
  ]) {
    const result = spawnSync(process.execPath, ['check-official.js'], {
      cwd: new URL('.', import.meta.url),
      input: '\uFEFF' + JSON.stringify({ mcpServers: { privateName: server } }),
      encoding: 'utf8',
    });
    assert.equal(result.status, code);
    assert.deepEqual(JSON.parse(result.stdout), { ...all('missing'), reader: state });
    assert.equal(result.stderr, '');
  }
});
