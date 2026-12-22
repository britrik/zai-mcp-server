import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const expectedFiles = [
  'README.md',
  'check-official.js',
  'docs/official-mcp-servers.md',
  'index.js',
  'netlify.toml',
  'netlify/functions/mcp.js',
  'official-config.js',
  'package.json',
  'public/index.html',
];

test('npm tarball contains exactly the intended files', () => {
  const output = execFileSync(
    'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, npm_config_loglevel: 'error' },
    },
  );
  const [manifest] = JSON.parse(output);
  const files = manifest.files.map((file) => file.path).sort();
  assert.deepEqual(files, [...expectedFiles].sort());
});
