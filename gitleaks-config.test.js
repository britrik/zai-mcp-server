import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const baseConfigPath = path.join(repoRoot, '.gitleaks-base.toml');
const expectedBaseSha256 = '8cd2627910a40cfb5eac5fccd0e11731b3f29d021f4d7fd8d2fd66df9ac2463d';

test('the pinned default Gitleaks rules are unchanged', () => {
  const digest = createHash('sha256').update(readFileSync(baseConfigPath)).digest('hex');
  assert.equal(digest, expectedBaseSha256);
});

test('the public policy extends the pinned rules without restoring path exemptions', () => {
  const policy = readFileSync(path.join(repoRoot, '.gitleaks.toml'), 'utf8');
  assert.match(policy, /^path = "\.gitleaks-base\.toml"$/m);
  assert.doesNotMatch(policy, /useDefault\s*=\s*true/);
  const base = readFileSync(baseConfigPath, 'utf8');
  assert.match(base, /^paths = \[\]/m);
  assert.doesNotMatch(base, /^paths = \[[^\]]*node_modules/m);
});