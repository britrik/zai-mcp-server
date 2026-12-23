import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(path.join(repoRoot, '.github', 'workflows', 'gitleaks.yml'), 'utf8');

test('the steady-state security gate has no pull_request bootstrap path', () => {
  assert.match(workflow, /^  pull_request_target:$/m);
  assert.doesNotMatch(workflow, /^  pull_request:\s*$/m);
  assert.match(workflow, /^  gitleaks:\n    name: gitleaks \/ Secret scan$/m);
  assert.doesNotMatch(workflow, /^\s+paths(?:-ignore)?:/m);
});