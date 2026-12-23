import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:http';

const buildDirectory = process.env.NETLIFY_BUILD_DIR;
const token = 'local-test-token';
const origin = 'https://example.com/mcp';

function walkFiles(root, relative = '') {
  const directory = path.join(root, relative);
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) files.push(...walkFiles(root, child));
    else files.push(child);
  }
  return files;
}

function readZipEntries(archive) {
  const buffer = readFileSync(archive);
  let eocd = -1;
  const earliest = Math.max(0, buffer.length - 22 - 65535);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  assert.notEqual(eocd, -1, 'ZIP end-of-central-directory record is missing');
  const count = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'invalid ZIP central header');
    const madeBy = buffer.readUInt16LE(cursor + 4) >>> 8;
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    const unixMode = madeBy === 3 ? (externalAttributes >>> 16) & 0xffff : 0;
    const fileType = unixMode & 0o170000;
    entries.push({
      name,
      unixMode,
      symlink: fileType === 0o120000,
      special: fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000,
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function assertSafeArchive(entries) {
  const allowedTopLevel = new Set([
    '___netlify-bootstrap.mjs',
    '___netlify-entry-point.mjs',
    '___netlify-telemetry.mjs',
    '___netlify-metadata.json',
    'netlify',
    'node_modules',
    'package.json',
  ]);
  for (const entry of entries) {
    const name = entry.name;
    assert.equal(name.startsWith('/'), false, `absolute archive path: ${name}`);
    assert.equal(/^[A-Za-z]:/.test(name), false, `drive-qualified archive path: ${name}`);
    assert.equal(name.includes('\\'), false, `backslash archive path: ${name}`);
    assert.equal(name.includes('\0'), false, 'NUL in archive path');
    assert.equal(entry.symlink, false, `symlink in archive: ${name}`);
    assert.equal(entry.special, false, `special archive entry: ${name}`);
    const segments = name.split('/');
    assert.equal(segments.includes('..'), false, `traversal in archive: ${name}`);
    const top = segments[0];
    assert.equal(allowedTopLevel.has(top), true, `unexpected top-level archive entry: ${name}`);
    assert.equal(segments.includes('.env') || segments.some((part) => part.startsWith('.env')), false,
      `environment file in archive: ${name}`);
    assert.equal(segments.includes('.agents'), false, `local agent state in archive: ${name}`);
    assert.equal(segments.includes('.netlify'), false, `nested build state in archive: ${name}`);
    assert.equal(segments.includes('specs'), false, `spec/review file in archive: ${name}`);
    assert.equal(segments.includes('pr.diff'), false, `review diff in archive: ${name}`);
    assert.equal(/\.(?:zip|tgz|tar|gz)$/i.test(name), false, `nested archive: ${name}`);
    if (top === 'netlify' && !name.endsWith('/')) {
      assert.equal(name, 'netlify/functions/mcp.mjs', `unexpected application file: ${name}`);
    }
  }
}

function assertPublicDirectory(repoRoot) {
  const files = walkFiles(path.join(repoRoot, 'public')).sort();
  assert.deepEqual(files, ['index.html']);
  for (const file of files) {
    assert.equal(file.startsWith('.env'), false);
    assert.equal(file.includes('..'), false);
  }
}

function extractArchive(archive, destination) {
  execFileSync('unzip', ['-q', archive, '-d', destination], { stdio: 'pipe' });
}

test('built Netlify artifact exposes a safe stateless /mcp handler', { skip: buildDirectory ? false : 'NETLIFY_BUILD_DIR is not set; build artifacts are not present' }, async (t) => {
  const repoRoot = process.cwd();
  const buildRoot = path.resolve(buildDirectory);
  const manifest = JSON.parse(
    readFileSync(path.join(buildRoot, 'functions', 'manifest.json'), 'utf8'),
  );
  assert.equal(Array.isArray(manifest.functions), true);
  assert.equal(manifest.functions.length, 1);
  assert.equal(manifest.functions[0].name, 'mcp');
  assert.deepEqual(manifest.functions[0].routes, [{ pattern: '/mcp', literal: '/mcp', methods: [] }]);

  assertPublicDirectory(repoRoot);

  const archive = path.join(buildRoot, 'functions', 'mcp.zip');
  const entries = readZipEntries(archive);
  assertSafeArchive(entries);

  const extraction = mkdtempSync(path.join(tmpdir(), 'netlify-artifact-'));
  t.after(() => rmSync(extraction, { recursive: true, force: true }));
  extractArchive(archive, extraction);

  const packagedManifest = JSON.parse(
    readFileSync(path.join(extraction, 'package.json'), 'utf8'),
  );
  assert.equal(packagedManifest.name, 'private-model-gateway');
  assert.equal(packagedManifest.version, '2.0.0');
  assert.equal(packagedManifest.type, 'module');

  const module = await import(pathToFileURL(path.join(
    extraction, 'netlify', 'functions', 'mcp.mjs',
  )).href);
  assert.equal(typeof module.default, 'function');
  assert.deepEqual(module.config, { path: '/mcp' });

  const originalEnv = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!Object.hasOwn(originalEnv, key)) delete process.env[key];
    }
    for (const [key, value] of Object.entries(originalEnv)) process.env[key] = value;
  });
  for (const key of [
    'MCP_AUTH_TOKEN',
    'LLM_PROVIDER',
    'LLM_ZAI_API_KEY',
    'ZAI_API_KEY',
    'LLM_OPENAI_COMPATIBLE_API_KEY',
    'LLM_BASE_URL',
    'LLM_MODEL',
  ]) {
    delete process.env[key];
  }

  const listRequest = (authorization, body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) => {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (authorization !== null) headers.Authorization = authorization;
    return new Request(origin, { method: 'POST', headers, body: JSON.stringify(body) });
  };

  const failClosed = await module.default(listRequest(null));
  assert.equal(failClosed.status, 500);
  assert.match((await failClosed.json()).error.message, /MCP_AUTH_TOKEN is required/);
  assert.equal(failClosed.headers.get('Cache-Control'), 'no-store');

  const failClosedPreflight = await module.default(new Request(origin, { method: 'OPTIONS' }));
  assert.equal(failClosedPreflight.status, 500);
  assert.equal(failClosedPreflight.headers.get('Cache-Control'), 'no-store');

  process.env.MCP_AUTH_TOKEN = token;
  const preflight = await module.default(new Request(origin, {
    method: 'OPTIONS',
    headers: { Authorization: `Bearer ${token}` },
  }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Cache-Control'), 'no-store');

  const discovery = await module.default(listRequest(`Bearer ${token}`));
  assert.equal(discovery.status, 200);
  assert.equal(discovery.headers.get('Mcp-Session-Id'), null);
  assert.deepEqual((await discovery.json()).result.tools.map((tool) => tool.name), [
    'llm_chat', 'llm_summarize',
  ]);

  const upstream = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.from(JSON.stringify({
        choices: [{ message: { content: 'artifact loopback answer' } }],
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

  process.env.LLM_PROVIDER = 'openai-compatible';
  process.env.LLM_BASE_URL = `http://127.0.0.1:${upstream.address().port}/v1`;
  process.env.LLM_MODEL = 'synthetic-model';
  const toolResponse = await module.default(listRequest(`Bearer ${token}`, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'llm_chat', arguments: { message: 'synthetic hello' } },
  }));
  assert.equal(toolResponse.status, 200);
  assert.deepEqual((await toolResponse.json()).result, {
    content: [{ type: 'text', text: 'artifact loopback answer' }],
  });
});
