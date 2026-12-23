import assert from 'node:assert/strict';
import test from 'node:test';
import { createMCPServer } from './index.js';

const migration = 'Error [TOOL_RETIRED]: zai_search has been removed. Use web_search_prime for Z.ai or a separately configured search MCP for other providers.';

async function request(t, env, method, params = {}) {
  let fetches = 0;
  const server = createMCPServer({
    env,
    fetchImpl: async () => { fetches += 1; throw new Error('must not fetch'); },
    logger: { error() {} },
  });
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
  const message = await response;
  return { message, fetches: () => fetches };
}

for (const flag of [undefined, '', 'true', 'false']) {
  test(`zai_search is unlisted with ZAI_DISABLE_CUSTOM_SEARCH=${JSON.stringify(flag)}`, async (t) => {
    const env = flag === undefined ? {} : { ZAI_DISABLE_CUSTOM_SEARCH: flag };
    const { message, fetches } = await request(t, env, 'tools/list');
    assert.deepEqual(message.result.tools.map((tool) => tool.name), [
      'llm_chat', 'llm_summarize',
    ]);
    assert.equal(fetches(), 0);
  });
}

for (const env of [
  {},
  { ZAI_DISABLE_CUSTOM_SEARCH: 'false' },
  { ZAI_DISABLE_CUSTOM_SEARCH: 'true' },
  { LLM_ENABLE_ZAI_TOOL_ALIASES: 'false' },
  { LLM_PROVIDER: 'anthropic' },
  { LLM_ZAI_API_KEY: '   ' },
]) {
  test(`retired search returns fixed guidance before config or fetch for ${JSON.stringify(env)}`, async (t) => {
    for (const args of [{ query: 'public docs' }, undefined, {}]) {
      const { message, fetches } = await request(t, env, 'tools/call', {
        name: 'zai_search',
        ...(args === undefined ? {} : { arguments: args }),
      });
      assert.deepEqual(message.result, {
        content: [{ type: 'text', text: migration }],
        isError: true,
      });
      assert.equal(fetches(), 0);
    }
  });
}
