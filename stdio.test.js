import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const indexPath = fileURLToPath(new URL('./index.js', import.meta.url));
const credential = 'dummy-test-credential-123';

async function startClient(t, env) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'stdio-mcp-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [indexPath],
    cwd,
    env,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  t.after(async () => { await client.close(); });
  await client.connect(transport);
  return { client, stderr: () => stderr };
}

test('stdio child starts credential-free and retires search before provider config', async (t) => {
  const { client, stderr } = await startClient(t, {});
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name), ['llm_chat', 'llm_summarize']);

  const search = await client.callTool({ name: 'zai_search', arguments: { query: 'docs' } });
  assert.equal(search.isError, true);
  assert.match(search.content[0].text, /^Error \[TOOL_RETIRED\]: /);

  const chat = await client.callTool({ name: 'llm_chat', arguments: { message: 'hello' } });
  assert.deepEqual(chat, {
    content: [{
      type: 'text',
      text: 'Error [CONFIG_INVALID]: Server configuration error: LLM_ZAI_API_KEY is required',
    }],
    isError: true,
  });
  assert.equal(stderr().includes('ZAI_API_KEY=dummy'), false);
});

test('stdio child with an unsupported provider can still reach retired search', async (t) => {
  const { client } = await startClient(t, { LLM_PROVIDER: 'anthropic' });
  const search = await client.callTool({ name: 'zai_search' });
  assert.equal(search.isError, true);
  assert.match(search.content[0].text, /^Error \[TOOL_RETIRED\]: /);

  const chat = await client.callTool({ name: 'llm_chat', arguments: { message: 'hello' } });
  assert.equal(chat.isError, true);
  assert.match(chat.content[0].text, /^Error \[CONFIG_INVALID\]: /);
  assert.match(chat.content[0].text, /LLM_PROVIDER must be zai or openai-compatible/);
  assert.equal(chat.content[0].text.includes('anthropic'), false);
});

test('stdio child performs a loopback canonical call without leaking credentials', async (t) => {
  let observed;
  const upstream = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      observed = {
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      const body = Buffer.from(JSON.stringify({
        choices: [{ message: { content: 'loopback answer' } }],
      }));
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': String(body.length),
      });
      response.end(body);
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => {
    upstream.closeAllConnections?.();
    upstream.close();
  });

  const { client, stderr } = await startClient(t, {
    LLM_PROVIDER: 'openai-compatible',
    LLM_OPENAI_COMPATIBLE_API_KEY: credential,
    LLM_BASE_URL: `http://127.0.0.1:${upstream.address().port}/v1`,
    LLM_MODEL: 'custom-model',
  });
  const result = await client.callTool({
    name: 'llm_chat',
    arguments: { message: 'hello', system_prompt: 'context', max_tokens: 42 },
  });
  assert.deepEqual(result, { content: [{ type: 'text', text: 'loopback answer' }] });
  assert.equal(observed.headers.authorization, `Bearer ${credential}`);
  assert.equal(observed.headers['user-agent'], 'private-model-gateway/2.0.0');
  assert.deepEqual(observed.body, {
    model: 'custom-model',
    messages: [
      { role: 'system', content: 'context' },
      { role: 'user', content: 'hello' },
    ],
    max_tokens: 42,
    temperature: 0.7,
    stream: false,
  });
  const output = `${stderr()}${JSON.stringify(result)}`;
  assert.equal(output.includes(credential), false);
  assert.equal(output.includes('loopback answer'), true);
});
