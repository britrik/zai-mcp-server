import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

test('zai_search distinguishes empty results from upstream failures', async (t) => {
  let status = 200;
  let body;
  const upstream = createServer((request, response) => {
    if (request.url !== '/v1/search' || request.method !== 'POST') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());

  // The server reads configuration at import time. Only use the local fixture.
  const original = process.env;
  process.env = {
    ...original,
    ZAI_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    ZAI_API_KEY: randomUUID(),
    ZAI_DISABLE_CUSTOM_SEARCH: 'false',
  };
  let server;
  try {
    const { createMCPServer } = await import('./index.js?search-fixture');
    server = createMCPServer();
  } finally {
    process.env = original;
  }
  const client = new Client({ name: 'search-test', version: '1.0.0' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(remote);
  await client.connect(local);
  const search = () => client.callTool({ name: 'zai_search', arguments: { query: 'example' } });

  await t.test('an empty array is a successful search', async () => {
    body = JSON.stringify({ results: [] });
    const result = await search();
    assert.ok(!result.isError);
    assert.equal(result.content[0].text, 'No results found');
  });

  await t.test('preserves ranked hits and content fallback', async () => {
    body = JSON.stringify({ results: [
      { title: 'First', snippet: 'Summary', content: 'Ignored', url: 'https://example.org/' },
      { snippet: '  ', content: 'Second' },
    ] });
    const result = await search();
    assert.ok(!result.isError);
    assert.equal(result.content[0].text,
      '1. First\n   Summary\n   URL: https://example.org/\n\n2. Untitled\n   Second\n   URL: N/A\n');
  });

  for (const [name, payload] of Object.entries({
    missing: {}, null: { results: null }, wrongType: { results: 'unexpected' },
    invalidHit: { results: [{ title: 'Valid' }, null] }, emptyHit: { results: [{}] },
    invalidField: { results: [{ title: 'Valid', snippet: {} }] },
    blank: { results: [{ title: '   ', snippet: null }] },
    primitive: { results: ['upstream-only'] },
    nested: { results: [[]] },
  })) {
    await t.test(name, async () => {
      body = JSON.stringify({ ...payload, diagnostic: 'upstream-only' });
      const result = await search();
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, 'Error: Invalid search response');
    });
  }

  for (const code of [200, 503]) {
    await t.test(`does not echo a non-JSON body with HTTP ${code}`, async () => {
      status = code;
      body = 'upstream-only';
      const result = await search();
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, 'Error: Search request failed');
    });
  }
});
