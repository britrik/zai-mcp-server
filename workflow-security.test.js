import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const readWorkflow = (name) => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');

const testWorkflow = readWorkflow('test.yml');
const gitleaksWorkflow = readWorkflow('gitleaks.yml');
const packageJson = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const packageLock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));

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

test('the Node 24 test leg builds and tests the Netlify artifact', () => {
  assert.match(testWorkflow, /if: matrix\.node == 24/);
  assert.match(testWorkflow, /netlify build --offline/);
  assert.match(
    testWorkflow,
    /NETLIFY_BUILD_DIR="\$PWD\/\.netlify" node --test netlify-artifact\.test\.js/,
  );
});

test('the required Netlify artifact gate uses the committed CLI lock graph', () => {
  assert.equal(packageJson.devDependencies['netlify-cli'], '27.31.0');
  assert.equal(packageLock.packages[''].devDependencies['netlify-cli'], '27.31.0');
  assert.equal(packageLock.packages['node_modules/netlify-cli'].version, '27.31.0');
  assert.match(testWorkflow, /\.\/node_modules\/\.bin\/netlify build --offline/);
  assert.doesNotMatch(testWorkflow, /npm exec[^\n]*netlify-cli/);
});

test('the offline Netlify gate disables telemetry and update checks', () => {
  const buildBlock = testWorkflow.split('env -i ')[1] ?? '';
  assert.match(buildBlock, /NETLIFY_TELEMETRY_DISABLED=1/);
  assert.match(buildBlock, /DO_NOT_TRACK=1/);
  assert.match(buildBlock, /CI=1/);
  assert.match(buildBlock, /npm_config_update_notifier=false/);
});
