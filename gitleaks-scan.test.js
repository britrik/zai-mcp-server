import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const scanner = path.join(repoRoot, 'scripts', 'gitleaks-scan.sh');
const configuredCache = process.env.GITLEAKS_CACHE_DIR;
const cacheDir = configuredCache
  ? path.resolve(repoRoot, configuredCache)
  : path.join(repoRoot, '.cache', 'gitleaks');
const hasCachedArchive =
  existsSync(cacheDir) &&
  readdirSync(cacheDir).some((name) => /^gitleaks_.*_linux_x64\.tar\.gz$/.test(name));

const scannerEnv = {
  ...process.env,
  GITLEAKS_CACHE_DIR: cacheDir,
  GITLEAKS_CONFIG_PATH: path.join(repoRoot, '.gitleaks.toml'),
  GITLEAKS_IGNORE_PATH: '',
};
delete scannerEnv.BASE_SHA;
delete scannerEnv.HEAD_SHA;
delete scannerEnv.BEFORE_SHA;
delete scannerEnv.AFTER_SHA;

function scannerTest(name, fn) {
  if (hasCachedArchive) {
    test(name, fn);
  } else {
    test(name, { skip: 'Gitleaks archive cache unavailable; run npm run scan:public first' }, fn);
  }
}

function syntheticToken() {
  const body = ['0123456789abcdef', '0123456789abcdef', '01234567'].join('');
  return `ghp_${body}`;
}

function git(repo, ...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function createRepo(t) {
  const repo = mkdtempSync(path.join(tmpdir(), 'gitleaks-scan-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'gitleaks-scan@example.invalid');
  git(repo, 'config', 'user.name', 'Gitleaks Scan Test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'README.md'), 'clean fixture\n');
  writeFileSync(path.join(repo, '.gitignore'), '.cache/\nnode_modules/\n');
  writeFileSync(
    path.join(repo, 'package.json'),
    `${JSON.stringify({ name: 'scanner-fixture', version: '1.0.0', private: true }, null, 2)}\n`,
  );
  writeFileSync(
    path.join(repo, '.gitleaks-base.toml'),
    readFileSync(path.join(repoRoot, '.gitleaks-base.toml')),
  );
  git(repo, 'add', 'README.md', '.gitignore', 'package.json', '.gitleaks-base.toml');
  git(repo, 'commit', '-q', '-m', 'base');
  return repo;
}

function commitAll(repo, message) {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

function runScanner(repo, args, envOverrides = {}) {
  const result = spawnSync('bash', [scanner, ...args], {
    cwd: repo,
    env: { ...scannerEnv, ...envOverrides },
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    ...result,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

scannerTest('public mode fails on a planted token in an untracked file', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'untracked.txt'), `token=${token}\n`);

  const result = runScanner(repo, ['public']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
  assert.ok(!result.output.includes(token), 'scanner output must redact the token');
});

scannerTest('inline gitleaks:allow markers do not suppress a finding', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'allowed.txt'), `token=${token} # gitleaks:allow\n`);

  const result = runScanner(repo, ['public']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('a PR-tree .gitleaksignore does not suppress public findings', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'leak.txt'), `token=${token}\n`);
  writeFileSync(
    path.join(repo, '.gitleaksignore'),
    'leak.txt:github-pat:1\nleak.txt:generic-api-key:1\n',
  );

  const result = runScanner(repo, ['public']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('a missing base falls back to full history and finds a deleted token', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'leak.txt'), `token=${token}\n`);
  commitAll(repo, 'add token');
  rmSync(path.join(repo, 'leak.txt'));
  commitAll(repo, 'delete token');
  const head = git(repo, 'rev-parse', 'HEAD').trim();
  const missingBase = '1111111111111111111111111111111111111111';

  const result = runScanner(repo, ['history', '--base', missingBase, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /falling back to full history/i);
  assert.match(result.output, /leaks found/i);
  assert.ok(!result.output.includes(token), 'scanner output must redact the token');
});

scannerTest('a PR-tree .gitleaksignore does not suppress Git-history findings', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'leak.txt'), `token=${token}\n`);
  commitAll(repo, 'add token');
  const leakCommit = git(repo, 'rev-parse', 'HEAD').trim();
  writeFileSync(
    path.join(repo, '.gitleaksignore'),
    `${leakCommit}:leak.txt:github-pat:1\n${leakCommit}:leak.txt:generic-api-key:1\n`,
  );
  commitAll(repo, 'attempt to suppress the finding');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['history', '--base', base, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('an explicitly supplied trusted ignore file is honored', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'leak.txt'), `token=${token}\n`);
  commitAll(repo, 'add token');
  const leakCommit = git(repo, 'rev-parse', 'HEAD').trim();
  const trustedIgnore = path.join(repo, 'trusted.ignore');
  writeFileSync(
    trustedIgnore,
    `${leakCommit}:leak.txt:github-pat:1\n${leakCommit}:leak.txt:generic-api-key:1\n`,
  );
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['history', '--base', base, '--head', head], {
    GITLEAKS_IGNORE_PATH: trustedIgnore,
  });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /no leaks found/i);
});

scannerTest('package-lock.json history is scanned despite the default path allowlist', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  writeFileSync(
    path.join(repo, 'package-lock.json'),
    `${JSON.stringify({ lockfileVersion: 3, resolved: `https://example.invalid/${token}` }, null, 2)}\n`,
  );
  commitAll(repo, 'add lockfile token');
  writeFileSync(
    path.join(repo, 'package-lock.json'),
    `${JSON.stringify({ lockfileVersion: 3, resolved: 'https://example.invalid/clean' }, null, 2)}\n`,
  );
  commitAll(repo, 'remove lockfile token');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['history', '--base', base, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('public mode scans the origin/main fallback range and its archive history', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'leak.txt'), `token=${token}\n`);
  commitAll(repo, 'add token');
  rmSync(path.join(repo, 'leak.txt'));
  commitAll(repo, 'delete token');

  const historyResult = runScanner(repo, ['public']);
  assert.equal(historyResult.status, 1, historyResult.output);
  assert.match(historyResult.output, new RegExp(`range ${base}\\.\\.${git(repo, 'rev-parse', 'HEAD').trim()}`));
  assert.match(historyResult.output, /leaks found/i);

  const archiveRepo = createRepo(t);
  const archiveBase = git(archiveRepo, 'rev-parse', 'HEAD').trim();
  git(archiveRepo, 'update-ref', 'refs/remotes/origin/main', archiveBase);
  writeFileSync(path.join(archiveRepo, 'hidden.PDF'), 'not an archive\n');
  commitAll(archiveRepo, 'add archive');
  rmSync(path.join(archiveRepo, 'hidden.PDF'));
  commitAll(archiveRepo, 'delete archive');

  const archiveResult = runScanner(archiveRepo, ['public']);
  assert.equal(archiveResult.status, 1, archiveResult.output);
  assert.match(archiveResult.output, /hidden\.PDF/);
});

scannerTest('previously allowlisted text paths are scanned', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
  for (const file of ['icon.svg', 'bootstrap-config.js', 'go.sum', 'node_modules/pkg/index.js']) {
    writeFileSync(path.join(repo, file), `token=${token}\n`);
  }
  git(repo, 'add', '-f', 'icon.svg', 'bootstrap-config.js', 'go.sum', 'node_modules/pkg/index.js');
  git(repo, 'commit', '-q', '-m', 'add previously allowlisted text');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['history', '--base', base, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('gitattributes cannot hide lockfile history', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  writeFileSync(path.join(repo, '.gitattributes'), 'package-lock.json binary\n');
  writeFileSync(
    path.join(repo, 'package-lock.json'),
    `${JSON.stringify({ lockfileVersion: 3, resolved: `https://example.invalid/${token}` }, null, 2)}\n`,
  );
  commitAll(repo, 'add lockfile token and binary attribute');
  writeFileSync(
    path.join(repo, 'package-lock.json'),
    `${JSON.stringify({ lockfileVersion: 3, resolved: 'https://example.invalid/clean' }, null, 2)}\n`,
  );
  commitAll(repo, 'clean lockfile');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['history', '--base', base, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('other lockfile formats are scanned', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  writeFileSync(path.join(repo, 'yarn.lock'), `resolved "https://example.invalid/${token}"\n`);
  writeFileSync(path.join(repo, 'npm-shrinkwrap.json'), `{"resolved":"https://example.invalid/${token}"}\n`);
  commitAll(repo, 'add alternate lockfiles');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['history', '--base', base, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('full-history mode scans branches that exist only as remote-tracking refs', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  git(repo, 'checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(repo, 'feature.txt'), `token=${token}\n`);
  commitAll(repo, 'add feature token');
  const feature = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'checkout', '-q', '-');
  git(repo, 'branch', '-D', 'feature');
  git(repo, 'update-ref', 'refs/remotes/origin/feature', feature);

  const result = runScanner(repo, ['history', '--all']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found/i);
});

scannerTest('public mode rejects renamed archive content by signature', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  writeFileSync(
    path.join(repo, 'innocent.dat'),
    gzipSync(Buffer.from(`token=${token}\n`)),
  );

  const result = runScanner(repo, ['public']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /regardless of filename/i);
  assert.match(result.output, /innocent\.dat/);
  assert.ok(!result.output.includes(token), 'scanner output must not expose the token');
});

scannerTest('public mode rejects prefixed self-extracting archives', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  const payload = path.join(repo, 'secret.txt');
  const archive = path.join(repo, 'payload.zip');
  writeFileSync(payload, `token=${token}\n`);
  execFileSync('zip', ['-q', '-j', archive, payload], { cwd: repo });
  const prefixed = Buffer.concat([
    Buffer.alloc(40000, 0x41),
    readFileSync(archive),
  ]);
  rmSync(payload);
  rmSync(archive);
  writeFileSync(path.join(repo, 'innocent.dat'), prefixed);
  assert.ok(prefixed.length > 40000);

  const result = runScanner(repo, ['public']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /regardless of filename/i);
  assert.match(result.output, /innocent\.dat/);
  assert.ok(!result.output.includes(token), 'scanner output must not expose the token');
});

scannerTest('public mode rejects modified-then-restored compressed secrets', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  const file = path.join(repo, 'innocent.dat');
  writeFileSync(file, 'clean text\n');
  commitAll(repo, 'track clean data');
  const base = git(repo, 'rev-parse', 'HEAD').trim();

  writeFileSync(file, gzipSync(Buffer.from(`token=${token}\n`)));
  commitAll(repo, 'replace data with compressed secret');
  writeFileSync(file, 'clean text\n');
  commitAll(repo, 'restore clean data');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['public', '--base', base, '--head', head]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /regardless of filename/i);
  assert.match(result.output, /innocent\.dat/);
  assert.ok(!result.output.includes(token), 'scanner output must not expose the token');
});

scannerTest('the trusted scan rejects candidate pinned-policy changes', (t) => {
  const repo = createRepo(t);
  const token = syntheticToken();
  const trusted = readFileSync(path.join(repoRoot, '.gitleaks-base.toml'));
  const modified = Buffer.concat([trusted, Buffer.from(`\n# token=${token}\n`)]);
  writeFileSync(path.join(repo, '.gitleaks-base.toml'), modified);

  const untracked = runScanner(repo, ['public']);
  assert.equal(untracked.status, 1, untracked.output);
  assert.match(untracked.output, /candidate \.gitleaks-base\.toml differs/i);
  assert.ok(!untracked.output.includes(token), 'scanner output must not expose the token');

  commitAll(repo, 'modify pinned policy');
  const committed = runScanner(repo, ['public']);
  assert.equal(committed.status, 1, committed.output);
  assert.match(committed.output, /candidate \.gitleaks-base\.toml differs/i);
  assert.ok(!committed.output.includes(token), 'scanner output must not expose the token');
});

scannerTest('the trusted scan requires the pinned policy in the candidate tree', (t) => {
  const repo = createRepo(t);
  rmSync(path.join(repo, '.gitleaks-base.toml'));

  const result = runScanner(repo, ['public']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /candidate \.gitleaks-base\.toml is missing/i);
});

scannerTest('trusted PR ranges reject deletion and rename of the pinned policy', (t) => {
  for (const mode of ['delete', 'rename']) {
    const repo = createRepo(t);
    const base = git(repo, 'rev-parse', 'HEAD').trim();
    if (mode === 'delete') {
      rmSync(path.join(repo, '.gitleaks-base.toml'));
    } else {
      git(repo, 'mv', '.gitleaks-base.toml', 'renamed-policy.toml');
    }
    commitAll(repo, `${mode} pinned policy`);
    const head = git(repo, 'rev-parse', 'HEAD').trim();

    const result = runScanner(repo, ['public'], { BASE_SHA: base, HEAD_SHA: head });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /removes or renames \.gitleaks-base\.toml/i);
  }
});

scannerTest('trusted PR ranges reject policy changes hidden by a later revert', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const token = syntheticToken();
  const trusted = readFileSync(path.join(repoRoot, '.gitleaks-base.toml'));
  writeFileSync(
    path.join(repo, '.gitleaks-base.toml'),
    Buffer.concat([trusted, Buffer.from(`\n# token=${token}\n`)]),
  );
  commitAll(repo, 'modify pinned policy');
  writeFileSync(path.join(repo, '.gitleaks-base.toml'), trusted);
  commitAll(repo, 'restore pinned policy');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runScanner(repo, ['public'], { BASE_SHA: base, HEAD_SHA: head });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /commit .*\.gitleaks-base\.toml that differs/i);
  assert.ok(!result.output.includes(token), 'scanner output must not expose the token');
});
