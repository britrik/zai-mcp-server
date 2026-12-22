import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const readWorkflow = (name) => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');

const testWorkflow = readWorkflow('test.yml');
const gitleaksWorkflow = readWorkflow('gitleaks.yml');

test('required PR check names stay stable', () => {
  assert.match(testWorkflow, /^jobs:\n  test:\n/m);
  assert.match(testWorkflow, /node: \[18, 24\]/);
  assert.doesNotMatch(testWorkflow, /^    name:/m);
  assert.match(gitleaksWorkflow, /^  gitleaks:\n    name: gitleaks \/ Secret scan$/m);
});

test('required PR workflows do not use path filters', () => {
  for (const [name, workflow] of [
    ['test.yml', testWorkflow],
    ['gitleaks.yml', gitleaksWorkflow],
  ]) {
    assert.doesNotMatch(workflow, /^\s+paths(?:-ignore)?:/m, `${name} must run for every PR`);
  }
});

test('the security check uses the trusted pull_request_target boundary', () => {
  assert.match(gitleaksWorkflow, /^  pull_request_target:$/m);
  assert.match(gitleaksWorkflow, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\.0\.1/);
  assert.match(gitleaksWorkflow, /persist-credentials: false/);
  assert.match(gitleaksWorkflow, /allow-unsafe-pr-checkout: true/);
  assert.match(gitleaksWorkflow, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(gitleaksWorkflow, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(gitleaksWorkflow, /bash \.\.\/trusted\/scripts\/gitleaks-scan\.sh public/);
});
