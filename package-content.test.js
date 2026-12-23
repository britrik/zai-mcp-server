import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const expectedFiles = [
  'README.md',
  'check-official.js',
  'config.js',
  'docs/official-mcp-servers.md',
  'errors.js',
  'index.js',
  'metadata.cjs',
  'netlify.toml',
  'netlify/functions/mcp.js',
  'official-config.js',
  'package.json',
  'providers.js',
  'public/index.html',
  'tools.js',
  'upstream.js',
];

test('npm tarball contains exactly the intended files', (t) => {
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
  assert.equal(files.length, 15);
  for (const file of files) {
    assert.equal(/\.test\.js$/.test(file), false, file);
    assert.equal(file.startsWith('fixtures/'), false, file);
    assert.equal(file.startsWith('.agents/'), false, file);
    assert.equal(file.startsWith('.netlify/'), false, file);
    assert.equal(file.startsWith('docs/specs/'), false, file);
  }

  const work = mkdtempSync(path.join(tmpdir(), 'package-content-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const packOutput = execFileSync(
    'npm',
    ['pack', '--json', '--ignore-scripts', '--pack-destination', work],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, npm_config_loglevel: 'error' },
    },
  );
  const [packed] = JSON.parse(packOutput);
  const published = JSON.parse(execFileSync(
    'tar',
    ['-xOf', path.join(work, packed.filename), 'package/package.json'],
    { encoding: 'utf8' },
  ));
  assert.deepEqual(published.scripts, {
    start: 'node index.js',
    dev: 'node index.js',
  });
});
